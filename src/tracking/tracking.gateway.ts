import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  WsException,
} from '@nestjs/websockets';
import { GuestRideEvents } from '../ride-declarations/guest-ride-events';
import { Logger, Optional, UseFilters, UseGuards, UsePipes, UseInterceptors } from '@nestjs/common';
import { WsSessionService } from '../common/services/ws-session.service';
import { WsWorkInterceptor } from '../common/ws-work.interceptor';
import { Namespace, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { TripsService } from '../trips/trips.service';
import { BookingsService, AutomaticRideProgressResult } from '../bookings/bookings.service';
import { normalizeLngLatCoordinates } from '../common/utils/tracking-coordinates';
import {
  BookingSocketDto,
  DriverLocationSocketDto,
  PassengerLocationSocketDto,
  TripSocketDto,
  TrackingStateSocketDto,
} from './dto/tracking-socket.dto';
import {
  assertSocketRoomCapacity,
  createWsValidationPipe,
  emitSocketError,
  WsAuthenticatedGuard,
  WsErrorFilter,
} from '../common/websocket-security';
import { TrackingStateChangedException } from '../common/tracking-state-changed.exception';
import { TrackingStateService } from './tracking-state.service';

@WebSocketGateway({
  namespace: '/tracking',
})
@UseGuards(new WsAuthenticatedGuard())
@UseInterceptors(WsWorkInterceptor)
@UsePipes(createWsValidationPipe())
@UseFilters(new WsErrorFilter())
export class TrackingGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Namespace;
  private readonly logger = new Logger(TrackingGateway.name);

  private readonly stopGuestEvents?: () => void;

  constructor(
    private readonly tripsService: TripsService,
    private readonly bookingsService: BookingsService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly sessions: WsSessionService,
    private readonly trackingState: TrackingStateService,
    @Optional() guestEvents?: GuestRideEvents,
  ) {
    this.stopGuestEvents = guestEvents?.listen((tripId, bookingId, stage) => {
      if (!this.server) return;
      const room = `tracking-booking:${tripId}:${bookingId}`;
      this.server.to(room).emit('booking_auto_progress', {
        tripId, events: [{ bookingId, tripId, type: stage === 'pickup' ? 'pickup_confirmed' : 'dropoff_confirmed' }],
      });
      if (stage === 'dropoff') this.server.in(room).socketsLeave([`trip:${tripId}`, room]);
    });
  }

  onModuleDestroy() { this.stopGuestEvents?.(); }

  private parseCoordinates(coordinates?: [number, number]): [number, number] {
    const normalizedCoordinates = normalizeLngLatCoordinates(coordinates);
    if (!normalizedCoordinates) {
      throw new WsException('Coordonnées invalides');
    }

    return normalizedCoordinates;
  }

  /** The durable worker broadcasts committed progress; reconnecting clients also reload state. */
  publishAutomaticProgress(progress: AutomaticRideProgressResult) {
    if (progress.events.length && this.server)
      this.server.to(`trip:${progress.tripId}`).emit('booking_auto_progress', progress);
    for (const event of progress.events) {
      if (this.server && event.type === 'dropoff_confirmed' && event.bookingId) {
        const room = `tracking-booking:${progress.tripId}:${event.bookingId}`;
        this.server.in(room).socketsLeave([`trip:${progress.tripId}`, room]);
      }
    }
  }

  private shouldSampleGpsPosition(): boolean {
    const configuredRate = Number(
      this.configService.get<string>('GPS_LOG_SAMPLE_RATE') ?? '0.01',
    );
    const sampleRate = Number.isFinite(configuredRate)
      ? Math.min(Math.max(configuredRate, 0), 1)
      : 0.01;
    return Math.random() < sampleRate;
  }

  private logGpsSample(
    event: 'driver_location_update' | 'passenger_location_update',
    payload: {
      tripId: string;
      bookingId?: string;
      userId?: string;
      accuracy?: number;
      speed?: number;
      recordedAt?: string;
    },
  ): void {
    if (!this.shouldSampleGpsPosition()) {
      return;
    }

    this.logger.warn(
      JSON.stringify({
        event,
        sampled: true,
        ...payload,
      }),
    );
  }

  private logAutomaticProgress(
    source: 'driver_location_update' | 'passenger_location_update',
    events: Array<{
      type: string;
      tripId: string;
      bookingId?: string;
      passengerId?: string;
      detectedAt?: string;
      decision?: string;
      confidenceScore?: number;
    }>,
  ): void {
    for (const event of events) {
      this.logger.warn(
        JSON.stringify({
          event: 'ride_progress_detection',
          source,
          type: event.type,
          tripId: event.tripId,
          bookingId: event.bookingId,
          passengerId: event.passengerId,
          detectedAt: event.detectedAt,
          decision: event.decision,
          confidenceScore: event.confidenceScore,
        }),
      );
    }
  }

  async handleConnection(client: Socket) {
    try {
      if (
        !(await this.sessions.connect(client, this.jwtService, this.configService))
      ) {
        return;
      }
      const tripId =
        typeof client.handshake.auth.tripId === 'string'
          ? client.handshake.auth.tripId
          : typeof client.handshake.query.tripId === 'string'
            ? client.handshake.query.tripId
            : undefined;
      this.logger.warn(
        JSON.stringify({
          event: 'socket_reconnected',
          namespace: '/tracking',
          userId: client.data.userId,
          tripId,
          socketId: client.id,
        }),
      );
    } catch {
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket) {
    // no-op
  }

  @SubscribeMessage('join_trip')
  async handleJoinTrip(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TripSocketDto,
  ) {
    try {
      const access = await this.tripsService.ensureUserCanTrackTrip(
        data.tripId,
        client.data.userId,
      );
      const shared = `trip:${data.tripId}`;
      assertSocketRoomCapacity(client, shared);
      await client.join(shared);
      if (access.bookingId) {
        const room = `tracking-booking:${data.tripId}:${access.bookingId}`;
        try {
          assertSocketRoomCapacity(client, room);
          await client.join(room);
        } catch (error) {
          await client.leave(shared);
          throw error;
        }
      }
      if (access.isDriver) {
        const room = `trip-driver:${data.tripId}`;
        assertSocketRoomCapacity(client, room);
        await client.join(room);
      }
      client.data.tripId = data.tripId;
      await this.bookingsService.queueAutomaticRideProgressForTrip(data.tripId);
    } catch (error) {
      emitSocketError(client, error);
    }
  }

  @SubscribeMessage('leave_trip')
  async handleLeaveTrip(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TripSocketDto,
  ) {
    for (const room of client.rooms ?? []) {
      if (room.startsWith(`tracking-booking:${data.tripId}:`)) await client.leave(room);
    }
    await client.leave(`trip-driver:${data.tripId}`);
    await client.leave(`trip:${data.tripId}`);
  }

  @SubscribeMessage('get_tracking_state')
  async handleGetTrackingState(@ConnectedSocket() client: Socket, @MessageBody() data: TrackingStateSocketDto) {
    try {
      return { success: true, state: await this.trackingState.read(client.data.userId, data.tripId, data.bookingId) };
    } catch (error) {
      emitSocketError(client, error);
      return { success: false };
    }
  }

  private stoppedAcknowledgement(error: TrackingStateChangedException, recordedAt?: string) {
    return { success: false, status: 'state_changed', code: 'TRACKING_STATE_CHANGED',
      tripId: error.tripId, ...(error.bookingId ? { bookingId: error.bookingId } : {}), recordedAt };
  }

  @SubscribeMessage('driver_location_update')
  async handleDriverLocationUpdate(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: DriverLocationSocketDto,
  ) {
    try {
      const coordinates = this.parseCoordinates(data.coordinates);
      const location = await this.tripsService.updateDriverLocation(
        client.data.userId,
        data.tripId,
        coordinates,
        {
          accuracyMeters: data.accuracy,
          speedMetersPerSecond: data.speed,
          headingDegrees: data.heading,
          recordedAt: data.recordedAt,
        },
      );
      this.server.to(`trip:${data.tripId}`).emit('driver_location', location);
      this.logGpsSample('driver_location_update', {
        tripId: data.tripId,
        userId: client.data.userId,
        accuracy: data.accuracy,
        speed: data.speed,
        recordedAt: data.recordedAt,
      });
      // Socket.IO correlates this reply with the original emit, independently of
      // the corrected server clock. Room echoes remain compatible with old apps.
      return {
        success: true,
        status: location.ignoredAsOutOfOrder ? 'superseded' : 'accepted',
        tripId: data.tripId,
        recordedAt: data.recordedAt,
        updatedAt: location.updatedAt,
      };
    } catch (error) {
      if (error instanceof TrackingStateChangedException) return this.stoppedAcknowledgement(error, data.recordedAt);
      emitSocketError(client, error);
      return { success: false };
    }
  }

  @SubscribeMessage('passenger_location_update')
  async handlePassengerLocationUpdate(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: PassengerLocationSocketDto,
  ) {
    try {
      const [longitude, latitude] = this.parseCoordinates(data.coordinates);
      const location = await this.bookingsService.updatePassengerLocation(
        client.data.userId,
        data.bookingId,
        {
          latitude: Number(latitude),
          longitude: Number(longitude),
          accuracy: data.accuracy,
          speed: data.speed,
          heading: data.heading,
          recordedAt: data.recordedAt,
        },
        { deferProgress: true },
      );

      const payload = {
        tripId: location.tripId,
        bookingId: location.bookingId,
        passengerId: client.data.userId,
        coordinates: location.coordinates,
        updatedAt: location.updatedAt,
      };

      this.server
        .to(`trip-driver:${location.tripId}`)
        .emit('passenger_location', payload);
      // Older clients also rely on an echo of their own sample.
      client.emit('passenger_location', payload);
      if (location.autoProgress.events.length > 0) {
        this.logAutomaticProgress(
          'passenger_location_update',
          location.autoProgress.events,
        );
        this.server
          .to(`trip:${location.tripId}`)
          .emit('booking_auto_progress', location.autoProgress);
      }
      this.logGpsSample('passenger_location_update', {
        tripId: location.tripId,
        bookingId: location.bookingId,
        userId: client.data.userId,
        accuracy: data.accuracy,
        speed: data.speed,
        recordedAt: data.recordedAt,
      });
      return {
        success: true,
        status: location.ignoredAsOutOfOrder ? 'superseded' : 'accepted',
        tripId: location.tripId,
        bookingId: location.bookingId,
        recordedAt: data.recordedAt,
        updatedAt: location.updatedAt,
      };
    } catch (error) {
      if (error instanceof TrackingStateChangedException) return this.stoppedAcknowledgement(error, data.recordedAt);
      emitSocketError(client, error);
      return { success: false };
    }
  }

  @SubscribeMessage('resume_boarding_detection')
  async handleResumeBoardingDetection(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TripSocketDto,
  ) {
    try {
      await this.tripsService.ensureUserCanTrackTrip(
        data.tripId,
        client.data.userId,
      );
      await this.bookingsService.queueAutomaticRideProgressForTrip(data.tripId);
    } catch (error) {
      emitSocketError(client, error);
    }
  }

  @SubscribeMessage('get_passenger_locations')
  async handleGetPassengerLocations(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TripSocketDto,
  ) {
    try {
      const locations = await this.bookingsService.getPassengersLocations(
        data.tripId,
        client.data.userId,
      );

      client.emit('passenger_locations', {
        tripId: data.tripId,
        locations: locations.map((location) => ({
          tripId: data.tripId,
          ...location,
          updatedAt: location.lastLocationUpdateAt,
        })),
      });
    } catch (error) {
      emitSocketError(client, error);
    }
  }

  @SubscribeMessage('passenger_pickup_signal')
  async handlePassengerPickupSignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: BookingSocketDto,
  ) {
    try {
      const event = await this.bookingsService.buildPassengerPickupSignal(
        client.data.userId,
        data.bookingId,
      );

      this.server.to(`trip:${event.tripId}`).emit('booking_auto_progress', {
        tripId: event.tripId,
        events: [event],
      });
    } catch (error) {
      emitSocketError(client, error);
    }
  }

  @SubscribeMessage('get_driver_location')
  async handleGetDriverLocation(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: TripSocketDto,
  ) {
    try {
      const location = await this.tripsService.getDriverLocationForUser(
        data.tripId,
        client.data.userId,
      );

      client.emit('driver_location', location);
    } catch (error) {
      emitSocketError(client, error);
    }
  }
}
