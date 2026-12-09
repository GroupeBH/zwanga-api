import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { RecoveryMode } from './destination-recovery.policy';

/** A continuation is a new request, never a rewrite of the first ride or its debt. */
@Entity('booking_destination_recoveries')
@Index('UQ_destination_recovery_change', ['changeId'], { unique: true })
export class DestinationRecovery {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') changeId: string;
  @Column('uuid') bookingId: string;
  @Column('uuid') passengerId: string;
  @Column({ type: 'varchar', length: 24 }) mode: RecoveryMode;
  @Column({ type: 'uuid', nullable: true }) interruptionId: string | null;
  @Column({ type: 'timestamptz', nullable: true }) exitedAt: Date | null;
  @Column({ type: 'uuid', nullable: true }) replacementRequestId: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}
