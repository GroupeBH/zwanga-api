import { BadRequestException } from '@nestjs/common';

export const FIELD_TIMEZONE = 'Africa/Kinshasa';
export function fieldMonth(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: FIELD_TIMEZONE, year: 'numeric', month: '2-digit' }).formatToParts(date);
  return `${parts.find(p => p.type === 'year')!.value}-${parts.find(p => p.type === 'month')!.value}`;
}
export function shiftFieldMonth(period: string, offset: number): string {
  const [year, month] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7);
}
export function fieldPeriod(period = fieldMonth(), now = new Date()) {
  const currentPeriod = fieldMonth(now);
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(period) || period > currentPeriod) throw new BadRequestException('Choisissez un mois passé ou le mois en cours.');
  const [year, month] = period.split('-').map(Number);
  // Kinshasa is UTC+1 throughout the supported period (2000 onwards).
  const start = new Date(Date.UTC(year, month - 1, 1, -1));
  const end = new Date(Date.UTC(year, month, 1, -1));
  return { period, currentPeriod, start: start.toISOString(), end: end.toISOString(), cutoff: new Date(Math.min(end.getTime(), now.getTime())).toISOString() };
}
