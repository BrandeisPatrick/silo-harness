// The difference of two texts, line by line, as `diff -u` writes it: what a review of a plugin's update shows, and the
// card of a changed flow. Small on purpose: these files are a few hundred lines, and one that is much bigger is cut, with a
// line that says how much.

const CONTEXT = 3;
/** Edits it looks for; two texts that differ more are shown as one text going and the other coming */
const MAX_EDITS = 1500;
/** Letters of one line: a program written on a single line would fill the review */
const MAX_LINE = 1000;
const cut = (line: string, most: number): string => (line.length > most ? `${line.slice(0, most)}… (${line.length - most} more letters)` : line);

type Op = { sign: ' ' | '-' | '+'; text: string };

/** The shortest way from a to b (Myers): which lines stay, go and come */
function walk(a: string[], b: string[]): Op[] {
  const max = Math.min(a.length + b.length, MAX_EDITS);
  let row = new Map<number, number>([[1, 0]]);
  const rows: Map<number, number>[] = [];
  for (let d = 0; d <= max; d++) {
    rows.push(row);
    const next = new Map(row);
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (next.get(k - 1) ?? -1) < (next.get(k + 1) ?? -1)) ? (next.get(k + 1) ?? 0) : (next.get(k - 1) ?? 0) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      next.set(k, x);
      if (x >= a.length && x - k >= b.length) return back(a, b, rows, d);
    }
    row = next;
  }
  return [...a.map((text): Op => ({ sign: '-', text })), ...b.map((text): Op => ({ sign: '+', text }))];
}

function back(a: string[], b: string[], rows: Map<number, number>[], edits: number): Op[] {
  const out: Op[] = [];
  let [x, y] = [a.length, b.length];
  for (let d = edits; d >= 0; d--) {
    const row = rows[d];
    const k = x - y;
    const from = k === -d || (k !== d && (row.get(k - 1) ?? -1) < (row.get(k + 1) ?? -1)) ? k + 1 : k - 1;
    const px = d ? (row.get(from) ?? 0) : 0;
    const py = d ? px - from : 0;
    while (x > px && y > py) {
      out.push({ sign: ' ', text: a[--x] });
      y--;
    }
    if (d) out.push(x > px ? { sign: '-', text: a[--x] } : { sign: '+', text: b[--y] });
  }
  return out.reverse();
}

/**
 * `a` and `b` as lines that go, come and stay, with "@@ line n @@" before each part, `max` lines at most and `wide` letters
 * of each; '' when they are the same
 */
export function textDiff(a: string, b: string, max = 400, wide = MAX_LINE): string {
  if (a === b) return '';
  const lines = (s: string) => (s ? s.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n') : []);
  const ops = walk(lines(a), lines(b));
  const near = (i: number) => ops.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((o) => o.sign !== ' ');
  const out: string[] = [];
  let at = 1;
  let open = false;
  for (const [i, o] of ops.entries()) {
    const shown = near(i);
    if (shown && !open) out.push(`@@ line ${at} @@`);
    open = shown;
    if (shown) out.push(o.sign + cut(o.text, wide));
    if (o.sign !== '-') at++;
  }
  if (!out.length) return 'Only its line ends changed.';
  return out.length > max ? [...out.slice(0, max), `… and ${out.length - max} more lines`].join('\n') : out.join('\n');
}
