// Read-only characterization probes, not a release gate or proof of SQL concurrency.
// Source methods run against explicit in-memory doubles. No .env, network or database.
// PASS can mean a known defect was reproduced. After fixing it, replace that probe
// with a normal regression test. Run sequentially with Node 24, --max-old-space-size=128.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
const evidence = new Map();
class AuditException extends Error {}
const common = Object.fromEntries(['BadRequestException', 'ConflictException', 'NotFoundException', 'ForbiddenException'].map(k => [k, AuditException]));
function source(file) {
  const content = fs.readFileSync(path.join(root, file), 'utf8');
  evidence.set(file, crypto.createHash('sha256').update(content).digest('hex'));
  return ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
}
function evaluate(code, globals = {}, dependencies = {}) {
  const exports = {};
  const js = ts.transpileModule(code, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    experimentalDecorators: true, emitDecoratorMetadata: false,
  } }).outputText;
  vm.runInNewContext(js, { exports, Date, ...common, ...globals, require(name) {
    if (name === '@nestjs/common') return common;
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unapproved dependency: ${name}`);
  } }, { timeout: 3000 });
  return exports;
}
function unit(file, dependencies = {}) { return evaluate(source(file).text, {}, dependencies); }
function enums(file) { const ast = source(file); return evaluate(ast.statements.filter(ts.isEnumDeclaration).map(n => n.getText(ast)).join('\n')); }
function constants(file, names) {
  const ast = source(file);
  const declarations = ast.statements.filter(ts.isVariableStatement).flatMap(n => [...n.declarationList.declarations]);
  return evaluate(names.map(name => { const declaration = declarations.find(n => n.name.getText(ast) === name); assert.ok(declaration, name);
    return `export const ${declaration.getText(ast)};`; }).join('\n'));
}
function methods(file, className, names, globals = {}) {
  const ast = source(file);
  const declaration = ast.statements.find(n => ts.isClassDeclaration(n) && n.name.text === className);
  assert.ok(declaration, className);
  const members = names.map(name => {
    const member = declaration.members.find(n => ts.isMethodDeclaration(n) && n.name.getText(ast) === name);
    assert.ok(member, name);
    return member.getText(ast);
  });
  return evaluate(`export class AuditTarget { ${members.join('\n')} }`, globals).AuditTarget;
}
let passed = 0;
async function check(name, work) { await work(); passed++; console.log(`PASS ${name}`); }
async function main() {
  // N5/N17 now have executable provider-proof, HTTP and isolated SQL regressions.
  // Do not keep reporting their previous vulnerable behavior as a passing probe.
  console.log('N5/N17 moved to flexpay-deposit-recovery, payment-reconciliation and payment-recovery.postgres regression coverage.');
  // N3's three former defect characterizations were replaced by real regression
  // tests: passenger-interruption-{evidence,fare}.spec.ts and destination-recovery-postgres.spec.ts.
  console.log('N3 moved to Jest/PostgreSQL regression coverage; not counted as an open-defect probe.');
  const money = unit('src/financing/shared/money.ts');
  const activationPolicy = unit('src/financing/contracts/credit-activation.policy.ts');
  const schedules = unit('src/financing/schedules/installment-schedule.policy.ts');
  const Contract = methods('src/financing/contracts/credit-contracts.service.ts', 'CreditContractsService', ['activate'], { ...money, ...schedules, ...activationPolicy });
  for (const [kind, deliveryState, allowBeforeDelivery, accepted] of [
    ['document', 'returned', true, false],
    ['document', 'rejected', true, false],
    ['document', 'returned', false, false],
    ['equipment', 'returned', true, false],
    ['document', 'pending', true, true],
  ]) {
    await check(`N44 regression activation ${kind}/${deliveryState}/advance=${allowBeforeDelivery} accepted=${accepted}`, async () => {
      const queries = [];
      const contract = { id: 'audit-credit', driverId: 'audit-driver', creditorId: 'audit-creditor',
        status: 'accepted', depositPaidMinor: '0', depositMinor: '0', paidMinor: '0', principalMinor: '100000',
        mandateUntil: '2029-01-01T00:00:00Z', deliveryState,
        snapshot: { product: { kind, priceMinor: '100000', feeMinor: '0' }, policy: { rules: { allowBeforeDelivery } }, installments: 3, period: 'month' } };
      const manager = { query: async (sql, args) => { queries.push({ sql, args }); return sql.startsWith('SELECT * FROM pro_credit_products') ? [{}] : []; } };
      const service = new Contract();
      service.store = { mutation: async (_a, _i, _op, _p, work) => work(manager), contract: async () => contract,
        authorize: async () => {}, driverLock: async () => {}, creditLock: async () => {}, audit: async () => {}, notify: async () => {} };
      service.catalog = { gate: async () => {} };
      service.eligibility = { facts: async () => ({ activeDriver: true, kycApproved: true, overdue: false }) };
      const result = service.activate({ userId: 'audit-authorized-analyst' }, contract.id, 'audit-mutation');
      if (accepted) {
        assert.equal((await result).status, 'active');
        assert.ok(queries.some(q => q.sql.startsWith('UPDATE asset_credits')));
        assert.ok(queries.some(q => q.sql.includes('INSERT INTO pro_credit_journals')));
      } else {
        await assert.rejects(result, AuditException);
        assert.ok(!queries.some(q => q.sql.startsWith('UPDATE asset_credits')));
      }
    });
  }
  const config = unit('src/bookings/boarding-detection.config.ts');
  const alignment = unit('src/bookings/aligned-boarding-samples.ts');
  const boarding = unit('src/bookings/boarding-detection.ts', {
    './boarding-detection.config': config, './aligned-boarding-samples': alignment,
  });
  const now = new Date('2026-12-15T12:00:00Z');
  const sample = { latitude: -4.3, longitude: 15.3, recordedAt: now.toISOString(), accuracyMeters: 5, speedMetersPerSecond: 0, headingDegrees: 90 };
  const base = { now, stateCompatible: true, pickupLocation: sample, candidate: null, driverLocations: [sample], passengerLocations: [sample] };
  for (const [label, override, expected] of [
    ['future', { driverLocations: [{ ...sample, recordedAt: new Date(now.getTime() + 1000).toISOString() }] }, 'LOCATION_STALE'],
    ['stale', { driverLocations: [{ ...sample, recordedAt: new Date(now.getTime() - 11000).toISOString() }] }, 'LOCATION_STALE'],
    ['inaccurate', { passengerLocations: [{ ...sample, accuracyMeters: 100 }] }, 'GPS_ACCURACY_TOO_LOW'],
    ['incompatible state', { stateCompatible: false }, 'INVALID_STATE_TRANSITION'],
    ['missing passenger', { passengerLocations: [] }, 'LOCATION_MISSING'],
  ]) {
    await check(`boarding rejects ${label}`, () => {
      const result = boarding.evaluateBoardingDetection({ ...base, ...override });
      assert.equal(result.decision, 'REJECT'); assert.equal(result.rejectionReason, expected);
    });
  }
  await check('boarding proximity alone does not confirm pickup', () => {
    assert.equal(boarding.evaluateBoardingDetection(base).decision, 'OBSERVE');
  });
  for (const [phase, separation, expected] of [[0, 0, true], [4, 0, true], [4, 100, false]]) {
    await check(`boarding 50km/h phase=${phase}s separation=${separation}m confirms=${expected}`, () => {
      const drivers = [], passengers = []; let candidate = null, confirmed = false;
      for (let second = 0; second < 180; second += 4) {
        const position = { ...sample, longitude: 15.3 + Math.max(0, second - 16) * 13.89 / (111195 * Math.cos(-4.3 * Math.PI / 180)),
          recordedAt: new Date(now.getTime() + second * 1000).toISOString(), speedMetersPerSecond: second < 16 ? 0 : 13.89 };
        if (second % 8 === 0) drivers.push(position);
        if (second % 8 === phase) passengers.push({ ...position, latitude: position.latitude + separation / 111195 });
        const result = boarding.evaluateBoardingDetection({ ...base, now: new Date(now.getTime() + second * 1000), driverLocations: drivers.slice(-10),
          passengerLocations: passengers.slice(-10), candidate, allowCandidateAwayFromPickup: true });
        candidate = result.candidate;
        if (result.decision === 'CONFIRM') { confirmed = true; break; }
      }
      assert.equal(confirmed, expected);
    });
  }
  await check('N45 regression receipt claim includes inactive notifications and retains fifteen-minute delay', async () => {
    const file = 'src/notifications/notifications.service.ts';
    const receiptConstants = constants(file, ['EXPO_RECEIPT_DELAY_MS', 'EXPO_RECEIPT_WINDOW_MS', 'EXPO_RECEIPT_BATCH_SIZE', 'EXPO_TICKET_PREFIX', 'EXPO_RECEIPT_CHECKING', 'CRITICAL_NOTIFICATION_TYPES']);
    const Receipt = methods(file, 'NotificationService', ['claimExpoPushReceipts'], { ...receiptConstants,
      ...enums('src/notifications/entities/notification.entity.ts'), Notification: class {} });
    const clauses = [];
    const query = {};
    for (const name of ['where', 'andWhere', 'orderBy', 'addOrderBy', 'take', 'setLock', 'setOnLocked']) query[name] = (...args) => { clauses.push([name, ...args]); return query; };
    query.getMany = async () => [];
    const repository = { createQueryBuilder: () => query };
    const service = new Receipt();
    service.notificationRepository = { manager: { transaction: async work => work({ getRepository: () => repository }) } };
    await service.claimExpoPushReceipts();
    assert.equal(receiptConstants.EXPO_RECEIPT_DELAY_MS, 900000);
    assert.ok(!clauses.some(c => String(c[1]).includes('isActive')));
    assert.ok(clauses.some(c => c[1] === 'notification.updatedAt <= :receiptBefore'));
  });
  console.log('N46 moved to request-logging.spec.ts: real Nest/Winston pipeline and production console/file formats, in-memory transports only.');
  console.log(JSON.stringify({ passed, rssMiB: Math.round(process.memoryUsage().rss / 2**20), sources: Object.fromEntries(evidence), boundary: 'source methods with in-memory doubles; no SQL/provider/device/production validation' }));
}
main().catch(error => { console.error(error.name, error.message); process.exitCode = 1; });
