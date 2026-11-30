import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import type { Period } from './statement.types';

export class StatementQuery {
  @ApiProperty({ example: '2026-11-01' }) @IsString() from: string;
  @ApiProperty({ example: '2026-11-30' }) @IsString() to: string;
  @ApiPropertyOptional() @IsOptional() @IsString() compareFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() compareTo?: string;
}
export class StatementExportQuery extends StatementQuery {
  @ApiProperty({ enum: ['xls', 'pdf'] }) @IsIn(['xls', 'pdf']) format:
    'xls' | 'pdf';
}
const DAY = 86_400_000;
export function kinshasaDay(now: Date): string {
  return new Date(now.getTime() + 3_600_000).toISOString().slice(0, 10);
}
function date(value: unknown): number {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value < '1900-01-01'
  )
    throw new BadRequestException('Dates attendues au format AAAA-MM-JJ.');
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw new BadRequestException('Date civile invalide.');
  return ms;
}
export function statementPeriods(
  query: StatementQuery,
  now: Date,
): [Period, Period | null] {
  const today = kinshasaDay(now);
  const period = (from: string, to: string): Period => {
    const a = date(from),
      b = date(to);
    if (a > b || (b - a) / DAY + 1 > 366 || to > today)
      throw new BadRequestException(
        'La période doit être ordonnée, sans date future et limitée à 366 jours inclus.',
      );
    return {
      from,
      to,
      start: new Date(a - 3_600_000),
      end: new Date(b + DAY - 3_600_000),
      today: to === today,
    };
  };
  const current = period(query.from, query.to);
  if ((query.compareFrom != null) !== (query.compareTo != null))
    throw new BadRequestException(
      'Les deux dates de comparaison sont obligatoires ensemble.',
    );
  return [
    current,
    query.compareFrom != null
      ? period(query.compareFrom, query.compareTo!)
      : null,
  ];
}
/** Aggregate only rounded cents; fail closed outside the exact JS integer range. */
export function money(value: string | number): number {
  const n = Number(value),
    cents = Math.round(n * 100);
  if (!Number.isFinite(n) || !Number.isSafeInteger(cents))
    throw new Error('Financial amount outside safe precision');
  return cents / 100;
}
export function sum(values: Array<number | null>): number | null {
  if (values.some((v) => v === null)) return null;
  return money(
    values.reduce<number>((n, v) => n + Math.round(v! * 100), 0) / 100,
  );
}
