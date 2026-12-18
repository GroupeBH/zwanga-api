import { User } from '../users/entities/user.entity';
import { STORE_ENTITIES } from '../store-management/store.entities';
import { AwsKycSession } from '../users/aws-kyc/aws-kyc-session.entity';
import { PRO_SERVICE_ENTITIES } from '../pro-services/pro-service.entities';
import { KycDocument } from '../users/entities/kyc-document.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { Trip } from '../trips/entities/trip.entity';
import { RecurringTripTemplate } from '../trips/entities/recurring-trip-template.entity';
import {
  DriverTripInterruptionConfirmation,
  DriverTripInterruptionRequest,
  PassengerTripInterruptionRequest,
} from '../trips/entities/trip-interruption.entity';
import { Booking } from '../bookings/entities/booking.entity';
import { BookingDestinationChange } from '../bookings/destination-changes/booking-destination-change.entity';
import { DestinationRecovery } from '../bookings/destination-changes/destination-recovery.entity';
import { DestinationExitQuote } from '../bookings/destination-changes/destination-exit-quote.entity';
import { BookingPassengerSeparation, BookingWait } from '../bookings/waiting/booking-wait.entity';
import { Message } from '../chat/entities/message.entity';
import { Rating } from '../ratings/entities/rating.entity';
import { PaymentTransaction } from '../payments/entities/payment-transaction.entity';
import { PayoutRetry } from '../payments/entities/payout-retry.entity';
import { PawaPayRefund } from '../payments/entities/pawapay-refund.entity';
import { Subscription } from '../subscriptions/entities/subscription.entity';
import { DocumentFundingRequest } from '../subscriptions/entities/document-funding-request.entity';
import { Conversation } from '../chat/entities/conversation.entity';
import { ConversationParticipant } from '../chat/entities/conversation-participant.entity';
import { FaqEntry } from '../faq/entities/faq-entry.entity';
import { TripRequest } from '../trip-requests/entities/trip-request.entity';
import { DriverOffer } from '../trip-requests/entities/driver-offer.entity';
import { EmergencyContact } from '../safety/entities/emergency-contact.entity';
import { SafetyAlert } from '../safety/entities/safety-alert.entity';
import { UserReport } from '../safety/entities/user-report.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { FavoriteLocation } from '../users/entities/favorite-location.entity';
import { FavoritePlace } from '../favorite-places/entities/favorite-place.entity';
import { SupportTicket } from '../support/entities/support-ticket.entity';
import { SupportTicketMessage } from '../support/entities/support-ticket-message.entity';
import { WalletAccount } from '../wallet/entities/wallet-account.entity';
import { WalletWithdrawal } from '../wallet/entities/wallet-withdrawal.entity';
import { WalletLedgerEntry } from '../wallet/entities/wallet-ledger-entry.entity';
import { DriverEarning } from '../driver-settlements/entities/driver-earning.entity';
import { DriverPayout } from '../driver-settlements/entities/driver-payout.entity';
import { DriverPayoutEvent } from '../driver-settlements/entities/driver-payout-event.entity';
import { TripShareLink } from '../tracking/entities/trip-share-link.entity';
import { ReferralProfile } from '../referrals/entities/referral-profile.entity';
import { ReferralAccount } from '../referrals/entities/referral-account.entity';
import { ReferralReward } from '../referrals/entities/referral-reward.entity';
import { ReferralLedgerEntry } from '../referrals/entities/referral-ledger-entry.entity';
import { ReferralWithdrawal } from '../referrals/entities/referral-withdrawal.entity';
import { ReferralWithdrawalResolution } from '../referrals/entities/referral-withdrawal-resolution.entity';
import { PartnerFieldDailyReport, PartnerFieldLead, PartnerFieldTarget, PartnerFieldTicket, PartnerMember, PartnerOrganization } from '../partners/partner.entities';

export const typeOrmEntities = [
  ...STORE_ENTITIES,
  ...PRO_SERVICE_ENTITIES,
  User,
  KycDocument,
  AwsKycSession,
  Vehicle,
  Trip,
  RecurringTripTemplate,
  PassengerTripInterruptionRequest,
  DriverTripInterruptionRequest,
  DriverTripInterruptionConfirmation,
  Booking,
  BookingDestinationChange,
  DestinationRecovery,
  DestinationExitQuote,
  BookingWait,
  BookingPassengerSeparation,
  Message,
  Rating,
  PaymentTransaction,
  PayoutRetry,
  PawaPayRefund,
  Subscription,
  DocumentFundingRequest,
  Conversation,
  ConversationParticipant,
  FaqEntry,
  TripRequest,
  DriverOffer,
  EmergencyContact,
  SafetyAlert,
  UserReport,
  Notification,
  FavoritePlace,
  FavoriteLocation,
  SupportTicket,
  SupportTicketMessage,
  WalletAccount,
  WalletWithdrawal,
  WalletLedgerEntry,
  DriverEarning,
  DriverPayout,
  DriverPayoutEvent,
  TripShareLink,
  ReferralProfile,
  ReferralAccount,
  ReferralReward,
  ReferralLedgerEntry,
  ReferralWithdrawal,
  ReferralWithdrawalResolution,
  PartnerOrganization,
  PartnerMember,
  PartnerFieldLead,
  PartnerFieldTarget,
  PartnerFieldDailyReport,
  PartnerFieldTicket,
];
