import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { ReportRow } from './field-reports.service';

/** Current version only, generated server-side after organization-scoped authorization. */
export async function fieldReportPdf(report: ReportRow): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Zwanga - Rapport journalier terrain');
  pdf.setAuthor('Zwanga');
  pdf.setLanguage('fr-CD');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = 595.28, height = 841.89, margin = 44, size = 11, leading = 16;
  let page = pdf.addPage([width, height]), y = height - 100;
  let replacedGlyph = false;
  const safe = (value: string) => [...value.normalize('NFC').replace(/[\u2010-\u2015]/g, '-').replace(/[\u00a0\u202f]/g, ' ')]
    .map(char => { if (char === '\n') return char; try { font.encodeText(char); return char; }
      catch { replacedGlyph = true; return '?'; } }).join('');
  const header = () => {
    page.drawText('ZWANGA / RAPPORT TERRAIN', { x: margin, y: height - 48, font: bold, size: 15, color: rgb(0.12, 0.16, 0.24) });
    page.drawText(`Version actuelle : ${report.revisionCount}`, { x: margin, y: height - 70, font, size: 10 });
  };
  header();
  const line = (value: string, strong: boolean) => {
    if (y < 65) { page = pdf.addPage([width, height]); y = height - 100; header(); }
    page.drawText(value, { x: margin, y, font: strong ? bold : font, size });
    y -= leading;
  };
  const paragraph = (value: string, strong = false) => {
    const selected = strong ? bold : font;
    for (const block of safe(value).split(/\r?\n/)) {
      let current = '';
      for (const word of block.split(/\s+/)) {
        const candidate = current ? `${current} ${word}` : word;
        if (selected.widthOfTextAtSize(candidate, size) <= width - margin * 2) { current = candidate; continue; }
        if (current) { line(current, strong); current = ''; }
        // Split long words/URLs too: never overflow the printable page.
        for (const char of word) {
          if (selected.widthOfTextAtSize(current + char, size) > width - margin * 2) { line(current, strong); current = ''; }
          current += char;
        }
      }
      line(current, strong);
    }
    y -= 6;
  };
  const date = (value: Date) => new Intl.DateTimeFormat('fr-CD', {
    timeZone: 'Africa/Kinshasa', dateStyle: 'medium', timeStyle: 'short',
  }).format(value);
  paragraph(`Agent : ${report.agentName || 'Compte indisponible'}`, true);
  paragraph(`Journée du rapport : ${report.reportDate}`);
  paragraph(`Créé le : ${date(report.createdAt)} (Kinshasa)`);
  paragraph(`Dernière modification : ${date(report.updatedAt)} (Kinshasa)`);
  paragraph(`Zone : ${report.zone || 'Non renseignée'}`);
  paragraph(`Contacts : ${report.contactsCount}`);
  paragraph('Résumé', true); paragraph(report.summary);
  paragraph('Difficultés', true); paragraph(report.obstacles || 'Aucune difficulté renseignée.');
  paragraph(`Référence : ${report.id}`);
  paragraph('Ce document contient la dernière version. Les versions précédentes restent consultables dans l’administration.');
  if (replacedGlyph) paragraph('Certains caractères non pris en charge sont représentés par « ? ». Le contenu original reste disponible dans l’administration.');
  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(`Document interne Zwanga | ${i + 1} / ${pages.length}`, {
    x: margin, y: 30, font, size: 9, color: rgb(0.4, 0.4, 0.4),
  }));
  return Buffer.from(await pdf.save());
}
