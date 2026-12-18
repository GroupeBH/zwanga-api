import { Injectable } from '@nestjs/common';
import { BookingsService } from '../bookings.service';
import type { PassengerInterruptionPreviewDto } from '../dto/interruption-preview.dto';
import { DestinationExitQuoteRepository } from './typeorm-destination-exit-quote.repository';

@Injectable()
export class DestinationExitQuotesService {
  constructor(private readonly bookings: BookingsService, private readonly quotes: DestinationExitQuoteRepository) {}

  /** Preserve the mobile preview contract; persist only the rejected-destination recovery quote. */
  async preview(bookingId: string, passengerId: string, coordinates?: PassengerInterruptionPreviewDto['coordinates']) {
    const issuedAt = new Date();
    const change = await this.quotes.latestChange(bookingId);
    const prepared = await this.bookings.preparePassengerInterruptionFare(bookingId, passengerId, coordinates);
    if (change?.status !== 'rejected') return prepared.quote;
    const saved = await this.quotes.save(bookingId, passengerId, change.id, prepared, issuedAt);
    return { ...saved.fare, quoteExpiresAt: saved.expiresAt.toISOString() };
  }
}
