import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  buildSpreadsheet,
  spreadsheetAttachment,
  SpreadsheetFile,
} from '../admin/spreadsheet';
import type { MarketingAnalytics } from './marketing.analytics';

type Report = Awaited<ReturnType<MarketingAnalytics['overview']>>;
function metrics(data: Report['current']): Record<string, number | null> {
  const rows: Record<string, number | null> = {
    Inscriptions: data.registrations,
    Conducteurs: data.drivers,
    Passagers: data.passengers,
    'Téléphone vérifié': data.verified,
    'Premier trajet': data.firstTrips,
    'Premier trajet et téléphone vérifié': data.verifiedFirstTrips,
    'Conversion des comptes vérifiés (%)': data.verifiedConversionPercent,
    'Inscriptions parrainées': data.referred,
    'Parrainés avec trajet': data.referredFirstTrips,
    'Comptes actifs sur les trajets': data.activeRiders,
    'Trajets publiés': data.publishedTrips,
    'Trajets terminés': data.completedTrips,
    Demandes: data.requests,
    'Pro en fin de période': data.proAtEnd,
    'Premiers abonnements Pro': data.firstPro,
    'Abonnements Pro suivants': data.repeatPro,
  };
  for (const r of data.retention) {
    rows[`Éligibles J+${r.day}`] = r.eligible;
    rows[`Retours J+${r.day}`] = r.retained;
    rows[`Rétention J+${r.day} (%)`] = r.percent;
  }
  return rows;
}
export async function marketingReport(
  report: Report,
  format: 'xls' | 'pdf',
): Promise<SpreadsheetFile> {
  const { window: w, series } = report;
  const name = `zwanga-marketing-${w.from}-${w.to}`;
  const previous = metrics(report.previous);
  const role =
    report.role === 'passenger'
      ? 'Passagers'
      : report.role === 'driver'
        ? 'Conducteurs'
        : 'Tous les profils';
  const title = `${role} / ${w.from} au ${w.to} / Kinshasa`;
  const rows: ReportRow[] = [
    ['Indicateur', 'Période', 'Précédente'],
    ...Object.entries(metrics(report.current)).map(([k, n]) => [
      k,
      n,
      previous[k],
    ]),
    [
      `Inscriptions par ${{ day: 'jour', week: 'semaine', month: 'mois' }[report.interval]}`,
      'Total',
      'Conducteurs',
      'Passagers',
    ],
    ...series.map((s) => [s.from, s.registrations, s.drivers, s.passengers]),
  ];
  return tableReport(
    {
      name,
      sheet: 'Marketing',
      heading: 'Zwanga / Marketing',
      title,
      subtitle: `Période précédente du ${w.previousFrom} au ${w.previousTo}`,
      rows,
      columns: [36, 293, 377, 483],
      continuation: ['Date', 'Total', 'Conducteurs', 'Passagers'],
      footer: 'Retours sur sept jours à partir de J+7, J+30 et J+90.',
    },
    format,
  );
}

export type ReportRow = Array<string | number | null>;

/** Tableau d'un rapport : la seconde cellule en texte marque une ligne d'en-tête. */
export interface TableReport {
  name: string;
  sheet: string;
  heading: string;
  title: string;
  subtitle: string;
  rows: ReportRow[];
  columns: number[];
  /** En-tête répété en haut des pages suivantes. */
  continuation: string[];
  footer: string;
}

export async function tableReport(
  report: TableReport,
  format: 'xls' | 'pdf',
): Promise<SpreadsheetFile> {
  const { name, title, subtitle, rows, columns } = report;
  if (format === 'xls')
    return spreadsheetAttachment(
      name + '.xls',
      buildSpreadsheet(report.sheet, [title], [[subtitle], ...rows]),
    );
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let i = 0; i < rows.length; i += 39) {
    const page = pdf.addPage([595, 842]);
    page.drawText(report.heading, {
      x: 36,
      y: 786,
      size: 20,
      font: bold,
      color: rgb(0.1, 0.16, 0.25),
    });
    page.drawText(title, { x: 36, y: 758, size: 11, font: regular });
    page.drawText(subtitle, { x: 36, y: 740, size: 10, font: regular });
    if (i > 0)
      report.continuation.forEach((label, k) =>
        page.drawText(label, { x: columns[k], y: 714, size: 10, font: bold }),
      );
    rows.slice(i, i + 39).forEach((row, j) => {
      const y = 692 - j * 16;
      const heading = typeof row[1] === 'string';
      if (j % 2 === 0 || heading)
        page.drawRectangle({
          x: 32,
          y: y - 4,
          width: 530,
          height: 16,
          color: heading ? rgb(1, 0.84, 0.65) : rgb(0.95, 0.96, 0.98),
        });
      row.forEach((v, k) =>
        page.drawText(String(v ?? '-'), {
          x: columns[k],
          y,
          size: 10,
          font: heading ? bold : regular,
        }),
      );
    });
    page.drawText(
      `${report.footer}  |  ${i / 39 + 1} / ${Math.ceil(rows.length / 39)}`,
      { x: 36, y: 36, size: 9, font: regular },
    );
  }
  return {
    filename: name + '.pdf',
    contentType: 'application/pdf',
    buffer: Buffer.from(await pdf.save()),
  };
}
