// What a write or an edit does to its file (FileChange, from the main process) as the rows a diff draws, and what is said
// beside them in words. Imports nothing, so test/change-rows.js can load it.

import type { FileChange } from '../../shared/types';
import type { DiffKind, DiffRow } from './diff.js';

/** Its lines with the file's own numbers; between two pieces, a row that says how many lines are not shown */
export function changeRows(change: FileChange): DiffRow[] {
  const rows: DiffRow[] = [];
  let next = 0;
  for (const h of change.hunks) {
    const hidden = h.new - next;
    if (next && hidden > 0) rows.push({ kind: 'ctx', gap: true, text: `${hidden} unchanged line${hidden === 1 ? '' : 's'}` });
    let from = h.old;
    next = h.new;
    for (const l of h.lines) {
      const kind: DiffKind = l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'ctx';
      rows.push({ kind, text: l.slice(1), no: kind === 'del' ? from : next });
      if (kind !== 'add') from++;
      if (kind !== 'del') next++;
    }
  }
  return rows;
}

/** What the lines alone do not say; '' when they say all of it. `asked`: on the card, before it is written */
export function changeNote(change: FileChange, asked = false): string {
  const own = "These are the agent's own lines.";
  if (change.unshown === 'large') return `The file is too large to show what changes in it. ${own}`;
  if (change.unshown === 'binary') return `This is not a text file, so what changes in it cannot be shown. ${own}`;
  if (change.cut) return `${change.cut} more changed line${change.cut === 1 ? ' is' : 's are'} not kept here. The Diff pane shows the file.`;
  if (change.added || change.removed) return change.ends ? 'Its line ends change too.' : '';
  if (change.ends) return `Only its line ends ${asked ? 'change' : 'changed'}.`;
  if (change.kind === 'new') return 'An empty file.';
  return asked ? 'Nothing in the file changes.' : 'Nothing in the file changed.';
}
