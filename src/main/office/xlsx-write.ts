// A new Excel workbook from rows of values, and what goes into a cell of any (xlsx-edit.ts: of one that is there). A value
// is a number (also in quotes), true or false, a formula ("=SUM(B2:B9)"), a date ("2026-03-04", also with a time) or a
// text; a ' before a text keeps it one, as in Excel.

import { address, BUILT_IN, MAX_COLUMN, MAX_ROW, serialOf } from './cells';
import { type Around, circular, type Formula, FormulaError, Reader } from './formulas';
import { Package } from './package';
import { attr, type El, els, escapeXml, first, isEl, parse, setAttr } from './xml';
import { OfficeError } from './zip';

export const X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const MAIN = 'xl/workbook.xml';

export type Value = string | number | boolean | null;
export interface NewSheet {
  name?: string;
  rows: Value[][];
  /** For each column, from the first on */
  columns?: ({ width?: number; format?: string } | null)[];
  /** The first row is the head: bold, and it stays in view. Usual when there is more than one row */
  header?: boolean;
}
/** One value for a cell, or rows of them from a cell on */
export interface CellEdit {
  sheet?: string;
  cell: string;
  value?: Value;
  rows?: Value[][];
  format?: string;
}

// ---------- Values ----------

const TEXTS = /("(?:[^"]|"")*"|'(?:[^']|'')*')/;

/** What else to say of what was written, each once and no more than a few of a kind */
export class Notes {
  private readonly kinds = new Map<string, string[]>();
  /** `of`: the cells or names it is about, for which `say` has the sentence */
  add(say: string, of: string): void {
    const list = this.kinds.get(say) ?? [];
    this.kinds.set(say, list.includes(of) ? list : [...list, of]);
  }
  list(): string[] {
    return [...this.kinds].map(([say, of]) => say.replace('%', () => (of.length > 8 ? `${of.slice(0, 8).join(', ')} and ${of.length - 8} more` : of.join(', '))));
  }
}

/** What a value is written with: the workbook it is for, and where what is to be said of it goes */
export interface Desk {
  around: Around;
  notes: Notes;
  string: (s: string) => number;
  /** Of the elements in the sheet's text */
  prefix?: string;
}

/** A formula as the file has it; an Error for one that would make Excel call the file broken */
function formulaOf(given: string, where: { sheet: string; c: number; r: number }, { around, notes }: Desk): { text: string; list: boolean } {
  const f = given.slice(1).trim();
  const at = `${where.sheet}!${address(where.c, where.r)}`;
  const bad = (why: string) => new OfficeError(`was not written: the formula in ${at} ${why}: ${given.slice(0, 200)}`);
  if (!f) throw bad('is empty');
  if (f.length > 8192) throw bad('is too long');
  const rest = f.split(TEXTS).filter((_, i) => i % 2 === 0).join('""');
  let open = 0;
  for (const c of rest) {
    if (c === '(') open++;
    else if (c === ')' && --open < 0) break;
  }
  if (open || /"(?!")/.test(rest.replace(/""/g, ''))) throw bad('has a bracket or a quote that is not closed');
  if (rest.replace(/\{[^}]*\}/g, '').includes(';')) throw bad('has a ; between its arguments. In the file they are parted with commas, and names of functions are in English');
  // Asks another program for a value: how a file from a stranger starts one
  if (/\|/.test(rest)) throw bad('asks the web or another program for a value, which is not written');
  if (/\[[^\]]*\.xl\w*\]/i.test(f.replace(/"(?:[^"]|"")*"/g, ''))) throw bad('points to another workbook, which cannot be written here');
  let read: Formula;
  try {
    read = new Reader(f, around, where).read();
  } catch (err) {
    if (err instanceof FormulaError) throw bad(err.message);
    throw err;
  }
  if (!around.macros) for (const name of read.unknown) notes.add(`Excel has no function %: a cell with it shows #NAME?.`, name);
  for (const name of read.names) if (!around.names.has(name.toLowerCase()) && !around.tables.some((t) => t.name.toLowerCase() === name.toLowerCase())) notes.add('This workbook has nothing of the name %: a formula with it shows #NAME?.', name);
  if (circular(read, where)) notes.add('The formula in % reads its own cell, which Excel warns of.', at);
  return { text: read.text, list: read.list };
}

interface Written {
  /** Of the element c: its type, and what is in it */
  type: string;
  inner: string;
  /** What the cell has to look like for it to be seen as what it is */
  date?: 'day' | 'time';
  formula?: boolean;
  list?: boolean;
  text?: string;
}

/**
 * Whether a text is a number that somebody put in quotes. Not one that is more likely a name: 0049, +49 30 1234, a number
 * of 12 digits or more, of which a cell shows 4.00638E+12
 */
const isNumber = (s: string): boolean => /^-?(?:0|[1-9]\d{0,10})(?:\.\d+)?$/.test(s) && s.replace(/\D/g, '').length <= 15;
/** Digits that are a name */
export const isId = (s: string): boolean => /^\+?\d[\d /-]*$/.test(s) && !isNumber(s) && !serialOf(s);
/** Whether the values of a column that are given as texts are names, so that a number among them is one too */
export const areNames = (column: Value[]): boolean => {
  const texts = column.filter((v): v is string => typeof v === 'string' && v !== '' && !/^[='\d]/.test(v[0]));
  const digits = column.filter((v): v is string => typeof v === 'string' && /^[-+\d]/.test(v));
  return digits.some(isId) || texts.length > digits.length + column.filter((v) => typeof v === 'number').length;
};

/** A value as the inside of a cell. `asText`: a number in quotes stays a text there */
export function written(v: Value, where: { sheet: string; c: number; r: number }, desk: Desk, asText = false): Written {
  const { prefix = '' } = desk;
  const at = () => `${where.sheet}!${address(where.c, where.r)}`;
  const tag = (name: string, s: string) => `<${prefix}${name}>${s}</${prefix}${name}>`;
  if (v === null || v === undefined || v === '') return { type: '', inner: '' };
  if (typeof v === 'boolean') return { type: 'b', inner: tag('v', v ? '1' : '0') };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new OfficeError(`was not written: ${at()} is not a number`);
    return { type: '', inner: tag('v', String(v)) };
  }
  if (typeof v !== 'string') throw new OfficeError(`was not written: ${at()} has to be a text, a number, true, false or null, not ${JSON.stringify(v).slice(0, 80)}`);
  if (v.startsWith('=') && v.length > 1) {
    const { text, list } = formulaOf(v, where, desk);
    return { type: '', inner: list ? `<${prefix}f t="array" ref="${address(where.c, where.r)}">${escapeXml(text)}</${prefix}f>` : tag('f', escapeXml(text)), formula: true, list };
  }
  const date = serialOf(v);
  if (date) return { type: '', inner: tag('v', String(date.serial)), date: date.time ? 'time' : 'day' };
  if (!asText && isNumber(v)) {
    // 1.10 may be a version: as a number it is 1.1
    if (/\.\d*0$/.test(v)) desk.notes.add("% got a number, though it was given in quotes, so zeros at its end do not show. If it is a text, put a ' before it.", at());
    return { type: '', inner: tag('v', String(Number(v))) };
  }
  const s = v.startsWith("'") ? v.slice(1) : v;
  if (s.length > 32_767) throw new OfficeError(`was not written: the text in ${at()} has ${s.length} characters, and a cell holds 32,767`);
  return { type: 's', inner: tag('v', String(desk.string(s))), text: s };
}

/**
 * The part that says of a cell with `cm` that its formula may fill others (a "dynamic array"), and the number to put
 * there. The part stands for one thing only here; a workbook that has one already is asked for its number.
 */
const LIST_PART = `<metadata xmlns="${X}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`;
export class Lists {
  private n = 0;
  constructor(private readonly file: Package, private readonly main: string) {}
  number(): number {
    if (this.n) return this.n;
    const part = this.file.rels(this.main).find((r) => r.type === 'sheetMetadata')?.target;
    if (!part) this.file.add(this.main, 'sheetMetadata', 'xl/metadata.xml', `${TYPE}.sheetMetadata+xml`, LIST_PART);
    const root = part ? this.file.tree(part) : undefined;
    const type = els(first(root, 'x:metadataTypes')).findIndex((t) => attr(t, 'name') === 'XLDAPR') + 1;
    this.n = part ? els(first(root, 'x:cellMetadata')).findIndex((b) => type > 0 && Number(attr(first(b, 'x:rc'), 't')) === type) + 1 : 1;
    if (!this.n) throw new OfficeError('was not changed: this workbook cannot take a formula that works on whole lists (FILTER, SORT, UNIQUE, XLOOKUP). Write it with older functions, as INDEX and MATCH');
    return this.n;
  }
}

// ---------- How cells look ----------

/** The looks of a workbook's cells: each is a number in the file */
export class Looks {
  private readonly made = new Map<string, number>();
  constructor(readonly root: El) {}

  private list(name: string, before: string[]): El {
    const has = first(this.root, `x:${name}`);
    if (has) return has;
    const el: El = { tag: `x:${name}`, raw: this.like(name), attrs: [['count', '0']], kids: [] };
    const at = this.root.kids.findIndex((k) => isEl(k) && before.includes(k.tag.replace('x:', '')));
    this.root.kids.splice(at < 0 ? this.root.kids.length : at, 0, el);
    return el;
  }
  private like = (name: string): string => (this.root.raw.includes(':') ? `${this.root.raw.split(':')[0]}:${name}` : name);
  private push(list: El, el: El): number {
    list.kids.push(el);
    setAttr(list, 'count', String(els(list).length));
    return els(list).length - 1;
  }

  formatOf(look: number): string {
    const id = Number(attr(els(first(this.root, 'x:cellXfs'))[look], 'numFmtId') ?? 0);
    return attr(els(first(this.root, 'x:numFmts')).find((f) => attr(f, 'numFmtId') === String(id)), 'formatCode') ?? BUILT_IN[id] ?? '';
  }

  /** The number of the look `base` has, with this format for its numbers */
  with(base: number, format: string): number {
    const key = `${base} ${format}`;
    const has = this.made.get(key);
    if (has !== undefined) return has;
    let id = format === 'day' ? 14 : format === 'time' ? 22 : Number(Object.entries(BUILT_IN).find(([n, code]) => code === format && Number(n) < 14)?.[0] ?? 0);
    if (!id && !/^general$/i.test(format)) {
      const formats = this.list('numFmts', ['fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs']);
      const own = els(formats).find((f) => attr(f, 'formatCode') === format);
      id = own ? Number(attr(own, 'numFmtId')) : Math.max(163, ...els(formats).map((f) => Number(attr(f, 'numFmtId')))) + 1;
      if (!own) this.push(formats, { tag: 'x:numFmt', raw: this.like('numFmt'), attrs: [['numFmtId', String(id)], ['formatCode', format]], kids: [] });
    }
    const looks = this.list('cellXfs', ['cellStyles', 'dxfs']);
    const from = els(looks)[base];
    const xf: El = from ? { ...from, attrs: from.attrs.map(([k, v]) => [k, v]) } : { tag: 'x:xf', raw: this.like('xf'), attrs: [], kids: [] };
    setAttr(xf, 'numFmtId', String(id));
    setAttr(xf, 'applyNumberFormat', '1');
    const n = this.push(looks, xf);
    this.made.set(key, n);
    return n;
  }
}

/** The texts of a workbook, each once */
export class Texts {
  private readonly added: string[] = [];
  private readonly places = new Map<string, number>();
  constructor(private readonly there: number) {}
  number(s: string): number {
    let n = this.places.get(s);
    if (n === undefined) this.places.set(s, (n = this.there + this.added.push(s) - 1));
    return n;
  }
  xml(prefix = ''): string {
    return this.added.map((s) => `<${prefix}si><${prefix}t xml:space="preserve">${escapeXml(s)}</${prefix}t></${prefix}si>`).join('');
  }
  get count(): number {
    return this.there + this.added.length;
  }
  get some(): boolean {
    return this.added.length > 0;
  }
}

// ---------- A new workbook ----------

export const STYLES = `<styleSheet xmlns="${X}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF7F7F7F"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const [PLAIN, HEAD, WRAPPED, HEAD_RIGHT] = [0, 1, 2, 3];
const WIDEST = 60;

const cleanName = (s: string | undefined, n: number): string => {
  const name = String(s ?? `Sheet${n}`).trim();
  if (!name || name.length > 31 || /[[\]:*?/\\]|^'|'$/.test(name)) throw new OfficeError(`was not written: "${name}" cannot be a sheet's name (at most 31 characters, none of [ ] : * ? / \\)`);
  return name;
};

export function newXlsx(sheets: NewSheet[], title: string, author: string, date: string): { bytes: Buffer; open: number; notes: string[] } {
  if (!sheets.length) throw new OfficeError('was not written: sheets is empty');
  const file = Package.empty(MAIN, `${TYPE}.sheet.main+xml`);
  const looks = new Looks(parse(STYLES));
  const texts = new Texts(0);
  const lists = new Lists(file, MAIN);
  const names = sheets.map((s, i) => cleanName(s.name, i + 1));
  const twice = names.find((n, i) => names.findIndex((x) => x.toLowerCase() === n.toLowerCase()) !== i);
  if (twice !== undefined) throw new OfficeError(`was not written: two sheets are called "${twice}"`);
  let used = 0;
  let open = 0;
  const notes = new Notes();
  const desk: Desk = { around: { sheets: names, names: new Set(), tables: [], links: 0, macros: false }, notes, string: (t) => (used++, texts.number(t)) };
  const list = sheets.map((s, i) => {
    const name = names[i];
    const rows = Array.isArray(s.rows) ? s.rows : [];
    if (rows.length > MAX_ROW || rows.some((r) => !Array.isArray(r))) throw new OfficeError(`was not written: rows of "${name}" has to be a list of rows, each a list of values`);
    const head = s.header ?? rows.length > 1;
    const columns = s.columns ?? [];
    const widths: number[] = [];
    // The name of a column of numbers stands over them
    const right = (c: number) => rows.length > 1 && rows.slice(1).every((r) => r[c] === undefined || r[c] === null || typeof r[c] === 'number' || /^=|^\d{4}-\d\d-\d\d/.test(String(r[c])));
    const named: boolean[] = [];
    const body = rows.map((row, r) => {
      if (row.length > MAX_COLUMN) throw new OfficeError(`was not written: a row has more than ${MAX_COLUMN} values`);
      const cells = row.map((v, c) => {
        const format = columns[c]?.format;
        // (the head has names: 2024 over a column is one)
        named[c] ??= format === '@' || areNames(rows.slice(head ? 1 : 0).map((x) => x[c]));
        const w = written(v, { sheet: name, c: c + 1, r: r + 1 }, desk, (head && r === 0) || named[c]);
        if (w.formula) open++;
        if (!w.inner) return '';
        const longest = Math.max(...(w.text ?? '').split('\n').map((l) => l.length));
        const long = w.text !== undefined && (longest > WIDEST || w.text.includes('\n'));
        widths[c] = Math.min(WIDEST, Math.max(widths[c] ?? 0, w.text !== undefined ? longest : w.date ? (w.date === 'time' ? 16 : 10) : w.formula ? 12 : String(v).length + (format ? 3 : 0)));
        let look = head && r === 0 ? (right(c) ? HEAD_RIGHT : HEAD) : long ? WRAPPED : PLAIN;
        if (!(head && r === 0) && (format || w.date) && w.text === undefined && w.type !== 'b') look = looks.with(look, format ?? w.date!);
        return `<c r="${address(c + 1, r + 1)}"${look ? ` s="${look}"` : ''}${w.type ? ` t="${w.type}"` : ''}${w.list ? ` cm="${lists.number()}"` : ''}>${w.inner}</c>`;
      });
      return `<row r="${r + 1}">${cells.join('')}</row>`;
    });
    const wide = Math.max(widths.length, columns.length);
    const cols = Array.from({ length: wide }, (_, c) => `<col min="${c + 1}" max="${c + 1}" width="${Math.min(255, Math.max(1, columns[c]?.width ?? (widths[c] ?? 8) + 3))}" customWidth="1"/>`).join('');
    const view = `<sheetView workbookViewId="0"${i ? '' : ' tabSelected="1"'}>${head ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>' : ''}</sheetView>`;
    const part = `xl/worksheets/sheet${i + 1}.xml`;
    const id = file.add(MAIN, 'worksheet', part, `${TYPE}.worksheet+xml`, `<worksheet xmlns="${X}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1${rows.length && wide ? `:${address(wide, rows.length)}` : ''}"/><sheetViews>${view}</sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${body.join('')}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup orientation="${widths.reduce((a, b) => a + b, 0) > 90 ? 'landscape' : 'portrait'}" fitToHeight="0"/></worksheet>`);
    return `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="${id}"/>`;
  });
  file.add(MAIN, 'styles', 'xl/styles.xml', `${TYPE}.styles+xml`, '<x/>');
  file.put('xl/styles.xml', looks.root);
  file.add(MAIN, 'sharedStrings', 'xl/sharedStrings.xml', `${TYPE}.sharedStrings+xml`, `<sst xmlns="${X}" count="${used}" uniqueCount="${texts.count}">${texts.xml()}</sst>`);
  file.zip.set(MAIN, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${X}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${list.join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`);
  file.about(title, author, date);
  return { bytes: file.zip.bytes(), open, notes: notes.list() };
}
