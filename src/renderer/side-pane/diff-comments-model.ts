// Comments on the Diff pane's lines, without the DOM: where a comment sits in a diff that may have changed since it was
// written, and the message a set of them makes.

/** A diff's row, as widgets/diff.ts numbers it */
export interface Row {
  kind: 'add' | 'del' | 'ctx';
  text: string;
  no?: number;
}

export interface DiffComment {
  id: string;
  /** The file, absolute, and as the pane shows it */
  path: string;
  relPath: string;
  /** The line it is on, as it was when the comment was written */
  kind: Row['kind'];
  /** The old file's number for a removed line, the new file's otherwise */
  no: number;
  line: string;
  text: string;
}

/**
 * The row a comment belongs to now: the same text on the same side, nearest to where it was. -1 when the line is gone.
 * An added line that a refresh shows as unchanged (or the other way round) is still that line; a removed one is not.
 */
export function placeOf(rows: Row[], c: Pick<DiffComment, 'kind' | 'no' | 'line'>): number {
  let best = -1;
  let far = Infinity;
  rows.forEach((r, i) => {
    if (r.no === undefined || r.text !== c.line || (r.kind === 'del') !== (c.kind === 'del')) return;
    const d = Math.abs(r.no - c.no);
    if (d < far) {
      far = d;
      best = i;
    }
  });
  // A blank line or a lone brace is found almost anywhere: only one close by is the same line
  return far > 3 && c.line.trim().length < 4 ? -1 : best;
}

/** The longest quote of a line the message carries */
const QUOTE_CHARS = 200;

function quote(line: string): string {
  const t = line.trim();
  const cut = t.length > QUOTE_CHARS ? `${t.slice(0, QUOTE_CHARS)}…` : t;
  // Backticks in the line: a longer fence around it, as Markdown wants
  const fence = '`'.repeat(Math.max(0, ...[...cut.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  return fence.length > 1 ? `${fence} ${cut} ${fence}` : `\`${cut}\``;
}

const where = (c: DiffComment): string => `${c.relPath}, ${c.kind === 'del' ? 'removed line' : 'line'} ${c.no}${c.line.trim() ? `: ${quote(c.line)}` : ''}`;

/** The message to the agent: each comment under its file, line and the line's text, in the order given. */
export function commentsMessage(list: DiffComment[]): string {
  if (list.length === 1) return `Comment on ${where(list[0])}\n\n${list[0].text}`;
  return `Comments on the changes:\n\n${list.map((c, i) => `${i + 1}. ${where(c)}\n${c.text}`).join('\n\n')}`;
}
