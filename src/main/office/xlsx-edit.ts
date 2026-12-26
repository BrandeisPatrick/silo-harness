// Cells of an Excel workbook that is there: a sheet's text is cut open at the cells that change, and nowhere else, so that
// everything else stays to the byte. The results of formulas that read one of these cells go, since they may be wrong now
// (recalc.ts); Excel works everything out again when it opens the file.

import { address, bare, cellAt, columnName, MAX_COLUMN, MAX_ROW, moveFormula, type Range, rangeOf } from './cells';
import { fillPlain, placeholders } from './docx-edit';
import type { Around, Formula } from './formulas';
import { Package } from './package';
import { macroNames } from './parts';
import { MOST_FORMULAS, readable, Results } from './recalc';
import { attr, attrIn, type El, els, escapeXml, first, isEl, parse, scan, setAttr, type Tag, textIn } from './xml';
import { type Sheet, Workbook } from './xlsx-read';
import { areNames, type CellEdit, type Desk, isId, Lists, Looks, Notes, STYLES, Texts, TYPE, type Value, written, X } from './xlsx-write';
import { OfficeError, Zip } from './zip';

interface Change {
  c: number;
  r: number;
  value: Value;
  format?: string;
  /** Beside other names of its column: digits stay a text */
  name?: true;
}
/** What a change made */
export interface Edited {
  bytes: Buffer;
  /** How many formulas have no result until Excel works them out */
  open: number;
  notes: string[];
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
    const wide = rows.reduce((n, row) => Math.max(n, row.length), 0);
    const names = Array.from({ length: wide }, (_, c) => rows.length > 1 && areNames(rows.map((row) => row[c])));
    const list = rows.flatMap((row, r) => row.map((value, c): Change => ({ c: at.c + c, r: at.r + r, value, format: e.format, ...(names[c] ? { name: true } : {}) })));
    if (list.some((x) => x.c > MAX_COLUMN || x.r > MAX_ROW)) throw new OfficeError(`was not changed: the rows at ${e.cell} go past the end of the sheet`);
    return { sheet, list };
  });
}

/** What the cells of a change hold before it and after, for the user to see: some of them, a line each */
export function cellsBefore(bytes: Buffer, main: string, edits: { sheet?: string; list: Change[] }[]): { old: string; next: string } {
  const book = new Workbook(Zip.read(bytes), main);
  const MOST = 60;
  const all = edits.reduce((n, e) => n + e.list.length, 0);
  const some = edits.flatMap((e) => (e.list.length ? [{ sheet: book.sheet(e.sheet), list: e.list }] : [])).flatMap(({ sheet, list }) => list.slice(0, MOST).map((x) => ({ sheet, x }))).slice(0, MOST);
  const key = (sheet: Sheet, c: number, r: number) => `${sheet.name}!${address(c, r)}`;
  const wanted = new Set(some.map(({ sheet, x }) => key(sheet, x.c, x.r)));
  // (each sheet is read once, however many edits there are)
  const was = new Map<string, string>();
  for (const sheet of new Set(some.map((x) => x.sheet))) book.cells(sheet, (cell) => void (wanted.has(key(sheet, cell.c, cell.r)) && was.set(key(sheet, cell.c, cell.r), cell.formula ?? cell.text)));
  const short = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}…` : s).replace(/\n/g, ' ');
  const old: string[] = [];
  const next: string[] = [];
  for (const { sheet, x } of some) {
    const at = key(sheet, x.c, x.r);
    if (was.has(at)) old.push(`${at}: ${short(was.get(at)!)}`);
    next.push(`${at}: ${short(plainValue(x.value) || '(empty)')}`);
  }
  if (all > MOST) next.push(`…and ${all - MOST} more cells`);
  return { old: old.join('\n'), next: next.join('\n') };
}

export function editXlsx(bytes: Buffer, main: string, edits: { sheet?: string; list: Change[] }[], fill?: { values: Map<string, Value>; open: Set<string> }): Edited {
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

  const grids = new Map<Sheet, Grid>();
  for (const s of book.sheets) {
    const xml = s.other ? null : zip.text(s.part);
    const changes = perSheet.get(s);
    if (xml && (changes || /<(?:\w+:)?f[\s>/]/.test(xml))) grids.set(s, gridOf(xml, s.name, !changes));
  }
  for (const [s, changes] of perSheet) for (const r of file.rels(s.part)) if (r.type === 'table' && !r.external) editTable(file, r.target, changes);

  const stylesPart = file.rels(main).find((r) => r.type === 'styles')?.target;
  const looks = new Looks(stylesPart ? file.tree(stylesPart) : parse(STYLES));
  const textsPart = file.rels(main).find((r) => r.type === 'sharedStrings')?.target;
  const oldTexts = textsPart ? (zip.text(textsPart) ?? '') : '';
  let there = 0;
  if (oldTexts) scan(oldTexts, { open: (t) => void (t.name === 'x:si' && there++) });
  const texts = new Texts(there);
  const lists = new Lists(file, main);
  const { around, stands } = aroundOf(file, book, main);
  const notes = new Notes();
  const desk: Desk = { around, notes, string: (t) => texts.number(t) };

  const heads = new Map<Sheet, Range[]>();
  for (const s of perSheet.keys()) heads.set(s, around.tables.filter((t) => t.sheet === s.name).map((t) => ({ ...t.at, r2: t.at.r1 })));
  const made = new Map<Sheet, Made>();
  for (const [s, changes] of perSheet) made.set(s, changeCells(grids.get(s)!, changes, { ...desk, prefix: grids.get(s)!.prefix }, looks, lists, s, book, heads.get(s)!, Boolean(fill)));

  const stale = staleIn(grids, perSheet, made, new Results(around, stands));
  let open = 0;
  for (const s of book.sheets) {
    const [grid, xml] = [grids.get(s), s.other ? '' : (zip.text(s.part) ?? '')];
    let next = xml;
    if (grid) {
      const { text, emptied } = withCells(xml, grid, perSheet.get(s) ?? new Map<string, Change>(), made.get(s), (c, r) => stale(s.name, c, r));
      next = text;
      open += emptied + (made.get(s)?.formulas ?? 0);
    }
    if (fill) next = next.replace(/(<(?:\w+:)?(?:odd|even|first)(?:Header|Footer)>)([^<]*)/g, (_, tag: string, t: string) => tag + escapeXml(fillPlain(unescaped(t), (n) => plainValue(fill.values.get(n.toLowerCase())), fill.open)));
    if (next !== xml) zip.set(s.part, next);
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
  return { bytes: zip.bytes(), open, notes: notes.list() };
}

/** What a formula of this workbook can name, and what each defined name stands for */
function aroundOf(file: Package, book: Workbook, main: string): { around: Around; stands: Map<string, string[]> } {
  const stands = new Map<string, string[]>();
  for (const n of els(first(file.tree(main), 'x:definedNames'), 'x:definedName')) {
    const name = (attr(n, 'name') ?? '').toLowerCase();
    stands.set(name, [...(stands.get(name) ?? []), textIn(n)]);
  }
  const tables = book.sheets.flatMap((s) =>
    file
      .rels(s.part)
      .filter((r) => r.type === 'table' && !r.external && file.zip.has(r.target))
      .flatMap((r) => {
        const t = file.tree(r.target);
        const at = rangeOf(attr(t, 'ref') ?? '');
        return at ? [{ name: attr(t, 'displayName') ?? attr(t, 'name') ?? '', sheet: s.name, at, columns: els(first(t, 'x:tableColumns')).map((c) => (attr(c, 'name') ?? '').replace(/_x000a_/gi, '\n')) }] : [];
      }),
  );
  return { stands, around: { sheets: book.sheets.map((s) => s.name), names: new Set(stands.keys()), tables, links: book.rels.filter((r) => r.type === 'externalLink').length, macros: macroNames(file.zip) !== null } };
}

/** The formulas that may come to something else now, by their sheet and cell */
function staleIn(grids: Map<Sheet, Grid>, perSheet: Map<Sheet, Map<string, Change>>, made: Map<Sheet, Made>, results: Results): (sheet: string, c: number, r: number) => boolean {
  if (![...perSheet.values()].some((m) => m.size)) return () => false;
  if ([...grids.values()].reduce((n, g) => n + g.formulas.length, 0) > MOST_FORMULAS) return () => true;
  const texts = new Map<string, Formula | null>();
  const read = (text: string): Formula | null => {
    let f = texts.get(text);
    if (f === undefined) texts.set(text, (f = readable(text)));
    return f;
  };
  /** Formulas that fill other cells: how many these are is known when Excel has worked them out */
  const filling: { sheet: string; c: number; r: number }[] = [];
  for (const [s, grid] of grids) {
    const changes = perSheet.get(s);
    const shared = new Map<string, Found>();
    for (const x of grid.formulas) if (x.formula!.type === 'shared' && x.formula!.text) shared.set(x.formula!.si, x);
    for (const x of grid.formulas) {
      const { type, si, ref, text } = x.formula!;
      if (changes?.has(address(x.c, x.r))) continue;
      const from = type === 'shared' && !text ? shared.get(si) : x;
      const f = type === 'dataTable' || !from?.formula?.text ? null : read(from.formula.text);
      const fills = (type === 'array' || type === 'dataTable') && ref.includes(':') ? rangeOf(ref) : null;
      results.add(s.name, x.c, x.r, f, fills ?? undefined, from ? x.c - from.c : 0, from ? x.r - from.r : 0);
      if (type === 'array' && (!f || f.list)) filling.push({ sheet: s.name, c: x.c, r: x.r });
    }
  }
  if ([...made.values()].some((m) => m.lists)) results.everything();
  const cells = [...perSheet].flatMap(([s, changes]) => [...changes.values()].map(({ c, r }) => ({ sheet: s.name, c, r })));
  const stale = results.after(cells);
  return filling.some((x) => stale(x.sheet, x.c, x.r)) ? () => true : stale;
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
interface Row {
  r: number;
  tag: Tag;
  end: number;
  to: number;
  cells: Found[];
}
/** Where everything is in a sheet's text */
interface Grid {
  prefix: string;
  data: { tag: Tag; end: number; to: number };
  rows: Row[];
  formulas: Found[];
  /** Cells that a formula in another one fills */
  filled: Found[];
  merged: Range[];
  dimension: Tag | null;
  locked: boolean;
}

/** `light`: a sheet none of whose cells change, of which only the formulas are asked for */
function gridOf(xml: string, name: string, light: boolean): Grid {
  const rows: Row[] = [];
  const [formulas, filled, merged]: [Found[], Found[], Range[]] = [[], [], []];
  let data: Grid['data'] | null = null;
  let dimension: Tag | null = null;
  let now: Found | null = null;
  let part: { name: string; from: number; tag: Tag } | null = null;
  let formula = '';
  let locked = false;
  let [r, c] = [0, 0];
  /** Formulas over several cells that reach this row */
  let over: Range[] = [];
  scan(xml, {
    open: (t) => {
      if (t.name === 'x:c') {
        const at = cellAt(attrIn(t.attrs, 'r') ?? '');
        c = at?.c ?? c + 1;
        now = { tag: t, to: t.to, c, r: at?.r ?? r };
        if (!light) rows[rows.length - 1].cells.push(now);
      } else if (now && (t.name === 'x:f' || t.name === 'x:v')) {
        part = { name: t.name, from: t.from, tag: t };
        formula = '';
      } else if (t.name === 'x:row') {
        r = Number(attrIn(t.attrs, 'r') ?? r + 1);
        c = 0;
        if (over.length) over = over.filter((x) => x.r2 >= r);
        if (!light) rows.push({ r, tag: t, end: t.to, to: t.to, cells: [] });
      } else if (t.name === 'x:sheetData') data = { tag: t, end: t.to, to: t.to };
      else if (t.name === 'x:dimension') dimension = t;
      else if (t.name === 'x:sheetProtection') locked = /^(1|true)$/.test(attrIn(t.attrs, 'sheet') ?? '');
      else if (t.name === 'x:mergeCell') merged.push(...[rangeOf(attrIn(t.attrs, 'ref') ?? '')].filter((x): x is Range => x !== null));
    },
    text: (s) => {
      if (part?.name === 'x:f') formula += s;
    },
    close: (n, from, to) => {
      if (now && part && n === part.name) {
        if (n === 'x:v') now.value = { from: part.from, to };
        else {
          const { attrs } = part.tag;
          now.formula = { type: attrIn(attrs, 't') ?? '', si: attrIn(attrs, 'si') ?? '', ref: attrIn(attrs, 'ref') ?? '', text: formula, from: part.from, to };
          const range = /^(array|dataTable)$/.test(now.formula.type) && now.formula.ref.includes(':') ? rangeOf(now.formula.ref) : null;
          if (range) over.push(range);
        }
        part = null;
      } else if (n === 'x:c' && now) {
        now.to = to;
        const { c: x, r: y } = now;
        if (now.formula) formulas.push(now);
        else if (over.length && now.value && over.some((o) => within(o, x, y))) filled.push(now);
        now = null;
      } else if (n === 'x:row' && !light) Object.assign(rows[rows.length - 1], { end: from, to });
      else if (n === 'x:sheetData' && data) Object.assign(data, { end: from, to });
    },
  });
  const grid = data as Grid['data'] | null;
  if (!grid) throw new OfficeError(`was not changed: "${name}" has no cells`);
  return { prefix: prefixOf(grid.tag.raw), data: grid, rows, formulas, filled, merged, dimension, locked };
}

const within = (x: Range, c: number, r: number): boolean => c >= x.c1 && c <= x.c2 && r >= x.r1 && r <= x.r2;

/** The changed cells of a sheet as they stand in its text */
interface Made {
  cells: Map<Change, string>;
  /** Formulas among them, and whether one may fill more cells than its own */
  formulas: number;
  lists: boolean;
}

function changeCells(grid: Grid, changes: Map<string, Change>, desk: Desk, looks: Looks, lists: Lists, sheet: Sheet, book: Workbook, heads: Range[], filling: boolean): Made {
  const px = grid.prefix;
  const { name } = sheet;
  const xml = book.zip.text(sheet.part)!;
  if (grid.locked && !filling && changes.size) throw new OfficeError(`was not changed: the sheet "${name}" is protected. Ask the user to lift the protection in Excel (Review › Unprotect Sheet)`);
  const arrays = grid.formulas.flatMap((x) => (x.formula!.type === 'array' && x.formula!.ref.includes(':') ? [rangeOf(x.formula!.ref)].filter((a): a is Range => a !== null) : []));
  for (const [key, { c, r }] of changes) {
    const whole = grid.merged.find((x) => within(x, c, r));
    if (whole && (whole.c1 !== c || whole.r1 !== r)) throw new OfficeError(`was not changed: ${key} is inside of merged cells. Write to ${address(whole.c1, whole.r1)}, which shows for all of them`);
    const array = arrays.find((x) => within(x, c, r));
    if (array) throw new OfficeError(`was not changed: ${key} is part of the array formula over ${address(array.c1, array.r1)}:${address(array.c2, array.r2)}, which only Excel can change`);
  }

  const rows = new Map(grid.rows.map((x) => [x.r, x]));
  const headRow = grid.rows.find((x) => x.cells.length)?.r ?? 0;
  /** The looks of the cells made so far, by their address */
  const done = new Map<string, number>();
  const lookOf = (x: Found): number => Number(attrIn(x.tag.attrs, 's') ?? 0);
  /** A text whose digits are a name */
  const names = (x: Found | undefined): boolean => {
    const type = x && attrIn(x.tag.attrs, 't');
    let text = '';
    if (type === 's' && x!.value) text = book.string(Number(/>\s*(\d+)\s*</.exec(xml.slice(x!.value.from, x!.value.to))?.[1] ?? -1));
    else if (type === 'inlineStr') text = xml.slice(x!.tag.to, x!.to).replace(/<[^>]*>/g, '');
    return isId(text) || /^\d+$/.test(text);
  };
  const out: Made = { cells: new Map(), formulas: 0, lists: false };
  for (const ch of [...changes.values()].sort((a, b) => a.r - b.r || a.c - b.c)) {
    const where = address(ch.c, ch.r);
    const has = cellIn(rows.get(ch.r), ch.c);
    // A new cell under one that has a look continues it, but for the names of the columns
    const above = !has && ch.r - 1 > headRow ? cellIn(rows.get(ch.r - 1), ch.c) : undefined;
    let look = has ? lookOf(has) : ch.r - 1 > headRow ? (done.get(address(ch.c, ch.r - 1)) ?? (above ? lookOf(above) : 0)) : 0;
    const format = ch.format ?? looks.formatOf(look);
    const asText = typeof ch.value === 'string' && (Boolean(ch.name) || format === '@' || heads.some((x) => within(x, ch.c, ch.r)) || names(has ?? above));
    const at = { sheet: name, c: ch.c, r: ch.r };
    let w = written(ch.value, at, desk, asText);
    // (days counted from 1904 have none before it)
    if (w.date && book.from1904 && Number(/>([\d.]+)</.exec(w.inner)![1]) < 1462) w = written(`'${ch.value as string}`, at, desk);
    if (w.text !== undefined && /\d/.test(w.text) && has && numeric(has, looks.formatOf(look))) desk.notes.add('A text is now in %, where a number was. If it is meant as one, write it as a number: 1200.5, without quotes, signs or spaces.', `${name}!${where}`);
    if (ch.format) look = looks.with(look, ch.format);
    else if (w.date && !/[yd]/i.test(bare(looks.formatOf(look)))) look = looks.with(look, w.date);
    if (w.date && book.from1904) w.inner = w.inner.replace(/>([\d.]+)</, (_, n: string) => `>${Number(n) - 1462}<`);
    done.set(where, look);
    if (w.formula) out.formulas++;
    out.lists ||= Boolean(w.list);
    out.cells.set(ch, `<${px}c r="${where}"${look ? ` s="${look}"` : ''}${w.type ? ` t="${w.type}"` : ''}${w.list ? ` cm="${lists.number()}"` : ''}${w.inner ? `>${w.inner}</${px}c>` : '/>'}`);
  }
  return out;
}

/** The cell of a row in this column. They are in order */
function cellIn(row: Row | undefined, c: number): Found | undefined {
  if (!row) return undefined;
  let [lo, hi] = [0, row.cells.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (row.cells[mid].c < c) lo = mid + 1;
    else hi = mid;
  }
  return row.cells[lo]?.c === c ? row.cells[lo] : undefined;
}

/** Whether a cell holds a number, or is empty and has the format of one */
const numeric = (x: Found, format: string): boolean => /^n?$/.test(attrIn(x.tag.attrs, 't') ?? '') && (x.value !== undefined || x.formula !== undefined || /[0#]/.test(bare(format)));

/** A sheet's text with its changed cells, and without the results that may be wrong now; how many formulas have none */
function withCells(xml: string, grid: Grid, changes: Map<string, Change>, made: Made | undefined, stale: (c: number, r: number) => boolean): { text: string; emptied: number } {
  const { rows, data, dimension, prefix: px } = grid;
  /** What to put in the place of what, from the start to the end of the text */
  const cuts: { from: number; to: number; text: string }[] = [];
  // Formulas that several cells share are written out in the first of them: when that one goes, the others need their own
  const lost = new Map<string, Found>();
  let emptied = 0;
  const empty = (x: Found) => {
    if (x.value) cuts.push({ ...x.value, text: '' });
    // Its type was that of the old result
    if (attrIn(x.tag.attrs, 't')) cuts.push({ from: x.tag.from, to: x.tag.to, text: xml.slice(x.tag.from, x.tag.to).replace(/\st\s*=\s*(?:"[^"]*"|'[^']*')/, '') });
  };
  for (const x of grid.formulas) if (x.formula!.type === 'shared' && x.formula!.text && changes.has(address(x.c, x.r))) lost.set(x.formula!.si, x);
  for (const x of grid.formulas) {
    const f = x.formula!;
    if (changes.has(address(x.c, x.r))) continue;
    const from = f.type === 'shared' && !f.text ? lost.get(f.si) : undefined;
    if (from) cuts.push({ from: f.from, to: f.to, text: `<${px}f>${escapeXml(moveFormula(from.formula!.text, x.c - from.c, x.r - from.r))}</${px}f>` });
    const old = stale(x.c, x.r);
    if (old) empty(x);
    if (old || !x.value) emptied++;
    const over = old && f.ref.includes(':') && f.type !== 'shared' ? rangeOf(f.ref) : null;
    if (over) for (const y of grid.filled) if (within(over, y.c, y.r)) empty(y);
  }

  const byRow = new Map<number, Change[]>();
  for (const ch of made?.cells.keys() ?? []) {
    const list = byRow.get(ch.r);
    if (list) list.push(ch);
    else byRow.set(ch.r, [ch]);
  }
  let i = 0;
  const tail: string[] = [];
  for (const [r, list] of byRow) {
    while (i < rows.length && rows[i].r < r) i++;
    const row = rows[i]?.r === r ? rows[i] : null;
    const text = (ch: Change): string => made!.cells.get(ch)!;
    if (!row) {
      const all = `<${px}row r="${r}">${list.map(text).join('')}</${px}row>`;
      if (rows[i]) cuts.push({ from: rows[i].tag.from, to: rows[i].tag.from, text: all });
      else tail.push(all);
      continue;
    }
    let after = '';
    let at = 0;
    for (const ch of list) {
      while (at < row.cells.length && row.cells[at].c < ch.c) at++;
      const next = row.cells[at];
      if (next?.c === ch.c) cuts.push({ from: next.tag.from, to: next.to, text: text(ch) });
      else if (next) cuts.push({ from: next.tag.from, to: next.tag.from, text: text(ch) });
      else after += text(ch);
    }
    if (after && row.tag.empty) cuts.push({ from: row.tag.from, to: row.to, text: `${xml.slice(row.tag.from, row.tag.to).replace(/\s*\/>$/, '>')}${after}</${row.tag.raw}>` });
    else if (after) cuts.push({ from: row.end, to: row.end, text: after });
    if (row.tag.attrs.includes('spans') && !row.tag.empty) cuts.push({ from: row.tag.from, to: row.tag.to, text: xml.slice(row.tag.from, row.tag.to).replace(/\sspans\s*=\s*"[^"]*"/, '') });
  }
  if (tail.length && data.tag.empty) cuts.push({ from: data.tag.from, to: data.to, text: `<${data.tag.raw}>${tail.join('')}</${data.tag.raw}>` });
  else if (tail.length) cuts.push({ from: data.end, to: data.end, text: tail.join('') });
  if (dimension && changes.size) {
    const d = rangeOf(attrIn(dimension.attrs, 'ref') ?? 'A1') ?? { c1: 1, r1: 1, c2: 1, r2: 1 };
    for (const { c, r, value } of changes.values()) if (value !== null) Object.assign(d, { c1: Math.min(d.c1, c), r1: Math.min(d.r1, r), c2: Math.max(d.c2, c), r2: Math.max(d.r2, r) });
    // (an empty one that has a closing tag keeps it)
    cuts.push({ from: dimension.from, to: dimension.to, text: `<${dimension.raw} ref="${address(d.c1, d.r1)}:${columnName(d.c2)}${d.r2}"${dimension.empty ? '/>' : '>'}` });
  }
  if (!cuts.length) return { text: xml, emptied };
  const out: string[] = [];
  let at = 0;
  for (const cut of cuts.map((c, k) => ({ ...c, k })).sort((a, b) => a.from - b.from || a.to - b.to || a.k - b.k)) {
    out.push(xml.slice(at, cut.from), cut.text);
    at = cut.to;
  }
  return { text: out.join('') + xml.slice(at), emptied };
}
