import { UseFilters, UseGuards, UseInterceptors, UsePipes } from '@nestjs/common';
import { ConnectedSocket, MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { IsUUID } from 'class-validator';
import type { Socket } from 'socket.io';
import { WsWorkInterceptor } from '../common/ws-work.interceptor';
import { createWsValidationPipe, socketUserId, WsAuthenticatedGuard, WsErrorFilter } from '../common/websocket-security';
import { DriverPositionDto } from './dispatch/dispatch.dto';
import { DriverDispatchService } from './dispatch/dispatch.service';
import { TripRequestsService } from './trip-requests.service';
import { createHash } from 'node:crypto';
import { RequestMapReads } from './request-map-reads';

class WatchRequestDto { @IsUUID() requestId: string; }
type Watch = { id: string; until: number; timer?: NodeJS.Timeout; sentAt: number; signature?: string };

// Reuse the authenticated ride-alert connection. No public room and no driver identifiers on the map.
@WebSocketGateway({ namespace: '/chat' })
@UseGuards(new WsAuthenticatedGuard())
@UseInterceptors(WsWorkInterceptor)
@UsePipes(createWsValidationPipe())
@UseFilters(new WsErrorFilter())
export class RequestMapGateway {
  private readonly watching = new Map<Socket, Watch>();
  private readonly lastFix = new WeakMap<Socket, number>();
  private readonly lastWatch = new WeakMap<Socket, number>();
  private readonly reads = new RequestMapReads();
  constructor(private readonly dispatch: DriverDispatchService, private readonly requests: TripRequestsService) {}

  @SubscribeMessage('discovery_position')
  async position(@ConnectedSocket() socket: Socket, @MessageBody() body: DriverPositionDto) {
    const now = Date.now();
    const age = now - Date.parse(body.recordedAt);
    if (now - (this.lastFix.get(socket) ?? -Infinity) < 10_000 ||
        !Number.isFinite(age) || age < -5000 || age > 30_000 || body.accuracy > 100) return { rejected: true };
    this.lastFix.set(socket, now);
    // The service revalidates the driver, vehicle and KYC. A GPS message cannot opt in.
    return this.dispatch.recordPosition(socketUserId(socket), body, false, true);
  }

  @SubscribeMessage('watch_request_map')
  watch(@ConnectedSocket() socket: Socket, @MessageBody() body: WatchRequestDto) {
    const now = Date.now();
    const old = this.watching.get(socket);
    if (old?.id === body.requestId) { old.until = now + 75_000; return; }
    this.stop(socket);
    if (now - (this.lastWatch.get(socket) ?? -Infinity) < 2000) return;
    this.lastWatch.set(socket, now);
    const watch = { id: body.requestId, until: now + 75_000, sentAt: 0 };
    this.watching.set(socket, watch);
    void this.publish(socket, watch);
  }

  @SubscribeMessage('leave_request_map')
  leave(@ConnectedSocket() socket: Socket, @MessageBody() body: WatchRequestDto) {
    if (this.watching.get(socket)?.id === body.requestId) this.stop(socket);
  }

  handleDisconnect(socket: Socket) { this.stop(socket); }
  onModuleDestroy() {
    for (const socket of this.watching.keys()) this.stop(socket);
    this.reads.flush();
  }

  private stop(socket: Socket) {
    clearTimeout(this.watching.get(socket)?.timer);
    this.watching.delete(socket);
  }

  private async publish(socket: Socket, watch: Watch) {
    const valid = () => this.watching.get(socket) === watch && socket.connected &&
      socket.data.authExpiresAt > Date.now() && watch.until > Date.now();
    if (this.watching.get(socket) !== watch) return;
    if (!valid()) return this.stop(socket);
    // No overlapping reads. Under load defer instead of growing a work queue.
    try {
      const read = this.reads.read(this.requests, socketUserId(socket), watch.id);
      if (read) {
        const snapshot = await read;
        if (!valid()) return;
        const vehicles = JSON.stringify(snapshot.vehicles);
        const digest = createHash('sha256').update(vehicles).digest('hex');
        const signature = `${snapshot.searching}:${snapshot.truncated}:${digest}`;
        if (signature !== watch.signature || Date.now() - watch.sentAt >= 25_000) {
          socket.volatile.emit('request_map', { ...snapshot, groups: undefined });
          this.reads.sent(Buffer.byteLength(vehicles));
          watch.signature = signature;
          watch.sentAt = Date.now();
        }
        if (!snapshot.searching) this.stop(socket);
      }
    } catch {
      if (this.watching.get(socket) === watch) this.stop(socket);
      return;
    } finally {
      if (!valid() && this.watching.get(socket) === watch) this.stop(socket);
    }
    if (!valid()) return;
    watch.timer = setTimeout(() => { void this.publish(socket, watch); }, 10_000);
    watch.timer.unref();
  }
}
