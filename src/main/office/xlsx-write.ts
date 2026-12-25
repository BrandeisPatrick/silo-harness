// An Excel workbook: a new one from rows of values, or cells of one that is there, which keeps everything else to the
// byte (a sheet's text is cut open at the cells that change, and nowhere else). A value is a number, true or false, a
// formula ("=SUM(B2:B9)"), a date ("2026-03-04", also with a time) or a text; a ' before a text keeps it one, as in Excel.

import { address, BUILT_IN, cellAt, columnName, MAX_COLUMN, MAX_ROW, moveFormula, rangeOf, serialOf } from './cells';
import { fillPlain, placeholders } from './docx-edit';
import { Package } from './package';
import { attr, attrIn, type El, els, escapeXml, first, isEl, parse, scan, setAttr, type Tag } from './xml';
import { type Sheet, Workbook } from './xlsx-read';
import { OfficeError, Zip } from './zip';

const X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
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

/** Functions that came after 2007 have another name in the file than in the cell */
const NEWER = 'ACOT|AGGREGATE|ARRAYTOTEXT|BYCOL|BYROW|CHOOSECOLS|CHOOSEROWS|CONCAT|DROP|EXPAND|FORMULATEXT|HSTACK|IFNA|IFS|ISFORMULA|MAXIFS|MINIFS|NUMBERVALUE|RANDARRAY|SEQUENCE|SORTBY|SWITCH|TAKE|TEXTAFTER|TEXTBEFORE|TEXTJOIN|TEXTSPLIT|TOCOL|TOROW|UNIQUE|VSTACK|WRAPCOLS|WRAPROWS|XLOOKUP|XMATCH|XOR|DAYS|ISOWEEKNUM|PERCENTILE\\.(?:INC|EXC)|QUARTILE\\.(?:INC|EXC)|RANK\\.(?:EQ|AVG)|STDEV\\.(?:S|P)|VAR\\.(?:S|P)|MODE\\.(?:SNGL|MULT)|FORECAST\\.LINEAR|NORM\\.(?:DIST|INV|S\\.DIST|S\\.INV)|T\\.(?:DIST|INV|TEST)|CEILING\\.MATH|FLOOR\\.MATH';
/** What works on whole lists, and may fill the cells below and beside it: such a cell says so in the file, or Excel gives one value only */
const LISTS = /(?<![\w.])(?:BYCOL|BYROW|CHOOSECOLS|CHOOSEROWS|DROP|EXPAND|FILTER|HSTACK|RANDARRAY|SEQUENCE|SORT|SORTBY|TAKE|TEXTSPLIT|TOCOL|TOROW|UNIQUE|VSTACK|WRAPCOLS|WRAPROWS|XLOOKUP)\s*\(/i;
const TEXTS = /("(?:[^"]|"")*"|'(?:[^']|'')*')/;

/** A formula as the file has it; an Error for one that would make Excel call the file broken */
function formulaOf(given: string, where: string): string {
  const f = given.slice(1).trim();
  const bad = (why: string) => new OfficeError(`was not written: the formula in ${where} ${why}: ${given.slice(0, 200)}`);
  if (!f) throw bad('is empty');
  if (/^[=*/^&<>,)]|[-+*/^&=<>,(]$/.test(f)) throw bad('is not a whole formula');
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
  if (/\|/.test(rest) || /(?<![\w.])(?:WEBSERVICE|IMAGE|RTD|CALL|REGISTER\.ID)\s*\(/i.test(rest)) throw bad('asks the web or another program for a value, which is not written');
  if (/\[[^\]]*\.xl\w*\]/i.test(f.replace(/"(?:[^"]|"")*"/g, ''))) throw bad('points to another workbook, which cannot be written here');
  if (/\b(LET|LAMBDA)\s*\(/i.test(rest)) throw bad('uses LET or LAMBDA, which cannot be written here. Write it without');
  return f
    .split(TEXTS)
    .map((s, i) => (i % 2 ? s : s.replace(new RegExp(`(?<![\\w.])(${NEWER})(?=\\s*\\()`, 'gi'), '_xlfn.$1').replace(/(?<![\w.])(FILTER|SORT)(?=\s*\()/gi, '_xlfn._xlws.$1')))
    .join('');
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

/** A value as the inside of a cell. `string`: gives a text its number in the list of the workbook's texts */
function written(v: Value, where: string, string: (s: string) => number, prefix = ''): Written {
  const tag = (name: string, s: string) => `<${prefix}${name}>${s}</${prefix}${name}>`;
  if (v === null || v === undefined || v === '') return { type: '', inner: '' };
  if (typeof v === 'boolean') return { type: 'b', inner: tag('v', v ? '1' : '0') };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new OfficeError(`was not written: ${where} is not a number`);
    return { type: '', inner: tag('v', String(v)) };
  }
  if (typeof v !== 'string') throw new OfficeError(`was not written: ${where} has to be a text, a number, true, false or null, not ${JSON.stringify(v).slice(0, 80)}`);
  if (v.startsWith('=') && v.length > 1) {
    const f = formulaOf(v, where);
    const list = LISTS.test(v.split(TEXTS).filter((_, i) => i % 2 === 0).join('""'));
    return { type: '', inner: list ? `<${prefix}f t="array" ref="${where.replace(/^.*!/, '')}">${escapeXml(f)}</${prefix}f>` : tag('f', escapeXml(f)), formula: true, list };
  }
  const date = serialOf(v);
  if (date) return { type: '', inner: tag('v', String(date.serial)), date: date.time ? 'time' : 'day' };
  const s = v.startsWith("'") ? v.slice(1) : v;
  if (s.length > 32_767) throw new OfficeError(`was not written: the text in ${where} has ${s.length} characters, and a cell holds 32,767`);
  return { type: 's', inner: tag('v', String(string(s))), text: s };
}

/**
 * The part that says of a cell with `cm` that its formula may fill others (a "dynamic array"), and the number to put
 * there. The part stands for one thing only here; a workbook that has one already is asked for its number.
 */
const LIST_PART = `<metadata xmlns="${X}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`;
class Lists {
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
class Looks {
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
class Texts {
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

const STYLES = `<styleSheet xmlns="${X}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF7F7F7F"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const [PLAIN, HEAD, WRAPPED, HEAD_RIGHT] = [0, 1, 2, 3];
const WIDEST = 60;

const cleanName = (s: string | undefined, n: number): string => {
  const name = String(s ?? `Sheet${n}`).trim();
  if (!name || name.length > 31 || /[[\]:*?/\\]|^'|'$/.test(name)) throw new OfficeError(`was not written: "${name}" cannot be a sheet's name (at most 31 characters, none of [ ] : * ? / \\)`);
  return name;
};

export function newXlsx(sheets: NewSheet[], title: string, author: string, date: string): Buffer {
  if (!sheets.length) throw new OfficeError('was not written: sheets is empty');
  const file = Package.empty(MAIN, `${TYPE}.sheet.main+xml`);
  const looks = new Looks(parse(STYLES));
  const texts = new Texts(0);
  const lists = new Lists(file, MAIN);
  const names = new Set<string>();
  let used = 0;
  const list = sheets.map((s, i) => {
    const name = cleanName(s.name, i + 1);
    if (names.has(name.toLowerCase())) throw new OfficeError(`was not written: two sheets are called "${name}"`);
    names.add(name.toLowerCase());
    const rows = Array.isArray(s.rows) ? s.rows : [];
    if (rows.length > MAX_ROW || rows.some((r) => !Array.isArray(r))) throw new OfficeError(`was not written: rows of "${name}" has to be a list of rows, each a list of values`);
    const head = s.header ?? rows.length > 1;
    const columns = s.columns ?? [];
    const widths: number[] = [];
    // The name of a column of numbers stands over them
    const right = (c: number) => rows.length > 1 && rows.slice(1).every((r) => r[c] === undefined || r[c] === null || typeof r[c] === 'number' || /^=|^\d{4}-\d\d-\d\d/.test(String(r[c])));
    const body = rows.map((row, r) => {
      if (row.length > MAX_COLUMN) throw new OfficeError(`was not written: a row has more than ${MAX_COLUMN} values`);
      const cells = row.map((v, c) => {
        const w = written(v, `${name}!${address(c + 1, r + 1)}`, (t) => (used++, texts.number(t)));
        if (!w.inner) return '';
        const format = columns[c]?.format;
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
  return file.zip.bytes();
}

// ---------- Cells of a workbook that is there ----------

interface Change {
  c: number;
  r: number;
  value: Value;
  format?: string;
}

/** Each cell on its own, from what a call names */
export function changesOf(edits: CellEdit[]): { sheet?: string; list: Change[] }[] {
  return edits.map((e) => {
    // The sheet may stand before the cell, as in a formula
    const m = /^(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/.exec(String(e.cell ?? ''));
    const sheet = e.sheet ?? m?.[1]?.replace(/''/g, "'") ?? m?.[2];
    const at = cellAt(m?.[3] ?? String(e.cell ?? ''));
    if (!at) throw new OfficeError(`was not changed: "${e.cell}" is not a cell. Name one as "B5"; rows fill the cells from there on`);
    if (e.rows !== undefined && !(Array.isArray(e.rows) && e.rows.every(Array.isArray))) throw new OfficeError(`was not changed: rows at ${e.cell} has to be a list of rows, each a list of values`);
    if (e.rows === undefined && e.value === undefined) throw new OfficeError(`was not changed: ${e.cell} has no value. null empties it`);
    const rows = e.rows ?? [[e.value as Value]];
    const list = rows.flatMap((row, r) => row.map((value, c) => ({ c: at.c + c, r: at.r + r, value, format: e.format })));
    if (list.some((x) => x.c > MAX_COLUMN || x.r > MAX_ROW)) throw new OfficeError(`was not changed: the rows at ${e.cell} go past the end of the sheet`);
    return { sheet, list };
  });
}

/** What the cells of a change hold before it and after, for the user to see: some of them, a line each */
export function cellsBefore(bytes: Buffer, main: string, edits: { sheet?: string; list: Change[] }[]): { old: string; next: string } {
  const book = new Workbook(Zip.read(bytes), main);
  const MOST = 60;
  const old: string[] = [];
  const next: string[] = [];
  let left = MOST;
  const all = edits.reduce((n, e) => n + e.list.length, 0);
  for (const e of edits) {
    const sheet = book.sheet(e.sheet);
    const some = e.list.slice(0, left);
    left -= some.length;
    const was = new Map<string, string>();
    const wanted = new Set(some.map((x) => address(x.c, x.r)));
    if (some.length) book.cells(sheet, (cell) => void (wanted.has(address(cell.c, cell.r)) && was.set(address(cell.c, cell.r), cell.formula ?? cell.text)));
    for (const x of some) {
      const at = `${sheet.name}!${address(x.c, x.r)}: `;
      const short = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}…` : s).replace(/\n/g, ' ');
      if (was.has(address(x.c, x.r))) old.push(at + short(was.get(address(x.c, x.r))!));
      next.push(at + short(plainValue(x.value) || '(empty)'));
    }
  }
  if (all > MOST) next.push(`…and ${all - MOST} more cells`);
  return { old: old.join('\n'), next: next.join('\n') };
}

export function editXlsx(bytes: Buffer, main: string, edits: { sheet?: string; list: Change[] }[], fill?: { values: Map<string, Value>; open: Set<string> }): Buffer {
  const zip = Zip.read(bytes);
  const file = new Package(zip);
  const book = new Workbook(zip, main);
  const perSheet = new Map<Sheet, Map<string, Change>>();
  const put = (s: Sheet, ch: Change) => {
    const map = perSheet.get(s) ?? new Map<string, Change>();
    perSheet.set(s, map.set(address(ch.c, ch.r), ch));
  };
  if (fill) {
    for (const s of book.sheets) {
      if (s.other) continue;
      book.cells(s, (cell) => {
        const names = cell.formula ? [] : placeholders(cell.text);
        if (!names.length) return;
        // A cell that is only a placeholder gets the value as what it is: a number stays a number
        const whole = names.length === 1 && /^\s*\{\{[^{}]*\}\}\s*$/.test(cell.text) ? fill.values.get(names[0].toLowerCase()) : undefined;
        const text = fillPlain(cell.text, (n) => plainValue(fill.values.get(n.toLowerCase())), fill.open);
        if (whole !== undefined) put(s, { c: cell.c, r: cell.r, value: whole });
        else if (text !== cell.text) put(s, { c: cell.c, r: cell.r, value: `'${text}` });
      });
    }
  }
  for (const e of edits) for (const ch of e.list) put(book.sheet(e.sheet), ch);

  const stylesPart = file.rels(main).find((r) => r.type === 'styles')?.target;
  const looks = new Looks(stylesPart ? file.tree(stylesPart) : parse(STYLES));
  const textsPart = file.rels(main).find((r) => r.type === 'sharedStrings')?.target;
  const oldTexts = textsPart ? (zip.text(textsPart) ?? '') : '';
  let there = 0;
  if (oldTexts) scan(oldTexts, { open: (t) => void (t.name === 'x:si' && there++) });
  const texts = new Texts(there);
  const lists = new Lists(file, main);

  for (const s of book.sheets) {
    if (s.other) continue;
    const xml = zip.text(s.part) ?? '';
    const changes = perSheet.get(s) ?? new Map<string, Change>();
    let next = editSheet(xml, changes, looks, texts, lists, s.name, book.from1904, Boolean(fill));
    if (fill) next = next.replace(/(<(?:\w+:)?(?:odd|even|first)(?:Header|Footer)>)([^<]*)/g, (_, tag: string, t: string) => tag + escapeXml(fillPlain(unescaped(t), (n) => plainValue(fill.values.get(n.toLowerCase())), fill.open)));
    if (next !== xml) zip.set(s.part, next);
    if (changes.size) for (const r of file.rels(s.part)) if (r.type === 'table' && !r.external) editTable(file, r.target, changes);
  }
  if (texts.some) {
    if (textsPart) {
      let prefix = '';
      let end = 0;
      let closed = true;
      scan(oldTexts, {
        open: (t, depth) => {
          if (!depth) [prefix, closed] = [prefixOf(t.raw), !t.empty];
        },
        close: (_n, from, _to, depth) => void (depth === 0 && (end = from)),
      });
      const opened = closed ? oldTexts : oldTexts.replace(/\/>\s*$/, `></${prefix}sst>`);
      if (!closed) end = opened.lastIndexOf('</');
      zip.set(textsPart, (opened.slice(0, end) + texts.xml(prefix) + opened.slice(end)).replace(/(<(?:\w+:)?sst\b[^>]*?)\s+count="\d+"/, '$1').replace(/(<(?:\w+:)?sst\b[^>]*?)\s+uniqueCount="\d+"/, '$1'));
    } else file.add(main, 'sharedStrings', 'xl/sharedStrings.xml', `${TYPE}.sharedStrings+xml`, `<sst xmlns="${X}">${texts.xml()}</sst>`);
  }
  if (!stylesPart) file.add(main, 'styles', 'xl/styles.xml', `${TYPE}.styles+xml`, '<x/>');
  file.put(stylesPart ?? 'xl/styles.xml', looks.root);
  // The order in which Excel worked the cells out: with a formula gone it would call the file broken, and it makes a new one
  file.remove(main, 'calcChain');
  const root = file.tree(main);
  let calc = first(root, 'x:calcPr');
  if (!calc) {
    calc = { tag: 'x:calcPr', raw: `${prefixOf(root.raw)}calcPr`, attrs: [], kids: [] };
    const after = root.kids.findIndex((k) => isEl(k) && /^x:(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)$/.test(k.tag));
    root.kids.splice(after < 0 ? root.kids.length : after, 0, calc);
  }
  setAttr(calc, 'fullCalcOnLoad', '1');
  file.put(main, root);
  if (fill) file.asDocument(main, `${TYPE}.sheet.main+xml`);
  return zip.bytes();
}

const prefixOf = (raw: string): string => (raw.includes(':') ? `${raw.split(':')[0]}:` : '');
const unescaped = (s: string): string => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]!);
const plainValue = (v: Value | undefined): string | undefined => (v === undefined ? undefined : v === null ? '' : String(v).replace(/^'/, ''));

/** A table grows by the rows that are written right under it, as in Excel, and its columns are called what its head says */
function editTable(file: Package, part: string, changes: Map<string, Change>): void {
  const root = file.tree(part);
  const ref = rangeOf(attr(root, 'ref') ?? '');
  if (!ref) return;
  let { r2 } = ref;
  const columns = els(first(root, 'x:tableColumns'));
  for (const { c, r, value } of changes.values()) {
    if (r !== ref.r1 || c < ref.c1 || c > ref.c2 || attr(root, 'headerRowCount') === '0') continue;
    const name = typeof value === 'string' ? value.replace(/^'/, '') : '';
    if (!name || name.startsWith('=') || columns.some((k, i) => i !== c - ref.c1 && attr(k, 'name')?.toLowerCase() === name.toLowerCase())) throw new OfficeError(`was not changed: ${address(c, r)} is the name of a column of a table, which has to be a text of its own`);
    // Excel changes the formulas that name the column along with it; here they would point to nothing
    const old = attr(columns[c - ref.c1], 'name') ?? '';
    if (old.toLowerCase() !== name.toLowerCase() && file.zip.names().some((n) => /^xl\/(worksheets|tables|charts)\/[^/]+\.xml$|^xl\/workbook\.xml$/i.test(n) && file.zip.text(n)?.includes(`[${escapeXml(old)}]`))) throw new OfficeError(`was not changed: formulas use the column "${old}" by its name, so only Excel can rename it (${address(c, r)})`);
    setAttr(columns[c - ref.c1], 'name', name.replace(/\n/g, '_x000a_'));
  }
  const grows = (r: number) => Array.from({ length: ref.c2 - ref.c1 + 1 }, (_, i) => changes.get(address(ref.c1 + i, r))).some((x) => x && x.value !== null);
  if (!Number(attr(root, 'totalsRowCount') ?? 0)) while (grows(r2 + 1)) r2++;
  const next = `${address(ref.c1, ref.r1)}:${address(ref.c2, r2)}`;
  setAttr(root, 'ref', next);
  const filter = first(root, 'x:autoFilter');
  if (filter && r2 !== ref.r2) setAttr(filter, 'ref', next);
  file.put(part, root);
}

interface Found {
  tag: Tag;
  /** After its end */
  to: number;
  c: number;
  r: number;
  formula?: { type: string; si: string; ref: string; text: string; from: number; to: number };
  value?: { from: number; to: number };
}

/** A sheet's text with these cells changed, and with the results of its formulas taken out, which may be wrong now */
function editSheet(xml: string, changes: Map<string, Change>, looks: Looks, texts: Texts, lists: Lists, name: string, from1904: boolean, filling: boolean): string {
  const cells: Found[] = [];
  const rows: { r: number; tag: Tag; end: number; to: number; cells: Found[] }[] = [];
  let data: { tag: Tag; end: number; to: number } | null = null;
  let dimension: Tag | null = null;
  let now: Found | null = null;
  let part: { name: string; from: number; tag: Tag } | null = null;
  let formula = '';
  let locked = false;
  const merged: string[] = [];
  scan(xml, {
    open: (t) => {
      if (t.name === 'x:sheetData') data = { tag: t, end: t.to, to: t.to };
      else if (t.name === 'x:row') rows.push({ r: Number(attrIn(t.attrs, 'r') ?? (rows[rows.length - 1]?.r ?? 0) + 1), tag: t, end: t.to, to: t.to, cells: [] });
      else if (t.name === 'x:c') {
        const row = rows[rows.length - 1];
        const at = cellAt(attrIn(t.attrs, 'r') ?? '') ?? { c: (row.cells[row.cells.length - 1]?.c ?? 0) + 1, r: row.r };
        now = { tag: t, to: t.to, ...at };
        row.cells.push(now);
        cells.push(now);
      } else if (now && (t.name === 'x:f' || t.name === 'x:v')) {
        part = { name: t.name, from: t.from, tag: t };
        formula = '';
      } else if (t.name === 'x:dimension') dimension = t;
      else if (t.name === 'x:sheetProtection') locked = /^(1|true)$/.test(attrIn(t.attrs, 'sheet') ?? '');
      else if (t.name === 'x:mergeCell') merged.push(attrIn(t.attrs, 'ref') ?? '');
    },
    text: (s) => {
      if (part?.name === 'x:f') formula += s;
    },
    close: (n, from, to) => {
      if (now && part && n === part.name) {
        if (n === 'x:v') now.value = { from: part.from, to };
        else now.formula = { type: attrIn(part.tag.attrs, 't') ?? '', si: attrIn(part.tag.attrs, 'si') ?? '', ref: attrIn(part.tag.attrs, 'ref') ?? '', text: formula, from: part.from, to };
        part = null;
      } else if (n === 'x:c' && now) {
        now.to = to;
        now = null;
      } else if (n === 'x:row') Object.assign(rows[rows.length - 1], { end: from, to });
      else if (n === 'x:sheetData' && data) Object.assign(data, { end: from, to });
    },
  });
  const grid = data as { tag: Tag; end: number; to: number } | null;
  if (!grid) throw new OfficeError(`was not changed: "${name}" has no cells`);
  const px = prefixOf(grid.tag.raw);
  if (locked && !filling && changes.size) throw new OfficeError(`was not changed: the sheet "${name}" is protected. Ask the user to lift the protection in Excel (Review › Unprotect Sheet)`);

  for (const key of changes.keys()) {
    const { c, r } = changes.get(key)!;
    const inside = (ref: string) => {
      const x = rangeOf(ref);
      return x && c >= x.c1 && c <= x.c2 && r >= x.r1 && r <= x.r2 ? x : null;
    };
    const whole = merged.map(inside).find(Boolean);
    if (whole && (whole.c1 !== c || whole.r1 !== r)) throw new OfficeError(`was not changed: ${key} is inside of merged cells. Write to ${address(whole.c1, whole.r1)}, which shows for all of them`);
    const array = cells.find((x) => x.formula?.type === 'array' && x.formula.ref.includes(':') && inside(x.formula.ref));
    if (array) throw new OfficeError(`was not changed: ${key} is part of the array formula over ${array.formula!.ref}, which only Excel can change`);
  }

  /** What to put in the place of what, from the start to the end of the text */
  const cuts: { from: number; to: number; text: string }[] = [];
  // Formulas that several cells share are written out in the first of them: when that one goes, the others need their own
  const lost = new Map<string, Found>();
  for (const x of cells) if (x.formula?.type === 'shared' && x.formula.text && changes.has(address(x.c, x.r))) lost.set(x.formula.si, x);
  for (const x of cells) {
    if (!x.formula || changes.has(address(x.c, x.r))) continue;
    const from = x.formula.type === 'shared' && !x.formula.text ? lost.get(x.formula.si) : undefined;
    if (from) cuts.push({ from: x.formula.from, to: x.formula.to, text: `<${px}f>${escapeXml(moveFormula(from.formula!.text, x.c - from.c, x.r - from.r))}</${px}f>` });
    if (x.value) cuts.push({ ...x.value, text: '' });
    // Its type was that of the old result
    if (attrIn(x.tag.attrs, 't')) cuts.push({ from: x.tag.from, to: x.tag.to, text: xml.slice(x.tag.from, x.tag.to).replace(/\st\s*=\s*(?:"[^"]*"|'[^']*')/, '') });
  }

  const lookAt = new Map(cells.map((x) => [address(x.c, x.r), Number(attrIn(x.tag.attrs, 's') ?? 0)]));
  const make = (ch: Change, base: number | undefined): string => {
    const where = address(ch.c, ch.r);
    const w = written(ch.value, `${name}!${where}`, (s) => texts.number(s), px);
    // A new cell under one that has a look continues it, but for the names of the columns
    let look = base ?? (ch.r - 1 > (rows.find((x) => x.cells.length)?.r ?? 0) ? lookAt.get(address(ch.c, ch.r - 1)) : undefined) ?? 0;
    if (ch.format) look = looks.with(look, ch.format);
    else if (w.date && !/[yd]/i.test(looks.formatOf(look).replace(/"[^"]*"/g, ''))) look = looks.with(look, w.date);
    if (w.date && from1904) w.inner = w.inner.replace(/>([\d.]+)</, (_, n: string) => `>${Number(n) - 1462}<`);
    lookAt.set(where, look);
    return `<${px}c r="${where}"${look ? ` s="${look}"` : ''}${w.type ? ` t="${w.type}"` : ''}${w.list ? ` cm="${lists.number()}"` : ''}${w.inner ? `>${w.inner}</${px}c>` : '/>'}`;
  };
  const byRow = new Map<number, Change[]>();
  for (const ch of [...changes.values()].sort((a, b) => a.r - b.r || a.c - b.c)) byRow.set(ch.r, [...(byRow.get(ch.r) ?? []), ch]);
  let i = 0;
  let tail = '';
  for (const [r, list] of byRow) {
    while (i < rows.length && rows[i].r < r) i++;
    const row = rows[i]?.r === r ? rows[i] : null;
    if (!row) {
      const text = `<${px}row r="${r}">${list.map((ch) => make(ch, undefined)).join('')}</${px}row>`;
      if (rows[i]) cuts.push({ from: rows[i].tag.from, to: rows[i].tag.from, text });
      else tail += text;
      continue;
    }
    let after = '';
    for (const ch of list) {
      const has = row.cells.find((x) => x.c === ch.c);
      if (has) cuts.push({ from: has.tag.from, to: has.to, text: make(ch, Number(attrIn(has.tag.attrs, 's') ?? 0)) });
      else {
        const next = row.cells.find((x) => x.c > ch.c);
        const text = make(ch, undefined);
        if (next) cuts.push({ from: next.tag.from, to: next.tag.from, text });
        else after += text;
      }
    }
    if (after && row.tag.empty) cuts.push({ from: row.tag.from, to: row.to, text: `${xml.slice(row.tag.from, row.tag.to).replace(/\s*\/>$/, '>')}${after}</${row.tag.raw}>` });
    else if (after) cuts.push({ from: row.end, to: row.end, text: after });
    if (row.tag.attrs.includes('spans') && !row.tag.empty) cuts.push({ from: row.tag.from, to: row.tag.to, text: xml.slice(row.tag.from, row.tag.to).replace(/\sspans\s*=\s*"[^"]*"/, '') });
  }
  if (tail && grid.tag.empty) cuts.push({ from: grid.tag.from, to: grid.to, text: `<${grid.tag.raw}>${tail}</${grid.tag.raw}>` });
  else if (tail) cuts.push({ from: grid.end, to: grid.end, text: tail });
  if (dimension && changes.size) {
    const d = dimension as Tag;
    const was = rangeOf(attrIn(d.attrs, 'ref') ?? 'A1') ?? { c1: 1, r1: 1, c2: 1, r2: 1 };
    const all = [...changes.values()].filter((ch) => ch.value !== null);
    const c2 = Math.max(was.c2, ...all.map((ch) => ch.c));
    const r2 = Math.max(was.r2, ...all.map((ch) => ch.r));
    cuts.push({ from: d.from, to: d.to, text: `<${d.raw} ref="${address(Math.min(was.c1, ...all.map((ch) => ch.c)), Math.min(was.r1, ...all.map((ch) => ch.r)))}:${columnName(c2)}${r2}"/>` });
    // (an empty one that has a closing tag keeps it)
    if (!d.empty) cuts[cuts.length - 1].text = cuts[cuts.length - 1].text.replace('/>', '>');
  }
  if (!cuts.length) return xml;
  const out: string[] = [];
  let at = 0;
  for (const cut of cuts.map((c, k) => ({ ...c, k })).sort((a, b) => a.from - b.from || a.to - b.to || a.k - b.k)) {
    out.push(xml.slice(at, cut.from), cut.text);
    at = cut.to;
  }
  return out.join('') + xml.slice(at);
}
