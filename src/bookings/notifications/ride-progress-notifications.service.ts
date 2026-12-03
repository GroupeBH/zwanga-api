import { Injectable, Logger } from '@nestjs/common';
import { Booking } from '../entities/booking.entity';
import { NotificationService } from '../../notifications/notifications.service';
import { RideNotificationRepository } from '../repositories/ride-notification.repository';

@Injectable()
export class RideProgressNotificationsService {
  private readonly logger = new Logger(RideProgressNotificationsService.name);
  private readonly AUTO_NO_SHOW_DRIVER_DEPARTURE_THRESHOLD_METERS = 150;
  constructor(
    private readonly repository: RideNotificationRepository,
    private readonly notificationService: NotificationService,
  ) {}

  async notifyPassengerAboutPickupConfirmation(
    booking: Booking,
  ): Promise<void> {
    try {
      const passenger = await this.repository.findRecipient(
        booking.passengerId,
      );

      if (!passenger?.fcmToken) {
        this.logger.debug(
          `Passenger ${booking.passengerId} has no FCM token, skipping notification`,
        );
        return;
      }

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        '✅ Récupération confirmée',
        `Le conducteur a confirmé votre récupération pour le trajet ${booking.trip.departureLocation} → ${booking.passengerDestination || booking.trip.arrivalLocation}. Veuillez confirmer également.`,
        {
          type: 'pickup_confirmed_by_driver',
          bookingId: booking.id,
          tripId: booking.tripId,
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify passenger about pickup: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyDriverAboutPickupConfirmation(booking: Booking): Promise<void> {
    try {
      const driver = await this.repository.findRecipient(booking.trip.driverId);

      if (!driver?.fcmToken) {
        this.logger.debug(
          `Driver ${booking.trip.driverId} has no FCM token, skipping notification`,
        );
        return;
      }

      const passenger = await this.repository.findPassengerName(
        booking.passengerId,
      );
      const passengerName = passenger
        ? `${passenger.firstName} ${passenger.lastName}`
        : 'Le passager';

      await this.notificationService.sendNotification(
        driver.fcmToken,
        '✅ Récupération confirmée',
        `${passengerName} a confirmé la récupération pour le trajet ${booking.trip.departureLocation} → ${booking.passengerDestination || booking.trip.arrivalLocation}.`,
        {
          type: 'pickup_confirmed_by_passenger',
          bookingId: booking.id,
          tripId: booking.tripId,
          role: 'driver',
        },
        booking.trip.driverId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify driver about pickup confirmation: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyPassengerAboutDropoffConfirmation(
    booking: Booking,
  ): Promise<void> {
    try {
      const passenger = await this.repository.findRecipient(
        booking.passengerId,
      );

      if (!passenger?.fcmToken) {
        this.logger.debug(
          `Passenger ${booking.passengerId} has no FCM token, skipping notification`,
        );
        return;
      }

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        'Arrivée confirmée',
        `Le conducteur a confirmé votre arrivée pour le trajet ${booking.trip.departureLocation} → ${booking.passengerDestination || booking.trip.arrivalLocation}. La réservation est maintenant complétée.`,
        {
          type: 'dropoff_confirmed_by_driver',
          bookingId: booking.id,
          tripId: booking.tripId,
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify passenger about dropoff: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyDriverAboutDropoffConfirmation(booking: Booking): Promise<void> {
    try {
      const driver = await this.repository.findRecipient(booking.trip.driverId);

      if (!driver?.fcmToken) {
        this.logger.debug(
          `Driver ${booking.trip.driverId} has no FCM token, skipping notification`,
        );
        return;
      }

      const passenger = await this.repository.findPassengerName(
        booking.passengerId,
      );
      const passengerName = passenger
        ? `${passenger.firstName} ${passenger.lastName}`
        : 'Le passager';

      await this.notificationService.sendNotification(
        driver.fcmToken,
        'Arrivée signalée',
        `${passengerName} a signalé son arrivée pour le trajet ${booking.trip.departureLocation} → ${booking.passengerDestination || booking.trip.arrivalLocation}. Confirmez son arrivée côté conducteur.`,
        {
          type: 'dropoff_requested_by_passenger',
          bookingId: booking.id,
          tripId: booking.tripId,
          role: 'driver',
        },
        booking.trip.driverId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify driver about dropoff confirmation: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyPassengerAboutAutomaticNoShow(booking: Booking): Promise<void> {
    try {
      const passenger =
        booking.passenger ??
        (await this.repository.findRecipient(booking.passengerId));
      if (!passenger?.fcmToken) {
        return;
      }

      const driverDistanceMeters =
        booking.noShowDriverDistanceMeters ??
        this.AUTO_NO_SHOW_DRIVER_DEPARTURE_THRESHOLD_METERS;
      const detectedAt =
        booking.noShowDetectedAt?.toISOString() ?? new Date().toISOString();

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        'Le conducteur est déjà parti',
        `Le conducteur est maintenant à environ ${driverDistanceMeters} m du point de rendez-vous et votre prise en charge n'a pas été détectée. Aucun paiement n'a été effectué. Gardez votre localisation active si vous rejoignez le véhicule pendant le trajet.`,
        {
          type: 'passenger_no_show',
          bookingId: booking.id,
          tripId: booking.tripId,
          role: 'passenger',
          distanceMeters: driverDistanceMeters,
          detectedAt,
          keepLocationActive: true,
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify passenger about automatic no-show: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async notifyPassengerAboutAutomaticBoardingUncertain(
    booking: Booking,
  ): Promise<void> {
    try {
      const passenger =
        booking.passenger ??
        (await this.repository.findRecipient(booking.passengerId));
      if (!passenger?.fcmToken) {
        return;
      }

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        'Embarquement non confirmé',
        "Le trajet est terminé, mais les données GPS n'ont pas permis de confirmer votre embarquement. Aucun paiement n'a été effectué.",
        {
          type: 'passenger_boarding_uncertain',
          bookingId: booking.id,
          tripId: booking.tripId,
          role: 'passenger',
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify passenger about uncertain boarding: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async notifyPassengerAboutAutomaticPickupConfirmation(
    booking: Booking,
  ): Promise<void> {
    try {
      const passenger = await this.repository.findRecipient(
        booking.passengerId,
      );

      if (!passenger?.fcmToken) {
        return;
      }

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        'Récupération confirmée',
        `Votre récupération a été confirmée ${booking.pickupDetectionMethod === 'manual_driver_confirmation' ? 'par le conducteur' : 'automatiquement par GPS'} pour le trajet ${booking.trip.departureLocation} -> ${booking.passengerDestination || booking.trip.arrivalLocation}.`,
        {
          type: 'pickup_confirmed_automatically',
          bookingId: booking.id,
          tripId: booking.tripId,
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify passenger about automatic pickup: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyDriverAboutAutomaticPickupConfirmation(
    booking: Booking,
  ): Promise<void> {
    try {
      const driver = await this.repository.findRecipient(booking.trip.driverId);

      if (!driver?.fcmToken) {
        return;
      }

      const passengerName = booking.passenger
        ? `${booking.passenger.firstName} ${booking.passenger.lastName}`.trim()
        : 'Le passager';

      await this.notificationService.sendNotification(
        driver.fcmToken,
        'Passager recupere',
        booking.pickupDetectionMethod === 'manual_driver_confirmation'
          ? `Vous avez confirmé l’embarquement de ${passengerName}.`
          : `${passengerName} est marque comme recupere automatiquement par GPS.`,
        {
          type: 'pickup_confirmed_automatically',
          bookingId: booking.id,
          tripId: booking.tripId,
          passengerId: booking.passengerId,
          role: 'driver',
        },
        booking.trip.driverId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify driver about automatic pickup: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyPassengerAboutAutomaticDropoffConfirmation(
    booking: Booking,
  ): Promise<void> {
    try {
      const passenger = await this.repository.findRecipient(
        booking.passengerId,
      );

      if (!passenger?.fcmToken) {
        return;
      }

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        'Arrivee confirmee',
        `Votre arrivée a été confirmée ${booking.dropoffDetectionMethod === 'manual_driver_confirmation' ? 'par le conducteur' : booking.dropoffDetectionMethod === 'manual_passenger_near_destination' ? 'avec votre accord près de la destination' : 'automatiquement par GPS'} pour le trajet ${booking.trip.departureLocation} -> ${booking.passengerDestination || booking.trip.arrivalLocation}.`,
        {
          type: 'dropoff_confirmed_automatically',
          bookingId: booking.id,
          tripId: booking.tripId,
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify passenger about automatic dropoff: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyDriverAboutAutomaticDropoffConfirmation(
    booking: Booking,
  ): Promise<void> {
    try {
      const driver = await this.repository.findRecipient(booking.trip.driverId);

      if (!driver?.fcmToken) {
        return;
      }

      const passengerName = booking.passenger
        ? `${booking.passenger.firstName} ${booking.passenger.lastName}`.trim()
        : 'Le passager';

      await this.notificationService.sendNotification(
        driver.fcmToken,
        'Arrivée à destination confirmée',
        booking.dropoffDetectionMethod === 'manual_driver_confirmation'
          ? `Vous avez confirmé la dépose de ${passengerName}.`
          : `L’arrivée à destination de ${passengerName} a été confirmée ${booking.dropoffDetectionMethod === 'manual_passenger_near_destination' ? 'avec son accord près de la destination' : 'automatiquement par GPS'}.`,
        {
          type: 'dropoff_confirmed_automatically',
          bookingId: booking.id,
          tripId: booking.tripId,
          passengerId: booking.passengerId,
          role: 'driver',
        },
        booking.trip.driverId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify driver about automatic dropoff: ${error.message}`,
        error.stack,
      );
    }
  }

  async notifyDestinationProximity(
    booking: Booking,
    distanceMeters: number,
  ): Promise<void> {
    try {
      // Charger les relations nécessaires
      const bookingWithRelations = await this.repository.findProximityBooking(
        booking.id,
      );

      if (
        !bookingWithRelations ||
        !bookingWithRelations.trip ||
        !bookingWithRelations.passenger
      ) {
        this.logger.warn(
          `Cannot notify destination proximity: missing relations for booking ${booking.id}`,
        );
        return;
      }

      const trip = bookingWithRelations.trip;
      const passenger = bookingWithRelations.passenger;
      const driver = trip.driver;

      const distanceKm = (distanceMeters / 1000).toFixed(1);
      const destinationName =
        bookingWithRelations.passengerDestination || 'votre destination';

      // Notification au passager
      if (passenger.fcmToken) {
        const passengerTitle = '📍 Proche de votre destination';
        const passengerBody = `Vous êtes à environ ${distanceKm} km de ${destinationName}. Préparez-vous à descendre.`;

        const passengerData = {
          type: 'destination_proximity',
          bookingId: booking.id,
          tripId: trip.id,
          distanceMeters,
          distanceKm: parseFloat(distanceKm),
          destination: destinationName,
        };

        await this.notificationService.sendNotification(
          passenger.fcmToken,
          passengerTitle,
          passengerBody,
          passengerData,
          passenger.id,
        );
        this.logger.log(
          `Notified passenger ${passenger.id} about destination proximity`,
        );
      }

      // Notification au conducteur
      if (driver && driver.fcmToken) {
        const driverTitle = '📍 Passager proche de sa destination';
        const driverBody = `${passenger.firstName} ${passenger.lastName} est à environ ${distanceKm} km de ${destinationName}. Préparez-vous à l'arrêt.`;

        const driverData = {
          type: 'passenger_destination_proximity',
          bookingId: booking.id,
          tripId: trip.id,
          passengerId: passenger.id,
          passengerName: `${passenger.firstName} ${passenger.lastName}`,
          distanceMeters,
          distanceKm: parseFloat(distanceKm),
          destination: destinationName,
        };

        await this.notificationService.sendNotification(
          driver.fcmToken,
          driverTitle,
          driverBody,
          driverData,
          driver.id,
        );
        this.logger.log(
          `Notified driver ${driver.id} about passenger destination proximity`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Error notifying destination proximity for booking ${booking.id}: ${error.message}`,
        error.stack,
      );
    }
  }
}
