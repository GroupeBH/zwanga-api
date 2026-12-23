import { BadRequestException } from '@nestjs/common';
import type { QuoteServiceDto } from './pro-service.dto';
import { DOCUMENT_OPTIONS } from './pro-service.types';

// Optional for older clients/contracts. Never infer a contractual price from today's catalogue.
export function validateDocumentQuoteDetails(dto: QuoteServiceDto, requested?: string[]) {
  const breakdown = dto.costBreakdown;
  if (breakdown === undefined && dto.repaymentInstructions === undefined) return;
  const money = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000_000;
  if (!breakdown || typeof dto.repaymentInstructions !== 'string' ||
    dto.repaymentInstructions.trim().length < 10 || dto.repaymentInstructions.length > 2000 ||
    !money(breakdown.feesMinor) || !Array.isArray(breakdown.documents) ||
    !breakdown.documents.length || breakdown.documents.length > DOCUMENT_OPTIONS.length ||
    new Set(breakdown.documents.map(line => line.code)).size !== breakdown.documents.length ||
    breakdown.documents.some(line => !money(line.amountMinor) || !DOCUMENT_OPTIONS.some(([code]) => code === line.code)) ||
    breakdown.documents.reduce((sum, line) => sum + line.amountMinor, breakdown.feesMinor) !== dto.totalMinor ||
    (requested && (requested.length !== breakdown.documents.length || requested.some(code => !breakdown.documents.some(line => line.code === code))))) {
    throw new BadRequestException('Détail du devis incohérent : chiffrez chaque document demandé, les frais et les modalités de remboursement. Leur somme doit correspondre au total.');
  }
}
