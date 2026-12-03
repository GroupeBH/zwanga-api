import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CREDIT_COST_VERSION } from '../../asset-credit/credit-cost';
import { COLLECTION_BALANCES_CTE } from '../../financing/collections/collection-balances.sql';
import { money, sum } from './statement-query';
import type {
  Period,
  PeriodMeasures,
  Segment,
  StatementCheck,
} from './statement.types';
import {
  CURRENT_CASH_DEBT_SQL,
  OPERATIONS_SQL,
  PAYMENTS_SQL,
  POSITION_SQL,
  QUALITY_SQL,
  RATE_OBSERVATIONS_SQL,
  TOKEN_VALUE_SCHEDULE,
  WALLET_MISMATCH_SQL,
} from './statement.sql';

const CHECKS: Record<string, string> = {
  PENDING_PAYMENTS:
    'Des paiements attendent une confirmation ; ils sont exclus des flux.',
  STALE_PENDING_PAYMENTS:
    'Des paiements sont en attente depuis plus de 24 heures : rapprochement nécessaire.',
  PAYOUTS_IN_FLIGHT:
    'Des versements sont en cours ; seuls les paiements réussis réduisent les engagements.',
  TOP_UP_WITHOUT_TOKENS:
    'Des achats réussis n’ont pas de crédit de jetons associé : rapprochement nécessaire.',
  LEGACY_TOKEN_ORIGIN:
    'L’origine achetée ou offerte de certains mouvements anciens est inconnue ; ils sont classés parmi les jetons anciens.',
  DECLARED_SERVICE_ENTRIES:
    'Les flux Zwanga Services sont déclaratifs et doivent être rapprochés des preuves externes.',
  PRO_MARGINS_EXCLUDED:
    'Les marges commerciales Pro ne sont pas incluses dans ce résultat de gestion.',
  MISSING_PAYMENT_DATE:
    'Des paiements réussis sans date effective sont exclus : dates à rapprocher.',
  CANCELLED_EARNINGS:
    'Des gains annulés sont exclus ; faute de journal daté, le résultat reflète leur état connu aujourd’hui.',
  FOREIGN_EARNINGS:
    'Des gains conducteurs en devise étrangère sont exclus du compte de résultat en CDF.',
  DUPLICATE_TRIP_PAYMENTS:
    'Plusieurs paiements ont réussi pour une réservation : seul le premier est retenu. Examiner les doublons avant tout remboursement.',
  UNCLASSIFIED_PURPOSES:
    'Des finalités de paiement inconnues sont classées dans les autres encaissements : vérifier leur nature.',
};
type Query = <Row>(sql: string, parameters?: unknown[]) => Promise<Row[]>;
interface OperationRow {
  id: string;
  segment: Segment;
  amount: string;
  count: string;
  tokens?: string | null;
}
interface PaymentRow extends OperationRow {
  kind: 'line' | 'check';
  currency: string | null;
}
interface PositionRow {
  id: string;
  amount: string | null;
  tokens: string | null;
}
type RateSchedule = { at25: Date | null; at10: Date };
export function balanceRate(
  end: Date,
  today: boolean,
  schedule: RateSchedule,
): number {
  if (today || end > schedule.at10) return TOKEN_VALUE_SCHEDULE.current;
  if (schedule.at25 && end > schedule.at25)
    return TOKEN_VALUE_SCHEDULE.intermediate;
  return TOKEN_VALUE_SCHEDULE.initial;
}

@Injectable()
export class StatementRepository {
  private active = 0;
  private readonly logger = new Logger(StatementRepository.name);
  constructor(private readonly db: DataSource) {}

  async snapshot(periods: [Period, Period | null], now: Date) {
    // Bounded per-replica work in addition to the HTTP rate limit. No financial writes.
    if (this.active >= 2)
      throw new ServiceUnavailableException(
        'Calcul financier déjà en cours. Réessayez dans quelques instants.',
      );
    this.active++;
    try {
      return await this.db.transaction('REPEATABLE READ', async (manager) => {
        const deadline = Date.now() + 15_000;
        await manager.query('SET TRANSACTION READ ONLY');
        await manager.query("SET LOCAL TIME ZONE 'UTC'");
        await manager.query("SET LOCAL lock_timeout='1s'");
        await manager.query(
          "SET LOCAL idle_in_transaction_session_timeout='5s'",
        );
        const query: Query = async <Row>(
          sql: string,
          params: unknown[] = [],
        ) => {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error('Statement deadline exceeded');
          await manager.query(
            "SELECT set_config('statement_timeout',$1,true)",
            [`${remaining}ms`],
          );
          return manager.query<Row[]>(sql, params);
        };
        const [observed] = await query<{
          at25: Date | null;
          at10: Date | null;
        }>(RATE_OBSERVATIONS_SQL);
        const schedule: RateSchedule = {
          at25: observed.at25 ? new Date(observed.at25) : null,
          at10: observed.at10 ? new Date(observed.at10) : now,
        };
        const checks: StatementCheck[] = [
          {
            code: 'TOKEN_VALUE_HISTORY',
            severity: 'info',
            message:
              'Jetons valorisés à la date de l’opération, soldes au tarif de fin de période. Une variation de tarif n’est pas un produit.',
          },
          {
            code: 'TOKEN_VALUE_SCHEDULE_UNCONFIRMED',
            severity: 'warning',
            message: `Barème estimé : 100 CDF initialement ; 25 CDF dès ${schedule.at25?.toISOString() ?? 'une date non observée'} ; 10 CDF dès ${observed.at10 ? schedule.at10.toISOString() : 'aujourd’hui faute d’observation historique'}. Ces premières observations ne prouvent pas les dates de mise en production.`,
          },
          {
            code: 'NO_PROVIDER_FEES',
            severity: 'info',
            message:
              'Les frais des prestataires non enregistrés sont exclus : ce résultat n’est pas un bénéfice net certifié.',
          },
          {
            code: 'SUPPLIER_SETTLEMENT_NOT_TRACKED',
            severity: 'warning',
            message:
              'Les soldes fournisseurs proviennent uniquement du journal Pro ; rapprocher les virements externes et leurs preuves.',
          },
        ];
        const current = await this.period(query, periods[0], now, schedule);
        const previous = periods[1]
          ? await this.period(query, periods[1], now, schedule)
          : null;
        return {
          current,
          previous,
          tokenValueCdf: balanceRate(
            periods[0].end,
            periods[0].today,
            schedule,
          ),
          checks,
        };
      });
    } catch (error) {
      // No raw query, parameters, credentials or driver error details in logs/API responses.
      this.logger.warn(
        `Financial snapshot unavailable (${String((error as { code?: string }).code ?? 'calculation')})`,
      );
      throw new ServiceUnavailableException(
        'Le calcul financier est temporairement indisponible. Réduisez la période ou réessayez. Aucun état partiel n’a été publié.',
      );
    } finally {
      this.active--;
    }
  }

  private async period(
    query: Query,
    period: Period,
    now: Date,
    schedule: RateSchedule,
  ): Promise<PeriodMeasures> {
    const end = period.end > now ? now : period.end;
    const params = [period.start, end, schedule.at25, schedule.at10];
    const result: PeriodMeasures = {
      values: {},
      allocations: [],
      otherCurrencies: [],
      checks: [],
    };
    const check = (
      code: string,
      count?: number,
      amount?: number,
      currency?: string,
    ) => {
      if (count === 0) return;
      result.checks.push({
        code,
        severity: [
          'PENDING_PAYMENTS',
          'DECLARED_SERVICE_ENTRIES',
          'PRO_MARGINS_EXCLUDED',
        ].includes(code)
          ? 'info'
          : 'warning',
        message: `[${period.from} – ${period.to}] ${CHECKS[code] ?? code}`,
        count,
        amount,
        currency,
      });
    };
    const add = (
      id: string,
      segment: Segment,
      amount: string,
      count: string,
      tokens?: string | null,
    ) => {
      const n = money(amount),
        old = result.values[id];
      result.values[id] = {
        amount: sum([old?.amount ?? 0, n]),
        count: (old?.count ?? 0) + Number(count),
        ...(tokens != null
          ? { tokens: money((old?.tokens ?? 0) + Number(tokens)) }
          : {}),
      };
      result.allocations.push({ id, segment, amount: n });
    };
    for (const row of await query<OperationRow>(OPERATIONS_SQL, params))
      add(row.id, row.segment, row.amount, row.count, row.tokens);
    const currencies = new Map<
      string,
      { currency: string; cashIn: number; cashOut: number; count: number }
    >();
    for (const row of await query<PaymentRow>(
      PAYMENTS_SQL,
      params.slice(0, 2),
    )) {
      if (row.kind === 'check') {
        check(
          row.id,
          Number(row.count),
          money(row.amount),
          row.currency ?? undefined,
        );
        continue;
      }
      if (row.currency === 'CDF') {
        add(row.id, row.segment, row.amount, row.count);
        if (row.id === 'cash.in.subscriptions')
          add(
            'income.subscriptions_money',
            'subscriptions',
            row.amount,
            row.count,
          );
      } else {
        const currency = row.currency || 'INCONNUE';
        const item = currencies.get(currency) ?? {
          currency,
          cashIn: 0,
          cashOut: 0,
          count: 0,
        };
        const direction = row.id.startsWith('cash.in.') ? 'cashIn' : 'cashOut';
        item[direction] = money(item[direction] + Number(row.amount));
        item.count += Number(row.count);
        currencies.set(currency, item);
      }
    }
    result.otherCurrencies = [...currencies.values()].sort((a, b) =>
      a.currency.localeCompare(b.currency),
    );
    const adjusted = result.values['income.manual_token_credits'];
    if (adjusted && adjusted.amount! < 0) {
      result.checks.push({
        code: 'MANUAL_ADJUSTMENTS_NET_DEBIT',
        severity: 'warning',
        message: `[${period.from} – ${period.to}] Ajustements manuels nets débiteurs : non assimilés à un produit.`,
        amount: adjusted.amount!,
        currency: 'CDF',
      });
      adjusted.amount = 0;
      result.allocations = result.allocations.filter(
        (a) => a.id !== 'income.manual_token_credits',
      );
    }
    for (const row of await query<PositionRow>(POSITION_SQL, [
      end,
      balanceRate(period.end, period.today, schedule),
      period.today,
    ])) {
      result.values[row.id] = {
        amount: row.amount == null ? null : money(row.amount),
        count: 0,
        ...(row.tokens != null ? { tokens: money(row.tokens) } : {}),
      };
    }
    if (period.today) {
      const [debt] = await query<{ amount: string }>(CURRENT_CASH_DEBT_SQL);
      result.values['position.cash_commission_debts'] = {
        amount: money(debt.amount),
        count: 0,
      };
      const [overdue] = await query<{ amount: string }>(
        `WITH ${COLLECTION_BALANCES_CTE} SELECT coalesce(sum("lateMinor"),0)::numeric/100 AS amount FROM balances`,
        [now, CREDIT_COST_VERSION],
      );
      result.values['position.credit_overdue'] = {
        amount: money(overdue.amount),
        count: 0,
      };
      const [mismatch] = await query<{ count: string }>(WALLET_MISMATCH_SQL);
      if (Number(mismatch.count))
        result.checks.push({
          code: 'WALLET_LEDGER_MISMATCH',
          severity: 'warning',
          count: Number(mismatch.count),
          message:
            'Des soldes de portefeuilles diffèrent de leurs journaux. Les états utilisent les journaux ; rapprochement nécessaire.',
        });
      result.checks.push({
        code: 'PERIOD_IN_PROGRESS',
        severity: 'info',
        message: `[${period.from} – ${period.to}] Journée en cours, chiffres arrêtés à ${now.toISOString()}.`,
      });
    } else {
      result.values['position.credit_overdue'] = { amount: null, count: 0 };
      result.values['position.cash_commission_debts'] = {
        amount: null,
        count: 0,
      };
    }
    for (const row of await query<{ code: string; count: string }>(
      QUALITY_SQL,
      [period.start, end, now],
    ))
      check(row.code, Number(row.count));
    const missing = Object.entries(result.values)
      .filter(([, v]) => v.amount === null)
      .map(([id]) => id);
    if (missing.length)
      result.checks.push({
        code: 'POSITION_NOT_RECONSTRUCTIBLE',
        severity: 'warning',
        message: `[${period.from} – ${period.to}] Soldes historiques non reconstituables : ${missing.join(', ')}. Les totaux concernés sont indisponibles.`,
      });
    if (
      Object.values(result.values).some((v) => v.amount != null && v.amount < 0)
    )
      result.checks.push({
        code: 'NEGATIVE_NET_BALANCE',
        severity: 'warning',
        message: `[${period.from} – ${period.to}] Certains montants nets sont négatifs (reversals ou écart de rapprochement) ; ils sont conservés sans masquage.`,
      });
    return result;
  }
}
