import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { io } from 'socket.io-client';
import { randomUUID } from 'node:crypto';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatService } from '../chat/chat.service';
import { WsSessionService } from '../common/services/ws-session.service';
import { DriverDispatchService } from './dispatch/dispatch.service';
import { TripRequestsService } from './trip-requests.service';
import { RequestMapGateway } from './request-map.gateway';

describe('live request map', () => {
  it('shares the authenticated namespace and rejects spoofed positions before publishing owner-only snapshots', async () => {
    const owner = randomUUID(), id = randomUUID();
    const sessions = {
      connect: async client => { client.data = { userId: owner, authExpiresAt: Date.now() + 60_000 }; return true; },
      begin: async () => () => undefined,
    };
    const dispatch = { recordPosition: jest.fn(async () => ({ enabled: true, driverOnline: true })) };
    const requests = { searchMap: jest.fn(async () => ({ searching: true, requestId: id, vehicles: [] })) };
    const module = await Test.createTestingModule({ providers: [
      ChatGateway, RequestMapGateway,
      { provide: ChatService, useValue: {} }, { provide: JwtService, useValue: {} },
      { provide: ConfigService, useValue: {} }, { provide: WsSessionService, useValue: sessions },
      { provide: DriverDispatchService, useValue: dispatch }, { provide: TripRequestsService, useValue: requests },
    ] }).compile();
    const app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    const socket = io((await app.getUrl()) + '/chat', { transports: ['websocket'], reconnection: false });
    const once = (event: string) => new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(event)), 4000);
      socket.once(event, data => { clearTimeout(timer); resolve(data); });
    });
    try {
      await once('discovery_ready');
      const frame = once('request_map');
      socket.emit('watch_request_map', { requestId: id });
      expect(await frame).toMatchObject({ requestId: id, vehicles: [] });
      expect(requests.searchMap).toHaveBeenCalledWith(owner, id);
      socket.emit('leave_request_map', { requestId: id });
      const fix = { latitude: -4.31, longitude: 15.32, recordedAt: new Date().toISOString(), accuracy: 10 };
      const rejected = once('error');
      socket.emit('discovery_position', { ...fix, driverId: randomUUID() });
      await rejected;
      expect(dispatch.recordPosition).not.toHaveBeenCalled();
      expect(await socket.timeout(3000).emitWithAck('discovery_position', fix)).toMatchObject({ driverOnline: true });
      expect(dispatch.recordPosition).toHaveBeenCalledWith(owner, fix, false, true);
      expect(await socket.timeout(3000).emitWithAck('discovery_position', fix)).toEqual({ rejected: true });
      expect(dispatch.recordPosition).toHaveBeenCalledTimes(1);
    } finally { socket.disconnect(); await app.close(); }
  }, 20_000);

  it('discards late results after leaving, and never polls an unchanged map on the phone', async () => {
    jest.useFakeTimers();
    const id = randomUUID();
    const socket = { connected: true, data: { userId: randomUUID(), authExpiresAt: Date.now() + 120_000 },
      volatile: { emit: jest.fn() } } as any;
    const searchMap = jest.fn().mockResolvedValue({ requestId: id, searching: true, vehicles: [] });
    const gateway = new RequestMapGateway({} as any, { searchMap } as any);
    try {
      gateway.watch(socket, { requestId: id });
      await jest.advanceTimersByTimeAsync(20000);
      expect(searchMap).toHaveBeenCalledTimes(3);
      expect(socket.volatile.emit).toHaveBeenCalledTimes(1);
      searchMap.mockResolvedValueOnce({ requestId: id, searching: true, vehicles: [{ id: 'moved' }] });
      await jest.advanceTimersByTimeAsync(10000);
      expect(socket.volatile.emit).toHaveBeenCalledTimes(2);
      gateway.leave(socket, { requestId: id });
      gateway.watch(socket, { requestId: id });
      gateway.handleDisconnect(socket);
      await jest.advanceTimersByTimeAsync(90000);
      expect(socket.volatile.emit).toHaveBeenCalledTimes(2);
      expect(searchMap).toHaveBeenCalledTimes(5);
    } finally { gateway.onModuleDestroy(); jest.useRealTimers(); }
  });
});
