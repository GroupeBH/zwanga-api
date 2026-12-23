import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  Index,
  Check,
} from 'typeorm';
import { Vehicle } from '../../vehicles/entities/vehicle.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { Booking } from '../../bookings/entities/booking.entity';
import { Rating } from '../../ratings/entities/rating.entity';
import { Message } from '../../chat/entities/message.entity';
import { Subscription } from '../../subscriptions/entities/subscription.entity';
import { KycDocument } from '../entities/kyc-document.entity';
import { ConversationParticipant } from '../../chat/entities/conversation-participant.entity';
import { FavoriteLocation } from './favorite-location.entity';
import { DriverCategory } from '../driver-category';

export enum UserRole {
  DRIVER = 'driver',
  PASSENGER = 'passenger',
  ADMIN = 'admin',
  SUPER_ADMIN = 'super_admin',
  MARKETER = 'marketer',
  MARKETING_MANAGER = 'marketing_manager',
}

export enum UserGender {
  MALE = 'male',
  FEMALE = 'female',
  OTHER = 'other',
  PREFER_NOT_TO_SAY = 'prefer_not_to_say',
}

export enum UserStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  SUSPENDED = 'suspended',
  PENDING_KYC = 'pending_kyc',
}

export enum AccountDeletionSource {
  SELF = 'self',
  ADMIN = 'admin',
  UNKNOWN = 'unknown',
}

@Entity('users')
@Index('IDX_users_profile_name_review_due', { synchronize: false })
@Check('CHK_users_driver_category', `"driverCategory" IS NULL OR "driverCategory" IN ('private', 'transport', 'intercity')`)
@Index(['email'], { unique: true })
@Index(['phone'], { unique: true })
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true, nullable: true })
  email: string;

  @Column({ type: 'varchar', unique: true, nullable: true })
  googleId: string | null;

  @Column({ type: 'varchar', unique: true, nullable: true })
  appleId: string | null;

  @Column({ unique: true, nullable: true })
  phone: string;

  // Explicit logical deletion, independent of temporary suspension/deactivation.
  @Column({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  // Server-owned provenance. Never accepted from signup/profile DTOs.
  @Column({ type: 'text', nullable: true, select: false })
  deletionSource: AccountDeletionSource | null;

  @Column({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP', select: false })
  profileNameNextCheckAt: Date;

  @Column({ type: 'timestamptz', nullable: true, select: false })
  profileNameReminderAt: Date | null;

  @Column({ type: 'smallint', default: 0, select: false })
  profileNameReminderCount: number;

  @Column({ type: 'text', nullable: true, select: false })
  profileNameReminderFingerprint: string | null;

  @Column({ nullable: true, select: false })
  password: string;

  // Server-only replay marker, committed atomically with the PIN; never a raw proof.
  @Column({ type: 'text', nullable: true, select: false })
  lastPinResetTokenHash: string | null;

  @Column()
  firstName: string;

  @Column()
  lastName: string;

  @Column({
    type: 'enum',
    enum: UserGender,
    enumName: 'users_gender_enum',
    nullable: true,
  })
  gender: UserGender | null;

  @Column({ nullable: true })
  profilePicture: string;

  // Server-owned publication history; deleting a trip must not reset the allowance.
  @Column({ type: 'boolean', default: false })
  hasPublishedTrip: boolean;

  @Column({
    type: 'enum',
    enum: UserRole,
    enumName: 'users_role_enum',
    default: UserRole.PASSENGER,
  })
  role: UserRole;

  @Column({ type: 'text', nullable: true })
  driverCategory: DriverCategory | null;

  @Column({
    type: 'enum',
    enum: UserStatus,
    default: UserStatus.PENDING_KYC,
  })
  status: UserStatus;

  @Index('UQ_users_push_token', { unique: true, where: '"fcmToken" IS NOT NULL' })
  @Column({ type: 'varchar', nullable: true })
  fcmToken: string | null;

  @Column({ default: false })
  isEmailVerified: boolean;

  @Column({ default: false })
  isPhoneVerified: boolean;

  @Column({ default: false })
  passwordChangeRequired: boolean;

  @Column({ default: true })
  isActive: boolean;

  @Column({ default: false })
  isDriver: boolean;

  // Explicit intent, never inferred from identity verification or vehicle ownership.
  @Column({ type: 'timestamptz', nullable: true })
  driverOnboardingRequestedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  driverActivatedAt: Date | null;

  @Column({ type: 'text', nullable: true, select: false })
  accessToken: string | null;

  @Column({ type: 'text', nullable: true, select: false })
  refreshToken: string | null;

  @Column({ type: 'timestamp', nullable: true })
  lastLoginAt: Date;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  // Relations
  @OneToMany(() => Vehicle, (vehicle) => vehicle.owner)
  vehicles: Vehicle[];

  @OneToMany(() => Trip, (trip) => trip.driver)
  trips: Trip[];

  @OneToMany(() => Booking, (booking) => booking.passenger)
  bookings: Booking[];

  @OneToMany(() => Rating, (rating) => rating.ratedUser)
  receivedRatings: Rating[];

  @OneToMany(() => Rating, (rating) => rating.rater)
  givenRatings: Rating[];

  @OneToMany(() => Message, (message) => message.sender)
  sentMessages: Message[];

  @OneToMany(() => ConversationParticipant, (participant) => participant.user)
  conversationParticipants: ConversationParticipant[];

  @OneToMany(() => Subscription, (subscription) => subscription.user)
  subscriptions: Subscription[];

  @OneToMany(() => KycDocument, (kycDocument) => kycDocument.user)
  kycDocuments: KycDocument[];

  @OneToMany(
    () => FavoriteLocation,
    (favoriteLocation) => favoriteLocation.user,
  )
  favoriteLocations: FavoriteLocation[];
}
