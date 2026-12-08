import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { DiditAdminReview1780000156000 } from '../../database/migrations/1780000156000-DiditAdminReview';
import { KycReviewRepository } from './kyc-review.repository';

const bin = process.env.KYC_REVIEW_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'Didit arbitration durable leases on isolated PostgreSQL',
  () => {
    let cluster: IsolatedPostgres,
      db: DataSource,
      repository: KycReviewRepository;
    const user = randomUUID(),
      admin = randomUUID(),
      kyc = randomUUID(),
      session = randomUUID();
    beforeAll(async () => {
      cluster = new IsolatedPostgres(bin!);
      db = await cluster.start();
      await db.query(
        'CREATE EXTENSION "uuid-ossp"; CREATE TABLE users(id uuid PRIMARY KEY); CREATE TABLE kyc_documents(id uuid PRIMARY KEY);',
      );
      await db.transaction((m) =>
        new DiditAdminReview1780000156000().up(m.queryRunner!),
      );
      repository = new KycReviewRepository(db, {} as any);
    }, 90000);
    afterAll(async () => {
      await cluster?.stop();
    });
    beforeEach(async () => {
      await db.query(
        'TRUNCATE kyc_admin_review_access, kyc_admin_decisions, kyc_documents, users',
      );
      await db.query('INSERT INTO users(id) VALUES ($1),($2)', [user, admin]);
      await db.query('INSERT INTO kyc_documents(id) VALUES ($1)', [kyc]);
    });
    const insert = async (id = randomUUID()) => {
      await db.query(
        `INSERT INTO kyc_admin_decisions(id,"kycId","userId","adminId","sessionId",approved,reason,fingerprint,"reviewVersion") VALUES($1,$2,$3,$4,$5,true,'Synthetic identity check',$6,$6)`,
        [id, kyc, user, admin, session, 'a'.repeat(64)],
      );
      return id;
    };
    it('allows one open decision per dossier and one lease winner across replicas', async () => {
      const id = await insert();
      await expect(insert()).rejects.toMatchObject({ code: '23505' });
      const claims = (
        await Promise.all(Array.from({ length: 4 }, () => repository.claim(id)))
      ).filter(Boolean);
      expect(claims).toHaveLength(1);
      expect(claims[0]!.attempts).toBe(1);
      await repository.markProviderAttempt(claims[0]!);
      expect(
        (await repository.operation(id))!.providerAttemptedAt,
      ).toBeTruthy();
    });
    it('rejects stale lease writes and preserves the first provider attempt across retries', async () => {
      const id = await insert();
      const first = (await repository.claim(id))!;
      await repository.markProviderAttempt(first);
      const stamp = (await repository.operation(id))!.providerAttemptedAt;
      await db.query(
        `UPDATE kyc_admin_decisions SET "leaseUntil"=now()-interval '1 second' WHERE id=$1`,
        [id],
      );
      const second = (await repository.claim(id))!;
      await expect(repository.markProviderAttempt(first)).rejects.toThrow();
      await repository.defer(first, 'STALE', false);
      expect((await repository.operation(id))!.leaseToken).toBe(
        second.leaseToken,
      );
      await repository.markProviderAttempt(second);
      expect((await repository.operation(id))!.providerAttemptedAt).toEqual(
        stamp,
      );
    });
    it('cancels a stale review before any provider write, permitting a fresh decision', async () => {
      const id = await insert(),
        op = (await repository.claim(id))!;
      await repository.defer(op, 'KYC_REVIEW_CHANGED', false);
      expect((await repository.operation(id))!.state).toBe('cancelled');
      await expect(insert()).resolves.toBeDefined();
    });
    it('never cancels a decision whose provider outcome may be unknown', async () => {
      const id = await insert(),
        op = (await repository.claim(id))!;
      await repository.markProviderAttempt(op);
      await repository.defer(op, 'DIDIT_RECONCILIATION_REQUIRED', false);
      expect((await repository.operation(id))!.state).toBe('blocked');
      await expect(insert()).rejects.toMatchObject({ code: '23505' });
      await repository.retry(kyc, id);
      expect((await repository.operation(id))!.state).toBe('pending');
    });
    it('does not leave an exhausted crashed lease processing forever', async () => {
      const id = await insert();
      await db.query(
        `UPDATE kyc_admin_decisions SET state='processing',attempts=8,"leaseToken"=$2,"leaseUntil"=now()-interval '1 second' WHERE id=$1`,
        [id, randomUUID()],
      );
      expect(await repository.due()).toEqual([]);
      expect((await repository.operation(id))!.state).toBe('blocked');
    });
    it('retains journal evidence when a referenced account is removed', async () => {
      const id = await insert();
      await repository.audit(kyc, admin, 'read');
      await db.query('DELETE FROM users WHERE id=$1', [admin]);
      expect((await repository.operation(id))!.adminId).toBeNull();
      expect(await repository.history(kyc)).toHaveLength(1);
    });
  },
);
