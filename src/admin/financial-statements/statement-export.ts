import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { METHOD } from './statement-catalogue';
import { sum } from './statement-query';
import type {
  FinancialStatements,
  Statement,
  StatementLine,
} from './statement.types';
type Cell = string | number | null;
export interface StatementSheet {
  name: string;
  rows: Cell[][];
}
const lineRow = (line: StatementLine): Cell[] => [
  line.label,
  line.current,
  line.previous,
  line.current == null || line.previous == null
    ? null
    : sum([line.current, -line.previous]),
  line.tokens?.current ?? null,
  line.tokens?.previous ?? null,
  line.definition,
];
const metadata = (report: FinancialStatements): Cell[][] => [
  ['États financiers de gestion — non certifiés'],
  [
    'Période',
    `${report.period.from} / ${report.period.to}`,
    report.period.timezone,
  ],
  [
    'Comparaison',
    report.comparison
      ? `${report.comparison.from} / ${report.comparison.to}`
      : 'Aucune',
  ],
  ['Généré le (UTC)', report.generatedAt],
  ['Devise', report.currency],
  ['Valeur du jeton à la fin (CDF)', report.tokenValueCdf],
  [
    'Cellule vide = indisponible ou sans comparaison ; jamais assimilée à zéro.',
  ],
];
export function statementSheets(report: FinancialStatements): StatementSheet[] {
  const state = (name: string, statement: Statement): StatementSheet => ({
    name,
    rows: [
      ...metadata(report),
      [statement.subtitle],
      [
        'Libellé',
        'Période (CDF)',
        'Comparaison (CDF)',
        'Écart (CDF)',
        'Jetons période',
        'Jetons comparaison',
        'Méthode',
      ],
      ...statement.sections.flatMap((section) => [
        [section.label],
        ...section.lines.map(lineRow),
        lineRow(section.total),
      ]),
      ...(statement.result ? [lineRow(statement.result)] : []),
    ],
  });
  const { income, cashFlow, position } = report.statements;
  return [
    {
      name: 'Synthèse',
      rows: [
        ...metadata(report),
        [
          'Indicateur',
          'Période (CDF)',
          'Comparaison (CDF)',
          'Écart (CDF)',
          'Jetons période',
          'Jetons comparaison',
          'Méthode',
        ],
        lineRow(income.result!),
        lineRow(cashFlow.result!),
        ...position.sections.map((s) => lineRow(s.total)),
        ['Autres devises — période courante, sans conversion'],
        ['Devise', 'Encaissements', 'Décaissements', 'Opérations'],
        ...report.otherCurrencies.map((c) => [
          c.currency,
          c.cashIn,
          c.cashOut,
          c.count,
        ]),
      ],
    },
    state('Compte de résultat', income),
    state('Flux de trésorerie', cashFlow),
    state('Situation', position),
    {
      name: 'Par activité',
      rows: [
        ...metadata(report),
        ['Activité', 'Indicateur', 'Période (CDF)', 'Comparaison (CDF)'],
        ...report.segments.flatMap((segment) =>
          (['revenue', 'expenses', 'result', 'cashIn', 'cashOut'] as const).map(
            (key) => [
              segment.label,
              {
                revenue: 'Produits',
                expenses: 'Charges',
                result: 'Résultat',
                cashIn: 'Encaissements',
                cashOut: 'Décaissements',
              }[key],
              segment[key].current,
              segment[key].previous,
            ],
          ),
        ),
      ],
    },
    {
      name: 'Contrôles',
      rows: [
        ...metadata(report),
        ['Code', 'Niveau', 'Message', 'Nombre', 'Montant', 'Devise'],
        ...report.checks.map((c) => [
          c.code,
          c.severity,
          c.message,
          c.count ?? null,
          c.amount ?? null,
          c.currency ?? null,
        ]),
      ],
    },
    { name: 'Méthode', rows: [...metadata(report), ...METHOD.map((m) => [m])] },
  ];
}
const xml = (s: string): string =>
  Array.from(s)
    .filter(
      (char) => char.charCodeAt(0) >= 32 || ['\t', '\n', '\r'].includes(char),
    )
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
export function statementXls(report: FinancialStatements): Buffer {
  const sheets = statementSheets(report)
    .map(
      (sheet) =>
        `<Worksheet ss:Name="${xml(sheet.name)}"><Table>${sheet.rows
          .map(
            (row) =>
              `<Row>${row.map((v) => (v == null ? '<Cell/>' : `<Cell><Data ss:Type="${typeof v === 'number' ? 'Number' : 'String'}">${xml(String(v))}</Data></Cell>`)).join('')}</Row>`,
          )
          .join('')}</Table></Worksheet>`,
    )
    .join('');
  return Buffer.from(
    `\uFEFF<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">${sheets}</Workbook>`,
    'utf8',
  );
}
const printable = (s: string) =>
  s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replaceAll('œ', 'oe')
    .replaceAll('Œ', 'OE')
    .replace(/[^\x20-\x7e\xa0-\xff\n]/g, '?');
export async function statementPdf(
  report: FinancialStatements,
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle('Zwanga - États financiers de gestion');
  doc.setAuthor('Zwanga');
  doc.setCreationDate(new Date(report.generatedAt));
  doc.setModificationDate(new Date(report.generatedAt));
  const font = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = 595.28,
    height = 841.89,
    margin = 38,
    size = 9,
    leading = 13;
  for (const sheet of statementSheets(report)) {
    let page = doc.addPage([width, height]),
      y = height - 70;
    const heading = () =>
      page.drawText(printable(`Zwanga - ${sheet.name}`), {
        x: margin,
        y: height - 40,
        size: 15,
        font: bold,
        color: rgb(0.12, 0.16, 0.24),
      });
    heading();
    const draw = (s: string, strong = false) => {
      if (y < 50) {
        page = doc.addPage([width, height]);
        y = height - 70;
        heading();
      }
      page.drawText(s, { x: margin, y, size, font: strong ? bold : font });
      y -= leading;
    };
    const wrap = (
      value: string,
      available: number,
      strong = false,
    ): string[] => {
      const lines: string[] = [];
      let line = '';
      const selected = strong ? bold : font;
      for (const word of printable(value).split(/\s+/)) {
        const candidate = line ? `${line} ${word}` : word;
        if (selected.widthOfTextAtSize(candidate, size) <= available) {
          line = candidate;
          continue;
        }
        if (line) {
          lines.push(line);
          line = '';
        }
        for (const char of word) {
          if (selected.widthOfTextAtSize(line + char, size) > available) {
            lines.push(line);
            line = '';
          }
          line += char;
        }
      }
      if (line) lines.push(line);
      return lines;
    };
    const room = (needed: number) => {
      if (y - needed < 50) {
        page = doc.addPage([width, height]);
        y = height - 70;
        heading();
      }
    };
    const amount = (v: Cell) =>
      v == null
        ? '-'
        : typeof v === 'number'
          ? printable(
              v.toLocaleString('fr-FR', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }),
            )
          : String(v);
    for (const row of sheet.rows) {
      if (row.length === 7 && (typeof row[1] === 'number' || row[1] === null)) {
        // Label, amounts, then method: keep each financial row together and label units
        // on every row so a page break cannot detach values from their meaning.
        const label = wrap(String(row[0]), width - 2 * margin, true);
        const amounts = wrap(
          `Période : ${amount(row[1])} CDF     Comparaison : ${amount(row[2])} CDF     Écart : ${amount(row[3])} CDF`,
          width - 2 * margin,
        );
        const details = wrap(String(row[6] ?? ''), width - 2 * margin);
        const tokens =
          row[4] != null || row[5] != null
            ? [
                `Jetons : ${amount(row[4])} (période) ; ${amount(row[5])} (comparaison)`,
              ]
            : [];
        room(
          (label.length + amounts.length + details.length + tokens.length) *
            leading +
            10,
        );
        label.forEach((s) => draw(s, true));
        amounts.forEach((s) => draw(s));
        tokens.forEach((s) => draw(s));
        details.forEach((s) => draw(s));
        page.drawLine({
          start: { x: margin, y: y + 2 },
          end: { x: width - margin, y: y + 2 },
          thickness: 0.3,
          color: rgb(0.8, 0.83, 0.87),
        });
        y -= 9;
      } else {
        const text = printable(
          row.map((v) => (v == null ? '-' : String(v))).join(' | '),
        );
        const lines = wrap(text, width - 2 * margin, row.length === 1);
        room(Math.min(lines.length * leading + 6, height - 120));
        lines.forEach((s) => draw(s, row.length === 1));
        y -= 6;
      }
    }
  }
  const pages = doc.getPages();
  pages.forEach((page, i) =>
    page.drawText(
      `Gestion non certifiee | ${report.period.from} / ${report.period.to} | ${i + 1}/${pages.length}`,
      { x: margin, y: 24, size: 8, font },
    ),
  );
  return Buffer.from(await doc.save());
}
