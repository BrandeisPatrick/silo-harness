// What the three kinds of office file have in common: which part belongs to which (relationships), the pictures and charts
// in them, their title and author, and the macros, which are named and never run.

import { attr, below, els, first, parse, textIn, type El } from './xml';
import { DAMAGED, OfficeError, type Zip } from './zip';

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';

export interface Rel {
  id: string;
  /** The last word of its type: "image", "footer", "worksheet" */
  type: string;
  /** The part's name in the file, or an address outside of it, which nothing here ever opens */
  target: string;
  external: boolean;
}

/** Signs that no XML can hold, but for tabs and line ends, as they stand in a file or as a number: &#1; */
const NONE = /[\x00-\x08\x0b\x0c\x0e-\x1f]|&#(?:x0*(?:[0-8bcef]|1[\da-f])|0*(?:[0-8]|1[124-9]|2\d|3[01]));/gi;
/** Text is put together with some of these for the preview and the Diff pane, so that nothing in a file can pass for one: they are taken out first */
const clean = (xml: string): El => parse(xml.replace(NONE, ''));

const dirOf = (part: string): string => part.slice(0, part.lastIndexOf('/') + 1);
export const relsPart = (part: string): string => `${dirOf(part)}_rels/${part.slice(dirOf(part).length)}.rels`;

/** A target as a part names it, from the top of the file */
function resolve(from: string, target: string): string {
  const out: string[] = [];
  for (const s of (target.startsWith('/') ? target : dirOf(from) + target).split('/')) {
    if (s === '..') out.pop();
    else if (s && s !== '.') out.push(s);
  }
  return out.join('/');
}

export function relsOf(zip: Zip, part: string): Rel[] {
  const xml = zip.text(relsPart(part));
  if (!xml) return [];
  return els(clean(xml), 'rel:Relationship').map((r) => {
    const external = attr(r, 'TargetMode') === 'External';
    const target = attr(r, 'Target') ?? '';
    return { id: attr(r, 'Id') ?? '', type: (attr(r, 'Type') ?? '').replace(/^.*\//, ''), target: external ? target : resolve(part, target), external };
  });
}

/** A part as a tree; undefined when the file has none */
export function tree(zip: Zip, part: string | undefined): El | undefined {
  const xml = part ? zip.text(part) : null;
  return xml ? clean(xml) : undefined;
}

/** The tree of the part another one names with a relationship of this type */
export const related = (zip: Zip, rels: Rel[], type: string): El | undefined => tree(zip, rels.find((r) => r.type === type && !r.external)?.target);

const APPLE: Record<string, string> = { pages: 'Pages', numbers: 'Numbers', key: 'Keynote' };

/** What kind of file it is, by the type its main part has, and that part */
export function openOffice(zip: Zip, ext: string): { kind: OfficeKind; main: string } {
  const main = relsOf(zip, '').find((r) => r.type === 'officeDocument')?.target ?? '';
  const types = tree(zip, '[Content_Types].xml');
  const type = attr(els(types, 'ct:Override').find((o) => attr(o, 'PartName')?.replace(/^\//, '').toLowerCase() === main.toLowerCase()), 'ContentType') ?? '';
  if (main && zip.has(main)) {
    if (/sheet\.binary/i.test(type)) throw new OfficeError('is a binary Excel file (.xlsb), which is not read here. Ask the user to save it as .xlsx');
    if (/wordprocessingml|ms-word/i.test(type)) return { kind: 'docx', main };
    if (/spreadsheetml|ms-excel/i.test(type)) return { kind: 'xlsx', main };
    if (/presentationml|ms-powerpoint/i.test(type)) return { kind: 'pptx', main };
  }
  if (zip.has('mimetype') && /opendocument/.test(zip.text('mimetype') ?? '')) throw new OfficeError('is an OpenDocument file, which is not read here. Ask the user to save it as .docx, .xlsx or .pptx (LibreOffice does it with soffice --headless --convert-to)');
  const app = APPLE[ext];
  if (app) throw new OfficeError(`is an Apple ${app} file, which is not read here. Ask the user to export it from ${app} (File › Export To)`);
  throw new OfficeError(DAMAGED);
}

/** A document's lines, a sheet's rows or a PDF's pages, and which of them a reading showed (`to` 0: none) */
export interface Shown {
  /** The sheet's; '' when the file is one piece */
  name: string;
  from: number;
  to: number;
  of: number;
}

/** Title and author, as the file has them of itself */
export function properties(zip: Zip): { title: string; author: string } {
  const core = related(zip, relsOf(zip, ''), 'core-properties');
  const of = (tag: string) => oneLine(textIn(first(core, tag)));
  return { title: of('dc:title'), author: of('dc:creator') };
}

/** Struck-out text while it is put together, between two signs that no file holds (clean) */
export const struck = (s: string): string => (s.trim() ? `\x01${s}\x02` : s);
/**
 * Runs beside each other as one, and the spaces at its ends outside of the marks. A model reads ~~ there. The preview and
 * the Diff pane get the signs (`signs`), for each line its own, since ~~ may be what somebody typed.
 */
export const asMarked = (s: string, signs = false): string => {
  const whole = s.replace(/\x02(\s*)\x01/g, '$1');
  if (signs) return whole.replace(/\x01(\s*)([^]*?)(\s*)\x02/g, (_, a: string, t: string, b: string) => a + eachLine(t, (l) => `\x01${l}\x02`) + b);
  return whole.replace(/\x01(\s*)([^]*?)(\s*)\x02/g, '$1~~$2~~$3').replace(/[\x01\x02]/g, '');
};
const eachLine = (s: string, of: (line: string, i: number) => string): string => s.split('\n').map((l, i) => l && of(l, i)).join('\n');

/** A tracked change with signs: `who` is its place in the list of who made any. A line after the first begins with a small letter */
export const changed = (s: string, kind: 'ins' | 'del', who: number): string => {
  const [first, more] = kind === 'ins' ? ['I', 'i'] : ['D', 'd'];
  let begun = false;
  return eachLine(s, (l) => {
    const sign = begun ? more : first;
    begun = true;
    return `\x03${sign}${who < 0 ? '' : who}\x04${l}\x05`;
  });
};

export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * The macros' names. They are in a file system of its own (vbaProject.bin): each entry of its directory is 128 bytes,
 * the name first, in UTF-16. The project's own bookkeeping is left out.
 */
export function macroNames(zip: Zip): string[] | null {
  const part = zip.names().find((n) => /(^|\/)vbaProject\.bin$/i.test(n));
  if (!part) return null;
  const b = zip.read(part)!;
  const names: string[] = [];
  for (let at = 512; at + 128 <= b.length; at += 128) {
    const size = b.readUInt16LE(at + 64);
    if (b[at + 66] !== 2 || b[at + 67] > 1 || size < 4 || size > 64 || size % 2) continue;
    const name = b.toString('utf16le', at, at + size - 2);
    if (/^[\p{L}_][\p{L}\p{N}_ ]*$/u.test(name) && !/^(dir|_VBA_PROJECT|__SRP_\w+|PROJECT|PROJECTwm|f|o|CompObj|VBFrame)$/i.test(name)) names.push(name);
  }
  return [...new Set(names)];
}

export function macroLine(zip: Zip): string {
  const names = macroNames(zip);
  return names ? `Macros, never run here${names.length ? `: ${names.slice(0, 30).join(', ')}` : ''}.` : '';
}

// ---------- Pictures ----------

export interface Picture {
  part: string;
  alt: string;
}

/** The pictures of a file in the order they come up; read_file's `image` counts them */
export class Pictures {
  readonly list: Picture[] = [];
  /** The mark for one, from an element that holds it, or '' when there is none in it. `rels`: of the part it is in */
  mark(el: El, rels: Rel[], at = ''): string {
    const out: string[] = [];
    const alts = below(el, 'wp:docPr', 'pic:cNvPr', 'p:cNvPr', 'x:cNvPr');
    const alt = oneLine(alts.map((a) => attr(a, 'descr') || attr(a, 'title') || '').find(Boolean) ?? '').slice(0, 300);
    for (const b of below(el, 'a:blip', 'v:imagedata')) {
      const id = attr(b, 'embed') ?? attr(b, 'link') ?? attr(b, 'id');
      const rel = rels.find((r) => r.id === id);
      if (!rel) continue;
      if (rel.external) out.push(`[a picture that is not in the file: ${rel.target}]`);
      else {
        // (one picture in several places keeps its number)
        let n = this.list.findIndex((p) => p.part === rel.target) + 1;
        if (!n) n = this.list.push({ part: rel.target, alt });
        out.push(`[image ${n}${at ? ` at ${at}` : ''}${alt ? `: ${alt}` : ''}]`);
      }
    }
    return out.join(' ');
  }
}

/** A picture's type by its first bytes, for those a model can look at */
export function pictureType(b: Buffer): string | null {
  const starts = (...x: number[]) => x.every((n, i) => b[i] === n);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  return starts(0x52, 0x49, 0x46, 0x46) && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
}

// ---------- Charts and diagrams ----------

const MAX_POINTS = 200;

/** A chart as one line: its kind, its title, and each row of numbers with their names, from the copy the file keeps of them */
export function chartText(chart: El | undefined): string {
  if (!chart) return '';
  const textOf = (el: El | undefined) => oneLine(below(el, 'a:t', 'c:v').map(textIn).join(''));
  const kinds = els(below(chart, 'c:plotArea')[0]).filter((e) => /Chart$/.test(e.tag));
  let left = MAX_POINTS;
  const rows = kinds.flatMap((k) => els(k, 'c:ser')).map((ser) => {
    const points = (tags: string[]) => new Map(tags.flatMap((t) => below(first(ser, t), 'c:pt')).map((p) => [attr(p, 'idx') ?? '', textIn(first(p, 'c:v'))]));
    const names = points(['c:cat', 'c:xVal']);
    const values = [...points(['c:val', 'c:yVal'])].slice(0, Math.max(0, left));
    left -= values.length;
    // (a program that is not Excel may leave out the numbers and only say which cells they are in)
    const cells = values.length ? '' : ['c:val', 'c:yVal'].flatMap((t) => below(first(ser, t), 'c:f')).map(textIn).join(', ');
    return `${textOf(first(ser, 'c:tx')) || 'values'}: ${cells || values.map(([i, v]) => `${names.has(i) ? `${oneLine(names.get(i)!)} ` : ''}${shortNumber(v)}`).join(', ')}`;
  });
  const title = textOf(first(below(chart, 'c:chart')[0] ?? chart, 'c:title'));
  return `[${kinds[0]?.tag.replace(/^c:|3?D?Chart$/g, '') || ''} chart${title ? ` "${title}"` : ''}${rows.length ? `; ${rows.join('; ')}` : ''}${left <= 0 ? '; …' : ''}]`;
}

/** 0.30000000000000004 is 0.3, as a program shows it */
export const shortNumber = (v: string): string => (v !== '' && Number.isFinite(Number(v)) ? String(Number(Number(v).toPrecision(15))) : v);

/** The charts and diagrams an element holds, a line each */
export function drawnText(zip: Zip, el: El, rels: Rel[]): string[] {
  const out: string[] = [];
  for (const c of below(el, 'c:chart')) {
    const rel = rels.find((r) => r.id === attr(c, 'id'));
    if (rel && !rel.external) out.push(chartText(tree(zip, rel.target)));
  }
  for (const d of below(el, 'dgm:relIds')) {
    const rel = rels.find((r) => r.id === attr(d, 'dm'));
    const words = rel && !rel.external ? below(tree(zip, rel.target), 'dgm:pt').map((p) => oneLine(below(p, 'a:t').map(textIn).join(''))).filter(Boolean) : [];
    if (words.length) out.push(`[diagram: ${words.join('; ')}]`);
  }
  return out.filter(Boolean);
}

/** A line of a table with signs, where it stands in another line: its cells with | between them */
export const flatRow = (line: string): string => line.replace(/^\x07/, '').replace(/\x07/g, ' | ');
/**
 * Rows of cells as a Markdown table. With `signs` a cell begins with \x07 and a line in it ends with \x06, since | and <br>
 * may be typed; the line under the head is \x06 alone.
 */
export function tableText(rows: string[][], signs = false): string[] {
  const width = Math.max(...rows.map((r) => r.length));
  if (signs) {
    const cell = (s = '') => `\x07${s.split('\n').filter((l) => l !== '\x06').map(flatRow).join('\x06')}`;
    const [first, ...more] = rows.map((r) => Array.from({ length: width }, (_, i) => cell(r[i])).join(''));
    return [first, '\x06', ...more];
  }
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => (r[i] ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>')).join(' | ')} |`;
  return [line(rows[0]), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)];
}

/** "2026-03-04T10:00:00Z" → "2026-03-04" */
export const dayOf = (s: string | undefined): string => /^\d{4}-\d\d-\d\d/.exec(s ?? '')?.[0] ?? '';
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
