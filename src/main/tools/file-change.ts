// What a write or an edit does to a file, as whole lines of the file on the disk: the picture on its approval card, and
// the same one afterwards in its row, in the turn's card and on the phone. It is made from the bytes that will be written.

import type { FileChange, FileHunk } from '../../shared/types';
import { countLines, decodeText, isBinary, lineChanges, splitLines } from '../platform';

/** Unchanged lines around a change */
const AROUND = 3;
/** A text larger than this is not compared: the card says so, and shows what the call says as it did before */
export const MAX_COMPARED = 1024 * 1024;
/** What is kept with the session of one change: about the length of a long file */
const KEPT_LINES = 2000;
const KEPT_CHARS = 120_000;

/** `before`: the file's bytes, null when none is there */
export function fileChange(kind: 'write' | 'edit', before: Buffer | null, next: Buffer): FileChange {
  const change: FileChange = { kind: kind === 'edit' ? 'edit' : before ? 'overwrite' : 'new', added: 0, removed: 0, hunks: [] };
  if (Math.max(before?.length ?? 0, next.length) > MAX_COMPARED) return { ...change, unshown: 'large' };
  if ((before && isBinary(before)) || isBinary(next)) return { ...change, unshown: 'binary' };
  const { text: was, encoding } = before ? decodeText(before) : { text: '', encoding: 'utf8' as const };
  // (an edit writes in the file's own encoding)
  const will = kind === 'edit' ? next.toString(encoding) : decodeText(next).text;
  const a = splitLines(was);
  const b = splitLines(will);
  const changes = lineChanges(a, b);
  Object.assign(change, countLines(changes));
  for (let i = 0; i < changes.length; ) {
    // Changes whose surroundings touch are one piece
    let j = i + 1;
    while (j < changes.length && changes[j].a - changes[j - 1].aEnd <= AROUND * 2) j++;
    const start = Math.min(AROUND, changes[i].a);
    const hunk: FileHunk = { old: changes[i].a - start + 1, new: changes[i].b - start + 1, lines: [] };
    let at = changes[i].a - start;
    for (const c of changes.slice(i, j)) {
      hunk.lines.push(...a.slice(at, c.a).map((l) => ` ${l}`), ...a.slice(c.a, c.aEnd).map((l) => `-${l}`), ...b.slice(c.b, c.bEnd).map((l) => `+${l}`));
      at = c.aEnd;
    }
    hunk.lines.push(...a.slice(at, at + AROUND).map((l) => ` ${l}`));
    change.hunks.push(hunk);
    i = j;
  }
  const windows = (s: string): boolean => s.includes('\r\n');
  if (before && was !== will && (!changes.length || (windows(was) !== windows(will) && was.includes('\n') && will.includes('\n')))) change.ends = true;
  return change;
}

/** The change with no more than so many lines and characters, and how many of its added and removed ones are left out */
export function cutChange(change: FileChange, maxLines: number, maxChars: number): FileChange {
  const hunks: FileHunk[] = [];
  let lines = 0;
  let chars = 0;
  let left = 0;
  for (const h of change.hunks) {
    let n = 0;
    while (!left && n < h.lines.length && lines < maxLines && chars + h.lines[n].length <= maxChars) {
      chars += h.lines[n++].length;
      lines++;
    }
    if (n) hunks.push(n === h.lines.length ? h : { ...h, lines: h.lines.slice(0, n) });
    left += h.lines.slice(n).filter((l) => l[0] !== ' ').length;
  }
  return left ? { ...change, hunks, cut: (change.cut ?? 0) + left } : change;
}

/** What is kept of it once it is written: a new file's lines are the call's own text */
export const keptChange = (change: FileChange): FileChange => (change.kind === 'new' ? { ...change, hunks: [] } : cutChange(change, KEPT_LINES, KEPT_CHARS));
