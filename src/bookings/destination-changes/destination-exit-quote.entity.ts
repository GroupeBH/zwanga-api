import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { InterruptionFareQuote } from '../interruption-fare';
import type { PassengerInterruptionEvidence } from '../passenger-interruption-evidence';

export type DestinationExitFare = Omit<InterruptionFareQuote, 'id' | 'requestId'> & { isEstimate: boolean };

/** One short-lived server quote per rejected change; never a client-selected fare. */
@Entity('booking_destination_exit_quotes')
export class DestinationExitQuote {
  @PrimaryColumn('uuid') changeId: string;
  @Index('IDX_destination_exit_quote_booking')
  @Column('uuid') bookingId: string;
  @Index('IDX_destination_exit_quote_passenger')
  @Column('uuid') passengerId: string;
  @Column('jsonb') fare: DestinationExitFare;
  @Column('jsonb') evidence: PassengerInterruptionEvidence;
  @Column('timestamptz') issuedAt: Date;
  @Column('timestamptz') expiresAt: Date;
}
