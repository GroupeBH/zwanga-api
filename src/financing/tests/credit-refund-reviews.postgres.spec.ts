import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { proFixture } from '../../../test/pro-credit-fixture';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CreditStore, type CreditActor } from '../shared/credit.store';
import { CreditRefundReviewRepository } from '../refunds/credit-refund-review.repository';
import { CreditRefundReviewsService } from '../refunds/credit-refund-reviews.service';
import { CreditRefundReviewsController } from '../refunds/credit-refund-reviews.controller';
import { CreditDeliveryService } from '../fulfilment/credit-delivery.service';
import { EquipmentStockService } from '../fulfilment/equipment-stock.service';
import { VehicleDocumentsService } from '../fulfilment/vehicle-documents.service';
import { TripCreditRepaymentWorker } from '../repayments/trip-credit-repayment.worker';
import { CreditLedgerService } from '../ledger/credit-ledger.service';
import { CreditWalletPaymentsService } from '../repayments/credit-wallet-payments.service';
import { CreditCatalogService } from '../catalogue/credit-catalogue.service';
import { CreditPartnersService } from '../partners/credit-partners.service';

const bin = process.env.PRO_CREDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'Refund reviews — isolated PostgreSQL and HTTP',
  () => {
    const pg = new IsolatedPostgres(bin!);
    let db: DataSource,
      store: CreditStore,
      repo: CreditRefundReviewRepository,
      service: CreditRefundReviewsService,
      delivery: CreditDeliveryService,
      worker: TripCreditRepaymentWorker,
      app: INestApplication,
      url: string;
    let admin: CreditActor,
      accountant: CreditActor,
      driver: CreditActor,
      supplier: CreditActor,
      party: string,
      creditId: string;
    const identities = new Map<string, CreditActor>();
    const reason = 'Retour du produit constaté lors du contrôle local.';
    const openDto = () => ({ mutationId: randomUUID(), reason });
    const proposal = (expectedRevision = 0) => ({
      ...openDto(),
      expectedRevision,
      refundMinor: '10000',
      debtReliefMinor: '90000',
    });
    const decision = (proposalId: string, expectedRevision = 1) => ({
      ...openDto(),
      proposalId,
      expectedRevision,
      decision: 'approve' as const,
    });
    async function user(role: string, grant?: string, organizationId?: string) {
      const id = randomUUID();
      await db.query('INSERT INTO users(id,role) VALUES($1,$2)', [id, role]);
      const actor = { userId: id, role };
      identities.set(id, actor);
      if (grant) {
        await db.query(
          'INSERT INTO pro_credit_grants("userId",role,"grantedBy","organizationId") VALUES($1,$2,$3,$4)',
          [id, grant, admin.userId, organizationId ?? null],
        );
        if (organizationId)
          await db.query(
            'INSERT INTO partner_members("userId","organizationId") VALUES($1,$2)',
            [id, organizationId],
          );
      }
      return actor;
    }
    beforeAll(async () => {
      db = await pg.start();
      await proFixture(db);
      store = new CreditStore(db);
      repo = new CreditRefundReviewRepository(store);
      service = new CreditRefundReviewsService(store, repo);
      delivery = new CreditDeliveryService(
        store,
        new EquipmentStockService(
          store,
          new ConfigService({ PRO_CREDIT_IDENTITY_KEY: 'a'.repeat(64) }),
        ),
        new VehicleDocumentsService(),
        repo,
      );
      worker = new TripCreditRepaymentWorker(
        store,
        new CreditLedgerService(store),
      );
      const mod = await Test.createTestingModule({
        controllers: [CreditRefundReviewsController],
        providers: [{ provide: CreditRefundReviewsService, useValue: service }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate(ctx: ExecutionContext) {
            const req = ctx.switchToHttp().getRequest<{
              headers: Record<string, string>;
              user: CreditActor;
            }>();
            const actor = identities.get(req.headers['x-test-actor']);
            if (!actor) throw new UnauthorizedException();
            req.user = actor;
            return true;
          },
        })
        .compile();
      app = mod.createNestApplication();
      app.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      await app.listen(0, '127.0.0.1');
      url = await app.getUrl();
    }, 90000);
    afterAll(async () => {
      if (app) await app.close();
      await pg.stop();
    }, 45000);
    beforeEach(async () => {
      jest.restoreAllMocks();
      await db.query('TRUNCATE users CASCADE');
      await db.query('TRUNCATE notifications');
      identities.clear();
      admin = await user('super_admin');
      driver = await user('driver');
      accountant = await user('admin', 'accountant');
      party = randomUUID();
      creditId = randomUUID();
      const policyId = randomUUID(),
        productId = randomUUID(),
        reqId = randomUUID();
      await db.query('INSERT INTO partner_organizations(id) VALUES($1)', [
        party,
      ]);
      await db.query(
        `INSERT INTO pro_credit_parties("organizationId",supplier,funder,operator,"authorizationReference","validatedBy") VALUES($1,true,true,true,'ISOLATED',$2)`,
        [party, admin.userId],
      );
      supplier = await user('driver', 'supplier', party);
      await db.query(
        `INSERT INTO pro_credit_policies(id,version,terms,"legalReference",rules,"createdBy") VALUES($1,'local','Local terms','LOCAL','{}',$2)`,
        [policyId, admin.userId],
      );
      await db.query(
        `INSERT INTO pro_credit_products(id,code,kind,name,description,currency,"supplierId","sellerId","creditorId","policyId","financingModel","priceMinor","feeMinor",details)
      VALUES($1,'local','phone','Local','Local','CDF',$2,$2,$2,$3,'ZWANGA_DIRECT',100000,0,'{}')`,
        [productId, party, policyId],
      );
      await db.query(
        `INSERT INTO asset_credit_requests(id,"driverId","assetKind",status) VALUES($1,$2,'phone','offered')`,
        [reqId, driver.userId],
      );
      await db.query(
        `INSERT INTO asset_credits(id,"driverId","assetKind",label,"principalMinor",status,terms,"policyVersion","validationReference","deliveryReference","assetReference","createdBy","mutationId","requestPayload","acceptedAt","activatedAt")
      VALUES($1,$2,'phone','Test',90000,'active','Local terms','zwanga-pro-v1','LOCAL','LOCAL',$1::uuid::text,$3,$4,'{}',now()-interval '2 days',now()-interval '1 day')`,
        [creditId, driver.userId, admin.userId, randomUUID()],
      );
      await db.query(
        `INSERT INTO pro_credit_contracts("creditId","requestId","productId","creditorId",snapshot,"termsHash",evaluation,"depositMinor","depositPaidMinor","deliveryState","mandateUntil")
      VALUES($1,$2,$3,$4,$5,'local','{}',10000,10000,'delivered',now()+interval '1 year')`,
        [
          creditId,
          reqId,
          productId,
          party,
          JSON.stringify({
            product: { kind: 'phone', supplierId: party },
            policy: {
              rules: {
                fixedPerTripMinor: '0',
                netIncomeBps: 500,
                commissionShareBps: 0,
              },
              version: 'local',
            },
          }),
        ],
      );
      await journal('wallet_clearing', 'deposit_liability', '10000');
      await db.query(
        'INSERT INTO wallet_accounts("userId",balance) VALUES($1,100)',
        [driver.userId],
      );
    });
    function journal(debit: string, credit: string, amount: string) {
      return new CreditLedgerService(store).journal(
        db.manager,
        { id: creditId, creditorId: party },
        randomUUID(),
        debit,
        credit,
        BigInt(amount),
        { purpose: 'isolated_test' },
      );
    }
    const returned = () =>
      delivery.execution(supplier, creditId, {
        ...openDto(),
        status: 'returned',
      });
    async function review() {
      const r = await returned();
      return r.financialReviewId!;
    }
    async function footprint() {
      return {
        credit: await db.query<Record<string, unknown>[]>(
          'SELECT "principalMinor","paidMinor",status FROM asset_credits WHERE id=$1',
          [creditId],
        ),
        wallet: await db.query<Record<string, unknown>[]>(
          'SELECT balance,"withdrawableBalance" FROM wallet_accounts WHERE "userId"=$1',
          [driver.userId],
        ),
        ledger: await db.query<Record<string, unknown>[]>(
          'SELECT id FROM pro_credit_journals ORDER BY id',
        ),
        entries: await db.query<Record<string, unknown>[]>(
          'SELECT id FROM asset_credit_entries ORDER BY id',
        ),
      };
    }
    it('atomically opens one review, alerts finance and keeps debt/payment unchanged on a supplier return and replay', async () => {
      const before = await footprint(),
        dto = { ...openDto(), status: 'returned' as const };
      const first = await delivery.execution(supplier, creditId, dto);
      expect(await delivery.execution(supplier, creditId, dto)).toEqual(first);
      expect(first.financialReviewId).toBeTruthy();
      expect(await footprint()).toEqual(before);
      const notices = await db.query<{ userId: string }[]>(
        `SELECT "userId" FROM notifications WHERE data->>'type'='zwanga_pro_refund_review'`,
      );
      expect(notices.map((n) => n.userId).sort()).toEqual(
        [admin.userId, accountant.userId].sort(),
      );
      expect((await service.list(admin, { limit: 25 })).items).toHaveLength(1);
      await expect(
        delivery.execution(supplier, creditId, {
          ...openDto(),
          status: 'returned',
        }),
      ).rejects.toMatchObject({ status: 409 });
    });
    it('rolls back the return and review when the transactional outbox fails', async () => {
      jest
        .spyOn(repo, 'alert')
        .mockRejectedValueOnce(new Error('isolated outbox failure'));
      await expect(returned()).rejects.toThrow('isolated outbox failure');
      expect((await store.contract(db.manager, creditId)).deliveryState).toBe(
        'delivered',
      );
      expect((await service.list(admin, { limit: 25 })).items).toEqual([]);
    });
    it('does not open a financial review for processing, but does for rejection', async () => {
      await db.query(
        `UPDATE pro_credit_contracts SET "deliveryState"='pending' WHERE "creditId"=$1`,
        [creditId],
      );
      expect(
        (
          await delivery.execution(supplier, creditId, {
            ...openDto(),
            status: 'processing',
          })
        ).financialReviewId,
      ).toBeNull();
      expect(
        (
          await delivery.execution(supplier, creditId, {
            ...openDto(),
            status: 'rejected',
          })
        ).financialReviewId,
      ).toBeTruthy();
    });
    it('enforces current persisted roles, never the actor role claim or a supplier/funder organization grant', async () => {
      const id = await review(),
        plain = await user('admin'),
        funder = await user('driver', 'funder', party);
      for (const actor of [plain, supplier, funder, driver]) {
        await expect(
          service.list({ ...actor, role: 'super_admin' }, { limit: 25 }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(service.detail(actor, id)).rejects.toMatchObject({
          status: 403,
        });
        await expect(
          service.propose(actor, id, proposal()),
        ).rejects.toMatchObject({ status: 403 });
      }
      const foreignParty = randomUUID();
      await db.query('INSERT INTO partner_organizations(id) VALUES($1)', [
        foreignParty,
      ]);
      const outsider = await user('driver', 'supplier', foreignParty);
      await expect(
        delivery.execution(outsider, creditId, {
          ...openDto(),
          status: 'returned',
        }),
      ).rejects.toMatchObject({ status: 403 });
    });
    it('exposes persisted finance permissions, with read-only auditors and independent decisions', async () => {
      const id = await review();
      const auditor = await user('admin', 'auditor');
      const collector = await user('admin', 'collector');
      const access = new CreditPartnersService(store);
      expect(await access.access(accountant)).toMatchObject({
        refundRead: true,
        refundWrite: true,
      });
      expect(await access.access(auditor)).toMatchObject({
        refundRead: true,
        refundWrite: false,
      });
      for (const actor of [supplier, collector, driver]) {
        expect(
          await access.access({ ...actor, role: 'super_admin' }),
        ).toMatchObject({ refundRead: false, refundWrite: false });
      }
      expect((await service.detail(auditor, id)).permissions).toEqual({
        canPropose: false,
        canReject: false,
        canApprove: false,
      });
      expect((await service.detail(admin, id)).permissions).toEqual({
        canPropose: true,
        canReject: false,
        canApprove: false,
      });
      await service.propose(admin, id, proposal());
      expect((await service.detail(admin, id)).permissions.canApprove).toBe(
        false,
      );
      expect((await service.detail(accountant, id)).permissions).toEqual({
        canPropose: true,
        canReject: true,
        canApprove: true,
      });
      await db.query(`UPDATE users SET "isActive"=false WHERE id=$1`, [
        admin.userId,
      ]);
      expect((await service.detail(accountant, id)).permissions).toEqual({
        canPropose: true,
        canReject: true,
        canApprove: false,
      });
    });
    it('exposes stale proposals as non-approvable and excludes borrower and return author even with finance grants', async () => {
      const id = await review();
      for (const actor of [driver, supplier])
        await db.query(
          `INSERT INTO pro_credit_grants("userId",role,"grantedBy") VALUES($1,'accountant',$2)`,
          [actor.userId, admin.userId],
        );
      await service.propose(admin, id, proposal());
      expect((await service.detail(driver, id)).permissions).toEqual({
        canPropose: false,
        canReject: false,
        canApprove: false,
      });
      expect((await service.detail(supplier, id)).permissions).toEqual({
        canPropose: true,
        canReject: false,
        canApprove: false,
      });
      await db.query(
        `UPDATE pro_credit_contracts SET "scheduleVersion"="scheduleVersion"+1 WHERE "creditId"=$1`,
        [creditId],
      );
      expect(await service.detail(accountant, id)).toMatchObject({
        proposalStale: true,
        permissions: { canPropose: true, canReject: true, canApprove: false },
      });
    });
    it('requires a distinct reviewer and records approval without executing or releasing the hold', async () => {
      const id = await review(),
        before = await footprint();
      const r = await service.propose(admin, id, proposal());
      await expect(
        service.decide(admin, id, decision(r.proposalId!)),
      ).rejects.toMatchObject({ status: 409 });
      const dto = decision(r.proposalId!);
      const result = await service.decide(accountant, id, dto);
      expect(result.status).toBe('approved_pending_execution');
      expect(result.financialExecution).toBe(false);
      expect(await service.decide(accountant, id, dto)).toEqual(result);
      expect(await footprint()).toEqual(before);
      expect((await store.contract(db.manager, creditId)).deliveryState).toBe(
        'returned',
      );
      expect((await service.list(admin, { limit: 25 })).items[0].status).toBe(
        'approved_pending_execution',
      );
      const wallet = new CreditWalletPaymentsService(
        store,
        new CreditCatalogService(store),
        new CreditLedgerService(store),
      );
      await expect(
        wallet.wallet(driver.userId, creditId, {
          mutationId: randomUUID(),
          purpose: 'repayment',
          amountMinor: '10',
        }),
      ).rejects.toMatchObject({ status: 409 });
    });
    it('forbids the beneficiary and the return initiator from approving, even with a finance grant', async () => {
      const id = await review();
      for (const actor of [driver, supplier])
        await db.query(
          'INSERT INTO pro_credit_grants("userId",role,"grantedBy") VALUES($1,\'manager\',$2)',
          [actor.userId, admin.userId],
        );
      await expect(
        service.propose(driver, id, proposal()),
      ).rejects.toMatchObject({ status: 409 });
      const r = await service.propose(admin, id, proposal());
      for (const actor of [driver, supplier])
        await expect(
          service.decide(actor, id, decision(r.proposalId!)),
        ).rejects.toMatchObject({ status: 409 });
      await expect(
        db.query(
          `INSERT INTO pro_credit_refund_decisions("proposalId","decidedBy",decision,reason) VALUES($1,$2,'approve',$3)`,
          [r.proposalId, admin.userId, reason],
        ),
      ).rejects.toThrow('PRO_REFUND_DISTINCT_REVIEWER_REQUIRED');
    });
    it('excludes platform subsidies and commercial discounts from the refundable borrower amount', async () => {
      const id = await review();
      await journal(
        'platform_commission_allocation',
        'credit_receivable',
        '20000',
      );
      await journal('commercial_discount', 'credit_receivable', '30000');
      const d = await service.detail(admin, id);
      expect(d.snapshot.borrowerPaidMinor).toBe('10000');
      await expect(
        service.propose(admin, id, { ...proposal(), refundMinor: '10010' }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.propose(admin, id, { ...proposal(), debtReliefMinor: '90010' }),
      ).rejects.toMatchObject({ status: 409 });
      await journal('deposit_liability', 'wallet_clearing', '1000');
      expect((await service.detail(admin, id)).snapshot.borrowerPaidMinor).toBe(
        '9000',
      );
    });
    it('invalidates an old proposal after a new journal, even when net balances do not change', async () => {
      const id = await review(),
        r = await service.propose(admin, id, proposal());
      await journal('wallet_clearing', 'credit_receivable', '10');
      await journal('credit_receivable', 'wallet_clearing', '10');
      expect((await service.detail(admin, id)).proposalStale).toBe(true);
      await expect(
        service.decide(accountant, id, decision(r.proposalId!)),
      ).rejects.toMatchObject({ status: 409 });
      const replacement = await service.propose(admin, id, proposal(1));
      expect(
        (
          await service.decide(
            accountant,
            id,
            decision(replacement.proposalId!, 2),
          )
        ).status,
      ).toBe('approved_pending_execution');
      expect(
        (await service.history(admin, id, { limit: 25 })).items,
      ).toHaveLength(2);
    });
    it('rechecks grant revocations on idempotent replay and before approving another person’s proposal', async () => {
      const id = await review(),
        dto = proposal();
      const r = await service.propose(accountant, id, dto);
      await db.query(
        'UPDATE pro_credit_grants SET enabled=false WHERE "userId"=$1',
        [accountant.userId],
      );
      await expect(service.propose(accountant, id, dto)).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        service.decide(admin, id, decision(r.proposalId!)),
      ).rejects.toMatchObject({ status: 403 });
      await db.query(
        'UPDATE pro_credit_grants SET enabled=true WHERE "userId"=$1',
        [accountant.userId],
      );
      const approval = decision(r.proposalId!);
      await service.decide(admin, id, approval);
      await db.query('UPDATE users SET "isActive"=false WHERE id=$1', [
        admin.userId,
      ]);
      await expect(service.decide(admin, id, approval)).rejects.toMatchObject({
        status: 403,
      });
    });
    it('serializes conflicting proposals and decisions without duplicate approval', async () => {
      const id = await review();
      const proposals = await Promise.allSettled([
        service.propose(admin, id, proposal()),
        service.propose(admin, id, proposal()),
      ]);
      expect(proposals.filter((p) => p.status === 'fulfilled')).toHaveLength(1);
      const r = (await service.detail(admin, id)).review;
      const approvals = await Promise.allSettled([
        service.decide(accountant, id, decision(r.proposalId!)),
        service.decide(accountant, id, decision(r.proposalId!)),
      ]);
      expect(approvals.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
      expect(
        await db.query('SELECT "proposalId" FROM pro_credit_refund_decisions'),
      ).toHaveLength(1);
    });
    it('rejects or supersedes proposals without losing the immutable evidence', async () => {
      const id = await review(),
        r = await service.propose(admin, id, proposal());
      const rejected = await service.decide(accountant, id, {
        ...decision(r.proposalId!),
        decision: 'reject',
      });
      expect(rejected.status).toBe('open');
      const replacement = await service.propose(admin, id, {
        ...proposal(2),
        refundMinor: '0',
        debtReliefMinor: '0',
      });
      await expect(
        service.decide(accountant, id, decision(r.proposalId!, 3)),
      ).rejects.toMatchObject({ status: 409 });
      await service.decide(
        accountant,
        id,
        decision(replacement.proposalId!, 3),
      );
      await expect(
        db.query(
          `UPDATE pro_credit_refund_proposals SET reason='changed reason' WHERE id=$1`,
          [r.proposalId],
        ),
      ).rejects.toThrow('ZWANGA_PRO_IMMUTABLE');
      await expect(
        db.query(
          'DELETE FROM pro_credit_refund_decisions WHERE "proposalId"=$1',
          [r.proposalId],
        ),
      ).rejects.toThrow('ZWANGA_PRO_IMMUTABLE');
      await expect(service.propose(admin, id, proposal(4))).rejects.toMatchObject({ status: 409 });
      expect(
        (await service.history(admin, id, { limit: 25 })).items,
      ).toHaveLength(2);
    });
    it('lists legacy returns and opens their review only through a controlled idempotent operation', async () => {
      await db.query(
        `UPDATE pro_credit_contracts SET "deliveryState"='returned' WHERE "creditId"=$1`,
        [creditId],
      );
      expect(
        (await service.backlog(admin, { limit: 25 })).items.map((c) => c.id),
      ).toContain(creditId);
      const before = await footprint();
      const r = await service.open(admin, creditId, openDto());
      expect((await service.open(admin, creditId, openDto())).id).toBe(r.id);
      expect(r.source).toBe('backfill');
      expect((await service.backlog(admin, { limit: 25 })).items).toHaveLength(
        0,
      );
      expect(await footprint()).toEqual(before);
    });
    it('validates HTTP authentication, UUIDs, bounded pages and decision payloads', async () => {
      const id = await review(),
        base = '/zwanga-pro/admin/refund-reviews';
      await request(url).get(base).expect(401);
      await request(url)
        .get(base)
        .set('x-test-actor', supplier.userId)
        .expect(403);
      for (const q of ['limit=0', 'limit=101', 'limit=1.5', 'after=bad'])
        await request(url)
          .get(`${base}?${q}`)
          .set('x-test-actor', admin.userId)
          .expect(400);
      await request(url)
        .get(`${base}/bad`)
        .set('x-test-actor', admin.userId)
        .expect(400);
      for (const payload of [
        { ...proposal(), refundMinor: 100 },
        { ...proposal(), refundMinor: '-10' },
        { ...proposal(), expectedRevision: '0' },
        { ...proposal(), execute: true },
        { ...proposal(), reason: ' '.repeat(15) },
      ])
        await request(url)
          .post(`${base}/${id}/proposals`)
          .set('x-test-actor', admin.userId)
          .send(payload)
          .expect(400);
      await request(url)
        .post(`${base}/${id}/proposals`)
        .set('x-test-actor', admin.userId)
        .send(proposal())
        .expect(201);
      const page = await service.history(admin, id, { limit: 1 });
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBeNull();
      await request(url)
        .get(`${base}/${id}/proposals`)
        .set('x-test-actor', accountant.userId)
        .expect('Cache-Control', 'no-store')
        .expect(200);
    });
    async function earning() {
      const tripId = randomUUID(),
        bookingId = randomUUID(),
        id = randomUUID();
      await db.query('INSERT INTO trips(id,"driverId") VALUES($1,$2)', [
        tripId,
        driver.userId,
      ]);
      await db.query('INSERT INTO bookings(id,"tripId") VALUES($1,$2)', [
        bookingId,
        tripId,
      ]);
      await db.query(
        `INSERT INTO driver_earnings(id,"driverId","bookingId","tripId","grossAmount","netAmount","commissionAmount") VALUES($1,$2,$3,$4,1000,900,100)`,
        [id, driver.userId, bookingId, tripId],
      );
      return id;
    }
    it('keeps already collected repayments intact when the return follows collection', async () => {
      await worker.process(await earning());
      const c = await store.contract(db.manager, creditId);
      expect(BigInt(c.paidMinor)).toBeGreaterThan(0n);
      const before = await footprint(),
        id = await review();
      const detail = await service.detail(admin, id);
      expect(detail.snapshot.borrowerPaidMinor).toBe(
        (10000n + BigInt(c.paidMinor)).toString(),
      );
      expect(await footprint()).toEqual(before);
    });
    it('deduplicates proposal retries and rejects reuse with different content', async () => {
      const id = await review(),
        dto = proposal();
      const first = await service.propose(admin, id, dto);
      expect(await service.propose(admin, id, dto)).toEqual(first);
      await expect(
        service.propose(admin, id, { ...dto, refundMinor: '0' }),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        (await service.history(admin, id, { limit: 25 })).items,
      ).toHaveLength(1);
      expect(
        await db.query(
          `SELECT id FROM notifications WHERE "eventKey" LIKE 'pro:refund-review:proposed:%'`,
        ),
      ).toHaveLength(2);
    });
    it('retains a visible case even if there is currently no active finance recipient', async () => {
      await db.query(
        'UPDATE users SET "isActive"=false WHERE id=ANY($1::uuid[])',
        [[admin.userId, accountant.userId]],
      );
      const id = await review();
      expect(
        await db.query(
          `SELECT id FROM notifications WHERE data->>'type'='zwanga_pro_refund_review'`,
        ),
      ).toHaveLength(0);
      await db.query('UPDATE users SET "isActive"=true WHERE id=$1', [
        accountant.userId,
      ]);
      expect((await service.list(accountant, { limit: 25 })).items[0].id).toBe(
        id,
      );
    });
    it('rechecks finance access after a lock wait, before writing a proposal', async () => {
      const id = await review(),
        lock = store.driverLock.bind(store) as CreditStore['driverLock'];
      jest
        .spyOn(store, 'driverLock')
        .mockImplementationOnce(async (...args) => {
          await lock(...args);
          await db.query(
            'UPDATE pro_credit_grants SET enabled=false WHERE "userId"=$1',
            [accountant.userId],
          );
        });
      await expect(
        service.propose(accountant, id, proposal()),
      ).rejects.toMatchObject({ status: 403 });
      expect(
        (await service.history(admin, id, { limit: 25 })).items,
      ).toHaveLength(0);
    });
    it('paginates the immutable proposal history without duplicates or omissions', async () => {
      const id = await review();
      for (let revision = 0; revision < 3; revision++)
        await service.propose(admin, id, proposal(revision));
      const ids: string[] = [];
      let after: string | undefined;
      do {
        const page = await service.history(admin, id, { limit: 1, after });
        ids.push(...page.items.map((p) => p.id));
        after = page.nextCursor ?? undefined;
      } while (after);
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
    });
    it('does not collect from a contract returned while a worker had selected its old state', async () => {
      const id = await earning();
      const original = store.contract.bind(store) as CreditStore['contract'];
      jest
        .spyOn(store, 'contract')
        .mockImplementation(async (m, cid, did, lock) => {
          // Simulate an old API writer committing after the worker's candidate SELECT.
          if (lock)
            await db.query(
              `UPDATE pro_credit_contracts SET "deliveryState"='returned' WHERE "creditId"=$1`,
              [cid],
            );
          return original(m, cid, did, lock);
        });
      await worker.process(id);
      expect((await store.contract(db.manager, creditId)).paidMinor).toBe('0');
      expect(
        await db.query('SELECT * FROM pro_credit_allocations'),
      ).toHaveLength(0);
    });
    it('serializes a real return before collection using the driver/credit lock order', async () => {
      const id = await earning();
      let entered!: () => void, release!: () => void;
      const reached = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const original = repo.alert.bind(
        repo,
      ) as CreditRefundReviewRepository['alert'];
      jest.spyOn(repo, 'alert').mockImplementationOnce(async (...args) => {
        entered();
        await gate;
        return original(...args);
      });
      const returning = returned();
      await reached;
      const collecting = worker.process(id);
      try {
        // Observe the blocked transaction rather than assuming timing from a sleep.
        let blocked = false;
        for (let i = 0; i < 80; i++) {
          const rows = await db.query<{ n: string }[]>(
            `SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM users WHERE id=$1 FOR UPDATE%'`,
          );
          if (Number(rows[0].n) > 0) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
      } finally {
        release();
        await Promise.all([returning, collecting]);
      }
      expect((await store.contract(db.manager, creditId)).paidMinor).toBe('0');
      expect((await service.list(admin, { limit: 25 })).items).toHaveLength(1);
    });
  },
);
