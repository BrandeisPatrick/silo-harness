// A table in a text file (.csv, .tsv). It is read as the text it is, so that edit_file finds what it shows; with a range
// its cells are shown as a sheet's are. Excel writes them in more ways than one: with ; where the decimal sign is a
// comma, in UTF-16, or in the letters of old Windows.

import { decodeText } from '../platform';
import { address, columnName, rangeOf } from './cells';
import { tableText } from './parts';
import { OfficeError } from './zip';

export function csvText(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2, b.length - (b.length % 2))).swap16().toString('utf16le');
  return decodeText(b).text.replace(/^\uFEFF/, '');
}

export function csvRows(text: string, ext: string, most = Infinity): string[][] {
  // The sign between two cells: the one that is in the first line most often, outside of quotes
  const first = text.slice(0, 20_000).replace(/"(?:[^"]|"")*"/g, '').split(/\r?\n|\r/).find((l) => l.trim()) ?? '';
  const sep = [ext === 'tsv' ? '\t' : ',', ';', '\t', ',', '|'].reduce((best, s) => (first.split(s).length > first.split(best).length ? s : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const end = () => {
    row.push(cell);
    cell = '';
  };
  for (let i = 0; i < text.length && rows.length < most; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) end();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      end();
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if ((cell || row.length) && rows.length < most) {
    end();
    rows.push(row);
  }
  return rows;
}

export function readCsv(bytes: Buffer, ext: string, range: string | undefined, room: number): string {
  const want = rangeOf(range ?? 'A1:');
  if (!want) throw new OfficeError(`was not read: range must be cells as "A1:F20", "B5", "A:C" or "3:9", not "${range}"`);
  const rows = csvRows(csvText(bytes), ext);
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const to = { c: Math.min(want.c2, width), r: Math.min(want.r2, rows.length) };
  const out = [`[${ext.toUpperCase()} table: ${rows.length} rows, ${width} columns; read ${range ?? 'all'}]`];
  let used = 0;
  for (let r = want.r1; r <= to.r; r++) {
    const line = rows[r - 1].flatMap((v, i) => (v !== '' && i + 1 >= want.c1 && i + 1 <= to.c ? [`${address(i + 1, r)}: ${v.replace(/\r?\n/g, '\\n')}`] : [])).join(' | ');
    if (!line) continue;
    if (used && used + line.length > room) return [...out, `…(cut before row ${r} of ${to.r}; continue with range="${columnName(want.c1)}${r}:${address(to.c, to.r)}")`].join('\n');
    out.push(line);
    used += line.length + 1;
  }
  return out.join('\n');
}

/** As a table, for the preview */
export function linesOfCsv(bytes: Buffer, ext: string): string {
  const rows = csvRows(csvText(bytes), ext, 501);
  return rows.length ? [...tableText(rows.slice(0, 500).map((r) => r.slice(0, 50))), ...(rows.length > 500 ? ['', 'Only the first 500 rows are shown here.'] : [])].join('\n') : '';
}
