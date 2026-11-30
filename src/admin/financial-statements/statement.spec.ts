import { BadRequestException } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';
import { SECTIONS } from './statement-catalogue';
import {
  statementPeriods,
  money,
  sum,
  StatementQuery,
} from './statement-query';
import { balanceRate, StatementRepository } from './statement.repository';
import { StatementService } from './statement.service';
import {
  statementSheets,
  statementPdf,
  statementXls,
} from './statement-export';
import { TOKEN_VALUE_SCHEDULE } from './statement.sql';
import { TOKEN_VALUE_CDF } from '../../wallet/token-value.policy';

const now = new Date('2026-11-30T12:00:00Z');
describe('Financial statements policy and exports', () => {
  it('uses inclusive Kinshasa days and an exclusive UTC cutoff', () => {
    const [p] = statementPeriods({ from: '2026-11-01', to: '2026-11-30' }, now);
    expect(p.start.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(p.end.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(p.today).toBe(true);
  });
  it.each([
    { from: '2026-02-30', to: '2026-03-01' },
    { from: '2026-02-01T00:00:00Z', to: '2026-03-01' },
    { from: '2026-11-02', to: '2026-11-01' },
    { from: '2026-11-01', to: '2026-12-01' },
    { from: '2024-01-01', to: '2025-01-01' },
    { from: '2026-11-01', to: '2026-11-30', compareFrom: '2026-10-01' },
    { from: ['2026-11-01'], to: '2026-11-30' },
    { from: '2026-11-01', to: '2026-11-30', compareFrom: '', compareTo: '' },
  ])('rejects invalid periods %j', (query) =>
    expect(() =>
      statementPeriods(query as unknown as StatementQuery, now),
    ).toThrow(BadRequestException),
  );
  it('allows 366 inclusive days and rejects oversized comparison', () => {
    expect(
      statementPeriods({ from: '2024-01-01', to: '2024-12-31' }, now)[0].from,
    ).toBe('2024-01-01');
    expect(() =>
      statementPeriods(
        {
          from: '2026-11-01',
          to: '2026-11-30',
          compareFrom: '2023-01-01',
          compareTo: '2024-01-02',
        },
        now,
      ),
    ).toThrow();
  });
  it('keeps cent precision and propagates unavailable values', () => {
    expect(sum([0.1, 0.2])).toBe(0.3);
    expect(sum([4, null])).toBeNull();
    expect(() => money('Infinity')).toThrow();
    expect(() => money(Number.MAX_SAFE_INTEGER)).toThrow();
  });
  it('keeps historical token rates separate from the current invariant', () => {
    const schedule = {
      at25: new Date('2026-09-01Z'),
      at10: new Date('2026-11-01Z'),
    };
    expect(balanceRate(new Date('2026-08-01Z'), false, schedule)).toBe(100);
    expect(balanceRate(new Date('2026-10-01Z'), false, schedule)).toBe(25);
    expect(balanceRate(now, true, schedule)).toBe(TOKEN_VALUE_CDF);
    expect(TOKEN_VALUE_SCHEDULE.current).toBe(TOKEN_VALUE_CDF);
  });
  it('has unique catalogue identifiers and marks overdue as a subset', () => {
    const ids = SECTIONS.flatMap((s) => [
      s.totalId,
      ...s.lines.map((l) => l.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      SECTIONS.at(-1)!.lines.find((l) => l.id === 'position.credit_overdue')!
        .subset,
    ).toBe(true);
  });
  async function report() {
    const current = {
      values: {
        'income.trip_commissions': { amount: 12.35, count: 1 },
        'position.credit_outstanding': { amount: 100, count: 0 },
        'position.credit_overdue': { amount: 80, count: 0 },
      },
      allocations: [
        { id: 'income.trip_commissions', amount: 12.35, segment: 'trips' },
      ],
      checks: [],
      otherCurrencies: [],
    };
    const repository = {
      snapshot: jest.fn().mockResolvedValue({
        current,
        previous: null,
        checks: [],
        tokenValueCdf: 10,
      }),
    };
    return new StatementService(
      repository as unknown as StatementRepository,
    ).generate({ from: '2026-11-01', to: '2026-11-30' }, now);
  }
  it('excludes overdue subset from totals and ties segment totals', async () => {
    const r = await report();
    expect(r.statements.position.sections[1].total.current).toBe(100);
    expect(r.statements.income.result!.current).toBe(12.35);
    expect(sum(r.segments.map((s) => s.revenue.current))).toBe(12.35);
    expect(r.comparison).toBeNull();
    expect(r.statements.income.result!.previous).toBeNull();
  });
  it('exports seven XML worksheets with numeric values and escaped text', async () => {
    const r = await report();
    r.checks.push({
      code: 'TEST',
      severity: 'warning',
      message: '<not a tag> & =1+2',
    });
    const xml = statementXls(r).toString('utf8');
    expect(statementSheets(r)).toHaveLength(7);
    expect(xml.match(/<Worksheet /g)).toHaveLength(7);
    expect(xml).toContain('ss:Type="Number">12.35');
    expect(xml).toContain('&lt;not a tag&gt; &amp; =1+2');
    expect(xml).not.toContain('ss:Formula');
    expect(xml).not.toContain('NaN');
  });
  it('exports a readable multipage PDF, even for long control messages', async () => {
    const r = await report();
    r.checks.push({
      code: 'TEST',
      severity: 'warning',
      message: 'Contrôle de cohérence à vérifier. '.repeat(120),
    });
    const bytes = await statementPdf(r);
    const pdf = await PDFDocument.load(bytes);
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(7);
  });
});
