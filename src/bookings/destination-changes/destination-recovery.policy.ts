import { BadRequestException, ConflictException } from '@nestjs/common';

export type RecoveryMode = 'driver_stop' | 'passenger_exit';

export function assertFreshRecoveryPosition(position: { latitude: number; longitude: number }, observedAt: string, now = Date.now()) {
  const age = now - Date.parse(observedAt);
  if (!Number.isFinite(position?.latitude) || Math.abs(position.latitude) > 90 ||
      !Number.isFinite(position?.longitude) || Math.abs(position.longitude) > 180 ||
      !Number.isFinite(age) || age < -10_000 || age > 60_000) {
    throw new BadRequestException('Actualisez votre position avant de continuer.');
  }
}

export function recoveryCanSearch(booking: {
  status: string; droppedOff?: boolean; droppedOffConfirmedByPassenger?: boolean;
  paymentAmount?: number | string | null; paymentStatus?: string;
  paymentMode?: string | null; cashReceivedAt?: Date | string | null;
}, mode: RecoveryMode) {
  const exited = booking.status === 'completed' && Boolean(booking.droppedOff || booking.droppedOffConfirmedByPassenger);
  const paid = recoveryPaymentSettled(booking);
  return exited && (mode === 'passenger_exit' || paid);
}

/** Cash collection is confirmed by the driver, not by the provider payment status. */
export function recoveryPaymentSettled(booking: {
  paymentAmount?: number | string | null; paymentStatus?: string;
  paymentMode?: string | null; cashReceivedAt?: Date | string | null;
}) {
  return (booking.paymentAmount != null && Number(booking.paymentAmount) === 0) || booking.paymentStatus === 'succeeded' ||
    (booking.paymentMode === 'cash' && Boolean(booking.cashReceivedAt));
}

export function assertRecoverySearchReady(booking: Parameters<typeof recoveryCanSearch>[0], mode: RecoveryMode) {
  if (!recoveryCanSearch(booking, mode)) throw new ConflictException(
    mode === 'driver_stop' ? 'La dépose et le règlement doivent être confirmés avant la nouvelle recherche.'
      : 'Votre sortie du véhicule doit être enregistrée avant la nouvelle recherche.',
  );
}
