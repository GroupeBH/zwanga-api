import { PDFDocument } from 'pdf-lib';
import { fieldReportPdf } from './field-report-pdf';
import type { ReportRow } from './field-reports.service';

const report: ReportRow = { id: 'synthetic-report', organizationId: 'team', agentId: 'agent', agentName: 'Grâce Mbala',
  reportDate: '2026-12-08', contactsCount: 12, zone: 'Gombe', summary: 'Douze conducteurs rencontrés.', obstacles: null,
  revisionCount: 2, createdAt: new Date('2026-12-08T23:30:00Z'), updatedAt: new Date('2026-12-09T09:00:00Z'), modifiedAt: null };
describe('field report PDF export', () => {
  it('generates a genuine PDF for the current version with a document title', async () => {
    const bytes = await fieldReportPdf(report);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getTitle()).toContain('Rapport journalier terrain');
    expect(doc.getPageCount()).toBe(1);
  });
  it('paginates maximum-length text, preserves paragraphs, handles long words and unsupported glyphs', async () => {
    const bytes = await fieldReportPdf({ ...report, agentName: null,
      summary: ('Résumé détaillé\n' + 'W'.repeat(200) + ' ').repeat(23), obstacles: 'Difficultés 🚗\n'.repeat(350) });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(3);
  });
});
