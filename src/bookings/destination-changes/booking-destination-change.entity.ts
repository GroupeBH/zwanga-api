import type { Point } from 'typeorm';
import {
  Check,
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

export enum BookingDestinationChangeStatus {
  PENDING_DRIVER = 'pending_driver',
  ACCEPTED = 'accepted',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
  EXPIRED = 'expired',
}

@Entity('booking_destination_changes')
@Check('CHK_booking_destination_changes_status', `"status" IN ('pending_driver','accepted','rejected','cancelled','expired')`)
@Index('IDX_booking_destination_changes_booking_created', ['bookingId', 'createdAt'])
@Index('IDX_booking_destination_changes_trip', ['tripId'])
@Index('IDX_booking_destination_changes_passenger', ['passengerId'])
@Index('IDX_booking_destination_changes_driver', ['driverId'])
@Index('IDX_booking_destination_changes_one_pending', ['bookingId'], {
  unique: true,
  where: `"status" = 'pending_driver'`,
})
export class BookingDestinationChange {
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

  @Column({ type: 'varchar', length: 24, default: BookingDestinationChangeStatus.PENDING_DRIVER })
  status: BookingDestinationChangeStatus;

  @Column({ type: 'text', nullable: true })
  previousDestination: string | null;

  @Column({ type: 'text', nullable: true })
  previousDestinationReference: string | null;

  @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326 })
  previousDestinationPoint: Point;

  @Column({ type: 'text' })
  proposedDestination: string;

  @Column({ type: 'text', nullable: true })
  proposedDestinationReference: string | null;

  @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326 })
  proposedDestinationPoint: Point;

  @Column({ type: 'geography', spatialFeatureType: 'Point', srid: 4326 })
  quoteLocation: Point;

  @Column({ type: 'timestamptz' })
  quoteLocationUpdatedAt: Date;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  previousGrossAmount: number;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  previousPassengerAmount: number;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  proposedGrossAmount: number;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  proposedPassengerAmount: number;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  proposedSubsidyAmount: number;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  pricePerKilometer: number;

  @Column({ type: 'integer' })
  originalRouteMeters: number;

  @Column({ type: 'integer' })
  travelledRouteMeters: number;

  @Column({ type: 'integer' })
  oldRemainingRouteMeters: number;

  @Column({ type: 'integer' })
  newRemainingRouteMeters: number;

  @Column({ type: 'integer' })
  proposedRouteMeters: number;

  @Column({ type: 'varchar', length: 8, default: 'CDF' })
  currency: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  respondedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  respondedByDriverId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'respondedByDriverId' })
  respondedByDriver: User | null;

  @Column({ type: 'text', nullable: true })
  rejectionReason: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
