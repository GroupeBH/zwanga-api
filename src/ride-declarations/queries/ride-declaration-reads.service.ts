import { Injectable, NotFoundException } from '@nestjs/common';
import { RideDeclarationRepository } from '../repositories/ride-declaration.repository';
import { rideDeclarationView } from '../ride-declaration.view';

@Injectable()
export class RideDeclarationReadsService {
  constructor(private readonly repository: RideDeclarationRepository) {}
  async get(bookingId: string, userId: string) {
    const booking = await this.repository.findBookingWithTrip(bookingId);
    if (!booking) throw new NotFoundException('Réservation introuvable.');
    return rideDeclarationView(booking, booking.trip, userId);
  }

  async getForTrip(tripId: string, userId: string) {
    const trip = await this.repository.findDriverTrip(tripId, userId);
    if (!trip) throw new NotFoundException('Trajet introuvable.');
    const bookings = await this.repository.findTripBookings(tripId);
    return bookings.map((booking) =>
      rideDeclarationView(booking, trip, userId),
    );
  }
}
