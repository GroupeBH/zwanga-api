import { Module } from '@nestjs/common';
import { BookingPaymentsService } from './payments/booking-payments.service';
import { BookingPaymentRepository } from './repositories/booking-payment.repository';
import { TypeOrmBookingPaymentRepository } from './repositories/typeorm-booking-payment.repository';
import { BookingResponseInterceptor } from './booking-response.interceptor';
import { PaymentRequestController } from './payment-request.controller';
import { PaymentRequestService } from './payment-request.service';
import { ArrivalAssistanceService } from './arrival-assistance.service';
import { RideDeclarationsController } from '../ride-declarations/ride-declarations.controller';
import { GuestRideEventsModule } from '../ride-declarations/guest-ride-events.module';
import { RideDeclarationsService } from '../ride-declarations/ride-declarations.service';
import { DeclareRideStageService } from '../ride-declarations/commands/declare-ride-stage.service';
import { RideDeclarationReadsService } from '../ride-declarations/queries/ride-declaration-reads.service';
import { RideEffectsService } from '../ride-declarations/ride-effects.service';
import { RideDeclarationRepository } from '../ride-declarations/repositories/ride-declaration.repository';
import { TypeOrmRideDeclarationRepository } from '../ride-declarations/repositories/typeorm-ride-declaration.repository';
import { RideEffectsRepository } from '../ride-declarations/repositories/ride-effects.repository';
import { TypeOrmRideEffectsRepository } from '../ride-declarations/repositories/typeorm-ride-effects.repository';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BookingsService } from './bookings.service';
import { BookingSettlementScheduler } from './jobs/booking-settlement.scheduler';
import { BookingPaymentWebhookController } from './webhooks/booking-payment-webhook.controller';
import { RideAwarenessService } from './progression/ride-awareness.service';
import { AutomaticRideEffectsService } from './progression/automatic-ride-effects.service';
import { RideProgressNotificationsService } from './notifications/ride-progress-notifications.service';
import { RideAwarenessRepository } from './repositories/ride-awareness.repository';
import { TypeOrmRideAwarenessRepository } from './repositories/typeorm-ride-awareness.repository';
import { RideNotificationRepository } from './repositories/ride-notification.repository';
import { TypeOrmRideNotificationRepository } from './repositories/typeorm-ride-notification.repository';
import { AutomaticRideProgressService } from './progression/automatic-ride-progress.service';
import { AutomaticBoardingService } from './progression/automatic-boarding.service';
import { AutomaticBoardingAbsenceService } from './progression/automatic-boarding-absence.service';
import { AutomaticTripCompletionService } from './progression/automatic-trip-completion.service';
import { AutomaticBoardingRepository } from './repositories/automatic-boarding.repository';
import { TypeOrmAutomaticBoardingRepository } from './repositories/typeorm-automatic-boarding.repository';
import { AutomaticTripCompletionRepository } from './repositories/automatic-trip-completion.repository';
import { TypeOrmAutomaticTripCompletionRepository } from './repositories/typeorm-automatic-trip-completion.repository';
import { AutomaticDropoffService } from './progression/automatic-dropoff.service';
import { AutomaticRideProgressRepository } from './repositories/automatic-ride-progress.repository';
import { TypeOrmAutomaticRideProgressRepository } from './repositories/typeorm-automatic-ride-progress.repository';
import { BookingReadsService } from './queries/booking-reads.service';
import { BookingReadRepository } from './repositories/booking-read.repository';
import { TypeOrmBookingReadRepository } from './repositories/typeorm-booking-read.repository';
import { CancelBookingService } from './commands/cancel-booking.service';
import { CreateBookingService } from './commands/create-booking.service';
import { BookingCreationLocationService } from './booking-creation-location.service';
import { BookingCreationRepository } from './repositories/booking-creation.repository';
import { TypeOrmBookingCreationRepository } from './repositories/typeorm-booking-creation.repository';
import { ChangeBookingStatusService } from './commands/change-booking-status.service';
import { BookingDecisionRepository } from './repositories/booking-decision.repository';
import { TypeOrmBookingDecisionRepository } from './repositories/typeorm-booking-decision.repository';
import { BookingCancellationRepository } from './repositories/booking-cancellation.repository';
import { TypeOrmBookingCancellationRepository } from './repositories/typeorm-booking-cancellation.repository';
import { BookingsController } from './bookings.controller';
import { CashReceiptsController } from './cash-receipts.controller';
import { CashReceiptsService } from './cash-receipts.service';
import { MixedCashPaymentService } from './mixed-cash-payment.service';
import { MixedCashPaymentController } from './mixed-cash-payment.controller';
import { TokenCashFallbackController } from './token-cash-fallback.controller';
import { TokenCashFallbackService } from './token-cash-fallback.service';
import { Booking } from './entities/booking.entity';
import { BookingDestinationChange } from './destination-changes/booking-destination-change.entity';
import { BookingDestinationChangesController } from './destination-changes/booking-destination-changes.controller';
import { BookingDestinationChangesService } from './destination-changes/booking-destination-changes.service';
import { DestinationRecoveryService } from './destination-changes/destination-recovery.service';
import { DestinationExitQuotesService } from './destination-changes/destination-exit-quotes.service';
import { DestinationExitQuoteRepository } from './destination-changes/typeorm-destination-exit-quote.repository';
import { BookingPassengerSeparation, BookingWait } from './waiting/booking-wait.entity';
import { BookingWaitingController, DriverRideActionsController } from './waiting/booking-waiting.controller';
import { BookingWaitingService } from './waiting/booking-waiting.service';
import { BookingWaitingProgressService } from './waiting/booking-waiting-progress.service';
import { Trip } from '../trips/entities/trip.entity';
import { User } from '../users/entities/user.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { MessagingModule } from '../messaging/messaging.module';
import { SafetyModule } from '../safety/safety.module';
import { GoogleMapsModule } from '../google-maps/google-maps.module';
import { PaymentsModule } from '../payments/payments.module';
import { WalletModule } from '../wallet/wallet.module';
import { DriverSettlementsModule } from '../driver-settlements/driver-settlements.module';
import { ReferralsModule } from '../referrals/referrals.module';
import {
  DriverTripInterruptionConfirmation,
  DriverTripInterruptionRequest,
  PassengerTripInterruptionRequest,
} from '../trips/entities/trip-interruption.entity';

@Module({
  imports: [
    GuestRideEventsModule,
    TypeOrmModule.forFeature([
      Booking,
      BookingDestinationChange,
      BookingWait,
      BookingPassengerSeparation,
      Trip,
      User,
      PassengerTripInterruptionRequest,
      DriverTripInterruptionRequest,
      DriverTripInterruptionConfirmation,
    ]),
    NotificationsModule,
    MessagingModule,
    SafetyModule,
    GoogleMapsModule,
    PaymentsModule,
    WalletModule,
    DriverSettlementsModule,
    ReferralsModule,
  ],
  controllers: [BookingPaymentWebhookController, BookingsController, BookingDestinationChangesController, BookingWaitingController, DriverRideActionsController, RideDeclarationsController, CashReceiptsController, MixedCashPaymentController, TokenCashFallbackController, PaymentRequestController],
  providers: [
    BookingPaymentsService,
    { provide: BookingPaymentRepository, useClass: TypeOrmBookingPaymentRepository },
    BookingSettlementScheduler,
    RideAwarenessService,
    AutomaticRideEffectsService,
    RideProgressNotificationsService,
    { provide: RideAwarenessRepository, useClass: TypeOrmRideAwarenessRepository },
    { provide: RideNotificationRepository, useClass: TypeOrmRideNotificationRepository },
    AutomaticRideProgressService,
    AutomaticBoardingService,
    AutomaticBoardingAbsenceService,
    AutomaticTripCompletionService,
    { provide: AutomaticBoardingRepository, useClass: TypeOrmAutomaticBoardingRepository },
    { provide: AutomaticTripCompletionRepository, useClass: TypeOrmAutomaticTripCompletionRepository },
    AutomaticDropoffService,
    {
      provide: AutomaticRideProgressRepository,
      useClass: TypeOrmAutomaticRideProgressRepository,
    },
    DeclareRideStageService,
    RideDeclarationReadsService,
    RideEffectsService,
    { provide: RideDeclarationRepository, useClass: TypeOrmRideDeclarationRepository },
    { provide: RideEffectsRepository, useClass: TypeOrmRideEffectsRepository },
    BookingReadsService,
    { provide: BookingReadRepository, useClass: TypeOrmBookingReadRepository },
    CancelBookingService,
    CreateBookingService,
    BookingCreationLocationService,
    TypeOrmBookingCreationRepository,
    {
      provide: BookingCreationRepository,
      useExisting: TypeOrmBookingCreationRepository,
    },
    ChangeBookingStatusService,
    {
      provide: BookingDecisionRepository,
      useClass: TypeOrmBookingDecisionRepository,
    },
    {
      provide: BookingCancellationRepository,
      useClass: TypeOrmBookingCancellationRepository,
    },
    BookingResponseInterceptor, BookingsService, RideDeclarationsService, ArrivalAssistanceService,
    CashReceiptsService, MixedCashPaymentService, TokenCashFallbackService, PaymentRequestService,
    BookingDestinationChangesService,
    DestinationRecoveryService,
    DestinationExitQuotesService,
    DestinationExitQuoteRepository,
    BookingWaitingService, BookingWaitingProgressService,
  ],
  exports: [BookingsService],
})
export class BookingsModule {}
