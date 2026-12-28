// Undoing one change of a diff, without the DOM: which rows make the change a line belongs to, and what it was and is.

import type { ChangePart } from '../../shared/types';
import type { Row } from './diff-comments-model.js';

export interface PartRows {
  /** Its rows, by index: the first, and the one after the last */
  from: number;
  to: number;
  part: ChangePart;
}

/** The change row `i` belongs to: the removed and added lines with no unchanged one between them. Null on an unchanged line. */
export function partAt(rows: Row[], i: number): PartRows | null {
  if (!rows[i] || rows[i].kind === 'ctx') return null;
  let from = i;
  let to = i + 1;
  while (from > 0 && rows[from - 1].kind !== 'ctx') from--;
  while (to < rows.length && rows[to].kind !== 'ctx') to++;
  const before = rows.slice(0, from);
  const own = rows.slice(from, to);
  return {
    from,
    to,
    part: {
      oldStart: before.filter((r) => r.kind !== 'add').length + 1,
      newStart: before.filter((r) => r.kind !== 'del').length + 1,
      oldLines: own.filter((r) => r.kind === 'del').map((r) => r.text),
      newLines: own.filter((r) => r.kind === 'add').map((r) => r.text),
    },
  };
}
