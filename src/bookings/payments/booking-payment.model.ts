import type { Booking, BookingPaymentStatus } from '../entities/booking.entity';
import type {
  PaymentTransaction,
  PaymentStatus,
} from '../../payments/entities/payment-transaction.entity';

export interface BookingPaymentResponse {
  booking: Booking;
  payment: {
    transactionId: string | null;
    method: PaymentTransaction['method'] | null;
    reference: string | null;
    orderNumber: string | null;
    status: PaymentStatus | null;
    statusCode: string | null;
    message: string | null;
    paymentUrl: string | null;
    amount: number;
    grossAmount: number;
    passengerAmount: number;
    firstTripSubsidyApplied: boolean;
    passengerPaymentRate: number | null;
    zwangaSubsidyAmount: number;
    currency: string;
  };
}

export interface BookingFlexPayCallbackResponse {
  received: boolean;
  verified: boolean;
  bookingId: string;
  bookingPaymentStatus: BookingPaymentStatus;
  paymentTransactionId: string | null;
  paymentStatus: PaymentStatus | null;
  paymentStatusCode: string | null;
  message: string | null;
}
