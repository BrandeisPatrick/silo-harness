// One change of a file undone, the rest of it left as it is: the text put together from the file's lines now and the
// lines that stood there. The caller names the change by the lines it saw; a file that has others there is not touched.

import type { ChangePart } from '../../shared/types';

/** Lines with their endings */
const withEnds = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const bare = (line: string): string => line.replace(/\r?\n$/, '');
/** The lines an empty text has: the window shows one, empty */
const areAt = (lines: string[], at: number, want: string[]): boolean => at >= 0 && want.every((t, i) => (at + i < lines.length ? bare(lines[at + i]) === t : t === ''));

/** `current` with the change undone, or null when its lines (or those of `original`) are not the ones the change names. */
export function undoPart(original: string, current: string, part: ChangePart): string | null {
  const was = withEnds(original);
  const now = withEnds(current);
  const from = part.newStart - 1;
  const old = part.oldStart - 1;
  if (!part.newLines.length && !part.oldLines.length) return null;
  if (from > now.length || !areAt(now, from, part.newLines) || !areAt(was, old, part.oldLines)) return null;
  // The endings the file has now: a checkout may have others than the version in git
  const eol = now.length && now[0].endsWith('\n') ? (now[0].endsWith('\r\n') ? '\r\n' : '\n') : (/\r?\n/.exec(original)?.[0] ?? '\n');
  const back = was.slice(old, old + part.oldLines.length).map((l) => bare(l) + eol);
  const after = now.slice(from + part.newLines.length);
  const lines = [...now.slice(0, from), ...back].map((l) => (l.endsWith('\n') ? l : l + eol));
  // A change at the end: the file ends as it did, with or without a last line break
  if (!after.length && lines.length && !original.endsWith('\n')) lines[lines.length - 1] = bare(lines[lines.length - 1]);
  return [...lines, ...after].join('');
}
