// What read_file shows of a Word document and what of it is the text: the marks it puts among the words (docx-read.ts) are
// no part of the paragraph that an edit changes, and a model writes some signs in another way than Word.

import { rubyOf, SIGNS } from './docx-read';
import { attr, below, type El } from './xml';
import { OfficeError } from './zip';

export const short = (s: string): string => (s.length > 80 ? `${s.slice(0, 80)}…` : s).replace(/\s+/g, ' ');

/** Signs a model writes in another way than Word: each is one character on both sides */
export const alike = (s: string): string => s.replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[‐‑‒–—]/g, '-').replace(/[\u00a0\u2007\u202f]/g, ' ');
/** Signs that are no letters of the text: a box of a form, a tick from a picture font */
const BOXES = new RegExp(`[${[...new Set([...Object.values(SIGNS), '□'])].join('')}]`, 'g');
const NOTES = /\[comment \d+\]|\[\^\d+\]/g;
const LINKS = /\[([^\]]*)\]\(((?:https?:|mailto:)[^)\s]*)\)/g;

/** What some marks have in them: words with how they are said, and who changed something */
export interface Names {
  rubies: { base: string; said: string }[];
  editors: string[];
}
export const namesIn = (roots: El[]): Names => ({
  rubies: roots.flatMap((r) => below(r, 'w:ruby')).map(rubyOf),
  editors: [...new Set([...roots.flatMap((r) => below(r, 'w:ins', 'w:del', 'w:moveFrom', 'w:moveTo')).map((c) => attr(c, 'author') ?? ''), 'somebody'])].filter(Boolean).sort((a, b) => b.length - a.length),
});

/** Without the marks among the words */
export const wordsIn = (s: string, { rubies }: Names): string => rubies.reduce((t, r) => t.replaceAll(`${r.base}(${r.said})`, r.base), s).replace(/~~/g, '').replace(BOXES, '').replace(NOTES, '').replace(LINKS, '$1');
/** … and without the one before a heading or in a list */
export const unmarked = (s: string, names: Names): string => wordsIn(s, names).replace(/^(?:#{1,6} |\s*- )/, '');

/** Without the marks of tracked changes: what was added is text, what was deleted is none */
export function accepted(s: string, { editors }: Names): string {
  const who = `(?:\\((?:${editors.map((e) => e.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|')})\\))?`;
  return s
    .replace(new RegExp(`\\{--.*?--\\}${who}`, 'g'), '')
    .replace(new RegExp(`\\{\\+\\+(.*?)\\+\\+\\}${who}`, 'g'), '$1');
}
/** … nor those of hidden text and of pictures */
export const settled = (s: string, names: Names): string => accepted(s, names).replace(/\{hidden: ([^}]*)\}/g, '$1').replace(/\[image \d+(?:: [^\]]*)?\]/g, '');

/** Refuses a new text with marks that the old one does not have: they would be left out, or stand in it as they are written */
export function sameMarks(old: string, next: string): void {
  if (next.split('~~').length > old.split('~~').length) throw new OfficeError('was not changed: new_text is plain text, so ~~ would stand in it. Nothing is struck out here; a tracked change shows the old words as taken out');
  // Read without them the two would be the same, and the box as it was
  const boxes = (t: string) => (t.match(BOXES) ?? []).join('');
  if (boxes(old) !== boxes(next)) throw new OfficeError(`was not changed: a box or sign (${boxes(old + next)}) is no text in it, so it is not changed here. Give new_text with the signs of old_text, and ask the user to tick a box in Word`);
  const marks = (t: string) => [...(t.match(/\{--.*?--\}|\{\+\+|\+\+\}|\{hidden: |\[image \d+|\[text box\]/g) ?? []), ...(t.match(NOTES) ?? []), ...[...t.matchAll(LINKS)].map((m) => m[2])];
  const there = marks(old);
  for (const m of marks(next)) {
    const at = there.indexOf(m);
    if (at < 0) throw new OfficeError(`was not changed: ${m.trim()} is how read_file shows what is no text, and new_text has it where old_text does not. Ask the user to change that in Word`);
    there.splice(at, 1);
  }
}

/** Whether a place in a text is inside a word, or inside a number as 1,200.50. (Chinese, Japanese and Thai have no spaces: each letter counts) */
const LETTER = '(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}])[\\p{L}\\p{N}]';
const [ENDS_IN, BEGINS_WITH] = [new RegExp(`${LETTER}$`, 'u'), new RegExp(`^${LETTER}`, 'u')];
const inWord = (s: string, i: number): boolean => (ENDS_IN.test(s.slice(Math.max(0, i - 2), i)) && BEGINS_WITH.test(s.slice(i, i + 2))) || (/\d[.,]?$/.test(s.slice(0, i).slice(-2)) && /^[.,]?\d/.test(s.slice(i, i + 2)));

/** The words that differ: what two texts have in common before and after them stays as it is. `seen`: how a text is compared */
export function differing(old: string, next: string, seen: (s: string) => string): { from: number; old: string; next: string } {
  const [x, y] = [seen(old), seen(next)];
  let a = 0;
  while (a < x.length && a < y.length && x[a] === y[a]) a++;
  while (a > 0 && (inWord(x, a) || inWord(y, a))) a--;
  let z = 0;
  while (z < x.length - a && z < y.length - a && x[x.length - 1 - z] === y[y.length - 1 - z]) z++;
  while (z > 0 && (inWord(x, x.length - z) || inWord(y, y.length - z))) z--;
  return { from: a, old: old.slice(a, old.length - z), next: next.slice(a, next.length - z) };
}
