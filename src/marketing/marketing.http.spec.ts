import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  StoreAccess,
  storePermissions,
} from '../store-management/store.permissions';
import { UserRole } from '../users/entities/user.entity';
import { MarketingController } from './marketing.controller';
import { MarketingAnalytics } from './marketing.analytics';
import { MarketingService } from './marketing.service';
import { TripsDto, period, tripInterval } from './marketing.dto';

describe('Marketing HTTP policy with synthetic authentication', () => {
  let app: INestApplication;
  const base = '/api/v1/admin/marketing';
  const analytics = {
    audience: jest.fn(() => ({ accounts: 2 })),
    overview: jest.fn((q) => ({ window: period(q) })),
    trips: jest.fn((q: TripsDto) => {
      const window = period(q);
      return { window, interval: tripInterval(window.days, q.interval) };
    }),
  };
  const budget = jest.fn(async () => ({ revision: 2 }));
  const service = {
    setBudget: budget,
    propose: jest.fn(async () => ({ state: 'pending' })),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [MarketingController],
      providers: [
        { provide: MarketingService, useValue: service },
        { provide: MarketingAnalytics, useValue: analytics },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalGuards(
      {
        canActivate(ctx) {
          const req = ctx.switchToHttp().getRequest();
          if (!req.headers.role) throw new UnauthorizedException();
          req.user = {
            userId: 'actor',
            role: req.headers.role,
            passwordChangeRequired: req.headers.reset === '1',
          };
          return true;
        },
      },
      new RolesGuard(new Reflector()),
    );
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  it.each(['passenger', 'driver', 'admin', 'marketer'])(
    'denies the dedicated space to %s',
    async (role) => {
      await request(app.getHttpServer())
        .get(base + '/overview')
        .set('role', role)
        .expect(403);
    },
  );
  it('rejects stale credentials, injected fields and excessive periods', async () => {
    const http = request(app.getHttpServer());
    await http.get(base + '/segments').expect(401);
    await http
      .get(base + '/segments')
      .set('role', 'marketing_manager')
      .set('reset', '1')
      .expect(403);
    await http
      .get(base + '/segments')
      .set('role', 'marketing_manager')
      .expect(200);
    for (const query of [
      'role=admin',
      'from=2024-02-30',
      'from=2023-01-01&to=2024-01-02',
      'from=2024-02-02&to=2024-01-01',
      'userId=123',
    ]) {
      await http
        .get(base + '/overview?' + query)
        .set('role', 'marketing_manager')
        .expect(400);
    }
    await http
      .post(base + '/audiences/estimate')
      .set('role', 'marketing_manager')
      .send({ phones: ['test'] })
      .expect(400);
    await http
      .post(base + '/audiences/estimate')
      .set('role', 'marketing_manager')
      .send({ segment: 'one_booking' })
      .expect(201);
    await http
      .get(base + '/reports/export?format=xls&page=1')
      .set('role', 'marketing_manager')
      .expect(400);
  });
  it('opens live trip counts to the marketing space only, with bounded slices', async () => {
    const http = request(app.getHttpServer());
    for (const role of ['admin', 'marketer', 'driver']) {
      await http
        .get(base + '/trips')
        .set('role', role)
        .expect(403);
      await http
        .get(base + '/trips/export?format=xls')
        .set('role', role)
        .expect(403);
    }
    for (const query of [
      'interval=minute',
      'interval=hour&from=2025-01-01&to=2025-01-31',
      'driverId=1',
      'from=2025-02-30',
    ]) {
      await http
        .get(base + '/trips?' + query)
        .set('role', 'marketing_manager')
        .expect(400);
    }
    await http
      .get(base + '/trips/export?format=csv')
      .set('role', 'marketing_manager')
      .expect(400);
    const today = await http
      .get(base + '/trips?from=2025-01-01&to=2025-01-01')
      .set('role', 'marketing_manager')
      .expect(200);
    expect((today.body as { interval: string }).interval).toBe('hour');
    expect(today.headers['cache-control']).toBe('no-store');
    const month = await http
      .get(base + '/trips?from=2025-01-01&to=2025-01-31')
      .set('role', 'super_admin')
      .expect(200);
    expect((month.body as { interval: string }).interval).toBe('day');
  });
  it('reserves quota and financial decisions to super admins', async () => {
    const http = request(app.getHttpServer());
    const changes = { revision: 1, dailyCredits: 40 };
    await http
      .put(base + '/sms-budget')
      .set('role', 'marketing_manager')
      .send(changes)
      .expect(403);
    await http
      .post(base + '/promotions/10000000-0000-4000-8000-000000000001/review')
      .set('role', 'marketing_manager')
      .send({})
      .expect(403);
    await http
      .put(base + '/sms-budget')
      .set('role', 'super_admin')
      .send({ ...changes, dailyCredits: -1 })
      .expect(400);
    expect(budget).not.toHaveBeenCalled();
    await http
      .put(base + '/sms-budget')
      .set('role', 'super_admin')
      .send(changes)
      .expect(200);
    expect(budget).toHaveBeenCalledWith(
      'actor',
      expect.objectContaining(changes),
    );
  });
  it('limits grants to role permissions, including explicit revocation', async () => {
    const findOneBy = jest.fn();
    const access = new StoreAccess(
      { getRepository: () => ({ findOneBy }) } as any,
      { enabled: true } as any,
    );
    const role = UserRole.MARKETING_MANAGER;
    expect(storePermissions(role)).toContain('mobile.campaigns.launch');
    expect(storePermissions(role)).not.toContain('store.access.manage');
    findOneBy
      .mockResolvedValueOnce({
        permissions: ['store.access.manage', 'mobile.campaigns.launch'],
      })
      .mockResolvedValueOnce({ permissions: [] });
    expect(await access.permissions('actor', role)).toEqual([
      'mobile.campaigns.launch',
    ]);
    expect(await access.permissions('actor', role)).toEqual([]);
  });
  it('uses Kinshasa dates and a previous window without overlap', () => {
    expect(
      period({ from: '2026-01-01' }, new Date('2026-01-01T23:01:00Z')),
    ).toMatchObject({
      to: '2026-01-02',
      days: 2,
      previousFrom: '2025-12-30',
      previousTo: '2025-12-31',
    });
  });
});
