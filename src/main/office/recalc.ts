// Which results of a workbook's formulas may be wrong once some of its cells have changed: those of formulas that read one
// of these cells, or the result of another such formula, and so on. What cannot be told from a formula's text counts as
// reading everything. The others are as right as they were, and stay in the file.

import { MAX_COLUMN, type Range } from './cells';
import { type Around, type Formula, moved, Reader } from './formulas';

/** Ranges up to this size are looked up by their cells */
const SMALL = 24;
/** After so many rounds the rest counts as changed: chains of large ranges over thousands of steps */
const ROUNDS = 40;
/** So many formulas are followed, and so many cells that they read one by one. With more all results go: the process that does it has 1 GB */
export const MOST_FORMULAS = 250_000;
const MOST_CELLS = 1_500_000;

interface Node {
  /** Its own cell, and for one that fills several all of them */
  key: number;
  sheet: number;
  fills: Range;
  stale: boolean;
}

export class Results {
  private readonly nodes: Node[] = [];
  /** By cell: the formulas that read it */
  private readonly near = new Map<number, number[]>();
  /** By sheet: larger ranges and the formula that reads them */
  private readonly far: { area: Range; node: number }[][];
  private readonly numbers: Map<string, number>;
  private readonly known = new Map<string, { sheet: number; area: Range }[] | null>();
  private readonly found: number[] = [];
  private all = false;
  private entries = 0;

  /** `texts`: what each defined name stands for, by its name in small letters */
  constructor(private readonly around: Around, private readonly texts: Map<string, string[]>) {
    this.far = around.sheets.map(() => []);
    this.numbers = new Map(around.sheets.map((s, i) => [s.toLowerCase(), i]));
  }

  private key = (sheet: number, c: number, r: number): number => (sheet * 0x200000 + r) * (MAX_COLUMN + 1) + c;

  /** `f`: null when it could not be read. `dc`, `dr`: how far this one is from the cell the formula was written in */
  add(sheet: string, c: number, r: number, f: Formula | null, fills?: Range, dc = 0, dr = 0): void {
    if (this.all) return;
    const own = this.numbers.get(sheet.toLowerCase()) ?? 0;
    const n = this.nodes.push({ key: this.key(own, c, r), sheet: own, fills: fills ?? { c1: c, r1: r, c2: c, r2: r }, stale: false }) - 1;
    const reads = f && this.readsOf(f, own, dc, dr);
    if (!reads) return void this.found.push(n);
    for (const { sheet: s, area } of reads) {
      if ((area.c2 - area.c1 + 1) * (area.r2 - area.r1 + 1) > SMALL) this.far[s].push({ area, node: n });
      else {
        for (let y = area.r1; y <= area.r2; y++) {
          for (let x = area.c1; x <= area.c2; x++) {
            const k = this.key(s, x, y);
            const list = this.near.get(k);
            if (list) list.push(n);
            else this.near.set(k, [n]);
            this.entries++;
          }
        }
      }
    }
    if (this.entries > MOST_CELLS) this.everything();
  }

  /** null: it cannot be told */
  private readsOf(f: Formula, own: number, dc: number, dr: number): { sheet: number; area: Range }[] | null {
    if (f.untold) return null;
    const out: { sheet: number; area: Range }[] = [];
    for (const a of f.areas) {
      const from = a.sheet === undefined ? own : this.numbers.get(a.sheet.toLowerCase());
      const to = a.last === undefined ? from : this.numbers.get(a.last.toLowerCase());
      if (from === undefined || to === undefined) return null;
      const area = dc || dr ? moved(a, dc, dr) : a;
      for (let s = Math.min(from, to); s <= Math.max(from, to); s++) out.push({ sheet: s, area });
    }
    for (const name of [...f.names, ...f.tables]) {
      const reads = this.named(name.toLowerCase());
      if (!reads) return null;
      out.push(...reads);
    }
    return out;
  }

  /** What a table or a defined name stands for */
  private named(name: string): { sheet: number; area: Range }[] | null {
    const has = this.known.get(name);
    if (has !== undefined) return has;
    // (one that leads back to itself)
    this.known.set(name, null);
    const table = this.around.tables.find((t) => t.name.toLowerCase() === name);
    let reads: { sheet: number; area: Range }[] | null = table ? [{ sheet: this.numbers.get(table.sheet.toLowerCase()) ?? 0, area: table.at }] : null;
    const texts = this.texts.get(name);
    if (!table && texts) {
      reads = [];
      for (const text of texts) {
        const f = readable(text);
        // (without a sheet or a $ it is about the cell it is used in)
        const more = f && f.areas.every((a) => a.sheet !== undefined && a.fixed.c1 && a.fixed.r1 && a.fixed.c2 && a.fixed.r2) ? this.readsOf(f, 0, 0, 0) : null;
        reads = more && reads ? [...reads, ...more] : null;
      }
    }
    this.known.set(name, reads);
    return reads;
  }

  /** Everything counts as changed: a formula may fill cells that nobody can name before Excel has worked it out */
  everything(): void {
    this.all = true;
    this.near.clear();
  }

  /** The formulas whose results may be wrong when these cells change; the answer asks for one by its cell */
  after(changes: { sheet: string; c: number; r: number }[]): (sheet: string, c: number, r: number) => boolean {
    const queue = changes.map((x) => this.key(this.numbers.get(x.sheet.toLowerCase()) ?? 0, x.c, x.r));
    // The cells that changed since the last look at the larger ranges: by sheet and column, their rows
    let fresh = new Map<number, number[]>();
    const mark = (n: number) => {
      const node = this.nodes[n];
      if (node.stale) return;
      node.stale = true;
      const { c1, r1, c2, r2 } = node.fills;
      if ((c2 - c1 + 1) * (r2 - r1 + 1) > 5000) this.all = true;
      else for (let y = r1; y <= r2; y++) for (let x = c1; x <= c2; x++) queue.push(this.key(node.sheet, x, y));
    };
    if (changes.length) for (const n of this.found) mark(n);
    for (let round = 0; !this.all && queue.length; round++) {
      for (let k = queue.pop(); k !== undefined; k = queue.pop()) {
        for (const n of this.near.get(k) ?? []) mark(n);
        const c = k % (MAX_COLUMN + 1);
        const rest = (k - c) / (MAX_COLUMN + 1);
        const r = rest % 0x200000;
        const column = ((rest - r) / 0x200000) * (MAX_COLUMN + 1) + c;
        const rows = fresh.get(column);
        if (rows) rows.push(r);
        else fresh.set(column, [r]);
      }
      if (round >= ROUNDS) this.all = true;
      const columns = this.far.map(() => [] as { c: number; rows: number[] }[]);
      for (const [column, rows] of fresh) columns[Math.floor(column / (MAX_COLUMN + 1))].push({ c: column % (MAX_COLUMN + 1), rows: rows.sort((a, b) => a - b) });
      fresh = new Map();
      this.far.forEach((list, s) => {
        if (columns[s].length) for (const { area, node } of list) if (!this.nodes[node].stale && columns[s].some((x) => x.c >= area.c1 && x.c <= area.c2 && within(x.rows, area.r1, area.r2))) mark(node);
      });
    }
    if (this.all) return () => changes.length > 0;
    const stale = new Set(this.nodes.filter((n) => n.stale).map((n) => n.key));
    return (sheet, c, r) => stale.has(this.key(this.numbers.get(sheet.toLowerCase()) ?? 0, c, r));
  }
}

/** Whether one of the sorted rows is from `r1` to `r2` */
function within(rows: number[], r1: number, r2: number): boolean {
  let [lo, hi] = [0, rows.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid] < r1) lo = mid + 1;
    else hi = mid;
  }
  return lo < rows.length && rows[lo] <= r2;
}

/** A formula that is in a file; null when it is none that can be read here */
export function readable(text: string): Formula | null {
  try {
    return new Reader(text).read();
  } catch {
    return null;
  }
}
