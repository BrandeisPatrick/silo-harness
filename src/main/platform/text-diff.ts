// The difference of two texts, line by line, as `diff -u` writes it: what a review of a plugin's update shows, and the
// card of a changed flow. Small on purpose: these files are a few hundred lines, and one that is much bigger is cut, with a
// line that says how much.

import { lineChanges } from './line-diff';

const CONTEXT = 3;
/** Letters of one line: a program written on a single line would fill the review */
const MAX_LINE = 1000;
const cut = (line: string, most: number): string => (line.length > most ? `${line.slice(0, most)}… (${line.length - most} more letters)` : line);

type Op = { sign: ' ' | '-' | '+'; text: string };

/** Which lines stay, go and come */
function walk(a: string[], b: string[]): Op[] {
  const out: Op[] = [];
  const put = (sign: Op['sign'], lines: string[]): void => void out.push(...lines.map((text) => ({ sign, text })));
  let at = 0;
  for (const c of lineChanges(a, b)) {
    put(' ', a.slice(at, c.a));
    put('-', a.slice(c.a, c.aEnd));
    put('+', b.slice(c.b, c.bEnd));
    at = c.aEnd;
  }
  put(' ', a.slice(at));
  return out;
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
