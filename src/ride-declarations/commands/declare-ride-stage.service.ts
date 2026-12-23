import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ArrivalAssistanceService } from '../../bookings/arrival-assistance.service';
import {
  arrivalObservationMatchesTrip,
  canAcceptArrivalPrompt,
} from '../../bookings/arrival-assistance.policy';
import { BookingStatus } from '../../bookings/entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { RideDeclarationDto } from '../ride-declaration.dto';
import { hasRideDispute } from '../ride-declaration.model';
import { recordDeclaration } from '../ride-declaration.policy';
import {
  assertPassengerCanConfirmRide,
  rideConfirmationMode,
} from '../ride-confirmation-mode';
import { rideDeclarationView } from '../ride-declaration.view';
import {
  RideDeclarationRepository,
  RideDeclarationPatch,
} from '../repositories/ride-declaration.repository';

@Injectable()
export class DeclareRideStageService {
  constructor(
    private readonly repository: RideDeclarationRepository,
    @Optional() private readonly arrivalAssistance?: ArrivalAssistanceService,
  ) {}
  async execute(
    bookingId: string,
    userId: string,
    dto: RideDeclarationDto,
    expectedActor?: 'driver' | 'passenger',
  ) {
    if (dto.actorUserId !== userId)
      throw new ForbiddenException({
        code: 'RIDE_ACCOUNT_CHANGED',
        message:
          'Le compte a changé. Reconnectez-vous au compte utilisé pour cette confirmation.',
      });
    const reference = await this.repository.findIdentity(bookingId);
    if (!reference) throw new NotFoundException('Réservation introuvable.');
    // Redis I/O stays outside the SQL transaction. Recheck against the locked trip GPS.
    const arrivalObservation =
      dto.arrivalPromptId && reference.passengerId === userId
        ? await this.arrivalAssistance?.latestObservation(reference.tripId)
        : undefined;
    return this.repository.withLockedBooking(
      bookingId,
      reference.tripId,
      async (transaction) => {
        const { booking, trip } = transaction;
        rideDeclarationView(booking, trip, userId); // Authorization also applies to replays.
        const actor =
          trip.driverId === userId
            ? ('driver' as const)
            : ('passenger' as const);
        if (booking.isGuestRide && actor === 'passenger')
          throw new ForbiddenException('Seul le conducteur confirme le trajet de votre invité.');
        if (expectedActor && actor !== expectedActor)
          throw new ForbiddenException(
            'Vous ne pouvez pas confirmer à la place de l’autre personne.',
          );
        // Reject old-client confirmations before replay handling, without erasing disputes.
        const applied =
          dto.stage === 'pickup'
            ? Boolean(booking.pickedUp || booking.pickedUpAt)
            : Boolean(booking.droppedOff || booking.droppedOffAt);
        const now = new Date();
        if (dto.arrivalPromptId) {
          if (
            actor !== 'passenger' ||
            dto.stage !== 'dropoff' ||
            dto.decision !== 'confirm' ||
            dto.arrivalPromptId !== booking.arrivalPrompt?.id ||
            (!applied &&
              (!canAcceptArrivalPrompt(booking, trip, now.getTime()) ||
                hasRideDispute(booking.rideDeclarations) ||
                !arrivalObservationMatchesTrip(
                  arrivalObservation,
                  trip,
                  now.getTime(),
                )))
          ) {
            throw new ConflictException({
              code: 'RIDE_ARRIVAL_PROMPT_UNAVAILABLE',
              message:
                'Cette proposition de dépose n’est plus disponible. Actualisez le trajet ; le conducteur peut confirmer la dépose réelle.',
            });
          }
          if (
            !applied &&
            booking.rideDeclarations?.dropoff?.passenger &&
            booking.rideDeclarations.dropoff.passenger.arrivalPromptId !==
              dto.arrivalPromptId
          ) {
            throw new ConflictException({
              code: 'RIDE_DECISION_LOCKED',
              message:
                'Une réponse est déjà enregistrée pour cette arrivée. Le conducteur ou l’assistance doit vérifier cette étape.',
            });
          }
        } else if (actor === 'passenger' && dto.decision === 'confirm')
          assertPassengerCanConfirmRide(trip, booking);
        const mode = dto.arrivalPromptId
          ? 'shared'
          : rideConfirmationMode(trip, booking);
        const change = recordDeclaration(
          booking.rideDeclarations,
          dto.stage,
          actor,
          { ...dto, receivedAt: now.toISOString() },
          applied,
          mode,
        );
        if (!change.changed && !change.ready)
          return rideDeclarationView(booking, trip, userId);
        // Replaying ready receipts must not refresh their original evidence timestamps.
        const evidenceTimes = [
          change.declarations[dto.stage]?.[actor]?.occurredAt ?? dto.occurredAt,
        ];
        // A fresh driver tap must not promote an expired historical passenger receipt.
        if (dto.stage === 'dropoff' && change.ready && mode === 'shared')
          evidenceTimes.push(
            change.declarations.dropoff!.passenger!.occurredAt,
          );
        for (const timestamp of evidenceTimes) {
          const occurredAt = Date.parse(timestamp);
          if (
            !Number.isFinite(occurredAt) ||
            occurredAt > now.getTime() + 5 * 60_000 ||
            occurredAt < now.getTime() - 72 * 60 * 60_000
          ) {
            throw new ConflictException({
              code: 'RIDE_EVENT_TIME',
              message:
                'La date de cette confirmation ne permet pas de la valider. Vérifiez l’heure du téléphone ou contactez l’assistance.',
            });
          }
          if (
            trip.startedAt &&
            occurredAt < new Date(trip.startedAt).getTime() - 5 * 60_000
          ) {
            throw new ConflictException({
              code: 'RIDE_EVENT_TIME',
              message:
                'Cette confirmation précède le démarrage du trajet. Vérifiez l’heure de votre téléphone.',
            });
          }
        }
        if (
          trip.status !== TripStatus.ACTIVE ||
          booking.status !== BookingStatus.ACCEPTED
        ) {
          throw new ConflictException({
            code: 'RIDE_STATE_CHANGED',
            message:
              'Le trajet a changé depuis votre action. Actualisez son détail avant de continuer.',
          });
        }
        if (
          dto.stage === 'dropoff' &&
          !(booking.pickedUp || booking.pickedUpAt)
        ) {
          throw new ConflictException({
            code: 'RIDE_PICKUP_REQUIRED',
            message:
              'L’embarquement doit être validé avant de confirmer l’arrivée.',
          });
        }
        if (dto.stage === 'pickup' && dto.decision === 'confirm') {
          if (
            trip.requiresPassengerKyc &&
            !(await transaction.hasApprovedPassengerKyc())
          ) {
            throw new BadRequestException({
              error: 'Vérification d’identité du passager requise',
              code: 'PASSENGER_KYC_REQUIRED',
              message:
                'Ce trajet exige une identité vérifiée avant l’embarquement.',
              action: 'complete_kyc',
              tripId: trip.id,
              bookingId: undefined,
            });
          }
        }
        booking.rideDeclarations = change.declarations;
        const patch: RideDeclarationPatch = {
          rideDeclarations: change.declarations,
        };
        if (change.ready && !hasRideDispute(change.declarations)) {
          Object.assign(
            patch,
            dto.stage === 'pickup'
              ? {
                  status: BookingStatus.ACCEPTED,
                  pickedUp: true,
                  pickedUpAt: now,
                  ...(mode === 'shared'
                    ? {
                        pickedUpConfirmedByPassenger: true,
                        pickedUpConfirmedAt: now,
                      }
                    : {}),
                  pickupDetectionMethod:
                    mode === 'driver_only'
                      ? 'manual_driver_confirmation'
                      : 'manual_dual_confirmation',
                }
              : {
                  status: BookingStatus.COMPLETED,
                  droppedOff: true,
                  droppedOffAt: now,
                  ...(mode === 'shared'
                    ? {
                        droppedOffConfirmedByPassenger: true,
                        droppedOffConfirmedAt: now,
                      }
                    : {}),
                  dropoffDetectionMethod: dto.arrivalPromptId
                    ? 'manual_passenger_near_destination'
                    : mode === 'driver_only'
                      ? 'manual_driver_confirmation'
                      : change.declarations.dropoff?.driver?.decision ===
                          'confirm'
                        ? 'manual_dual_confirmation'
                        : 'manual_passenger_confirmation',
                },
          );
        }
        const acceptedPrompt =
          dto.arrivalPromptId && patch.droppedOff === true
            ? { ...booking.arrivalPrompt!, acceptedAt: now.toISOString() }
            : undefined;
        await transaction.persist(patch, dto.stage, acceptedPrompt);
        if (acceptedPrompt) booking.arrivalPrompt = acceptedPrompt;
        Object.assign(booking, patch);
        return rideDeclarationView(booking, trip, userId);
      },
    );
  }
}
