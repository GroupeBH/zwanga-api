import type { Point } from 'typeorm';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Booking } from '../../bookings/entities/booking.entity';
import { Vehicle } from '../../vehicles/entities/vehicle.entity';
import { RecurringTripTemplate } from './recurring-trip-template.entity';
import {
  DriverTripInterruptionRequest,
  PassengerTripInterruptionRequest,
} from './trip-interruption.entity';

export enum TripStatus {
  PENDING = 'upcoming',
  ACTIVE = 'ongoing',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
  EXPIRED = 'expired',
}

@Entity('trips')
@Index('IDX_trips_driver_history', ['driverId', 'departureDate', 'id'])
@Index('IDX_trips_ongoing_expiry', { synchronize: false })
@Index(['departureLocation'])
@Index(['arrivalLocation'])
@Index(['departureDate'])
@Index(['recurringTemplateId', 'recurringOccurrenceDate'])
@Index('IDX_trips_one_active_per_driver', ['driverId'], {
  unique: true,
  where: `"status" = 'ongoing'`,
})
export class Trip {
  @Column({ type: 'timestamptz', nullable: true, update: false })
  expiredAt: Date | null;

  @Column({ type: 'varchar', length: 64, nullable: true, update: false })
  expirationReason: string | null;

  @Column({ type: 'double precision', nullable: true, update: false })
  expiryRoadDistanceMeters: number | null;

  @Column({ type: 'timestamptz', default: () => "'1970-01-01T00:00:00Z'", select: false, update: false })
  ongoingExpiryNextCheckAt: Date;

  @Column({ type: 'uuid', nullable: true, select: false, update: false })
  ongoingExpiryLease: string | null;

  // A pause or resume starts a new expiry window without changing the initial departure.
  @Column({ type: 'timestamp', nullable: true, select: false })
  ongoingExpiryAnchorAt: Date | null;

  @Column({ type: 'text', array: true, default: () => "ARRAY['electronic','points','cash']" })
  acceptedPaymentModes: TripPaymentMode[];

  @Column({ type: 'boolean', default: false })
  paymentModesExplicit: boolean;

  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  driverId: string;

  @ManyToOne(() => User, (user) => user.trips)
  @JoinColumn({ name: 'driverId' })
  driver: User;

  @Column({ type: 'varchar', nullable: true })
  vehicleId: string | null;

  @ManyToOne(() => Vehicle, { nullable: true })
  @JoinColumn({ name: 'vehicleId' })
  vehicle: Vehicle | null;

  @Column()
  departureLocation: string;

  @Column({ type: 'text', nullable: true })
  departureReference: string | null;

  @Index('IDX_trips_departure_point', { spatial: true })
  @Column({
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  departurePoint: Point | null;

  @Column()
  arrivalLocation: string;

  @Column({ type: 'text', nullable: true })
  arrivalReference: string | null;

  @Index('IDX_trips_arrival_point', { spatial: true })
  @Column({
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  arrivalPoint: Point | null;

  @Column({ type: 'timestamp' })
  departureDate: Date;

  @Column({ type: 'int', nullable: true })
  totalSeats: number | null;

  @Column({ type: 'int' })
  availableSeats: number;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  pricePerSeat: number;

  @Column({ type: 'boolean', default: false })
  isFree: boolean;

  @Column({ type: 'boolean', default: false })
  requiresPassengerKyc: boolean;

  @Column({ nullable: true })
  description: string;

  @Column({
    type: 'enum',
    enum: TripStatus,
    default: TripStatus.PENDING,
  })
  status: TripStatus;

  @Column({ type: 'timestamp', nullable: true })
  startedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  estimatedArrivalDate: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  completedAt: Date;

  @Index('IDX_trips_current_location', { spatial: true })
  @Column({
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  currentLocation: Point | null;

  @Column({ type: 'timestamp', nullable: true })
  lastLocationUpdateAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  destinationApproachNotifiedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  destinationReachedAt: Date | null;

  @Column({ type: 'boolean', default: false })
  departureReminderNotified: boolean;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  driverSafetyEmergencyContactIds: string[];

  @Column({ type: 'boolean', default: false })
  isPrivate: boolean;

  @Column({ type: 'varchar', nullable: true })
  tripRequestId: string | null;

  @Column({ type: 'varchar', nullable: true })
  recurringTemplateId: string | null;

  @ManyToOne(() => RecurringTripTemplate, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'recurringTemplateId' })
  recurringTemplate: RecurringTripTemplate | null;

  @Column({ type: 'date', nullable: true })
  recurringOccurrenceDate: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @OneToMany(() => Booking, (booking) => booking.trip)
  bookings: Booking[];

  @OneToMany(() => PassengerTripInterruptionRequest, (request) => request.trip)
  passengerInterruptionRequests: PassengerTripInterruptionRequest[];

  @OneToMany(() => DriverTripInterruptionRequest, (request) => request.trip)
  driverInterruptionRequests: DriverTripInterruptionRequest[];

  interruptionRequest?: DriverTripInterruptionRequest | null;
}
