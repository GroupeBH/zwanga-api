import type { Point } from 'typeorm';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Booking } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';

export enum BookingWaitKind {
  /** Driver waiting at the pickup point before boarding is validated. */
  PICKUP = 'pickup',
  /** Stop requested by an onboard passenger during the ride. */
  STOP = 'stop',
}

export enum BookingWaitStatus {
  REQUESTED = 'requested',
  ACTIVE = 'active',
  ENDED = 'ended',
  DECLINED = 'declined',
  CANCELLED = 'cancelled',
  EXPIRED = 'expired',
}

export enum BookingWaitFeeStatus {
  NONE = 'none',
  CHARGED = 'charged',
  NOT_CHARGED = 'not_charged',
}

const numeric = { to: (value: number) => value, from: (value: string | null) => (value === null ? null : Number(value)) };

/** One waiting period of a booking, with the terms that applied and the fee it produced. */
@Entity('booking_waits')
@Index('IDX_booking_waits_booking_created', ['bookingId', 'createdAt'])
@Index('IDX_booking_waits_trip', ['tripId'])
@Index('IDX_booking_waits_passenger', ['passengerId'])
@Index('IDX_booking_waits_driver', ['driverId'])
@Index('IDX_booking_waits_one_pickup', ['bookingId'], { unique: true, where: `kind = 'pickup'` })
@Index('IDX_booking_waits_one_open_stop', ['bookingId'], {
  unique: true,
  where: `kind = 'stop' AND status IN ('requested','active')`,
})
export class BookingWait {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  bookingId: string;

  @ManyToOne(() => Booking, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'bookingId' })
  booking: Booking;

  @Column({ type: 'uuid' })
  tripId: string;

  @ManyToOne(() => Trip, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tripId' })
  trip: Trip;

  @Column({ type: 'uuid' })
  passengerId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'passengerId' })
  passenger: User;

  @Column({ type: 'uuid' })
  driverId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'driverId' })
  driver: User;

  @Column({ type: 'varchar', length: 16 })
  kind: BookingWaitKind;

  @Column({ type: 'varchar', length: 16 })
  status: BookingWaitStatus;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  requestedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  respondedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  declineReason: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  endReason: string | null;

  @Column({ type: 'uuid', nullable: true })
  endedByUserId: string | null;

  @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326, nullable: true })
  startLocation: Point | null;

  @Column({ type: 'timestamptz', nullable: true })
  paidNoticeAt: Date | null;

  @Column({ type: 'smallint' })
  freeMinutes: number;

  @Column({ type: 'numeric', precision: 10, scale: 2, transformer: numeric })
  ratePerMinute: number;

  @Column({ type: 'smallint' })
  maxBillableMinutes: number;

  @Column({ type: 'int', default: 0 })
  billableMinutes: number;

  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: numeric })
  feeAmount: number;

  @Column({ type: 'varchar', length: 16, default: BookingWaitFeeStatus.NONE })
  feeStatus: BookingWaitFeeStatus;

  @Column({ type: 'varchar', length: 40, nullable: true })
  feeNotChargedReason: string | null;

  @Column({ type: 'varchar', length: 8, default: 'CDF' })
  currency: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Evidence only: a period during which an onboard passenger was away from the vehicle. */
@Entity('booking_passenger_separations')
@Index('IDX_booking_separations_booking_started', ['bookingId', 'startedAt'])
@Index('IDX_booking_separations_trip', ['tripId'])
@Index('IDX_booking_separations_passenger', ['passengerId'])
@Index('IDX_booking_separations_wait', ['waitId'])
@Index('IDX_booking_separations_one_open', ['bookingId'], { unique: true, where: `"endedAt" IS NULL` })
export class BookingPassengerSeparation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  bookingId: string;

  @ManyToOne(() => Booking, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'bookingId' })
  booking: Booking;

  @Column({ type: 'uuid' })
  tripId: string;

  @ManyToOne(() => Trip, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tripId' })
  trip: Trip;

  @Column({ type: 'uuid' })
  passengerId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'passengerId' })
  passenger: User;

  @Column({ type: 'uuid', nullable: true })
  waitId: string | null;

  @ManyToOne(() => BookingWait, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'waitId' })
  wait: BookingWait | null;

  @Column({ type: 'timestamptz' })
  startedAt: Date;

  @Column({ type: 'timestamptz' })
  lastObservedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @Column({ type: 'varchar', length: 24, nullable: true })
  endReason: string | null;

  @Column({ type: 'int' })
  startDistanceMeters: number;

  @Column({ type: 'int' })
  maxDistanceMeters: number;

  @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326 })
  vehicleStartLocation: Point;

  @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326 })
  passengerStartLocation: Point;

  @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326 })
  passengerFarthestLocation: Point;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
