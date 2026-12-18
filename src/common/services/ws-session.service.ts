import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { WsException } from '@nestjs/websockets';
import { DataSource, In } from 'typeorm';
import type { Socket } from 'socket.io';
import { User, UserStatus } from '../../users/entities/user.entity';
import { matchesStoredToken } from '../../auth/token-fingerprint';
import { authenticateSocket, socketUserId } from '../websocket-security';
import { RedisService } from './redis.service';
import { RedisThrottlerStorage } from './redis-throttler.storage';
import { pruneTrackingRooms } from './ws-tracking-rooms';

@Injectable()
export class WsSessionService implements OnModuleInit, OnModuleDestroy {
  private readonly sessions = new Map<Socket, { token: string; timer: NodeJS.Timeout }>();
  private readonly inFlight = new Map<string, number>();
  private totalInFlight = 0;
  private peakInFlight = 0;
  private readonly rejectedWork = { global: 0, user: 0 };
  private sweepTimer?: NodeJS.Timeout;
  private sweeping = false;
  private stopping = false;
  constructor(private readonly dataSource: DataSource, private readonly redis: RedisService) {}

  onModuleInit() {
    this.sweepTimer = setInterval(() => void this.validateSessions(), 10_000);
    this.sweepTimer.unref();
  }
  onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.sweepTimer);
    // Nest destroys modules before the tracking shutdown/drain hook. Do not
    // turn a deployment into a session revocation or disconnect other replicas.
    for (const session of this.sessions.values()) clearTimeout(session.timer);
    this.sessions.clear();
  }
  private allowed(user: User | undefined | null, token: string) {
    return !!user && user.isActive && ![UserStatus.INACTIVE, UserStatus.SUSPENDED].includes(user.status)
      && matchesStoredToken(user.accessToken, token);
  }
  private users(ids: string[]) {
    return this.dataSource.getRepository(User).find({ where: { id: In(ids) },
      select: ['id', 'isActive', 'status', 'accessToken'] });
  }
  private close(socket: Socket, temporarilyUnavailable = false) {
    if (this.stopping) return;
    const session = this.sessions.get(socket);
    if (session) clearTimeout(session.timer);
    this.sessions.delete(socket);
    if (temporarilyUnavailable) {
      // Keep existing clients' reconnect signal, without pretending their JWT
      // was revoked. Still disconnect: unverifiable sessions never stay open.
      socket.emit('server_restart', {
        reason: 'dependency_unavailable', reconnect: true, retryAfterSeconds: 5,
      });
    } else {
      socket.emit('session_expired', { message: 'Votre session doit être renouvelée.' });
    }
    socket.disconnect();
  }
  async connect(socket: Socket, jwt: JwtService, config: ConfigService): Promise<boolean> {
    try {
      if (this.stopping) { socket.disconnect(); return false; }
      if (!socket.connected) return false;
      if (this.sessions.size >= 2000 || !(await authenticateSocket(socket, jwt, config))) {
        socket.disconnect();
        return false;
      }
      if (!socket.connected) return false;
      const token = socket.handshake.auth?.token ?? /^Bearer\s+(\S+)$/i.exec(String(socket.handshake.headers.authorization ?? ''))?.[1];
      const userId = socketUserId(socket);
      const attempts = await new RedisThrottlerStorage(this.redis).increment(`ws:connect:${userId}`, 60_000);
      if (!socket.connected) return false;
      if (attempts.totalHits > 30) {
        this.close(socket);
        return false;
      }
      const user = (await this.users([userId]))[0];
      // disconnect may have fired during JWT, Redis or SQL verification, before
      // any registered session/listener existed. Never retain that dead socket.
      if (!socket.connected) return false;
      if (!this.allowed(user, token) || Number(socket.data.authExpiresAt) <= Date.now()) {
        this.close(socket);
        return false;
      }
      if (this.sessions.size >= 2000 || [...this.sessions.keys()].filter(client => client.data.userId === userId).length >= 6) {
        socket.disconnect(); return false;
      }
      if (this.stopping) { socket.disconnect(); return false; }
      // Expiry also disconnects passive subscribers: checking incoming messages is insufficient.
      const timer = setTimeout(() => this.close(socket), Math.min(2_147_483_647,
        Math.max(0, Number(socket.data.authExpiresAt) - Date.now())));
      timer.unref();
      this.sessions.set(socket, { token, timer });
      socket.once('disconnect', () => {
        clearTimeout(timer);
        this.sessions.delete(socket);
      });
      return true;
    } catch {
      this.close(socket, true);
      return false;
    }
  }
  async validateSessions() {
    if (this.stopping || this.sweeping || !this.sessions.size) return;
    this.sweeping = true;
    // A connection can finish while the SQL read is in flight. Only validate
    // the exact registrations included in this read, not the live Map afterward.
    const checked = [...this.sessions.entries()];
    try {
      const ids = [...new Set(checked.map(([socket]) => socketUserId(socket)))];
      const users = new Map((await this.users(ids)).map(user => [user.id, user]));
      if (this.stopping) return;
      const authorized: Socket[] = [];
      for (const [socket, session] of checked) {
        if (this.sessions.get(socket) !== session) continue;
        if (!this.allowed(users.get(socketUserId(socket)), session.token)) this.close(socket);
        else authorized.push(socket);
      }
      await pruneTrackingRooms(this.dataSource, authorized);
    } catch {
      // Fail closed for checked registrations, without revoking a newer
      // connection whose independent authentication succeeded in the meantime.
      if (!this.stopping) for (const [socket, session] of checked) {
        if (this.sessions.get(socket) === session) this.close(socket, true);
      }
    } finally { this.sweeping = false; }
  }
  async begin(socket: Socket): Promise<() => void> {
    if (!this.sessions.has(socket)) throw new WsException('Authentification requise.');
    const id = socketUserId(socket);
    const count = this.inFlight.get(id) ?? 0;
    if (count >= 3 || this.totalInFlight >= 64) {
      this.rejectedWork[count >= 3 ? 'user' : 'global']++;
      throw new WsException('Une opération est déjà en cours. Réessayez dans un instant.');
    }
    this.inFlight.set(id, count + 1);
    this.totalInFlight++;
    this.peakInFlight = Math.max(this.peakInFlight, this.totalInFlight);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.totalInFlight--;
      const next = (this.inFlight.get(id) ?? 1) - 1;
      if (next) this.inFlight.set(id, next); else this.inFlight.delete(id);
    };
    try {
      const quota = await new RedisThrottlerStorage(this.redis).increment(`ws:events:${id}`, 60_000);
      if (quota.totalHits > 120) throw new WsException('Trop de demandes. Réessayez dans un instant.');
      return release;
    } catch (error) { release(); throw error; }
  }

  // Internal diagnostics only: no token, account identifier or authorization cache.
  workloadSnapshot() {
    return { active: this.totalInFlight, peak: this.peakInFlight,
      rejected: { ...this.rejectedWork }, limits: { global: 64, perUser: 3 } };
  }
}
