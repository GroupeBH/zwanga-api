import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { proFixture } from './pro-credit-fixture';

/** Disposable DB only. Real Pro migrations plus the columns queried from other modules. */
export async function financialStatementsFixture(db: DataSource) {
  await proFixture(db);
  await db.query(`
    ALTER TABLE bookings ADD "cashCommissionTokenValue" numeric,ADD "droppedOffAt" timestamp,
      ADD "firstTripSubsidyApplied" boolean DEFAULT false,ADD "zwangaSubsidyAmount" numeric DEFAULT 0,ADD "createdAt" timestamp DEFAULT now();
    ALTER TABLE wallet_ledger_entries ADD "createdAt" timestamp DEFAULT now(),ADD "paymentTransactionId" uuid;
    ALTER TABLE wallet_ledger_entries DROP CONSTRAINT "CHK_wallet_ledger_type";
    CREATE TABLE payment_transactions(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),purpose text,"relatedEntityId" text,
      amount numeric,"tokenQuantity" numeric,currency text DEFAULT 'CDF',status text DEFAULT 'succeeded',"paidAt" timestamp,"createdAt" timestamp DEFAULT now());
    CREATE TABLE pawapay_refunds(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),amount numeric,currency text,status text,"completedAt" timestamp);
    CREATE TABLE cash_commissions("bookingId" uuid,"commissionAmount" numeric,"moneyPerToken" numeric,"debtTokens" numeric,state text);
    CREATE TABLE driver_cash_exception_trips("tripId" uuid,"penaltyAmount" numeric,"moneyPerToken" numeric,"confirmedAt" timestamptz);
    CREATE TABLE welcome_bonus_grants("userId" uuid,amount numeric,"createdAt" timestamptz);
    CREATE TABLE referral_rewards(id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),"sourceCurrency" text,"rewardAmount" numeric,"sourceMoneyPerToken" numeric,
      status text,"createdAt" timestamp,"reversedAt" timestamp);
    CREATE TABLE referral_ledger_entries("amountTokens" numeric,bucket text,type text,"rewardId" uuid,"createdAt" timestamp);
    CREATE TABLE pro_service_ledger("caseId" uuid,kind text,"amountMinor" bigint,currency text,"createdAt" timestamptz);
  `);
  const [user] = await db.query<
    { id: string }[]
  >(`INSERT INTO users("firstName","lastName",phone,"isActive",status)
    VALUES('PRIVATE','NOT_FOR_REPORT','+243000000001',false,'deleted') RETURNING id`);
  const [account] = await db.query<{ id: string }[]>(
    'INSERT INTO wallet_accounts("userId") VALUES($1) RETURNING id',
    [user.id],
  );
  const at = '2026-11-15T12:00:00Z',
    old = '2026-10-15T12:00:00Z';
  await db.query(
    `INSERT INTO bookings("cashCommissionTokenValue","createdAt") VALUES (25,'2026-09-01Z'),(10,'2026-11-01Z')`,
  );
  const [booking] = await db.query<{ id: string }[]>(
    `INSERT INTO bookings("tripId","cashReceivedAt","cashCommissionTokenValue","firstTripSubsidyApplied","zwangaSubsidyAmount")
    VALUES($1,$2,10,true,7500) RETURNING id`,
    [randomUUID(), at],
  );
  await db.query(
    `INSERT INTO driver_earnings("driverId","bookingId","tripId","grossAmount","commissionAmount","netAmount","createdAt") VALUES($1,$2,$3,2000,200,1800,$4)`,
    [user.id, booking.id, randomUUID(), at],
  );
  await db.query(
    `INSERT INTO cash_commissions VALUES($1,100,10,4,'captured'),($2,999999,10,999999,'captured')`,
    [booking.id, randomUUID()],
  );
  const penaltyTrip = randomUUID();
  await db.query(
    `INSERT INTO driver_cash_exception_trips VALUES($1,3000,10,$2)`,
    [penaltyTrip, at],
  );
  const topUp = randomUUID(),
    duplicateBooking = randomUUID();
  await db.query(
    `INSERT INTO payment_transactions(id,purpose,"relatedEntityId",amount,"tokenQuantity","paidAt","createdAt") VALUES
    ($1,'wallet_top_up',NULL,1000,100,$2,$2),
    (uuid_generate_v4(),'trip_booking',$3,500,NULL,$4,$4),
    (uuid_generate_v4(),'trip_booking',$3,500,NULL,$2,$2),
    (uuid_generate_v4(),'trip_booking',$5,1000,NULL,$2,$2),
    (uuid_generate_v4(),'subscription_pro',NULL,900,NULL,$2,$2),
    (uuid_generate_v4(),'generic',NULL,40,NULL,$2,$2),
    (uuid_generate_v4(),'driver_payout',NULL,300,NULL,$2,$2),
    (uuid_generate_v4(),'referral_payout',NULL,80,NULL,$2,$2),
    (uuid_generate_v4(),'wallet_payout',NULL,100,NULL,$2,$2),
    (uuid_generate_v4(),'admin_payout',NULL,50,NULL,$2,$2)`,
    [topUp, at, duplicateBooking, old, booking.id],
  );
  await db.query(
    `INSERT INTO payment_transactions(purpose,amount,currency,"paidAt","createdAt") VALUES('generic',50,'USD',$1,$1)`,
    [at],
  );
  await db.query(
    `INSERT INTO pawapay_refunds(amount,currency,status,"completedAt") VALUES(120,'CDF','completed',$1),(5,'USD','completed',$1),(999,'CDF','pending',$1)`,
    [at],
  );
  await db.query(
    `INSERT INTO pro_service_ledger VALUES($1,'deposit',50000,'CDF',$2),($1,'funding',100000,'CDF',$2),($1,'repayment',20000,'CDF',$2)`,
    [randomUUID(), at],
  );
  await db.query(
    `INSERT INTO welcome_bonus_grants VALUES($1,10,$2),($3,2,$4)`,
    [user.id, at, randomUUID(), old],
  );
  for (const [type, amount, purchased, relatedType, relatedId, paymentId] of [
    ['top_up', 100, 100, null, null, topUp],
    ['loyalty_reward', 10, 0, 'welcome_bonus', null, null],
    ['loyalty_reward', 3, 0, 'trip_loyalty_base', null, null],
    ['subscription_reward', 25, 0, null, null, null],
    ['subscription_payment', -20, -20, null, null, null],
    ['admin_adjustment', 5, 0, null, null, null],
    ['cash_penalty', -50, -50, 'cash_exception_trip', penaltyTrip, null],
  ])
    await db.query(
      `INSERT INTO wallet_ledger_entries("accountId","userId","accountType",type,amount,"withdrawableAmount","balanceAfter",currency,"relatedEntityType","relatedEntityId","paymentTransactionId","createdAt")
    VALUES($1,$2,'points',$3,$4,$5,1000,'CDF',$6,$7,$8,$9)`,
      [
        account.id,
        user.id,
        type,
        amount,
        purchased,
        relatedType,
        relatedId,
        paymentId,
        at,
      ],
    );
  await db.query(
    `UPDATE wallet_accounts SET balance=73,"withdrawableBalance"=30 WHERE id=$1`,
    [account.id],
  );
  await db.query(
    `INSERT INTO referral_rewards("sourceCurrency","rewardAmount",status,"createdAt","reversedAt") VALUES('CDF',100,'available',$1,NULL),('CDF',20,'reversed',$2,$1),('USD',999,'available',$1,NULL)`,
    [at, old],
  );
  await db.query(
    `INSERT INTO referral_ledger_entries VALUES(2,'available','attribution_bonus',NULL,$1),(8,'pending','reward_pending',NULL,$1),(-3,'available','withdrawal_reserved',NULL,$1),(3,'reserved','withdrawal_reserved',NULL,$1)`,
    [at],
  );
  const credits: string[] = [];
  for (const policy of ['asset-credit-v2', 'zwanga-pro-v1']) {
    const [credit] = await db.query<{ id: string }[]>(
      `INSERT INTO asset_credits("driverId","assetKind",label,"principalMinor",terms,"validationReference","createdBy","mutationId","requestPayload","policyVersion",
      "cashPriceMinor","creditFeeMinor","costDisclosureVersion","installmentCount","installmentPeriod",status,"acceptedAt","activatedAt","deliveryReference","assetReference")
      VALUES($1,'phone','Fixture',100000,'Fixture','Fixture',$1,$2::uuid,'{}',$3,80000,20000,'asset-credit-cost-v1',2,'week','active','2026-10-01Z','2026-10-01Z','Fixture',($2::uuid)::text) RETURNING id`,
      [user.id, randomUUID(), policy],
    );
    credits.push(credit.id);
  }
  await db.query(
    `INSERT INTO asset_credit_entries("creditId","driverId","bookingId",kind,"amountMinor","sourceKey","createdAt") VALUES
    ($1,$2,$3,'trip_earning',10000,$4,$5),($1,$2,$3,'reversal',-2000,$4,$5),($6,$2,$3,'trip_earning',5000,'pro-fixture',$5),($6,$2,NULL,'discount',1000,'discount-fixture',$5)`,
    [
      credits[0],
      user.id,
      booking.id,
      `trip_earning:${booking.id}`,
      at,
      credits[1],
    ],
  );
  const [org] = await db.query<{ id: string }[]>(
    `INSERT INTO partner_organizations DEFAULT VALUES RETURNING id`,
  );
  await db.query(
    `INSERT INTO pro_credit_parties("organizationId",supplier,funder,operator,enabled,"authorizationReference","validatedBy") VALUES($1,true,true,true,true,'Fixture',$2)`,
    [org.id, user.id],
  );
  for (const [debit, credit, amount] of [
    ['driver_payable', 'credit_receivable', 1500],
    ['cash', 'deposit_liability', 2000],
    ['inventory', 'supplier_payable', 7000],
  ]) {
    await db.query(
      `INSERT INTO pro_credit_journals("creditId","creditorId",currency,"sourceKey","debitAccount","creditAccount","amountMinor",detail,"createdAt") VALUES($1,$2,'CDF',$3,$4,$5,$6,'{}',$7)`,
      [credits[1], org.id, randomUUID(), debit, credit, amount, at],
    );
  }
  return {
    userId: user.id,
    accountId: account.id,
    bookingId: booking.id,
    credits,
    at,
  };
}
