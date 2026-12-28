// The tables of a workbook when cells change: their columns are called what their head says, and one grows by the rows that
// are written right under it, as in Excel. It takes in no row that held something, nor one that reads the table: a total
// that the table has in it counts itself.

import { address, moveFormula, type Range, rangeOf } from './cells';
import type { Around } from './formulas';
import type { Package } from './package';
import { readable } from './recalc';
import { attr, attrIn, els, escapeXml, first, setAttr } from './xml';
import type { Change, Grid } from './xlsx-edit';
import { OfficeError } from './zip';

interface Place {
  sheet: string;
  c: number;
  r: number;
}
interface Reads {
  /** The cells it reads, with the table as large as it would be */
  areas: (Range & { sheet: string })[];
  /** It reads rows of the table that it is not in, as a total does */
  whole: boolean;
  /** … and cells of its own row */
  own: boolean;
}
type Table = Around['tables'][number];

/** So many formulas are followed from one to the next */
const MOST = 200_000;
const inside = (x: Range, c: number, r: number): boolean => c >= x.c1 && c <= x.c2 && r >= x.r1 && r <= x.r2;

export class Tables {
  /** The formulas there are after the change: by sheet and column, their rows in order */
  private readonly formulas = new Map<string, Map<number, { rows: number[]; texts: string[] }>>();
  private left = MOST;

  constructor(
    private readonly file: Package,
    private readonly about: { around: Around; stands: Map<string, string[]> },
    private readonly sheets: Map<string, { grid: Grid; changes?: Map<string, Change> }>,
  ) {}

  /** What to say of it: that it grew, or why a row is not in it */
  edit(part: string, sheet: string): string[] {
    const { file } = this;
    const changes = this.sheets.get(sheet)!.changes!;
    const root = file.tree(part);
    const ref = rangeOf(attr(root, 'ref') ?? '');
    if (!ref) return [];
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
    const table = this.about.around.tables.find((t) => t.sheet === sheet && t.at.c1 === ref.c1 && t.at.r1 === ref.r1);
    const { r2, say } = table && !Number(attr(root, 'totalsRowCount') ?? 0) ? this.grown(table) : { r2: ref.r2, say: [] };
    if (r2 !== ref.r2) {
      const next = `${address(ref.c1, ref.r1)}:${address(ref.c2, r2)}`;
      setAttr(root, 'ref', next);
      const filter = first(root, 'x:autoFilter');
      if (filter) setAttr(filter, 'ref', next);
      say.push(`The table ${table!.name} grew to ${next}: what is written right under a table belongs to it. Leave a row empty above anything that does not.`);
    }
    file.put(part, root);
    return say;
  }

  /** How far down the table goes after the change */
  private grown(t: Table): { r2: number; say: string[] } {
    const { grid, changes } = this.sheets.get(t.sheet)!;
    const others = this.about.around.tables.filter((x) => x !== t && x.sheet === t.sheet && x.at.c1 <= t.at.c2 && x.at.c2 >= t.at.c1);
    const wide = Array.from({ length: t.at.c2 - t.at.c1 + 1 }, (_, i) => t.at.c1 + i);
    const written = (r: number) => wide.some((c) => (changes!.get(address(c, r))?.value ?? null) !== null);
    let { r2 } = t.at;
    const held = new Map<number, Grid['rows'][number]>();
    for (const row of grid.rows) if (row.r > r2) held.set(row.r, row);
    const cells = (r: number) => (held.get(r)?.cells ?? []).filter((x) => x.c >= t.at.c1 && x.c <= t.at.c2 && (x.value || x.formula || attrIn(x.tag.attrs, 't') === 'inlineStr'));
    while (written(r2 + 1) && !cells(r2 + 1).length && !others.some((x) => r2 + 1 >= x.at.r1 && r2 + 1 <= x.at.r2)) {
      const r = r2 + 1;
      if (wide.some((c) => this.isTotal(t, { sheet: t.sheet, c, r }))) break;
      r2 = r;
    }
    // A row put where the total was, and the total under it: whoever wrote that wants the row in the table
    const r = r2 + 1;
    const was = cells(r).some((x) => x.formula && this.reads(t, x.formula.text, { sheet: t.sheet, c: x.c, r }, r2).whole);
    if (!was || !written(r) || wide.some((c) => this.isTotal(t, { sheet: t.sheet, c, r }))) return { r2, say: [] };
    return { r2, say: [`Row ${r} is not in the table ${t.name}, since it held something before, and formulas that read the table do not count it. To add it, empty the rows from ${r} on that you wrote with null, and write them again in the next call.`] };
  }

  /** Whether a cell of a row under the table is about the table, not a part of it */
  private isTotal(t: Table, at: Place): boolean {
    const text = this.formulaAt(at);
    if (text === null) return false;
    const { areas, whole, own } = this.reads(t, text, at, at.r);
    // A column that is worked out goes on as in the row above it: =SUM(B$2:B4), beside a sum up to there
    const above = this.formulaAt({ ...at, r: at.r - 1 });
    const goesOn = above !== null && this.plain(t, moveFormula(above, 0, 1)) === this.plain(t, text);
    if (whole && !own && !goesOn) return true;
    const circle = this.countsItself(t, at, text);
    // (not known: it stays out, but for what goes on as above or reads only its own row)
    return circle ?? (!goesOn && areas.some((a) => a.sheet.toLowerCase() !== at.sheet.toLowerCase() || a.r1 !== at.r || a.r2 !== at.r));
  }

  /** Whether it reads its own cell once the table has its row, also by way of other cells; null when those are too many */
  private countsItself(t: Table, at: Place, text: string): boolean | null {
    if (this.left <= 0) return null;
    const todo = [{ text, from: at }];
    const seen = new Set<string>();
    for (let next = todo.pop(); next; next = todo.pop()) {
      for (const area of this.reads(t, next.text, next.from, at.r).areas) {
        if (area.sheet.toLowerCase() === at.sheet.toLowerCase() && inside(area, at.c, at.r)) return true;
        for (const [c, { rows, texts }] of this.of(area.sheet)) {
          if (c < area.c1 || c > area.c2) continue;
          let [lo, hi] = [0, rows.length];
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (rows[mid] < area.r1) lo = mid + 1;
            else hi = mid;
          }
          for (; lo < rows.length && rows[lo] <= area.r2; lo++) {
            if (--this.left <= 0) return null;
            const key = `${area.sheet.toLowerCase()}!${c} ${rows[lo]}`;
            if (!seen.has(key)) todo.push({ text: texts[lo], from: { sheet: area.sheet, c, r: rows[lo] } });
            seen.add(key);
          }
        }
      }
    }
    return false;
  }

  /** What a formula reads. `r2`: the last row that the table would have */
  private reads(t: Table, text: string, at: Place, r2: number, deep = 0): Reads {
    const out: Reads = { areas: [], whole: false, own: false };
    const f = deep > 5 ? null : readable(text);
    if (!f) return out;
    const first = t.at.r1 + 1;
    const ask = (name: string, asked: string) => {
      const x = name ? this.about.around.tables.find((o) => o.name.toLowerCase() === name.toLowerCase()) : t;
      if (!x || (/#Headers/i.test(asked) && !/#(All|Data|Totals)/i.test(asked))) return;
      const mine = x === t;
      const row = /@|#This Row/i.test(asked);
      const [c1, c2] = columnsOf(asked, x);
      out.areas.push({ sheet: x.sheet, c1, c2, r1: row ? at.r : x.at.r1 + 1, r2: row ? at.r : mine ? r2 : x.at.r2 });
      if (mine) out[row ? 'own' : 'whole'] = true;
    };
    f.tables.forEach((name, i) => ask(name, f.asked[i]));
    for (const a of f.areas) {
      const sheet = a.sheet ?? at.sheet;
      out.areas.push({ sheet, c1: a.c1, c2: a.c2, r1: a.r1, r2: a.r2 });
      if (sheet.toLowerCase() !== t.sheet.toLowerCase() || a.c1 > t.at.c2 || a.c2 < t.at.c1) continue;
      if (inside({ ...a, c1: at.c, c2: at.c }, at.c, at.r)) out.own = true;
      else if (a.r1 <= r2 && a.r2 >= first && (a.r2 > a.r1 || (a.r1 <= first && a.r2 >= t.at.r2))) out.whole = true;
    }
    for (const name of f.names) {
      if (this.about.around.tables.some((x) => x.name.toLowerCase() === name.toLowerCase())) ask(name, '');
      for (const stands of this.about.stands.get(name.toLowerCase()) ?? []) {
        const more = this.reads(t, stands, at, r2, deep + 1);
        out.areas.push(...more.areas);
        out.whole ||= more.whole;
      }
    }
    // (where these end only Excel can say)
    out.whole ||= /\b(OFFSET|INDIRECT)\(/i.test(text.replace(/"(?:[^"]|"")*"/g, ''));
    return out;
  }

  /** A formula in one way of writing it: [@Amount] is Sales[[#This Row],[Amount]] in the file */
  private plain = (t: Table, text: string): string =>
    text
      .replace(/(^|[^\p{L}\p{N}_.\]])\[(?=[@[])/gu, (_, before: string) => `${before}${t.name}[`)
      .replace(/\[@\[([^\]]*)\]\]|\[@([^\]]*)\]/g, (_, a?: string, b?: string) => `[[#This Row],[${a ?? b}]]`)
      .replace(/_xlfn\.|_xlws\.|\s+/g, '')
      .toLowerCase();

  private formulaAt({ sheet, c, r }: Place): string | null {
    const has = this.of(sheet).get(c);
    if (!has) return null;
    let [lo, hi] = [0, has.rows.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (has.rows[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    return has.rows[lo] === r ? has.texts[lo] : null;
  }

  private of(name: string): Map<number, { rows: number[]; texts: string[] }> {
    const has = this.formulas.get(name.toLowerCase());
    if (has) return has;
    const out = new Map<number, { rows: number[]; texts: string[] }>();
    this.formulas.set(name.toLowerCase(), out);
    const sheet = [...this.sheets].find(([s]) => s.toLowerCase() === name.toLowerCase())?.[1];
    if (!sheet) return out;
    const all: { c: number; r: number; text: string }[] = [];
    const shared = new Map<string, Grid['formulas'][number]>();
    for (const x of sheet.grid.formulas) if (x.formula!.type === 'shared' && x.formula!.text) shared.set(x.formula!.si, x);
    for (const x of sheet.grid.formulas) {
      if (sheet.changes?.has(address(x.c, x.r))) continue;
      const from = x.formula!.type === 'shared' && !x.formula!.text ? shared.get(x.formula!.si) : undefined;
      all.push({ c: x.c, r: x.r, text: from ? moveFormula(from.formula!.text, x.c - from.c, x.r - from.r) : x.formula!.text });
    }
    for (const { c, r, value } of sheet.changes?.values() ?? []) if (typeof value === 'string' && /^=./.test(value)) all.push({ c, r, text: value.slice(1) });
    for (const { c, r, text } of all.sort((a, b) => a.r - b.r)) {
      const column = out.get(c) ?? { rows: [], texts: [] };
      out.set(c, column);
      column.rows.push(r);
      column.texts.push(text);
    }
    return out;
  }
}

/** The columns of a table that a formula asks for, from the first to the last: all of them when it names none */
function columnsOf(asked: string, t: Table): [number, number] {
  const plain = (s: string) => s.replace(/'(.)/g, '$1').trim().toLowerCase();
  const named = asked.replace(/^\s*@\s*/, '').replace(/\[#[^\]]*\]|#(?:All|Data|Headers|Totals|This Row)/gi, '');
  const parts = [...named.matchAll(/\[((?:[^[\]']|'.)*)\]/g)].map((m) => plain(m[1]));
  const wanted = parts.length ? parts : named.replace(/[\s,]/g, '') ? [plain(named)] : [];
  const at = wanted.map((w) => t.columns.findIndex((c) => c.toLowerCase() === w)).filter((i) => i >= 0);
  return at.length ? [t.at.c1 + Math.min(...at), t.at.c1 + Math.max(...at)] : [t.at.c1, t.at.c2];
}
