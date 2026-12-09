import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class AdminFieldReportQuery {
  @IsOptional() @IsString() @MaxLength(160) search?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) createdFrom?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) createdTo?: string;
  @IsOptional() @IsIn(['all', 'modified']) filter?: 'all' | 'modified';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

/** Creation dates use Kinshasa civil days, NOT the day the report describes. */
export function fieldReportWhere(organizationId: string, query: AdminFieldReportQuery) {
  for (const date of [query.createdFrom, query.createdTo]) {
    if (date === undefined) continue;
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
      throw new BadRequestException('Date de création invalide');
  }
  if (query.createdFrom && query.createdTo && query.createdFrom > query.createdTo)
    throw new BadRequestException('La date de début doit précéder la date de fin');
  const values: unknown[] = [organizationId];
  const clauses = ['r."organizationId"=$1'];
  const param = (value: unknown) => { values.push(value); return `$${values.length}`; };
  for (const word of query.search?.trim().split(/\s+/).filter(Boolean) ?? []) {
    const escaped = word.replace(/[\\%_]/g, '\\$&');
    clauses.push(`concat_ws(' ',agent."firstName",agent."lastName") ILIKE ${param(`%${escaped}%`)}`);
  }
  if (query.createdFrom)
    clauses.push(`r."createdAt">=(${param(query.createdFrom)}::date::timestamp AT TIME ZONE 'Africa/Kinshasa')`);
  if (query.createdTo)
    clauses.push(`r."createdAt"<((${param(query.createdTo)}::date+1)::timestamp AT TIME ZONE 'Africa/Kinshasa')`);
  if (query.filter === 'modified')
    clauses.push(`(r."revisionCount">1 OR r."updatedAt">r."createdAt"+interval '1 minute')`);
  return { sql: clauses.join(' AND '), values };
}
