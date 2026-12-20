import { PaymentsController } from './payments.controller';
import { BookingPaymentWebhookController } from '../bookings/webhooks/booking-payment-webhook.controller';
import { WalletController } from '../wallet/wallet.controller';
import { DriverSettlementsController } from '../driver-settlements/driver-settlements.controller';
import { ReferralsController } from '../referrals/referrals.controller';
import { SubscriptionsController } from '../subscriptions/subscriptions.controller';

describe('FlexPay public acknowledgements', () => {
  it.each([
    [PaymentsController, 'handleFlexPayCallback', 'paymentsService', 'handleFlexPayCallback'],
    [BookingPaymentWebhookController, 'handleFlexPayCallback', 'bookingsService', 'handleFlexPayCallback'],
    [WalletController, 'handleTopUpCallback', 'walletService', 'handleTopUpCallback'],
    [WalletController, 'withdrawalCallback', 'withdrawals', 'callback'],
    [DriverSettlementsController, 'handlePayoutCallback', 'driverSettlementsService', 'handlePayoutCallback'],
    [ReferralsController, 'handleWithdrawalCallback', 'referralsService', 'handleWithdrawalCallback'],
    [SubscriptionsController, 'handleFlexPayCallback', 'subscriptionsService', 'handleFlexPayCallback'],
  ] as const)('returns only an acknowledgement for %p.%s', async (controller, method, field, operation) => {
    const handler = jest.fn().mockResolvedValue({ id: 'private', balance: 12, phone: 'private', status: 'private' });
    const invoke = () => Reflect.get(controller.prototype, method).call({ [field]: { [operation]: handler } }, {});
    await expect(invoke()).resolves.toEqual({ received: true });
    expect(handler).toHaveBeenCalledTimes(1);
    handler.mockRejectedValueOnce(new Error('unverified'));
    await expect(invoke()).rejects.toThrow('unverified');
  });
});
