// The copies of large files that sessions changed (workspace/copies.ts) go when no session has a use for them: not one
// that is there, nor one in the trash, which can come back.

import fs from 'node:fs';
import path from 'node:path';
import { copiesIn } from '../workspace';
import type { Session, SessionStore } from './sessions';

const copiesOf = (s: Session): string[] => [...Object.values(s.changes ?? {}).map((c) => c.copy ?? ''), ...(s.turns ?? []).flatMap((t) => Object.values(t.copies ?? {}))];

/** `deleted`: what is stored of each deleted session that can come back, asked for only when there is a copy to be decided on */
export function dropCopies(store: SessionStore, deleted: () => Iterable<string>): void {
  if (!store.copies) return;
  const left = new Set(copiesIn(store.copies).map((c) => c.name));
  if (!left.size) return;
  for (const s of store.all()) for (const file of copiesOf(s)) left.delete(path.basename(file));
  if (left.size) for (const text of deleted()) for (const name of left) if (text.includes(name)) left.delete(name);
  for (const name of left) fs.rmSync(path.join(store.copies, name), { force: true });
}
