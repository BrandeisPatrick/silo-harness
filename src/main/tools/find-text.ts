// Where the text an edit names is in a file: the exact place is edit_file's own search, and this is what helps when there is
// none. A match that only treats runs of whitespace, quotes and dashes as equal, and the lines most like it for the error.

import { BOM } from '../platform';

/** Curly quotes, long dashes and no-break spaces folded to ASCII, one character for one so offsets stay put */
function foldPunctuation(t: string): string {
  return t.replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"').replace(/[‐-―−]/g, '-').replace(/[   ]/g, ' ');
}

/** [start, end) offsets of the unique match, null, or 'ambiguous'. */
type Span = { start: number; end: number } | null | 'ambiguous';

/** Lines compared with leading and trailing whitespace stripped. */
function matchTrimmedLines(haystack: string, needle: string): Span {
  const want = needle.split('\n').map((l) => l.trim());
  while (want.length && !want[want.length - 1]) want.pop();
  while (want.length && !want[0]) want.shift();
  if (!want.length) return null;
  const lines = haystack.split('\n');
  const offsets: number[] = [];
  let at = 0;
  for (const l of lines) {
    offsets.push(at);
    at += l.length + 1;
  }
  const hits: { start: number; end: number }[] = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length; j++) {
      if (lines[i + j].trim() !== want[j]) {
        ok = false;
        break;
      }
    }
    // (the file's own mark at its start, and the last line's CR, are not part of the match)
    if (ok) hits.push({ start: i === 0 && haystack.startsWith(BOM) ? BOM.length : offsets[i], end: offsets[i + want.length - 1] + lines[i + want.length - 1].replace(/\r$/, '').length });
  }
  if (!hits.length) return null;
  if (hits.length > 1 && new Set(hits.map((h) => haystack.slice(h.start, h.end))).size > 1) return 'ambiguous';
  return hits[0];
}

/**
 * The text's whitespace-separated tokens compared in order: a run of whitespace (a newline included) equals any other
 * run, but never matches where the other text has none. The first token may end a longer one and the last may start one.
 */
function matchTokens(haystack: string, needle: string): Span {
  const want = needle.split(/\s+/).filter(Boolean);
  if (want.length < 2) return null;
  const toks: { t: string; start: number }[] = [];
  for (const m of haystack.matchAll(/\S+/g)) toks.push({ t: m[0], start: m.index ?? 0 });
  const hits: { start: number; end: number }[] = [];
  const last = want.length - 1;
  for (let i = 0; i + want.length <= toks.length; i++) {
    if (!toks[i].t.endsWith(want[0]) || !toks[i + last].t.startsWith(want[last])) continue;
    let ok = true;
    for (let j = 1; j < last; j++) {
      if (toks[i + j].t !== want[j]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const start = toks[i].start + toks[i].t.length - want[0].length;
    hits.push({ start, end: toks[i + last].start + want[last].length });
    if (hits.length > 1) return 'ambiguous';
  }
  return hits[0] ?? null;
}

/**
 * Finds `needle` in `haystack` when only whitespace (or quote and dash style) differs: lines with their ends trimmed,
 * then runs of whitespace treated as one, then both again with curly quotes and long dashes folded to ASCII. Never
 * matches where one text has whitespace between two tokens and the other has none. Returns the exact original text
 * of the unique match with its lines, null if none, or 'ambiguous'.
 */
export function fuzzyMatch(haystack: string, needle: string): { text: string; startLine: number; endLine: number; how: string } | null | 'ambiguous' {
  const tries: [string, string, string][] = [[haystack, needle, 'whitespace']];
  const fh = foldPunctuation(haystack);
  const fn = foldPunctuation(needle);
  if (fh !== haystack || fn !== needle) tries.push([fh, fn, 'whitespace and quote style']);
  for (const [h, n, how] of tries) {
    for (const find of [matchTrimmedLines, matchTokens]) {
      const span = find(h, n);
      if (span === 'ambiguous') return span;
      if (!span) continue;
      const text = haystack.slice(span.start, span.end);
      const startLine = haystack.slice(0, span.start).split('\n').length;
      return { text, startLine, endLine: startLine + (text.match(/\n/g)?.length ?? 0), how };
    }
  }
  return null;
}

/** The exact original text of the unique whitespace-tolerant match (see fuzzyMatch), null if none, or 'ambiguous'. */
export function fuzzyFind(haystack: string, needle: string): string | null | 'ambiguous' {
  const m = fuzzyMatch(haystack, needle);
  return m === null || m === 'ambiguous' ? m : m.text;
}

/** Character-bigram similarity of two lines (Dice), 0 to 1 */
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) grams.set(a.slice(i, i + 2), (grams.get(a.slice(i, i + 2)) ?? 0) + 1);
  let both = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const n = grams.get(g) ?? 0;
    if (n > 0) {
      both++;
      grams.set(g, n - 1);
    }
  }
  return (2 * both) / (a.length + b.length - 2);
}

/** Up to 8 lines of the file from the one most like old_string's first non-empty line, numbered; '' when none is close. */
export function closestLines(data: string, oldStr: string): string {
  const first = oldStr.split('\n').map((l) => l.trim()).find(Boolean);
  if (!first) return '';
  const lines = data.split('\n');
  let best = -1;
  let score = 0.4;
  lines.forEach((l, i) => {
    const s = similarity(l.trim(), first);
    if (s > score) {
      score = s;
      best = i;
    }
  });
  if (best < 0) return '';
  const shown = lines.slice(best, best + 8);
  const width = String(best + shown.length).length;
  return shown.map((l, i) => `${String(best + 1 + i).padStart(width)}| ${l}`).join('\n');
}
