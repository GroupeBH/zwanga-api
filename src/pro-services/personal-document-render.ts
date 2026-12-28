import { BadRequestException } from '@nestjs/common';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { DraftInput } from './personal-documents.dto';

export const samples = {
  nom: 'Exemple Personne',
  raisonSociale: 'Société fictive',
  organisation: 'Organisation de démonstration',
  immatriculation: 'EX-000',
  dateDebut: '01/01/2030',
  montantFC: '10 000 FC',
};
type Key = keyof typeof samples;
type Part = { kind: 'heading' | 'text' | 'row'; cells: string[] };

function check(value: string) {
  if (
    !value.trim() ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value.replace(/\n/g, ''))
  )
    throw new BadRequestException('Texte vide ou caractères de contrôle.');
  return value;
}
export function renderDocument(
  input: DraftInput,
  data: Partial<Record<Key, string>>,
) {
  const source = check(
    input.source.replace(/\r\n/g, '\n').trim().normalize('NFC'),
  );
  const title = check(input.title.trim().normalize('NFC'));
  const variables: Partial<Record<Key, string>> = {};
  const keyPattern = /{{([a-zA-Z]+)}}/g;
  if (/[{}]/.test(source.replace(keyPattern, '')))
    throw new BadRequestException(
      'Utilisez des variables de la forme {{nom}}.',
    );
  const substitute = (text: string) =>
    text.replace(keyPattern, (_, key: Key) => {
      if (!Object.prototype.hasOwnProperty.call(samples, key))
        throw new BadRequestException('Variable inconnue.');
      const value = data[key]?.trim().normalize('NFC');
      if (!value || value.length > 200 || /[\n|{}]/.test(value))
        throw new BadRequestException(`Variable absente ou invalide : ${key}.`);
      return (variables[key] = check(value));
    });
  const lines = source.split('\n');
  if (lines.length > 300) throw new BadRequestException('Maximum 300 lignes.');
  let previousColumns = 0;
  const parts: Part[] = lines.map((line) => {
    const value = line.trim();
    if (value.startsWith('|')) {
      const cells = value
        .slice(1, -1)
        .split('|')
        .map((cell) => substitute(cell.trim()));
      if (
        !value.endsWith('|') ||
        cells.length < 2 ||
        cells.length > 4 ||
        (previousColumns && previousColumns !== cells.length) ||
        cells.some((cell) => cell.length > 160)
      )
        throw new BadRequestException(
          'Tableau attendu avec 2 à 4 colonnes et 160 caractères maximum par cellule.',
        );
      previousColumns = cells.length;
      return { kind: 'row', cells };
    }
    previousColumns = 0;
    const heading = value.startsWith('# ');
    return {
      kind: heading ? 'heading' : 'text',
      cells: [substitute(heading ? value.slice(2) : value)],
    };
  });
  const content = parts
    .map((p) => (p.kind === 'row' ? p.cells.join(' | ') : p.cells[0]))
    .join('\n');
  if (content.length > 30000)
    throw new BadRequestException(
      'Le document résolu dépasse 30 000 caractères.',
    );
  return { title, content, parts, variables };
}

export async function personalDocumentPdf(
  doc: ReturnType<typeof renderDocument>,
  version: number,
  id: string,
) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(doc.title);
  pdf.setAuthor('Zwanga');
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.11, 0.16, 0.26);
  let page = pdf.addPage([595, 842]);
  let y = 752;
  const draw = (
    value: string,
    x: number,
    top: number,
    strong = false,
    size = 11,
  ) =>
    page.drawText(value, {
      x,
      y: top,
      size,
      font: strong ? bold : normal,
      color: ink,
    });
  function wrap(value: string, width: number, strong: boolean) {
    const font = strong ? bold : normal;
    const lines: string[] = [];
    let line = '';
    for (const char of value) {
      if (font.widthOfTextAtSize(line + char, 11) > width) {
        const space = line.lastIndexOf(' ');
        lines.push(space > 0 ? line.slice(0, space) : line);
        line = space > 0 ? line.slice(space + 1) : '';
      }
      line += char;
    }
    lines.push(line);
    return lines;
  }
  function ensure(height: number) {
    if (y - height < 46) {
      page = pdf.addPage([595, 842]);
      y = 752;
    }
  }
  try {
    for (const p of [{ kind: 'heading', cells: [doc.title] }, ...doc.parts]) {
      const width = 505 / p.cells.length;
      const rows = p.cells.map((cell) =>
        wrap(cell, width - 12, p.kind === 'heading'),
      );
      const n = Math.max(...rows.map((r) => r.length));
      if (p.kind === 'row') {
        ensure(n * 16 + 8);
        rows.forEach((row, i) => {
          const x = 45 + i * width;
          page.drawRectangle({
            x,
            y: y - n * 16 + 9,
            width,
            height: n * 16 + 5,
            borderColor: rgb(0.8, 0.83, 0.87),
            borderWidth: 0.6,
          });
          row.forEach((line, j) => draw(line, x + 6, y - j * 16));
        });
        y -= n * 16 + 5;
      } else {
        for (const line of rows[0]) {
          ensure(20);
          draw(line, 45, y, p.kind === 'heading');
          y -= 16;
        }
        y -= 6;
      }
    }
  } catch {
    throw new BadRequestException(
      'Certains caractères ne peuvent pas être imprimés fidèlement. Vérifiez le texte.',
    );
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    page = p;
    draw('ZWANGA', 45, 795, true, 16);
    draw(`Version ${version}   /   ${i + 1} sur ${pages.length}`, 410, 795);
    draw(id, 45, 26, false, 9);
  });
  return Buffer.from(await pdf.save());
}
