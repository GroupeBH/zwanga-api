import { Injectable } from '@nestjs/common';
import { SECTIONS, SEGMENTS } from './statement-catalogue';
import { StatementRepository } from './statement.repository';
import { StatementQuery, statementPeriods, sum } from './statement-query';
import type {
  FinancialStatements,
  PeriodMeasures,
  Segment,
  Statement,
  StatementLine,
  StatementSection,
} from './statement.types';

@Injectable()
export class StatementService {
  constructor(private readonly repository: StatementRepository) {}
  async generate(
    query: StatementQuery,
    now = new Date(),
  ): Promise<FinancialStatements> {
    const periods = statementPeriods(query, now);
    const data = await this.repository.snapshot(periods, now);
    const value = (p: PeriodMeasures | null, id: string) =>
      p ? (p.values[id] ? p.values[id].amount : 0) : null;
    const sections: StatementSection[] = SECTIONS.map((section) => {
      const lines: StatementLine[] = section.lines.map((line) => ({
        id: line.id,
        label: line.label,
        definition: line.definition,
        segment: line.segment,
        source: line.source,
        nature: section.nature,
        current: value(data.current, line.id),
        previous: value(data.previous, line.id),
        ...(line.id.startsWith('position.')
          ? {}
          : { count: data.current.values[line.id]?.count ?? 0 }),
        ...(line.tokens
          ? {
              tokens: {
                current: data.current.values[line.id]?.tokens ?? 0,
                previous: data.previous
                  ? (data.previous.values[line.id]?.tokens ?? 0)
                  : null,
              },
            }
          : {}),
      }));
      const included = lines.filter((_, i) => !section.lines[i].subset);
      return {
        id: section.id,
        label: section.label,
        lines,
        total: {
          id: section.totalId,
          label: section.totalLabel,
          definition:
            'Somme des lignes, hors sous-ensembles « dont ». Indisponible si une composante ne peut pas être reconstituée.',
          nature: section.nature,
          current: sum(included.map((l) => l.current)),
          previous: data.previous ? sum(included.map((l) => l.previous)) : null,
        },
      };
    });
    const net = (
      id: string,
      label: string,
      a: StatementSection,
      b: StatementSection,
    ): StatementLine => ({
      id,
      label,
      nature: 'positive',
      definition: `${a.label} moins ${b.label}.`,
      current: sum([
        a.total.current,
        b.total.current == null ? null : -b.total.current,
      ]),
      previous: data.previous
        ? sum([
            a.total.previous,
            b.total.previous == null ? null : -b.total.previous,
          ])
        : null,
    });
    const income: Statement = {
      id: 'income',
      title: 'Compte de résultat',
      subtitle:
        'Produits et charges de gestion enregistrés, hors frais non connus.',
      sections: sections.slice(0, 2),
      result: net(
        'income.net_result',
        'Résultat de gestion',
        sections[0],
        sections[1],
      ),
    };
    const cashFlow: Statement = {
      id: 'cashFlow',
      title: 'Flux de trésorerie',
      subtitle:
        'Encaissements et décaissements enregistrés ; ce n’est pas le solde bancaire.',
      sections: sections.slice(2, 4),
      result: net('cash.net', 'Flux net', sections[2], sections[3]),
    };
    const position: Statement = {
      id: 'position',
      title: 'Situation',
      subtitle: 'Engagements et créances connus à la fin de la période.',
      sections: sections.slice(4),
      result: null,
    };
    const segmentAmount = (
      p: PeriodMeasures | null,
      id: Segment,
      prefix: string,
    ): number | null =>
      p
        ? sum(
            p.allocations
              .filter((a) => a.segment === id && a.id.startsWith(prefix))
              .map((a) => a.amount),
          )
        : null;
    const segments = (Object.entries(SEGMENTS) as Array<[Segment, string]>).map(
      ([id, label]) => {
        const metric = (prefix: string) => ({
          current: segmentAmount(data.current, id, prefix)!,
          previous: segmentAmount(data.previous, id, prefix),
        });
        const incomeIds = new Set(SECTIONS[0].lines.map((l) => l.id));
        const incomeMetric = (revenue: boolean) => {
          const calculate = (p: PeriodMeasures | null) =>
            p
              ? sum(
                  p.allocations
                    .filter(
                      (a) =>
                        a.segment === id &&
                        a.id.startsWith('income.') &&
                        incomeIds.has(a.id) === revenue,
                    )
                    .map((a) => a.amount),
                )
              : null;
          return {
            current: calculate(data.current)!,
            previous: calculate(data.previous),
          };
        };
        const revenue = incomeMetric(true),
          expenses = incomeMetric(false);
        return {
          id,
          label,
          revenue,
          expenses,
          result: {
            current: sum([revenue.current, -expenses.current])!,
            previous: data.previous
              ? sum([revenue.previous!, -expenses.previous!])
              : null,
          },
          cashIn: metric('cash.in.'),
          cashOut: metric('cash.out.'),
        };
      },
    );
    return {
      period: {
        from: periods[0].from,
        to: periods[0].to,
        timezone: 'Africa/Kinshasa',
      },
      comparison: periods[1]
        ? { from: periods[1].from, to: periods[1].to }
        : null,
      currency: 'CDF',
      generatedAt: now.toISOString(),
      tokenValueCdf: data.tokenValueCdf,
      statements: { income, cashFlow, position },
      segments,
      otherCurrencies: data.current.otherCurrencies,
      checks: [
        ...data.checks,
        ...data.current.checks,
        ...(data.previous?.checks ?? []),
        ...(data.previous?.otherCurrencies.length
          ? [
              {
                code: 'COMPARISON_OTHER_CURRENCIES',
                severity: 'info' as const,
                message: `Devises étrangères également exclues de la comparaison : ${data.previous.otherCurrencies.map((c) => `${c.currency} : entrées ${c.cashIn}, sorties ${c.cashOut} (${c.count} opérations)`).join(' ; ')}.`,
              },
            ]
          : []),
      ],
    };
  }
}
