import type { Point } from 'typeorm';
import type { ArrivalPrompt } from '../arrival-assistance.policy';
import { TOKEN_VALUE_CDF } from '../../wallet/token-value.policy';
import type { RideDeclarations, RideStage } from '../../ride-declarations/ride-declaration.model';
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
import { Trip } from '../../trips/entities/trip.entity';
import { Message } from '../../chat/entities/message.entity';
import { PaymentTransaction } from '../../payments/entities/payment-transaction.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import {
  DriverTripInterruptionConfirmation,
  DriverTripInterruptionRequest,
  PassengerTripInterruptionRequest,
} from '../../trips/entities/trip-interruption.entity';

export enum BookingStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
  NO_SHOW = 'no_show',
  BOARDING_UNCERTAIN = 'boarding_uncertain',
  COMPLETED = 'completed',
  EXPIRED = 'expired',
}

export enum BookingPaymentStatus {
  NOT_REQUIRED = 'not_required',
  PENDING = 'pending',
  INITIATED = 'initiated',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
}

@Entity('bookings')
@Index('IDX_bookings_passenger_history', ['passengerId', 'tripId', 'id'])
@Index(['tripId', 'passengerId'])
export class Booking {
  // Per-booking data. A shared trip can have both personal and guest bookings.
  @Column({ type: 'boolean', default: false, update: false })
  isGuestRide: boolean;

  @Column({ type: 'jsonb', nullable: true, select: false, update: false })
  guestPassenger?: import('../../trip-requests/guest-passenger').GuestRecord | null;

  // Server-only proposal and consent receipt, never overwritten by stale entity saves.
  @Column({ type: 'jsonb', nullable: true, update: false })
  arrivalPrompt: ArrivalPrompt | null;

  // Explicit cash choice after a wallet top-up. Never erased by stale entity saves.
  @Column({ type: 'timestamptz', nullable: true, update: false })
  tokenCashFallbackAt: Date | null;

  // Server-only policy snapshots, never writable through booking DTOs.
  @Column({ type: 'smallint', default: 2, update: false })
  cashCommissionPolicyVersion: number;

  @Column({ type: 'numeric', precision: 12, scale: 4, default: TOKEN_VALUE_CDF, update: false })
  cashCommissionTokenValue: number;

  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Paid waiting, written only by the waiting ledger with explicit SQL: a stale
  // GPS/payment entity save must never erase a fee marker or re-open a settled wait.
  // Total of waiting fees already included in grossPaymentAmount and paymentAmount.
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, update: false })
  waitingFeeAmount: number;

  @Column({ type: 'timestamptz', nullable: true, update: false })
  pickupWaitSettledAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, update: false })
  pickupWaitNoticeAt: Date | null;

  // Last moment the vehicle was seen at the pickup point, set once it is seen away from it.
  @Column({ type: 'timestamptz', nullable: true, update: false })
  pickupWaitEndedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, update: false })
  activeStopStartedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, update: false })
  passengerSeparatedSince: Date | null;

  // Readable by participants, but never overwritten by stale GPS/payment entity saves.
  // Written only by the explicit, conditional cash-receipt command.
  @Column({ type: 'timestamptz', nullable: true, update: false })
  cashReceivedAt: Date | null;

  @Column({ type: 'uuid', nullable: true, update: false })
  cashReceivedByDriverId: string | null;

  @Column({ type: 'numeric', precision: 10, scale: 2, nullable: true, update: false })
  cashReceivedAmount: number | null;

  // Explicitly selected only by the declarations service. Existing GPS/payment
  // saves must never write an old copy of these concurrent receipts.
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb", select: false })
  rideDeclarations: RideDeclarations;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb", select: false })
  rideEffectsPending: RideStage[];

  @Column({ type: 'int', default: 0, select: false })
  rideEffectsVersion: number;

  @Column({ type: 'timestamptz', nullable: true, select: false })
  rideEffectsRetryAt: Date | null;

  @Column()
  tripId: string;

  @ManyToOne(() => Trip, (trip) => trip.bookings)
  @JoinColumn({ name: 'tripId' })
  trip: Trip;

  @Column()
  passengerId: string;

  @ManyToOne(() => User, (user) => user.bookings)
  @JoinColumn({ name: 'passengerId' })
  passenger: User;

  @Column({ type: 'int', default: 1 })
  numberOfSeats: number;

  @Column({ type: 'varchar', nullable: true })
  passengerOrigin: string | null;

  @Column({ type: 'text', nullable: true })
  passengerOriginReference: string | null;

  @Index('IDX_bookings_passenger_origin_point', { spatial: true })
  @Column({
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  passengerOriginPoint: Point | null;

  @Column({ type: 'varchar', nullable: true })
  passengerDestination: string | null;

  @Column({ type: 'text', nullable: true })
  passengerDestinationReference: string | null;

  @Index('IDX_bookings_passenger_destination_point', { spatial: true })
  @Column({
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  passengerDestinationPoint: Point | null;

  @Index('IDX_bookings_passenger_current_location', { spatial: true })
  @Column({
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  passengerCurrentLocation: Point | null; // Position actuelle du passager

  @Column({ type: 'timestamp', nullable: true })
  passengerLastLocationUpdateAt: Date | null; // Dernière mise à jour de position

  @Column({ type: 'boolean', default: false })
  destinationProximityNotified: boolean; // Indique si la notification de proximité a été envoyée

  @Column({ type: 'timestamp', nullable: true })
  passengerDestinationApproachNotifiedAt: Date | null; // Modal temps reel envoye quand le vehicule approche de la destination passager

  @Column({ type: 'timestamp', nullable: true })
  driverPickupArrivedAt: Date | null; // Conducteur detecte au point de prise en charge

  @Column({
    type: 'enum',
    enum: BookingStatus,
    default: BookingStatus.PENDING,
  })
  status: BookingStatus;

  @Column({
    type: 'enum',
    enum: BookingPaymentStatus,
    enumName: 'bookings_payment_status_enum',
    default: BookingPaymentStatus.NOT_REQUIRED,
  })
  paymentStatus: BookingPaymentStatus;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  paymentAmount: number | null;

  @Column({ type: 'integer', nullable: true, update: false })
  proposedPricePerSeat: number | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  grossPaymentAmount: number | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  originalPaymentAmount: number | null;

  @Column({ type: 'boolean', default: false })
  firstTripSubsidyApplied: boolean;

  @Column({ type: 'decimal', precision: 7, scale: 6, nullable: true })
  passengerPaymentRate: number | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  zwangaSubsidyAmount: number;

  @Column({ type: 'int', nullable: true })
  plannedDistanceMeters: number | null;

  @Column({ type: 'int', nullable: true })
  travelledDistanceMeters: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
  pricePerKilometer: number | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  fareAdjustmentAmount: number | null;

  @Column({ type: 'timestamp', nullable: true })
  fareAdjustedAt: Date | null;

  @Column({ type: 'boolean', default: false })
  interruptionFareLocked: boolean;

  @Column({ type: 'varchar', length: 8, default: 'CDF' })
  paymentCurrency: string;

  @Column({ type: 'varchar', length: 30, default: TripPaymentMode.CASH })
  paymentMode: TripPaymentMode;

  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0 })
  mixedTokenAmount: number;

  @Column({ type: 'numeric', precision: 12, scale: 2, default: 0 })
  mixedTokenQuantity: number;

  @Column({ type: 'timestamptz', nullable: true })
  mixedPaymentAt: Date | null;

  @Index()
  @Column({ type: 'varchar', length: 120, nullable: true })
  paymentReference: string | null;

  @Index()
  @Column({ type: 'uuid', nullable: true })
  paymentTransactionId: string | null;

  @ManyToOne(() => PaymentTransaction, { nullable: true })
  @JoinColumn({ name: 'paymentTransactionId' })
  paymentTransaction: PaymentTransaction | null;

  @Column({ type: 'timestamp', nullable: true })
  paidAt: Date | null;

  @Column({ type: 'text', nullable: true })
  rejectionReason: string | null;

  @Column({ type: 'timestamp', nullable: true })
  acceptedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  cancelledAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  noShowDetectedAt: Date | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  noShowReason: string | null;

  @Column({ type: 'int', nullable: true })
  noShowDriverDistanceMeters: number | null;

  @Column({ type: 'timestamp', nullable: true })
  boardingUncertainDetectedAt: Date | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  boardingUncertainReason: string | null;

  @Column({ type: 'int', nullable: true })
  boardingUncertainDriverDistanceMeters: number | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  pickupDetectionMethod: string | null;

  @Column({ type: 'boolean', default: false })
  pickedUp: boolean; // Embarquement persiste, automatique ou de reprise

  @Column({ type: 'timestamp', nullable: true })
  pickedUpAt: Date | null; // Date serveur de l'embarquement persiste

  @Column({ type: 'boolean', default: false })
  pickedUpConfirmedByPassenger: boolean; // Passager a confirmé la récupération

  @Column({ type: 'timestamp', nullable: true })
  pickedUpConfirmedAt: Date | null; // Date de confirmation par le passager

  @Column({ type: 'boolean', default: false })
  droppedOff: boolean; // Depose persistee, automatique ou de reprise

  @Column({ type: 'timestamp', nullable: true })
  droppedOffAt: Date | null; // Date serveur de la depose persistee

  @Column({ type: 'boolean', default: false })
  droppedOffConfirmedByPassenger: boolean; // Passager a signalé son arrivée

  @Column({ type: 'timestamp', nullable: true })
  droppedOffConfirmedAt: Date | null; // Date du signalement d'arrivée par le passager

  @Column({ type: 'varchar', length: 50, nullable: true })
  dropoffDetectionMethod: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  safetyEmergencyContactIds: string[]; // Contacts d'urgence choisis pour les notifications WhatsApp

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @OneToMany(() => Message, (message) => message.booking)
  messages: Message[];

  @OneToMany(
    () => PassengerTripInterruptionRequest,
    (request) => request.booking,
  )
  interruptionRequests: PassengerTripInterruptionRequest[];

  @OneToMany(
    () => DriverTripInterruptionConfirmation,
    (confirmation) => confirmation.booking,
  )
  tripInterruptionConfirmations: DriverTripInterruptionConfirmation[];

  interruptionRequest?: PassengerTripInterruptionRequest | null;
  tripInterruptionRequest?: DriverTripInterruptionRequest | null;
}
