import { ConflictException } from '@nestjs/common';
import type { Booking } from '../entities/booking.entity';
import { passengerInterruptionFareRevision } from '../passenger-interruption-evidence';
import type { DestinationExitQuote } from './destination-exit-quote.entity';

export const DESTINATION_EXIT_QUOTE_TTL_MS = 60000;

function refreshRequired(message: string) {
  return new ConflictException({ code: 'DESTINATION_EXIT_QUOTE_REFRESH_REQUIRED', message });
}

/** Caller holds trip/booking locks. Later driver movement must not reprice an exit. */
export function requireDestinationExitQuote(
  booking: Booking, quote: DestinationExitQuote | null, changeId: string,
  confirmedAmount: number | undefined, now = Date.now(),
) {
  if (!quote || quote.changeId !== changeId || quote.bookingId !== booking.id ||
      quote.passengerId !== booking.passengerId || quote.fare.bookingId !== booking.id ||
      !Number.isFinite(quote.issuedAt.getTime()) || quote.issuedAt.getTime() > now ||
      !Number.isFinite(quote.expiresAt.getTime()) || quote.expiresAt.getTime() <= now ||
      quote.expiresAt.getTime() - quote.issuedAt.getTime() > DESTINATION_EXIT_QUOTE_TTL_MS ||
      quote.evidence.fareRevision !== passengerInterruptionFareRevision(booking)) {
    throw refreshRequired('Le devis de sortie a expiré ou la course a changé. Actualisez l’estimation avant de confirmer.');
  }
  if (!Number.isFinite(confirmedAmount) || quote.fare.passengerAmount !== confirmedAmount) {
    throw refreshRequired('Le montant a changé. Consultez la nouvelle estimation avant de confirmer.');
  }
  return { ...quote.fare };
}
