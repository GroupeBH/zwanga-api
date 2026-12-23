import { MigrationInterface, QueryRunner } from 'typeorm';

/** Review evidence only: never changes a debt, a wallet or a posted journal. */
export class CreditRefundReviews1780000168000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    if (!q.isTransactionActive)
      throw Error('Credit review requires a transaction');
    await q.query("SET LOCAL lock_timeout='5s'");
    await q.query("SET LOCAL statement_timeout='30s'");
    await q.query(`CREATE TABLE pro_credit_refund_reviews (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "creditId" uuid NOT NULL UNIQUE REFERENCES pro_credit_contracts("creditId"),
      "openedBy" uuid NOT NULL REFERENCES users(id),
      source text NOT NULL CHECK(source IN ('execution','backfill')),
      reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
      status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','proposed','approved_pending_execution')),
      revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
      "proposalId" uuid, "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CHECK(status='open' OR "proposalId" IS NOT NULL)
    );
    CREATE INDEX pro_refund_review_opener ON pro_credit_refund_reviews("openedBy");
    CREATE INDEX pro_refund_review_status ON pro_credit_refund_reviews(status,id);
    CREATE INDEX pro_contract_refund_backlog ON pro_credit_contracts("creditId")
      WHERE "deliveryState" IN ('returned','rejected');
    CREATE TABLE pro_credit_refund_proposals (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "reviewId" uuid NOT NULL REFERENCES pro_credit_refund_reviews(id),
      "proposedBy" uuid NOT NULL REFERENCES users(id),
      "refundMinor" bigint NOT NULL CHECK("refundMinor" BETWEEN 0 AND 1000000000000 AND "refundMinor"%10=0),
      "debtReliefMinor" bigint NOT NULL CHECK("debtReliefMinor" BETWEEN 0 AND 1000000000000 AND "debtReliefMinor"%10=0),
      currency text NOT NULL DEFAULT 'CDF' CHECK(currency='CDF'),
      reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
      snapshot jsonb NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(),
      UNIQUE("reviewId",id)
    );
    CREATE INDEX pro_refund_proposer ON pro_credit_refund_proposals("proposedBy");
    ALTER TABLE pro_credit_refund_reviews ADD CONSTRAINT pro_refund_current_proposal
      FOREIGN KEY(id,"proposalId") REFERENCES pro_credit_refund_proposals("reviewId",id);
    CREATE TABLE pro_credit_refund_decisions (
      "proposalId" uuid PRIMARY KEY REFERENCES pro_credit_refund_proposals(id),
      "decidedBy" uuid NOT NULL REFERENCES users(id),
      decision text NOT NULL CHECK(decision IN ('approve','reject')),
      reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
      "createdAt" timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX pro_refund_decider ON pro_credit_refund_decisions("decidedBy");
    CREATE TRIGGER pro_refund_proposal_immutable BEFORE UPDATE OR DELETE ON pro_credit_refund_proposals
      FOR EACH ROW EXECUTE FUNCTION zwanga_pro_immutable();
    CREATE TRIGGER pro_refund_decision_immutable BEFORE UPDATE OR DELETE ON pro_credit_refund_decisions
      FOR EACH ROW EXECUTE FUNCTION zwanga_pro_immutable();
    CREATE FUNCTION zwanga_pro_refund_distinct_reviewer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS(SELECT 1 FROM pro_credit_refund_proposals p
          JOIN pro_credit_refund_reviews r ON r.id=p."reviewId"
          JOIN asset_credits c ON c.id=r."creditId"
          WHERE p.id=NEW."proposalId" AND (NEW."decidedBy"=p."proposedBy"
            OR NEW."decidedBy"=r."openedBy" OR NEW."decidedBy"=c."driverId"))
        THEN RAISE EXCEPTION 'PRO_REFUND_DISTINCT_REVIEWER_REQUIRED'; END IF;
        RETURN NEW;
      END $$;
    CREATE TRIGGER pro_refund_distinct_reviewer BEFORE INSERT ON pro_credit_refund_decisions
      FOR EACH ROW EXECUTE FUNCTION zwanga_pro_refund_distinct_reviewer();`);
  }

  down(): Promise<void> {
    throw Error('Preserve review decisions; use a forward migration.');
  }
}
