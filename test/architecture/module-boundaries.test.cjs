const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const {
  parseModule,
  loadGraph,
  checkGraph,
} = require('../../scripts/architecture/module-boundaries.cjs');
const root = resolve(__dirname, '../..');
const {
  checkTransactionDependencies,
} = require('../../scripts/architecture/transaction-boundaries.cjs');

test('electronic payment use cases hide SQL and keep provider calls out of repositories', () => {
  const source = path => readFileSync(resolve(root, 'src/bookings', path), 'utf8');
  assert.doesNotMatch(source('payments/booking-payments.service.ts'), /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*(?:typeorm-|bookings\.service|bullmq))/);
  assert.doesNotMatch(source('repositories/booking-payment.repository.ts'), /\b(?:EntityManager|DataSource|QueryRunner|QueryBuilder)\b/);
  assert.doesNotMatch(source('repositories/typeorm-booking-payment.repository.ts'), /from\s+['"][^'"]*(?:payments\.service|notifications\.service|wallet\.service|bullmq)/);
});

test('awareness/confirmation effects and notification adapters cannot reintroduce SQL or facade cycles', () => {
  const source = path => readFileSync(resolve(root, 'src/bookings', path), 'utf8');
  for (const path of ['progression/ride-awareness.service.ts', 'progression/automatic-ride-effects.service.ts', 'notifications/ride-progress-notifications.service.ts']) {
    assert.doesNotMatch(source(path), /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*(?:typeorm-|bookings\.service|bullmq))/);
    assert.doesNotMatch(source(path), /\.transaction\(|@Cron/);
  }
  for (const name of ['ride-awareness', 'ride-notification']) {
    assert.doesNotMatch(source('repositories/' + name + '.repository.ts'), /\b(?:EntityManager|DataSource|QueryRunner|QueryBuilder)\b/);
    assert.doesNotMatch(source('repositories/typeorm-' + name + '.repository.ts'), /from\s+['"][^'"]*(?:notifications\.service|bookings\.service|payments|wallet|bullmq)/);
  }
  assert.doesNotMatch(source('repositories/typeorm-ride-notification.repository.ts'), /\.(?:update|save|delete|remove|transaction)\(/);
});

test('BullMQ shares schedule-free use cases; webhook controllers and cron adapters stay API-only', () => {
  const source = path => readFileSync(resolve(root, 'src', path), 'utf8');
  for (const path of ['sms-marketing/sms.delivery.ts', 'users/kyc-evidence/kyc-evidence.service.ts', 'users/profile-name/profile-name-review.service.ts', 'bookings/bookings.service.ts', 'app-updates/app-update-dispatch.service.ts', 'app-updates/installation-update-dispatch.service.ts', 'app-updates/app-update-jobs.service.ts']) {
    assert.doesNotMatch(source(path), /@Cron\(|from\s+['"]@nestjs\/schedule/);
  }
  for (const path of ['background-jobs/jobs.catalog.ts', 'background-jobs/jobs.runtime.ts'])
    assert.doesNotMatch(source(path), /from\s+['"][^'"]*(?:sms-marketing|kyc-evidence|profile-name|bookings)/);
  for (const path of ['bookings/webhooks/booking-payment-webhook.controller.ts', 'users/webhooks/didit-kyc-webhook.controller.ts'])
    assert.doesNotMatch(source(path), /from\s+['"](?:typeorm|bullmq|[^'"]*(?:repository|jobs.runtime))/);
  const worker = source('background-jobs/worker.module.ts');
  assert.match(worker, /ProfileNameServicesModule/);
  assert.match(worker, /AppUpdateJobsModule/);
  assert.doesNotMatch(worker, /ProfileNameModule|BookingsModule|UsersModule/);
});

test('boarding, absence and trip completion separate domain decisions from SQL and effects', () => {
  const source = (path) =>
    readFileSync(resolve(root, 'src/bookings', path), 'utf8');
  for (const name of [
    'automatic-boarding',
    'automatic-boarding-absence',
    'automatic-trip-completion',
  ]) {
    const service = source('progression/' + name + '.service.ts');
    assert.doesNotMatch(
      service,
      /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*(?:typeorm-|bookings\.service|notifications\.service|payments\.service|wallet\.service|driver-settlements\.service))/,
    );
    assert.doesNotMatch(service, /\.transaction\(/);
  }
  for (const name of ['automatic-boarding', 'automatic-trip-completion']) {
    assert.doesNotMatch(
      source('repositories/' + name + '.repository.ts'),
      /\b(?:EntityManager|DataSource|QueryRunner|QueryBuilder)\b/,
    );
    assert.doesNotMatch(
      source('repositories/typeorm-' + name + '.repository.ts'),
      /from\s+['"][^'"]*(?:bookings\.service|notifications\.service|payments|wallet|redis\.service|bullmq)/,
    );
  }
});

test('GPS orchestration and dropoff depend on a domain port without SQL or facade cycles', () => {
  const source = (path) =>
    readFileSync(resolve(root, 'src/bookings', path), 'utf8');
  for (const path of [
    'progression/automatic-ride-progress.service.ts',
    'progression/automatic-dropoff.service.ts',
  ]) {
    assert.match(source(path), /AutomaticRideProgressRepository/);
    assert.doesNotMatch(
      source(path),
      /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*(?:typeorm-automatic|bookings\.service|notifications\.service|payments\.service|wallet\.service))/,
    );
    assert.doesNotMatch(source(path), /\.transaction\(/);
  }
  assert.doesNotMatch(
    source('repositories/automatic-ride-progress.repository.ts'),
    /\b(?:EntityManager|DataSource|QueryRunner|QueryBuilder)\b/,
  );
  assert.doesNotMatch(
    source('progression/automatic-ride-progress.model.ts'),
    /from\s+['"][^'"]*bookings\.service/,
  );
  const adapter = source(
    'repositories/typeorm-automatic-ride-progress.repository.ts',
  );
  assert.doesNotMatch(
    adapter,
    /from\s+['"][^'"]*(?:bookings\.service|notifications\.service|payments|wallet|redis\.service|bullmq)/,
  );
  assert.match(adapter, /readRideProgressBookings\(this\.bookings, tripId\)/);
  assert.match(adapter, /enqueueRideProgress\(this\.db, tripId\)/);
  assert.match(adapter, /Raw\(NO_RIDE_DISPUTE_SQL\)/);
});

test('ride declarations isolate SQL, domain decisions and asynchronous effects', () => {
  const source = (path) =>
    readFileSync(resolve(root, 'src/ride-declarations', path), 'utf8');
  for (const path of [
    'commands/declare-ride-stage.service.ts',
    'queries/ride-declaration-reads.service.ts',
    'ride-declarations.service.ts',
    'ride-effects.service.ts',
  ]) {
    assert.doesNotMatch(
      source(path),
      /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*typeorm-ride)/,
    );
  }
  const command = source('commands/declare-ride-stage.service.ts');
  assert.match(command, /RideDeclarationRepository/);
  assert.doesNotMatch(
    command,
    /from\s+['"][^'"]*(?:bookings\.service|notifications\.service|payments|wallet|bullmq)/,
  );
  const transaction = command.slice(
    command.indexOf('return this.repository.withLockedBooking'),
  );
  assert.ok(transaction.length > 100);
  assert.doesNotMatch(
    transaction,
    /latestObservation\(|this\.arrivalAssistance|fetch\(/,
  );
  for (const name of ['ride-declaration', 'ride-effects']) {
    assert.doesNotMatch(
      source('repositories/' + name + '.repository.ts'),
      /\b(?:EntityManager|DataSource|QueryRunner|QueryBuilder)\b/,
    );
    assert.doesNotMatch(
      source('repositories/typeorm-' + name + '.repository.ts'),
      /from\s+['"][^'"]*(?:bookings\.service|notifications\.service|payments|wallet|redis\.service|bullmq)/,
    );
  }
  assert.doesNotMatch(
    source('ride-effects.service.ts'),
    /@Cron|\.transaction\(/,
  );
  assert.match(source('ride-declarations.service.ts'), /@Cron/);
});

test('real Nest module imports are acyclic and workers do not load API controllers or schedulers', () => {
  const graph = loadGraph(root);
  assert.ok(graph.size > 50, 'The whole backend must be inspected');
  assert.deepEqual(checkGraph(graph), []);
  assert.deepEqual(graph.get('src/bookings/bookings.module.ts').exports, [
    'BookingsService',
  ]);
});

test('the detector follows aliases and dynamic module calls', () => {
  const result = parseModule(
    'example.module.ts',
    `
    import { Module as NestModule } from '@nestjs/common';
    import { ConfigModule as Runtime } from './config.module';
    @NestModule({ imports: [Runtime.forRoot('worker')], controllers: [] }) class Example {}
  `,
  );
  assert.deepEqual(result.references, [
    { name: 'ConfigModule', from: './config.module' },
  ]);
});

test('unknown metadata is rejected instead of silently skipping a boundary', () => {
  assert.throws(
    () =>
      parseModule(
        'example.module.ts',
        `
    import { Module } from '@nestjs/common';
    @Module({ imports: runtimeComputedModules }) class Example {}
  `,
      ),
    /Unsupported imports/,
  );
});

test('constant arrays and spreads retain all dependencies and exports', () => {
  const result = parseModule(
    'example.module.ts',
    `
    import { Module } from '@nestjs/common';
    import { ChildModule } from './child.module';
    const children = [ChildModule]; const exported = [PublicService];
    @Module({ imports: [...children], exports: exported }) class Example {}
  `,
  );
  assert.deepEqual(result.references, [
    { name: 'ChildModule', from: './child.module' },
  ]);
  assert.deepEqual(result.exports, ['PublicService']);
});

test('the detector rejects cycles and forwardRef rather than masking them', () => {
  const node = (dependencies) => ({
    dependencies,
    references: [],
    controllers: [],
    forwardRef: false,
  });
  const graph = new Map([
    ['a', node(['b'])],
    ['b', node(['a'])],
  ]);
  assert.match(checkGraph(graph).join('\n'), /Module cycle/);
  graph.get('b').dependencies = [];
  graph.get('b').forwardRef = true;
  assert.match(checkGraph(graph).join('\n'), /forwardRef/);
});

test('HTTP and legacy scheduling are rejected even through a transitive worker import', () => {
  const graph = new Map([
    [
      'src/background-jobs/worker.module.ts',
      { dependencies: ['child'], references: [], controllers: [] },
    ],
    [
      'child',
      {
        dependencies: [],
        references: [{ from: '@nestjs/schedule', name: 'ScheduleModule' }],
        controllers: ['ApiController'],
      },
    ],
  ]);
  assert.match(
    checkGraph(graph).join('\n'),
    /Worker loads HTTP\/legacy schedulers/,
  );
});

test('booking read use cases depend on the read port, not TypeORM or a concrete adapter', () => {
  const service = readFileSync(
    resolve(root, 'src/bookings/queries/booking-reads.service.ts'),
    'utf8',
  );
  assert.match(service, /BookingReadRepository/);
  assert.doesNotMatch(
    service,
    /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*typeorm-booking-read)/,
  );
  const adapter = readFileSync(
    resolve(
      root,
      'src/bookings/repositories/typeorm-booking-read.repository.ts',
    ),
    'utf8',
  );
  assert.doesNotMatch(
    adapter,
    /from\s+['"][^'"]*(?:cache\.service|notifications|payments|bullmq)/,
  );
  assert.doesNotMatch(
    adapter,
    /\.(?:save|update|delete|remove|transaction)\s*\(/,
  );
});

test('booking cancellation uses its command port and only SQL outbox persistence under locks', () => {
  const command = readFileSync(
    resolve(root, 'src/bookings/commands/cancel-booking.service.ts'),
    'utf8',
  );
  assert.match(command, /BookingCancellationRepository/);
  assert.doesNotMatch(
    command,
    /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*(?:typeorm-booking|bookings\.service|cache\.service|notifications|payments|wallet|bullmq))/,
  );
  // Exact dependency lists, including the two SQL/payload helpers. Do not exempt
  // the whole notifications module: push, payments, Redis and BullMQ stay outside.
  const boundaries = {
    'src/bookings/repositories/typeorm-booking-cancellation.repository.ts': [
      '@nestjs/common', '@nestjs/typeorm', 'typeorm',
      '../entities/booking.entity', '../cancel-booking', '../booking-fare.policy',
      './booking-cancellation.repository',
    ],
    'src/bookings/cancel-booking.ts': [
      '@nestjs/common', 'typeorm', './entities/booking.entity',
      '../trips/entities/trip.entity', '../users/entities/user.entity',
      '../users/account-availability',
      '../notifications/transactional-notification',
      './admin-booking-cancellation-notifications',
    ],
    'src/bookings/admin-booking-cancellation-notifications.ts': [
      '../notifications/transactional-notification', './entities/booking.entity',
      '../trips/entities/trip.entity',
    ],
    'src/notifications/transactional-notification.ts': [
      'typeorm', 'typeorm/query-builder/QueryPartialEntity',
      './entities/notification.entity',
    ],
  };
  for (const [file, allowedImports] of Object.entries(boundaries)) {
    const source = readFileSync(resolve(root, file), 'utf8');
    assert.deepEqual(checkTransactionDependencies(file, source, allowedImports), []);
  }
  const transaction = readFileSync(resolve(root, 'src/bookings/cancel-booking.ts'), 'utf8');
  assert.match(transaction, /await enqueueTransactionalNotifications\(manager,/);
  assert.match(transaction, /await enqueue\?\.\(manager, booking, trip\)/);
  const outbox = readFileSync(resolve(root, 'src/notifications/transactional-notification.ts'), 'utf8');
  assert.doesNotMatch(outbox, /\.(?:transaction|connect|initialize)\s*\(/);
  assert.match(outbox, /await manager\s*\.createQueryBuilder\(/);
  const policy = readFileSync(
    resolve(root, 'src/bookings/booking-fare.policy.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    policy,
    /from\s+['"](?:typeorm|@nestjs\/|[^'"]*(?:repository|\.service))/,
  );
});

test('booking decisions depend on a transaction-scoped domain port, without ORM or external side effects', () => {
  const command = readFileSync(
    resolve(root, 'src/bookings/commands/change-booking-status.service.ts'),
    'utf8',
  );
  assert.match(command, /BookingDecisionRepository/);
  assert.doesNotMatch(
    command,
    /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*(?:typeorm-booking|bookings\.service|cache\.service|notifications|payments|wallet|bullmq))/,
  );
  const port = readFileSync(
    resolve(root, 'src/bookings/repositories/booking-decision.repository.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    port,
    /\b(?:EntityManager|DataSource|QueryRunner|QueryBuilder)\b/,
  );
  const adapter = readFileSync(
    resolve(
      root,
      'src/bookings/repositories/typeorm-booking-decision.repository.ts',
    ),
    'utf8',
  );
  assert.doesNotMatch(
    adapter,
    /from\s+['"][^'"]*(?:bookings\.service|cache\.service|notifications\.service|payments|wallet|bullmq)/,
  );
  assert.match(
    adapter,
    /enqueueTransactionalNotification\(manager, notification\)/,
  );
  const policy = readFileSync(
    resolve(root, 'src/bookings/booking-subsidy.policy.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    policy,
    /from\s+['"](?:typeorm|@nestjs\/|[^'"]*(?:repository|\.service))/,
  );
});

test('booking creation keeps SQL and legacy shared-offer hooks behind its domain port', () => {
  const command = readFileSync(
    resolve(root, 'src/bookings/commands/create-booking.service.ts'),
    'utf8',
  );
  assert.match(command, /BookingCreationRepository/);
  assert.doesNotMatch(
    command,
    /from\s+['"](?:typeorm|@nestjs\/typeorm|[^'"]*(?:typeorm-booking|bookings\.service|cache\.service|notifications\.service))/,
  );
  const transaction = command.slice(
    command.indexOf('return repository.withBookableTrip('),
    command.indexOf('private calculateAvailableSeatsFromAcceptedBookings'),
  );
  assert.ok(
    transaction.length > 100,
    'The creation transaction must actually be checked',
  );
  assert.doesNotMatch(
    transaction,
    /this\.(?:locations|walletService)|fetch\(|\.geocode\(|\.getDirections\(/,
  );
  const port = readFileSync(
    resolve(root, 'src/bookings/repositories/booking-creation.repository.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    port,
    /\b(?:EntityManager|DataSource|QueryRunner|QueryBuilder)\b/,
  );
  const adapter = readFileSync(
    resolve(
      root,
      'src/bookings/repositories/typeorm-booking-creation.repository.ts',
    ),
    'utf8',
  );
  assert.doesNotMatch(
    adapter,
    /from\s+['"][^'"]*(?:bookings\.service|cache\.service|notifications\.service|google-maps|payments\.service|wallet\.service|bullmq)/,
  );
  const locations = readFileSync(
    resolve(root, 'src/bookings/booking-creation-location.service.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    locations,
    /from\s+['"][^'"]*(?:repository|bookings\.service|wallet\.service)/,
  );
});
