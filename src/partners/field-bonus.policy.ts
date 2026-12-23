import { BadRequestException } from '@nestjs/common';
import { TOKEN_VALUE_CDF } from '../wallet/token-value.policy';
import { fieldPeriod, shiftFieldMonth } from './field-performance-period';

export function fieldBonusPeriod(period: string, now = new Date()) {
  const window = fieldPeriod(period, now);
  if (window.period !== shiftFieldMonth(window.currentPeriod, -1)) {
    throw new BadRequestException(
      'Seul le dernier mois civil clôturé à Kinshasa peut être récompensé.',
    );
  }
  return window;
}

export const FIELD_BONUS_MAX_CDF = 50_000;
export const FIELD_BONUS_MAX_TOKENS = FIELD_BONUS_MAX_CDF / TOKEN_VALUE_CDF;

export function assertFieldBonusAmount(tokens: number): void {
  if (
    !Number.isFinite(tokens) ||
    tokens <= 0 ||
    Math.round(tokens * 100) / 100 !== tokens ||
    tokens > FIELD_BONUS_MAX_TOKENS
  ) {
    throw new BadRequestException(
      'Le bonus mensuel ne peut pas dépasser 50 000 FC en jetons.',
    );
  }
}
