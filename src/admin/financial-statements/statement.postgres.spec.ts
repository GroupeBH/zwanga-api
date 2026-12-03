import {
  INestApplication,
  ExecutionContext,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import type { Express } from 'express';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { financialStatementsFixture } from '../../../test/financial-statements-fixture';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { StatementController } from './statement.controller';
import { StatementService } from './statement.service';
import { StatementRepository } from './statement.repository';
import { PAYMENTS_SQL } from './statement.sql';
import { SECTIONS } from './statement-catalogue';
import type { FinancialStatements } from './statement.types';
import { statementPeriods, StatementQuery } from './statement-query';
import { IsolatedBrowser } from '../../../test/jobs-e2e/browser.cjs';
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Server } from 'node:http';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
const now = new Date('2026-11-30T12:00:00Z');
const range = {
  from: '2026-11-01',
  to: '2026-11-30',
  compareFrom: '2026-10-01',
  compareTo: '2026-10-31',
};
const binaryBody = (body: unknown): Buffer => {
  if (!Buffer.isBuffer(body)) throw new Error('Expected a binary HTTP body');
  return body;
};
(bin ? describe : describe.skip)(
  'Financial statements: isolated PostgreSQL and Nest HTTP',
  () => {
    const pg = new IsolatedPostgres(bin!);
    let db: DataSource,
      app: INestApplication<Server>,
      service: StatementService,
      repository: StatementRepository,
      fixture: Awaited<ReturnType<typeof financialStatementsFixture>>;
    const lines = (report: FinancialStatements) =>
      Object.fromEntries(
        Object.values(report.statements)
          .flatMap((s) =>
            s.sections.flatMap((section) => [...section.lines, section.total]),
          )
          .map((l) => [l.id, l]),
      );
    beforeAll(async () => {
      db = await pg.start();
      fixture = await financialStatementsFixture(db);
      repository = new StatementRepository(db);
      service = new StatementService(repository);
      const module = await Test.createTestingModule({
        controllers: [StatementController],
        providers: [
          {
            provide: StatementService,
            useValue: {
              generate: (q: StatementQuery) => service.generate(q, now),
            },
          },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (context: ExecutionContext) => {
            const req = context.switchToHttp().getRequest<{
              headers: Record<string, string | undefined>;
              user?: {
                userId: string;
                role: string;
                passwordChangeRequired: boolean;
              };
            }>();
            const role = req.headers['x-fixture-role'];
            if (!role) throw new UnauthorizedException();
            req.user = {
              userId: fixture.userId,
              role,
              passwordChangeRequired:
                req.headers['x-fixture-password-change'] === 'yes',
            };
            return true;
          },
        })
        .compile();
      app = module.createNestApplication();
      app.useLogger(false);
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      if (process.env.FINANCIAL_TEST_BROWSER) {
        const express = app.getHttpAdapter().getInstance() as Express;
        express.get('/', (_req, res) =>
          res
            .type('html')
            .send(
              '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script src="/admin.js"></script></body></html>',
            ),
        );
        express.get('/admin.js', (_req, res) =>
          res
            .type('js')
            .send(
              readFileSync(
                resolve('tmp/financial-statements-browser/admin.js'),
              ),
            ),
        );
      }
      await app.init();
    }, 120000);
    afterAll(async () => {
      if (app) await app.close();
      await pg.stop();
    }, 30000);
    it('computes every result/cash catalogue line including credits, refunds, units and excluded duplicates', async () => {
      const r = await service.generate(range, now),
        all = lines(r);
      const expected: Record<string, number> = {
        'income.trip_commissions': 200,
        'income.cash_commissions': 100,
        'income.cash_penalties': 3000,
        'income.subscriptions_money': 900,
        'income.subscriptions_tokens': 200,
        'income.financing_fees': 26,
        'income.first_trip_subsidy': 7500,
        'income.welcome_bonus': 100,
        'income.trip_loyalty': 30,
        'income.subscription_rewards': 250,
        'income.referral_rewards': 100,
        'income.manual_token_credits': 50,
        'income.early_settlement_discounts': 10,
        'cash.in.trips': 1000,
        'cash.in.token_purchases': 1000,
        'cash.in.subscriptions': 900,
        'cash.in.other': 40,
        'cash.in.services_declared': 700,
        'cash.out.driver_payouts': 300,
        'cash.out.referral_payouts': 80,
        'cash.out.token_withdrawals': 100,
        'cash.out.admin_payouts': 50,
        'cash.out.refunds': 120,
        'cash.out.services_funding': 1000,
      };
      for (const [id, amount] of Object.entries(expected))
        expect([id, all[id]?.current]).toEqual([id, amount]);
      expect(all['income.revenue_total'].current).toBe(4426);
      expect(all['income.expenses_total'].current).toBe(8040);
      expect(r.statements.income.result!.current).toBe(-3614);
      expect(r.statements.cashFlow.result!.current).toBe(1990);
      expect(r.otherCurrencies).toEqual([
        { currency: 'USD', cashIn: 50, cashOut: 5, count: 2 },
      ]);
      expect(all['income.welcome_bonus'].previous).toBe(50); // 2 historical tokens at 25, not today's 10.
      expect(all['cash.in.trips'].previous).toBe(500);
      expect(
        r.checks.some(
          (c) => c.code === 'DUPLICATE_TRIP_PAYMENTS' && c.amount === 500,
        ),
      ).toBe(true);
      expect(r.checks.some((c) => c.code === 'WALLET_LEDGER_MISMATCH')).toBe(
        false,
      );
    });
    it('reconstructs positions without counting Pro credit retention twice', async () => {
      const r = await service.generate(range, now),
        all = lines(r);
      const expected = {
        'position.tokens_purchased': 300,
        'position.tokens_other': 430,
        'position.driver_earnings': 1405,
        'position.referral_balances': 100,
        'position.pro_deposits': 20,
        'position.supplier_payable': 70,
        'position.credit_outstanding': 1860,
        'position.cash_commission_debts': 40,
        'position.cash_penalty_debts': 2500,
        'position.services_advances': 800,
      };
      for (const [id, amount] of Object.entries(expected))
        expect([id, all[id]?.current]).toEqual([id, amount]);
      expect(all['position.credit_overdue'].current).toBeGreaterThan(0);
      expect(all['position.receivables_total'].current).toBe(5200);
      expect(all['position.cash_commission_debts'].previous).toBeNull();
      expect(all['position.receivables_total'].previous).toBeNull();
      expect(
        r.checks.some((c) => c.code === 'POSITION_NOT_RECONSTRUCTIBLE'),
      ).toBe(true);
    });
    it('ties all segment totals, splitting financing fees between the two credit businesses', async () => {
      const r = await service.generate(range, now);
      expect(
        r.segments.find((s) => s.id === 'asset_credit')!.revenue.current,
      ).toBe(16);
      expect(r.segments.find((s) => s.id === 'pro')!.revenue.current).toBe(10);
      for (const side of ['current', 'previous'] as const)
        for (const [metric, section] of [
          ['revenue', r.statements.income.sections[0]],
          ['expenses', r.statements.income.sections[1]],
          ['cashIn', r.statements.cashFlow.sections[0]],
          ['cashOut', r.statements.cashFlow.sections[1]],
        ] as const)
          expect(
            r.segments.reduce((n, s) => n + s[metric][side]!, 0),
          ).toBeCloseTo(section.total[side]!, 2);
    });
    it('returns no identities, raw provider data or device tokens and includes deleted-account history', async () => {
      const r = await service.generate(range, now),
        encoded = JSON.stringify(r);
      for (const secret of [
        fixture.userId,
        fixture.accountId,
        fixture.bookingId,
        'PRIVATE',
        'NOT_FOR_REPORT',
        '+243000000001',
        'fcmToken',
        'rawPayload',
      ])
        expect(encoded).not.toContain(secret);
      expect(lines(r)['income.trip_commissions'].current).toBe(200);
      expect(
        SECTIONS.flatMap((s) => s.lines).every((l) => lines(r)[l.id]),
      ).toBe(true);
    });
    it('uses read-only repeatable-read and publishes no partial state if a SQL operation fails', async () => {
      const levels: string[] = [];
      const spy = jest
        .spyOn(db, 'transaction')
        .mockImplementation((level, callback) => {
          levels.push(level);
          return db.manager.transaction(level, async (manager) => {
            const [{ isolation }] = await manager.query<
              { isolation: string }[]
            >(`SELECT current_setting('transaction_isolation') AS isolation`);
            expect(isolation).toBe('repeatable read');
            jest
              .spyOn(manager, 'query')
              .mockImplementation(
                async (sql: string, parameters?: unknown[]) => {
                  if (String(sql).startsWith('WITH observations')) {
                    const [{ ro }] = await db.query<{ ro: string }[]>(
                      `SELECT current_setting('transaction_read_only') AS ro`,
                      [],
                      manager.queryRunner,
                    );
                    expect(ro).toBe('on');
                    throw Object.assign(new Error('fixture sensitive detail'), {
                      code: '57014',
                    });
                  }
                  return db.query<unknown>(
                    sql,
                    parameters,
                    manager.queryRunner,
                  );
                },
              );
            return callback(manager);
          });
        });
      try {
        await expect(service.generate(range, now)).rejects.toMatchObject({
          status: 503,
        });
        expect(levels).toEqual(['REPEATABLE READ']);
      } finally {
        spy.mockRestore();
      }
      expect((await service.generate(range, now)).currency).toBe('CDF');
    });
    it('abandons a real SQL lock wait and releases its connection for the next report', async () => {
      const blocker = db.createQueryRunner();
      await blocker.connect();
      await blocker.startTransaction();
      try {
        await blocker.query('LOCK TABLE bookings IN ACCESS EXCLUSIVE MODE');
        await expect(service.generate(range, now)).rejects.toMatchObject({
          status: 503,
        });
      } finally {
        await blocker.rollbackTransaction();
        await blocker.release();
      }
      expect((await service.generate(range, now)).currency).toBe('CDF');
    }, 20000);
    it('keeps one snapshot when another connection commits during a report', async () => {
      const id = randomUUID();
      let inserted = false;
      const spy = jest
        .spyOn(db, 'transaction')
        .mockImplementation((level, callback) =>
          db.manager.transaction(level, (manager) => {
            jest
              .spyOn(manager, 'query')
              .mockImplementation(
                async (sql: string, parameters?: unknown[]) => {
                  if (sql === PAYMENTS_SQL && !inserted) {
                    inserted = true;
                    await db.query(
                      `INSERT INTO payment_transactions(id,purpose,amount,"paidAt","createdAt",status)
                 VALUES($1,'generic',17,'2026-11-15Z','2026-11-15Z','succeeded')`,
                      [id],
                    );
                  }
                  return db.query<unknown>(
                    sql,
                    parameters,
                    manager.queryRunner,
                  );
                },
              );
            return callback(manager);
          }),
        );
      try {
        const consistent = await service.generate(range, now);
        expect(inserted).toBe(true);
        expect(lines(consistent)['cash.in.other'].current).toBe(40);
        spy.mockRestore();
        expect(
          lines(await service.generate(range, now))['cash.in.other'].current,
        ).toBe(57);
      } finally {
        spy.mockRestore();
        await db.query('DELETE FROM payment_transactions WHERE id=$1', [id]);
      }
    });
    it('marks historic positions unavailable when a later cancellation cannot be reconstructed', async () => {
      const id = randomUUID();
      try {
        await db.query(
          `INSERT INTO driver_earnings(id,"driverId","bookingId","tripId","grossAmount","commissionAmount","netAmount",status,"createdAt","updatedAt")
           VALUES($1,$2,$3,$4,100,10,90,'cancelled','2026-11-15Z','2026-11-25Z')`,
          [id, fixture.userId, randomUUID(), randomUUID()],
        );
        const report = await service.generate(
          { from: '2026-11-01', to: '2026-11-20' },
          now,
        );
        expect(lines(report)['position.driver_earnings'].current).toBeNull();
        expect(report.statements.position.sections[0].total.current).toBeNull();
        expect(report.checks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ code: 'CANCELLED_EARNINGS', count: 1 }),
            expect.objectContaining({ code: 'POSITION_NOT_RECONSTRUCTIBLE' }),
          ]),
        );
      } finally {
        await db.query('DELETE FROM driver_earnings WHERE id=$1', [id]);
      }
    });
    it.each(['admin', 'super_admin'])(
      'authorizes %s and sends no-store',
      async (role) => {
        const response = await request(app.getHttpServer())
          .get('/admin/finance/statements')
          .set('x-fixture-role', role)
          .query(range)
          .expect(200);
        expect(response.headers['cache-control']).toBe('no-store');
        expect((response.body as FinancialStatements).currency).toBe('CDF');
      },
    );
    it.each(['marketer', 'driver', 'passenger'])(
      'forbids %s including exports',
      async (role) => {
        for (const endpoint of [
          '/admin/finance/statements',
          '/admin/finance/statements/export',
        ])
          await request(app.getHttpServer())
            .get(endpoint)
            .set('x-fixture-role', role)
            .query({
              ...range,
              ...(endpoint.endsWith('export') ? { format: 'xls' } : {}),
            })
            .expect(403);
      },
    );
    it('requires authentication and a completed admin password change', async () => {
      await request(app.getHttpServer())
        .get('/admin/finance/statements')
        .query(range)
        .expect(401);
      await request(app.getHttpServer())
        .get('/admin/finance/statements')
        .set('x-fixture-role', 'admin')
        .set('x-fixture-password-change', 'yes')
        .query(range)
        .expect(403);
    });
    it.each([
      { from: '2026-02-30', to: '2026-11-30' },
      { from: '2026-11-01', to: '2026-11-30', compareTo: '2026-10-31' },
      { from: '2026-11-01', to: '2026-11-30', injected: 'ignored?' },
    ])('rejects malformed HTTP query %j', async (q) => {
      await request(app.getHttpServer())
        .get('/admin/finance/statements')
        .set('x-fixture-role', 'admin')
        .query(q)
        .expect(400);
    });
    it('exports actual numeric XLS and a valid PDF, rejects arbitrary formats', async () => {
      const xls = await request(app.getHttpServer())
        .get('/admin/finance/statements/export')
        .set('x-fixture-role', 'admin')
        .query({ ...range, format: 'xls' })
        .expect(200);
      expect(xls.headers['content-disposition']).toContain(
        'zwanga-etats-financiers-2026-11-01_2026-11-30.xls',
      );
      const xml = xls.text || binaryBody(xls.body).toString('utf8');
      expect(xml).toContain('ss:Type="Number">4426');
      const pdf = await request(app.getHttpServer())
        .get('/admin/finance/statements/export')
        .set('x-fixture-role', 'super_admin')
        .query({ ...range, format: 'pdf' })
        .expect(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(
        (await PDFDocument.load(binaryBody(pdf.body))).getPageCount(),
      ).toBeGreaterThanOrEqual(7);
      const artifactDir = resolve('tmp/financial-statements-browser');
      mkdirSync(artifactDir, { recursive: true });
      writeFileSync(
        resolve(artifactDir, 'statements-fixture.pdf'),
        binaryBody(pdf.body),
      );
      writeFileSync(resolve(artifactDir, 'statements-fixture.xls'), xml);
      await request(app.getHttpServer())
        .get('/admin/finance/statements/export')
        .set('x-fixture-role', 'admin')
        .query({ ...range, format: 'html' })
        .expect(400);
    });
    it('has stable results and does not write to any financial table', async () => {
      const count = () =>
        db.query<
          Array<{
            payments: string;
            wallets: string;
            journals: string;
            repaid: string;
          }>
        >(
          `SELECT (SELECT count(*) FROM payment_transactions) AS payments,(SELECT count(*) FROM wallet_ledger_entries) AS wallets,(SELECT count(*) FROM pro_credit_journals) AS journals,(SELECT sum("paidMinor") FROM asset_credits)::text AS repaid`,
        );
      const before = await count();
      const one = await service.generate(range, now),
        two = await service.generate(range, now);
      expect(two).toEqual(one);
      expect(await count()).toEqual(before);
    });
    it('selects exactly the civil-day boundary, not createdAt, failed statuses or the next day', async () => {
      const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      try {
        await db.query(
          `INSERT INTO payment_transactions(id,purpose,amount,"paidAt","createdAt",status) VALUES
        ($1,'generic',7,'2026-10-31T23:00:00Z','2026-10-01Z','succeeded'),
        ($2,'generic',900,'2026-10-31T22:59:59Z','2026-10-01Z','succeeded'),
        ($3,'generic',901,'2026-11-01T23:00:00Z','2026-10-01Z','succeeded'),
        ($4,'generic',902,'2026-11-01T12:00:00Z','2026-10-01Z','failed')`,
          ids,
        );
        const r = await service.generate(
          { from: '2026-11-01', to: '2026-11-01' },
          now,
        );
        expect(lines(r)['cash.in.other'].current).toBe(7);
      } finally {
        await db.query(
          'DELETE FROM payment_transactions WHERE id=ANY($1::uuid[])',
          [ids],
        );
      }
    });
    it('flags missing token credits and stale pending flows without counting them as success', async () => {
      const ids = [randomUUID(), randomUUID()];
      try {
        await db.query(
          `INSERT INTO payment_transactions(id,purpose,amount,"paidAt","createdAt",status) VALUES
        ($1,'wallet_top_up',17,'2026-11-15Z','2026-11-15Z','succeeded'),($2,'driver_payout',19,NULL,'2026-11-15Z','pending')`,
          ids,
        );
        const r = await service.generate(range, now);
        expect(r.checks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: 'TOP_UP_WITHOUT_TOKENS',
              count: 1,
            }),
            expect.objectContaining({
              code: 'STALE_PENDING_PAYMENTS',
              count: 1,
            }),
            expect.objectContaining({ code: 'PAYOUTS_IN_FLIGHT', count: 1 }),
          ]),
        );
        expect(lines(r)['cash.out.driver_payouts'].current).toBe(300);
      } finally {
        await db.query(
          'DELETE FROM payment_transactions WHERE id=ANY($1::uuid[])',
          [ids],
        );
      }
    });
    it('does not hide net debit adjustments or discrepancies with materialized wallets', async () => {
      const id = randomUUID();
      try {
        await db.query(
          `INSERT INTO wallet_ledger_entries(id,"accountId","userId","accountType",type,amount,"withdrawableAmount",currency,"createdAt") VALUES($1,$2,$3,'points','admin_adjustment',-10,0,'PTS','2026-11-15Z')`,
          [id, fixture.accountId, fixture.userId],
        );
        const r = await service.generate(range, now);
        expect(lines(r)['income.manual_token_credits'].current).toBe(0);
        expect(r.checks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: 'MANUAL_ADJUSTMENTS_NET_DEBIT',
              amount: -50,
            }),
            expect.objectContaining({
              code: 'WALLET_LEDGER_MISMATCH',
              count: 1,
            }),
          ]),
        );
        expect(r.segments.reduce((n, s) => n + s.expenses.current, 0)).toBe(
          7990,
        );
      } finally {
        await db.query('DELETE FROM wallet_ledger_entries WHERE id=$1', [id]);
      }
    });
    it('leaves an empty past period empty instead of importing current mutable balances', async () => {
      const r = await service.generate(
        { from: '2025-01-01', to: '2025-01-31' },
        now,
      );
      expect(r.statements.income.result!.current).toBe(0);
      expect(r.statements.cashFlow.result!.current).toBe(0);
      expect(lines(r)['position.credit_overdue'].current).toBeNull();
      expect(lines(r)['position.cash_commission_debts'].current).toBeNull();
      expect(r.otherCurrencies).toEqual([]);
    });
    (process.env.FINANCIAL_TEST_BROWSER ? it : it.skip)(
      'exercises the real admin workspace tabs, filters and both downloads in isolated Chromium',
      async () => {
        const executable = process.env.FINANCIAL_TEST_BROWSER;
        if (!executable) throw new Error('Explicit test browser required');
        const browser = new IsolatedBrowser();
        const output = resolve('tmp/financial-statements-browser');
        mkdirSync(output, { recursive: true });
        await app.listen(0, '127.0.0.1');
        const origin = await app.getUrl();
        try {
          await browser.start(executable, origin);
          browser.socket.addEventListener('message', (event) => {
            const item = JSON.parse(String(event.data)) as {
              method: string;
              params: { exceptionDetails?: unknown };
            };
            if (item.method === 'Runtime.exceptionThrown')
              writeFileSync(
                resolve(output, 'browser-exception.json'),
                JSON.stringify(item.params.exceptionDetails, null, 2),
              );
          });
          await browser.send('Network.setExtraHTTPHeaders', {
            headers: { 'x-fixture-role': 'admin' },
          });
          await browser.send(
            'Browser.setDownloadBehavior',
            { behavior: 'allow', downloadPath: output, eventsEnabled: true },
            null,
          );
          await browser.send('Page.navigate', {
            url:
              origin +
              '/?periode=custom&valeur=2026-11-01_2026-11-30&comparer=previous',
          });
          await browser.until(
            `!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Télécharger en Excel'&&!b.disabled)`,
          );
          for (const tab of [
            'Compte de résultat',
            'Flux de trésorerie',
            'Situation de fin de période',
            'Par activité',
            'Synthèse',
          ]) {
            await browser.click(tab);
            await browser.until(
              `[...document.querySelectorAll('[role=tab]')].some(b=>b.textContent.trim()===${JSON.stringify(tab)}&&b.getAttribute('aria-selected')==='true')`,
            );
          }
          // Exercise actual filter change (not a reload with injected fixture data).
          await browser.evaluate(
            `(()=>{const select=[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.value==='none'));select.value='none';select.dispatchEvent(new Event('change',{bubbles:true}));})()`,
          );
          await browser.until(
            `location.search.includes('comparer=none') && document.querySelector('[role=tabpanel]')?.getAttribute('aria-busy')==='false'`,
          );
          await browser.click('Télécharger en Excel');
          await browser.until(
            `document.body.innerText.includes('téléchargés en Excel')`,
          );
          await browser.click('Télécharger en PDF');
          await browser.until(
            `document.body.innerText.includes('téléchargés en PDF')`,
          );
          await browser.screenshot(resolve(output, 'admin.png'));
          const httpRequests = browser.requests.filter((r) =>
            r.url.includes('/admin/finance/statements'),
          );
          expect(httpRequests.some((r) => r.url.includes('format=xls'))).toBe(
            true,
          );
          expect(httpRequests.some((r) => r.url.includes('format=pdf'))).toBe(
            true,
          );
          expect(browser.errors).toEqual([]);
          expect(browser.blocked).toBe(0);
          writeFileSync(
            resolve(output, 'browser-result.json'),
            JSON.stringify(
              {
                tabs: 5,
                exports: 2,
                errors: browser.errors,
                blocked: browser.blocked,
                apiRequests: httpRequests.length,
              },
              null,
              2,
            ),
          );
        } catch (error) {
          writeFileSync(
            resolve(output, 'browser-failure.json'),
            JSON.stringify(
              {
                errors: browser.errors,
                requests: browser.requests,
                blocked: browser.blocked,
              },
              null,
              2,
            ),
          );
          throw error;
        } finally {
          await browser.stop();
        }
      },
      60000,
    );
    it('bounds simultaneous calculations independently of the HTTP throttle', async () => {
      const spy = jest
        .spyOn(db, 'transaction')
        .mockImplementation(() => new Promise<never>(() => {}));
      const limited = new StatementRepository(db);
      void limited.snapshot(statementPeriods(range, now), now);
      void limited.snapshot(statementPeriods(range, now), now);
      await expect(
        limited.snapshot(statementPeriods(range, now), now),
      ).rejects.toMatchObject({ status: 503 });
      spy.mockRestore();
    });
  },
);
