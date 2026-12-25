// An Excel workbook as text: its sheets by name, and of one of them the cells that hold something, each with its address,
// what it shows and the formula it comes from. A sheet is gone over once and never held whole: it can have a million rows.

import { address, BUILT_IN, cellAt, columnName, moveFormula, type Range, rangeOf, rangeText, showNumber } from './cells';
import { dayOf, drawnText, macroLine, oneLine, Pictures, plural, properties, type Rel, relsOf, tableText, tree } from './parts';
import { attr, attrIn, below, els, first, scan, textIn } from './xml';
import { OfficeError, type Zip } from './zip';

const yes = (s: string | undefined): boolean => s === '1' || s === 'true';

export interface Sheet {
  name: string;
  part: string;
  hidden: boolean;
  /** Not a grid of cells: a chart or an old macro sheet */
  other: boolean;
}

/** A cell that holds something */
export interface Cell {
  c: number;
  r: number;
  text: string;
  formula?: string;
  /** The number behind what is shown, when that is rounded */
  exact?: string;
  /** A formula nobody has worked out yet */
  open?: true;
}

export class Workbook {
  readonly sheets: Sheet[];
  readonly from1904: boolean;
  readonly rels: Rel[];
  private strings: string[] | null = null;
  private formats: (string | undefined)[] | null = null;

  constructor(readonly zip: Zip, readonly main: string) {
    const book = tree(zip, main);
    this.rels = relsOf(zip, main);
    this.from1904 = yes(attr(first(book, 'x:workbookPr'), 'date1904'));
    this.sheets = els(first(book, 'x:sheets'), 'x:sheet').flatMap((s) => {
      const rel = this.rels.find((r) => r.id === attr(s, 'id'));
      return rel && !rel.external ? [{ name: attr(s, 'name') ?? '', part: rel.target, hidden: /hidden/i.test(attr(s, 'state') ?? ''), other: rel.type !== 'worksheet' }] : [];
    });
    this.names = els(first(book, 'x:definedNames'), 'x:definedName').filter((n) => !attr(n, 'name')?.startsWith('_xlnm') && !yes(attr(n, 'hidden'))).map((n) => `${attr(n, 'name')} = ${oneLine(textIn(n))}`);
  }
  readonly names: string[];

  /** The sheet of this name, whatever its case; the first one that is not hidden when none is named */
  sheet(name?: string): Sheet {
    const found = name ? this.sheets.find((s) => s.name === name) ?? this.sheets.find((s) => s.name.toLowerCase() === name.trim().toLowerCase()) : this.sheets.find((s) => !s.hidden && !s.other) ?? this.sheets.find((s) => !s.other);
    if (!found) throw new OfficeError(name ? `has no sheet "${name}". Its sheets: ${this.sheets.map((s) => s.name).join(', ')}` : 'has no sheet with cells');
    if (found.other) throw new OfficeError(`has no cells in "${found.name}": it is a chart or a macro sheet`);
    return found;
  }

  private string(i: number): string {
    if (!this.strings) {
      const list: string[] = [];
      const part = this.rels.find((r) => r.type === 'sharedStrings')?.target;
      const xml = part ? this.zip.text(part) : null;
      let now = '';
      let on = false;
      // (rPh is how the word is said, not the word)
      let aside = 0;
      if (xml) {
        scan(xml, {
          open: ({ name }) => {
            if (name === 'x:si') now = '';
            else if (name === 'x:rPh') aside++;
            else if (name === 'x:t') on = !aside;
          },
          text: (s) => {
            if (on) now += s;
          },
          close: (name) => {
            if (name === 'x:si') list.push(now);
            else if (name === 'x:rPh') aside--;
            else if (name === 'x:t') on = false;
          },
        });
      }
      this.strings = list;
    }
    return this.strings[i] ?? '';
  }

  private format(style: string | undefined): string | undefined {
    if (!this.formats) {
      const styles = tree(this.zip, this.rels.find((r) => r.type === 'styles')?.target);
      const own = new Map(els(first(styles, 'x:numFmts'), 'x:numFmt').map((f) => [Number(attr(f, 'numFmtId')), attr(f, 'formatCode') ?? '']));
      this.formats = els(first(styles, 'x:cellXfs'), 'x:xf').map((x) => {
        const id = Number(attr(x, 'numFmtId') ?? 0);
        return own.get(id) ?? BUILT_IN[id];
      });
    }
    return this.formats[Number(style ?? 0)];
  }

  /** Goes over a sheet's cells, row by row. `each` returns false to stop; `other` meets the elements around the cells. */
  cells(sheet: Sheet, each: (cell: Cell) => void | false, other?: (name: string, attrs: string) => void): void {
    const xml = this.zip.text(sheet.part);
    if (!xml) return;
    /** A formula that several cells share is written out in the first of them only */
    const shared = new Map<string, { f: string; c: number; r: number }>();
    let row = 0;
    let col = 0;
    let at: { c: number; r: number; type: string; style?: string } | null = null;
    let into: '' | 'v' | 'f' | 't' = '';
    let value = '';
    let formula = '';
    let f: { type: string; si: string; ref: string } | null = null;
    scan(xml, {
      open: ({ name, attrs }) => {
        if (name === 'x:c') {
          const where = attrIn(attrs, 'r');
          const p = where ? cellAt(where) : null;
          col = p?.c ?? col + 1;
          at = { c: col, r: p?.r ?? row, type: attrIn(attrs, 't') ?? 'n', style: attrIn(attrs, 's') };
          value = formula = '';
          f = null;
        } else if (at && name === 'x:v') into = 'v';
        else if (at && name === 'x:t') into = 't';
        else if (at && name === 'x:f') {
          into = 'f';
          f = { type: attrIn(attrs, 't') ?? '', si: attrIn(attrs, 'si') ?? '', ref: attrIn(attrs, 'ref') ?? '' };
        } else if (name === 'x:row') {
          row = Number(attrIn(attrs, 'r') ?? row + 1);
          col = 0;
          other?.(name, attrs);
        } else if (!at) other?.(name, attrs);
      },
      text: (s) => {
        if (into === 'f') formula += s;
        else if (into) value += s;
      },
      close: (name) => {
        if (name === 'x:v' || name === 'x:f' || name === 'x:t') into = '';
        if (name !== 'x:c' || !at) return;
        const { c, r, type, style } = at;
        at = null;
        const cell: Cell = { c, r, text: '' };
        if (f) {
          // Functions newer than 2007 have a longer name in the file than in the cell
          formula = formula.replace(/_xl(?:fn|ws|pm|udf)\./g, '');
          if (f.type === 'shared') {
            if (formula) shared.set(f.si, { f: formula, c, r });
            const from = shared.get(f.si);
            if (from) formula = moveFormula(from.f, c - from.c, r - from.r);
          }
          if (formula) cell.formula = f.type === 'array' ? `{=${formula}}${f.ref && f.ref !== address(c, r) ? ` over ${f.ref}` : ''}` : `=${formula}`;
          else if (f.type === 'dataTable') cell.formula = 'a data table (what-if analysis)';
        }
        if (type === 's') cell.text = this.string(Number(value));
        else if (type === 'b') cell.text = value === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'n' && value !== '') {
          const n = Number(value);
          const shown = showNumber(n, this.format(style), this.from1904);
          cell.text = shown.text;
          if (shown.rounded) cell.exact = String(Number(n.toPrecision(15)));
        } else cell.text = type === 'd' ? value.replace(/T00:00:00(\.0+)?Z?$/, '') : value;
        // (a formula that comes to an empty text says so with its type)
        if (cell.formula && value === '' && type !== 'str') cell.open = true;
        if (cell.text !== '' || cell.formula) return each(cell);
      },
    });
  }
}

const WIDE = 2000;

function cellText(cell: Cell, whole: boolean, exact: boolean): string {
  let text = cell.text.replace(/\r?\n/g, '\\n');
  if (!whole && text.length > WIDE) text = `${text.slice(0, WIDE)}…(${cell.text.length} characters; read range="${address(cell.c, cell.r)}" for all of it)`;
  const more = [exact && cell.exact ? `exactly ${cell.exact}` : '', cell.formula ?? ''].filter(Boolean).join('; ');
  return `${address(cell.c, cell.r)}: ${cell.open ? '?' : text}${more ? ` (${more})` : ''}`;
}

/** 3, 4, 5, 9 → "3-5, 9" */
function runs(list: number[], name: (n: number) => string): string {
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const from = list[i];
    while (list[i + 1] === list[i] + 1) i++;
    out.push(from === list[i] ? name(from) : `${name(from)}-${name(list[i])}`);
  }
  return out.slice(0, 20).join(', ') + (out.length > 20 ? ', …' : '');
}

/** What belongs to a sheet besides its cells */
function sheetExtras(book: Workbook, sheet: Sheet, pictures: Pictures): { comments: Map<string, string[]>; lines: string[] } {
  const { zip } = book;
  const rels = relsOf(zip, sheet.part);
  const comments = new Map<string, string[]>();
  const say = (cell: string, text: string) => comments.set(cell, [...(comments.get(cell) ?? []), text]);
  const threads = rels.find((r) => r.type === 'threadedComment');
  if (threads) {
    const people = new Map(els(tree(zip, book.rels.find((r) => r.type === 'person')?.target)).map((p) => [attr(p, 'id'), attr(p, 'displayName') ?? '']));
    for (const t of els(tree(zip, threads.target), 'tc:threadedComment')) say(attr(t, 'ref') ?? '', `[comment on ${attr(t, 'ref')} by ${people.get(attr(t, 'personId')) || 'somebody'}${dayOf(attr(t, 'dT')) ? `, ${dayOf(attr(t, 'dT'))}` : ''}${attr(t, 'done') === '1' ? ', resolved' : ''}] ${oneLine(textIn(first(t, 'tc:text')))}`);
  } else {
    const root = tree(zip, rels.find((r) => r.type === 'comments')?.target);
    const authors = els(first(root, 'x:authors'), 'x:author').map(textIn);
    for (const c of els(first(root, 'x:commentList'), 'x:comment')) {
      const by = oneLine(authors[Number(attr(c, 'authorId') ?? 0)] ?? '');
      const text = oneLine(below(c, 'x:t').map(textIn).join(''));
      say(attr(c, 'ref') ?? '', `[comment on ${attr(c, 'ref')}${by ? ` by ${by}` : ''}] ${by && text.startsWith(`${by}:`) ? text.slice(by.length + 1).trim() : text}`);
    }
  }
  const lines: string[] = [];
  for (const r of rels.filter((x) => x.type === 'table')) {
    const t = tree(zip, r.target);
    if (t) lines.push(`[table "${attr(t, 'displayName') ?? attr(t, 'name') ?? ''}": ${attr(t, 'ref') ?? ''}]`);
  }
  for (const r of rels.filter((x) => x.type === 'drawing' && !x.external)) {
    const own = relsOf(zip, r.target);
    for (const anchor of els(tree(zip, r.target))) {
      const from = els(anchor).find((e) => /(^|:)from$/.test(e.raw));
      const num = (n: string) => Number(textIn(els(from).find((e) => e.raw.replace(/^.*:/, '') === n))) + 1;
      const at = from ? address(num('col'), num('row')) : '';
      const mark = pictures.mark(anchor, own, at);
      if (mark) lines.push(mark);
      lines.push(...drawnText(zip, anchor, own).map((l) => l.replace(/ chart/, ` chart${at ? ` at ${at}` : ''}`)));
      const words = oneLine(els(anchor).filter((e) => /(^|:)(sp|grpSp)$/.test(e.raw)).flatMap((e) => below(e, 'a:t')).map(textIn).join(' '));
      if (words) lines.push(`[text box${at ? ` at ${at}` : ''}] ${words}`);
    }
  }
  return { comments, lines };
}

export interface SheetText {
  head: string[];
  lines: string[];
  pictures: Pictures;
}

/** One sheet's cells, those of `range` or from the first on, as many as fit in `room` characters */
export function readSheet(book: Workbook, sheet: Sheet, range: string | undefined, room: number, pictures = new Pictures()): string[] {
  const want: Range = range ? (rangeOf(range) as Range) : { c1: 1, r1: 1, c2: Infinity, r2: Infinity };
  if (!want) throw new OfficeError(`was not read: range must be cells as "A1:F20", "B5", "A:C" or "3:9", not "${range}"`);
  const single = want.c1 === want.c2 && want.r1 === want.r2;
  const { comments, lines: extras } = sheetExtras(book, sheet, pictures);
  const lines: string[] = [];
  let row: { r: number; cells: string[] } | null = null;
  let used = 0;
  let cut = 0;
  let open = false;
  const top: Range = { c1: Infinity, r1: Infinity, c2: 0, r2: 0 };
  const hiddenRows: number[] = [];
  const hiddenColumns: number[] = [];
  const merged: string[] = [];
  const flush = () => {
    if (!row || cut) return;
    const said = [...comments].filter(([cell]) => cellAt(cell)?.r === row!.r).flatMap(([, t]) => t);
    const text = [row.cells.join(' | '), ...said].join('\n');
    if (lines.length && used + text.length > room) cut = row.r;
    else {
      lines.push(text);
      used += text.length + 1;
    }
    row = null;
  };
  book.cells(
    sheet,
    (cell) => {
      top.c1 = Math.min(top.c1, cell.c);
      top.r1 = Math.min(top.r1, cell.r);
      top.c2 = Math.max(top.c2, cell.c);
      top.r2 = Math.max(top.r2, cell.r);
      if (cut || cell.c < want.c1 || cell.c > want.c2 || cell.r < want.r1 || cell.r > want.r2) return;
      if (row?.r !== cell.r) {
        flush();
        row = { r: cell.r, cells: [] };
      }
      open ||= cell.open === true;
      row.cells.push(cellText(cell, single, range !== undefined));
    },
    (name, attrs) => {
      if (name === 'x:row' && yes(attrIn(attrs, 'hidden'))) hiddenRows.push(Number(attrIn(attrs, 'r')));
      else if (name === 'x:col' && yes(attrIn(attrs, 'hidden'))) for (let c = Number(attrIn(attrs, 'min')); c <= Math.min(Number(attrIn(attrs, 'max')), Number(attrIn(attrs, 'min')) + 200); c++) hiddenColumns.push(c);
      else if (name === 'x:mergeCell') merged.push(attrIn(attrs, 'ref') ?? '');
    },
  );
  flush();
  const all = top.c2 ? rangeText(top) : '';
  const about = [
    hiddenRows.length ? `hidden rows ${runs(hiddenRows, String)}` : '',
    hiddenColumns.length ? `hidden columns ${runs(hiddenColumns, columnName)}` : '',
    merged.length ? `merged ${merged.slice(0, 20).join(', ')}${merged.length > 20 ? ', …' : ''}` : '',
  ].filter(Boolean);
  const out = [`--- sheet "${sheet.name}"${sheet.hidden ? ' (hidden)' : ''}: ${all ? `cells ${all}${range ? `, read ${range}` : ''}` : 'empty'}${about.length ? `; ${about.join('; ')}` : ''} ---`, ...lines];
  if (!lines.length && all) out.push(`(nothing in ${range})`);
  if (open) out.push('[?: a formula that no program has worked out yet; Excel does when it opens the file]');
  if (cut) {
    const to = `${columnName(Math.min(want.c2, top.c2))}${Math.min(want.r2, top.r2)}`;
    out.push(`…(cut before row ${cut} of ${Math.min(want.r2, top.r2)}; continue with sheet="${sheet.name}", range="${columnName(Math.max(want.c1, 1))}${cut}:${to}")`);
  } else if (!range) out.push(...extras);
  return out;
}

/** The sheets of a workbook and what else is in it, then the cells of one */
export function readXlsx(zip: Zip, main: string, opts: { sheet?: string; range?: string; room: number }): SheetText {
  const book = new Workbook(zip, main);
  const pictures = new Pictures();
  let { sheet: name, range } = opts;
  // A range may name its sheet, as in a formula
  const bang = range && /^(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/.exec(range);
  if (bang) {
    name ??= bang[1]?.replace(/''/g, "'") ?? bang[2];
    range = bang[3];
  }
  const sheet = book.sheet(name);
  const { title, author } = properties(zip);
  const outside = book.rels.filter((r) => r.type === 'externalLink').map((r, i) => `[${i + 1}] ${relsOf(zip, r.target).find((x) => x.external)?.target ?? 'another file'}`);
  const head =
    name || range
      ? []
      : [
          [title && `"${title}"`, author && `by ${author}`].filter(Boolean).join(' '),
          `${plural(book.sheets.length, 'sheet')}: ${book.sheets.map((s) => `"${s.name}"${s.other ? ' (no cells)' : sizeOf(book, s)}${s.hidden ? ' (hidden)' : ''}`).join(', ')}`,
          book.names.length ? `Names: ${book.names.slice(0, 40).join('; ')}${book.names.length > 40 ? '; …' : ''}` : '',
          outside.length ? `Links to other files, not opened: ${outside.join(', ')}` : '',
          macroLine(zip),
        ].filter(Boolean);
  // (the pictures are counted over the whole file, whatever sheet is read)
  for (const s of book.sheets.slice(0, book.sheets.indexOf(sheet))) if (!s.other) sheetExtras(book, s, pictures);
  return { head, lines: readSheet(book, sheet, range, opts.room, pictures), pictures };
}

/** The cells a sheet says it uses, quickly from its first lines */
function sizeOf(book: Workbook, s: Sheet): string {
  if (book.zip.size(s.part) > 32 * 1024 * 1024) return '';
  let ref = '';
  const xml = book.zip.text(s.part) ?? '';
  scan(xml, {
    open: ({ name, attrs }) => {
      if (name === 'x:dimension') ref = attrIn(attrs, 'ref') ?? '';
      return name === 'x:sheetData' ? false : undefined;
    },
  });
  return ref ? ` ${ref}` : '';
}

/** Every sheet as the user sees it, for the preview: a table with the letters and numbers around it */
export function previewXlsx(zip: Zip, main: string, most: { rows: number; columns: number }): string[] {
  const book = new Workbook(zip, main);
  const out: string[] = [];
  for (const s of book.sheets) {
    if (s.other || s.hidden) continue;
    const rows = new Map<number, string[]>();
    let last = 0;
    let wide = 0;
    let more = false;
    book.cells(s, (cell) => {
      if (cell.r > most.rows) {
        more = true;
        return false;
      }
      if (cell.c > most.columns) {
        more = true;
        return;
      }
      const row = rows.get(cell.r) ?? [];
      rows.set(cell.r, row);
      row[cell.c - 1] = oneLine(cell.open ? (cell.formula ?? '') : cell.text).slice(0, 300);
      last = Math.max(last, cell.r);
      wide = Math.max(wide, cell.c);
    });
    out.push(`## ${s.name}`, '');
    if (!last) out.push('(empty)', '');
    else {
      const table = [['', ...Array.from({ length: wide }, (_, i) => columnName(i + 1))]];
      for (let r = 1; r <= last; r++) table.push([String(r), ...Array.from({ length: wide }, (_, i) => rows.get(r)?.[i] ?? '')]);
      out.push(...tableText(table), '', ...(more ? [`Only the first ${most.rows} rows and ${most.columns} columns are shown here.`, ''] : []));
    }
  }
  return out;
}

/** Every cell on a line of its own, so that two versions of a workbook can be compared; of a formula not what it comes to, which changes with others */
export function linesOfXlsx(zip: Zip, main: string, room: number): string[] {
  const book = new Workbook(zip, main);
  const out: string[] = [];
  let used = 0;
  for (const s of book.sheets) {
    if (s.other) continue;
    out.push(`--- sheet "${s.name}"${s.hidden ? ' (hidden)' : ''} ---`);
    const { comments, lines } = sheetExtras(book, s, new Pictures());
    book.cells(s, (cell) => {
      const line = cell.formula ? `${address(cell.c, cell.r)}: ${cell.formula}` : cellText(cell, true, false);
      used += line.length + 1;
      if (used > room) return false;
      out.push(line);
    });
    if (used > room) return [...out, '…(the rest is left out)'];
    out.push(...[...comments.values()].flat(), ...lines);
  }
  return out;
}
