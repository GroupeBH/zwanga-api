import type { GuestRecord } from '../guest-passenger';
import type { Point } from 'typeorm';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  UpdateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Vehicle, VehicleType } from '../../vehicles/entities/vehicle.entity';
import { DriverOffer } from './driver-offer.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';

export enum TripRequestStatus {
  PENDING = 'pending', // En attente d'offres
  OFFERS_RECEIVED = 'offers_received', // Des offres ont été reçues
  DRIVER_SELECTED = 'driver_selected', // Un driver a été sélectionné
  CANCELLED = 'cancelled', // Annulé par le passager
  EXPIRED = 'expired', // Expiré (délai dépassé)
}

@Entity('trip_requests')
@Index(['departureLocation'])
@Index(['arrivalLocation'])
@Index(['departureDateMin'])
@Index(['departureDateMax'])
@Index('IDX_trip_requests_vehicle_type', ['vehicleType'])
@Index('IDX_guest_request_trip', ['tripId', 'passengerId'], { where: '"isGuestRide" AND "deletedAt" IS NULL' })
export class TripRequest {
  @Column({ type: 'boolean', default: false })
  isGuestRide: boolean;

  @Column({ type: 'jsonb', nullable: true, select: false })
  guestPassenger: GuestRecord | null;

  @Index('IDX_request_target_driver', { where: '"targetDriverId" IS NOT NULL' })
  @Column({ type: 'uuid', nullable: true })
  targetDriverId: string | null;

  @Index('IDX_request_target_priority', { where: '"targetDriverPriorityUntil" IS NOT NULL' })
  @Column({ type: 'timestamptz', nullable: true })
  targetDriverPriorityUntil: Date | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'targetDriverId', foreignKeyConstraintName: 'FK_request_target_driver' })
  targetDriver: User | null;

  @Column({ type: 'smallint', default: 2, update: false })
  cashCommissionPolicyVersion: number;

  @Column({ type: 'timestamptz', nullable: true })
  dispatchCheckedAt: Date | null;

  // Internal edit boundary. Routine status changes and delivery receipts must not renew alerts.
  @Column({ type: 'timestamptz', nullable: true, select: false })
  dispatchRenewedAt?: Date | null;

  @Column({ default: false })
  immediateDispatch: boolean;

  @Column({ default: false })
  sequentialDispatch: boolean;

  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  passengerId: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'passengerId' })
  passenger: User;

  @Column()
  departureLocation: string;

  @Column({ type: 'text', nullable: true })
  departureReference: string | null;

  @Index('IDX_trip_requests_departure_point', { spatial: true })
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

  @Index('IDX_trip_requests_arrival_point', { spatial: true })
  @Column({
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  arrivalPoint: Point | null;

  @Column({ type: 'timestamp' })
  departureDateMin: Date; // Date/heure de départ minimum souhaitée

  @Column({ type: 'timestamp' })
  departureDateMax: Date; // Fin de la plage de départ, utilisée comme référence pour l'expiration

  @Column({ type: 'int' })
  numberOfSeats: number; // Nombre de places nécessaires (1 si omis à la création)

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  maxPricePerSeat: number | null; // Prix maximum par place accepté (optionnel)

  @Column({
    type: 'enum',
    enum: VehicleType,
    enumName: 'vehicles_type_enum',
    default: VehicleType.CAR,
  })
  vehicleType: VehicleType; // Type de véhicule explicitement choisi par le passager

  // NULL preserves the legacy single choice. New writes also retain vehicleType.
  @Column({ type: 'text', array: true, nullable: true })
  vehicleTypes: VehicleType[] | null;

  @Column({ type: 'varchar', length: 30, default: TripPaymentMode.CASH })
  paymentMode: TripPaymentMode;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({
    type: 'enum',
    enum: TripRequestStatus,
    default: TripRequestStatus.PENDING,
  })
  status: TripRequestStatus;

  @Column({ type: 'varchar', nullable: true })
  selectedDriverId: string | null; // Driver sélectionné par le passager

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'selectedDriverId' })
  selectedDriver: User | null;

  @Column({ type: 'varchar', nullable: true })
  selectedVehicleId: string | null; // Véhicule du driver sélectionné

  @ManyToOne(() => Vehicle, { nullable: true })
  @JoinColumn({ name: 'selectedVehicleId' })
  selectedVehicle: Vehicle | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  selectedPricePerSeat: number | null; // Prix accepté pour le driver sélectionné

  @Column({ type: 'boolean', default: false })
  selectedDriverRequiresPassengerKyc: boolean;

  @Column({ type: 'timestamp', nullable: true })
  selectedAt: Date | null; // Date de sélection du driver

  @Column({ type: 'varchar', nullable: true })
  tripId: string | null; // ID du trip créé à partir de cette demande

  @Column({ type: 'boolean', default: false })
  expirationNotificationSent: boolean; // Rappel avant l'expiration de la demande déjà envoyé

  @Column({ type: 'timestamptz', nullable: true })
  driverPickupOverdueNotifiedAt: Date | null; // Notification envoyée lorsque le conducteur sélectionné dépasse la plage de prise en charge

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ type: 'timestamptz', nullable: true, select: false })
  deletedAt: Date | null;

  @OneToMany(() => DriverOffer, (offer) => offer.tripRequest)
  driverOffers: DriverOffer[];
}
