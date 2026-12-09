import { fieldReportWhere, AdminFieldReportQuery } from './field-report-query';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

describe('field report admin filters', () => {
  it('always scopes the organization and binds literal search words', () => {
    const filter = fieldReportWhere('team', { search: "  Grace  100%_\\  'OR 1=1 " });
    expect(filter.sql).toContain('r."organizationId"=$1');
    expect(filter.values).toEqual(['team', '%Grace%', '%100\\%\\_\\\\%', "%'OR%", '%1=1%']);
    expect(filter.sql).not.toContain("'OR");
  });
  it('uses indexed creation timestamps with inclusive Kinshasa days, not reportDate', () => {
    const f = fieldReportWhere('team', { createdFrom: '2026-12-01', createdTo: '2026-12-09', filter: 'modified' });
    expect(f.sql).toContain('r."createdAt">=');
    expect(f.sql).toContain('r."createdAt"<');
    expect(f.sql).toContain("AT TIME ZONE 'Africa/Kinshasa'");
    expect(f.sql).not.toContain('reportDate');
    expect(f.values).toEqual(['team', '2026-12-01', '2026-12-09']);
  });
  it.each(['2026-02-30', '2026-13-01', 'not-a-date', '2026-01-01T00:00:00Z', ''])('rejects invalid calendar date %s', date => {
    expect(() => fieldReportWhere('team', { createdFrom: date })).toThrow('Date de création invalide');
  });
  it('rejects reversed ranges and accepts valid leap dates', () => {
    expect(() => fieldReportWhere('team', { createdFrom: '2026-12-09', createdTo: '2026-12-08' })).toThrow();
    expect(() => fieldReportWhere('team', { createdFrom: '2024-02-29' })).not.toThrow();
  });
  it('validates bounded pagination, filters and search before querying SQL', async () => {
    for (const args of [{ page: 0 }, { limit: 101 }, { page: 1.5 }, { filter: 'forged' }, { search: 'x'.repeat(161) }, { search: ['x'] }])
      expect((await validate(plainToInstance(AdminFieldReportQuery, args))).length).toBeGreaterThan(0);
    expect(await validate(plainToInstance(AdminFieldReportQuery, { page: '2', limit: '25', search: 'Grace' }))).toEqual([]);
  });
});
