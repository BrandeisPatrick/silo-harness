// Two texts compared line by line: the one comparison behind the counts of the Changes pane, of an edit's card and of
// its row, so that no two of them differ. Exact (a longest common subsequence) up to a size; above it the lines that
// occur once in both are the fixed points, and it is exact between those.

/** The lines of a text: a Windows line end is one, and the one at the end of the text starts no further line */
export function splitLines(s: string): string[] {
  if (!s) return [];
  return s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

/** A stretch that differs: lines `a` to `aEnd` of the one text became `b` to `bEnd` of the other (from 0, the ends not included) */
export interface LineChange {
  a: number;
  aEnd: number;
  b: number;
  bEnd: number;
}

/** Cells of the table the exact comparison may fill: 2000 lines against 2000 */
const EXACT = 4_000_000;

/** What differs between two texts' lines, in order; what is not in it is the same in both */
export function lineChanges(a: readonly string[], b: readonly string[]): LineChange[] {
  const out: LineChange[] = [];
  const add = (c: LineChange): void => {
    if (c.a === c.aEnd && c.b === c.bEnd) return;
    const last = out[out.length - 1];
    if (last && last.aEnd === c.a && last.bEnd === c.b) Object.assign(last, { aEnd: c.aEnd, bEnd: c.bEnd });
    else out.push(c);
  };
  // (the stretches still to compare, the first on top)
  const todo: LineChange[] = [{ a: 0, aEnd: a.length, b: 0, bEnd: b.length }];
  while (todo.length) {
    let { a: from, aEnd: to, b: at, bEnd: end } = todo.pop()!;
    while (from < to && at < end && a[from] === b[at]) from++, at++;
    while (from < to && at < end && a[to - 1] === b[end - 1]) to--, end--;
    if (from === to || at === end) add({ a: from, aEnd: to, b: at, bEnd: end });
    else if ((to - from) * (end - at) <= EXACT) exact(a, b, { a: from, aEnd: to, b: at, bEnd: end }, add);
    else {
      const fixed = fixedPoints(a, b, { a: from, aEnd: to, b: at, bEnd: end });
      if (!fixed.length) add({ a: from, aEnd: to, b: at, bEnd: end });
      else {
        const parts: LineChange[] = [];
        for (const [x, y] of fixed) {
          parts.push({ a: from, aEnd: x, b: at, bEnd: y });
          from = x + 1;
          at = y + 1;
        }
        parts.push({ a: from, aEnd: to, b: at, bEnd: end });
        todo.push(...parts.reverse());
      }
    }
  }
  return out;
}

function exact(a: readonly string[], b: readonly string[], { a: from, aEnd, b: at, bEnd }: LineChange, add: (c: LineChange) => void): void {
  const n = aEnd - from;
  const m = bEnd - at;
  // Lines are compared a few million times: as numbers
  const ids = new Map<string, number>();
  const id = (l: string): number => ids.get(l) ?? (ids.set(l, ids.size), ids.size - 1);
  const x = Uint32Array.from({ length: n }, (_, i) => id(a[from + i]));
  const y = Uint32Array.from({ length: m }, (_, j) => id(b[at + j]));
  // common[i * w + j]: how many lines x from i on and y from j on have in common, in order
  const w = m + 1;
  const common = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) common[i * w + j] = x[i] === y[j] ? common[(i + 1) * w + j + 1] + 1 : Math.max(common[(i + 1) * w + j], common[i * w + j + 1]);
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const [i0, j0] = [i, j];
    while (i < n && (j === m || (x[i] !== y[j] && common[(i + 1) * w + j] >= common[i * w + j + 1]))) i++;
    while (j < m && (i === n || (x[i] !== y[j] && common[(i + 1) * w + j] < common[i * w + j + 1]))) j++;
    if (i > i0 || j > j0) add({ a: from + i0, aEnd: from + i, b: at + j0, bEnd: at + j });
    else while (i < n && j < m && x[i] === y[j]) i++, j++;
  }
}

/** Lines that occur once in both, as pairs of their places: as many of them as stand in the same order in both */
function fixedPoints(a: readonly string[], b: readonly string[], { a: from, aEnd, b: at, bEnd }: LineChange): [number, number][] {
  const seen = new Map<string, { a: number; b: number }>();
  for (let i = from; i < aEnd; i++) seen.set(a[i], { a: seen.has(a[i]) ? -1 : i, b: -1 });
  for (let j = at; j < bEnd; j++) {
    const s = seen.get(b[j]);
    if (s) s.b = s.b === -1 ? j : -2;
  }
  const pairs = [...seen.values()].filter((s) => s.a >= 0 && s.b >= 0);
  // The longest run of them that goes up in both (`a` goes up already, but for the order of the map's keys)
  pairs.sort((p, q) => p.a - q.a);
  const tops: number[] = [];
  const before: number[] = [];
  pairs.forEach((p, i) => {
    let lo = 0;
    let hi = tops.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tops[mid]].b < p.b) lo = mid + 1;
      else hi = mid;
    }
    before[i] = lo ? tops[lo - 1] : -1;
    tops[lo] = i;
  });
  const out: [number, number][] = [];
  for (let i = tops.length ? tops[tops.length - 1] : -1; i >= 0; i = before[i]) out.push([pairs[i].a, pairs[i].b]);
  return out.reverse();
}

/** How many lines were added and removed */
export function countLines(changes: readonly LineChange[]): { added: number; removed: number } {
  return changes.reduce((n, c) => ({ added: n.added + c.bEnd - c.b, removed: n.removed + c.aEnd - c.a }), { added: 0, removed: 0 });
}
