// Checkpoints: for each user message, what the files the agent changed after it held before (Turn.files), and going back
// to one: all of it (rewindSession), the conversation alone (rewindTalk) or the files alone (undoTurn). A change is noted before the file is written (noteChange), also in a file beside the
// session's own: a run that a crash ends never saved its session, and can still be rewound from those notes.

import path from 'node:path';
import type { FilesBack } from '../../shared/types';
import { trashCopy } from '../platform';
import { asLeft, isKept, keep, type Kept, keptBytes, type Mark, markOf, MAX_COPY, MAX_LOG, readNow, realFile, replaceFile, setLeft, snapshotOf, type Written } from '../workspace';
import { pruneTurnTimes, type Session, type SessionStore, type Turn } from './sessions';

/** One change of a file, as the notes beside the session's file have it */
interface ChangeNote {
  file: string;
  /** What was there, when the session or the turn has no copy yet */
  was?: Kept;
  over: Mark;
  wrote: Mark;
  /** When a file tool of the session wrote it (Snapshot.log); unset: a hook did, after it */
  at?: number;
  /** Something else had changed the file since the session last wrote it: createdAt of the turn it did that in (0: none) */
  others?: number;
  /** createdAt of the turn, and on its first change what else a turn has: its own message may never have been saved */
  turn?: number;
  head?: Omit<Turn, 'files' | 'latin1' | 'skipped' | 'copies' | 'others'>;
}

const holds = (t: Turn, file: string): boolean => file in t.files || Boolean(t.skipped?.includes(file));

function add(list: string[] | undefined, file: string): string[] {
  return list?.includes(file) ? list : [...(list ?? []), file];
}

/** The copy and the marks of a change, on the session: the same when it is made and when it is read back after a crash */
function applyNote(s: Session, n: ChangeNote): void {
  const turnAt = (createdAt: number | undefined) => (createdAt ? s.turns?.find((t) => t.createdAt === createdAt) : undefined);
  const before = turnAt(n.others);
  if (before) before.others = add(before.others, n.file);
  let turn = turnAt(n.turn);
  if (!turn && n.head) {
    turn = { ...n.head, files: {} };
    s.turns = [...(s.turns ?? []), turn].sort((a, b) => a.at - b.at);
  }
  if (turn && n.was && !holds(turn, n.file)) {
    if (n.was.skipped) {
      turn.skipped = add(turn.skipped, n.file);
      if (n.was.copy) (turn.copies ??= {})[n.file] = n.was.copy;
    } else {
      turn.files[n.file] = n.was.text;
      if (n.was.latin1) turn.latin1 = add(turn.latin1, n.file);
    }
  }
  let snap = snapshotOf(s, n.file);
  if (!snap) {
    const { text, ...how }: Kept = n.was ?? { text: null, skipped: true };
    snap = (s.changes ??= {})[n.file] = { original: text, ...how };
  }
  snap.wrote = n.wrote;
  snap.over = n.over;
  if (n.others !== undefined) snap.others = true;
  // (notes are read again when the crash came between the session's file and their end)
  if (n.at !== undefined && !snap.log?.some(([at, , wrote]) => at === n.at && wrote === n.wrote)) snap.log = [...(snap.log ?? []), [n.at, n.over, n.wrote] satisfies Written].slice(-MAX_LOG);
}

function note(s: Session, n: ChangeNote, store?: SessionStore): void {
  try {
    store?.note(s.id, n);
  } catch (err) {
    // Only a crash would need it: the agent's work goes on
    console.warn('[sessions] a file change could not be noted:', err);
  }
  applyNote(s, n);
}

/** What there is of a file whose content is not kept. When it cannot go there the agent does not change the file */
async function toTrash(abs: string, now: Buffer): Promise<void> {
  const name = path.basename(abs);
  await trashCopy(name, now).catch((err: Error) => {
    throw new Error(`Not written: no copy of ${name} could be kept, and it could not be put in the Trash first (${err.message}).`);
  });
}

/** What the user is told of a file that is about to be changed when its content cannot be kept for Undo; '' for one that is */
export function lostNote(s: Session, turn: Turn | null, file: string, size: number, store?: SessionStore): string {
  if (!store?.copies || size <= MAX_COPY) return '';
  const abs = realFile(file);
  if (snapshotOf(s, abs) && (!turn || holds(turn, abs))) return '';
  return `Too large to undo here (over ${MAX_COPY / 1024 / 1024} MB): the file from before the change goes to the Trash.`;
}

/** Before the agent writes `next` to a file: keeps what is there, on the session (Diff pane) and on the turn (rewind). */
export async function noteChange(s: Session, turn: Turn | null, file: string, next: Buffer, store?: SessionStore): Promise<void> {
  const abs = realFile(file);
  const now = await readNow(abs);
  const snap = snapshotOf(s, abs);
  const n: ChangeNote = { file: abs, over: markOf(now), wrote: markOf(next), at: Date.now() };
  if (snap && !asLeft(snap, now)) n.others = s.turns?.filter((t) => holds(t, abs)).at(-1)?.createdAt ?? 0;
  if (!snap || (turn && !holds(turn, abs))) {
    n.was = keep(now, store?.copies);
    if (now && store?.copies && !isKept(n.was)) await toTrash(abs, now);
  }
  if (turn) {
    n.turn = turn.createdAt;
    if (!Object.keys(turn.files).length && !turn.skipped) {
      const { files: _files, latin1: _latin1, skipped: _skipped, copies: _copies, others: _others, ...head } = turn;
      n.head = head;
    }
  }
  note(s, n, store);
}

/** After the hooks of the call that changed a file: what they made of it (a formatter) is the session's own work too. */
export async function noteHooks(s: Session, file: string, store?: SessionStore): Promise<void> {
  const abs = realFile(file);
  const snap = snapshotOf(s, abs);
  const now = snap && markOf(await readNow(abs));
  if (snap?.wrote === undefined || now === undefined || now === snap.wrote) return;
  note(s, { file: abs, over: snap.wrote, wrote: now }, store);
}

/** Reads the notes of a run that a crash ended back onto its session. True when there were any. */
export function readNotes(s: Session, store: SessionStore): boolean {
  const notes = store.notes(s.id) as ChangeNote[];
  for (const n of notes) applyNote(s, n);
  return notes.length > 0;
}

/** Whether there is a file whose content before the turn is known */
const canUndo = (t: Turn): boolean => Object.keys(t.files).length > 0 || Object.keys(t.copies ?? {}).length > 0;

/** A file on the way back to a checkpoint. `others`: it may hold work that is not the session's own */
interface Step {
  abs: string;
  rel: string;
  want: Buffer | null;
  now: Buffer | null;
  others: boolean;
}

/** What the files are to hold again at the checkpoint, and what they hold now; those already right are left out */
async function stepsTo(s: Session, cwd: string, turnIndex: number): Promise<{ steps: Step[]; skipped: string[] }> {
  const turns = s.turns ?? [];
  const turn = turns[turnIndex];
  if (!turn || turn.at > s.messages.length) throw new Error('That message can no longer be rewound to.');
  // The content to restore is what the earliest affected turn saw: nothing changed it between that point and the checkpoint.
  const target = new Map<string, Buffer | null>();
  const skipped = new Set<string>();
  const others = new Set<string>();
  for (const t of turns.slice(turnIndex)) {
    for (const [file, text] of Object.entries(t.files)) {
      const abs = realFile(file);
      if (!target.has(abs) && !skipped.has(abs)) target.set(abs, keptBytes({ text, ...(t.latin1?.includes(file) ? { latin1: true } : {}) }));
    }
    for (const file of t.skipped ?? []) {
      const abs = realFile(file);
      const copy = t.copies?.[file];
      if (target.has(abs) || skipped.has(abs)) continue;
      try {
        target.set(abs, keptBytes({ text: null, skipped: true, ...(copy ? { copy } : {}) }));
      } catch {
        skipped.add(abs);
      }
    }
    for (const abs of t.others ?? []) others.add(abs);
  }
  const from = realFile(cwd);
  const rel = (abs: string) => path.relative(from, abs) || abs;
  const steps: Step[] = [];
  for (const [abs, want] of target) {
    try {
      const now = await readNow(abs);
      if (want ? !now?.equals(want) : now) steps.push({ abs, rel: rel(abs), want, now, others: others.has(abs) || !asLeft(snapshotOf(s, abs), now) });
    } catch (err) {
      console.warn('[rewind] could not read', abs, err);
      skipped.add(abs);
    }
  }
  return { steps, skipped: [...skipped].map(rel) };
}

/**
 * What going back to `turnIndex` would do to the files, asked before it is done; the paths are relative to `cwd`.
 * `changed` stay as they are unless the user says otherwise (putBack).
 */
export async function filesBack(s: Session, cwd: string, turnIndex: number): Promise<FilesBack> {
  const { steps, skipped } = await stepsTo(s, cwd, turnIndex);
  const names = (of: (f: Step) => boolean): string[] => steps.filter(of).map((f) => f.rel).sort();
  return { restored: names((f) => !f.others && f.want !== null), deleted: names((f) => !f.others && f.want === null), changed: names((f) => f.others), skipped: skipped.sort() };
}

export interface RewindOutcome {
  text: string;
  restored: string[];
  deleted: string[];
  skipped: string[];
  changed: string[];
  trashed: string[];
}

/**
 * Puts the files of `steps` back: one that did not exist is removed, and one that something else may have changed since
 * stays as it is, unless `agreed` names it: what it holds then goes to the Trash first. The files that stayed are in `kept`.
 */
async function putBack(s: Session, steps: Step[], skipped: string[], agreed: string[]): Promise<{ out: Omit<RewindOutcome, 'text'>; kept: Step[] }> {
  const out = { restored: [] as string[], deleted: [] as string[], skipped: [...skipped], changed: [] as string[], trashed: [] as string[] };
  const kept: Step[] = [];
  for (const f of steps) {
    try {
      if ((f.others && !agreed.includes(f.rel)) || !(await replaceFile(f.abs, f.now, f.want, f.others))) {
        out.changed.push(f.rel);
        kept.push(f);
        continue;
      }
      if (f.others && f.now) out.trashed.push(f.rel);
      (f.want ? out.restored : out.deleted).push(f.rel);
      const snap = snapshotOf(s, f.abs);
      if (snap) setLeft(snap, f.want);
    } catch (err) {
      console.warn('[rewind] could not restore', f.abs, err);
      out.skipped.push(f.rel);
      kept.push(f);
    }
  }
  for (const list of Object.values(out)) list.sort();
  return { out, kept };
}

/**
 * Takes back the file changes of the turn `turnIndex`, the newest that made any (with `later`: its own and those of every
 * turn after it), as putBack does; the conversation stays. The files that stayed remain the turns', for a rewind.
 * `undone` is false when every file stayed.
 */
export async function undoTurn(s: Session, cwd: string, turnIndex: number, agreed: string[] = [], later = false): Promise<Omit<RewindOutcome, 'text'> & { undone: boolean }> {
  const turn = s.turns?.[turnIndex];
  const after = turn ? s.turns!.slice(turnIndex + 1) : [];
  const changed = (t: Turn): boolean => !t.undone && canUndo(t);
  // (a turn that was undone can still have files that stayed then)
  if (!turn || !(later ? [turn, ...after].some(canUndo) : changed(turn))) throw new Error(`There is nothing to undo ${later ? 'since that message' : 'in that turn'}.`);
  if (!later && after.some(changed)) throw new Error('Later turns changed files too. Rewind to that message instead.');
  const { steps, skipped } = await stepsTo(s, cwd, turnIndex);
  const { out, kept } = await putBack(s, steps, skipped, agreed);
  if (steps.length && kept.length === steps.length) return { ...out, undone: false };
  const stays = new Set(kept.map((f) => f.abs));
  const left = <T>(files: Record<string, T>) => Object.fromEntries(Object.entries(files).filter(([file]) => stays.has(realFile(file)))) as Record<string, T>;
  for (const t of later ? [turn, ...after] : [turn]) {
    if ([...Object.keys(t.files), ...Object.keys(t.copies ?? {})].some((file) => !stays.has(realFile(file)))) t.undone = true;
    t.files = left(t.files);
    if (!t.copies) continue;
    const all = t.copies;
    t.copies = left(all);
    t.skipped = t.skipped?.filter((file) => !all[file] || t.copies![file]);
  }
  return { ...out, undone: true };
}

/** Drops the conversation from the checkpoint `turnIndex` on, and what the session knows of those turns */
function cutAt(s: Session, turnIndex: number, store?: SessionStore): string {
  const turn = s.turns![turnIndex];
  if (store) store.truncate(s, turn.at);
  else s.messages.splice(turn.at);
  s.turns = s.turns!.slice(0, turnIndex);
  pruneTurnTimes(s);
  s.tasks = turn.tasks?.length ? structuredClone(turn.tasks) : undefined;
  if (s.lastPrompt && s.lastPrompt.at > s.messages.length) delete s.lastPrompt;
  return turn.text;
}

/**
 * Goes back to the checkpoint `turnIndex` in the conversation only: every file stays as it is. What the files held before
 * the dropped turns changed them goes to the turn before, so a rewind further back still puts them back. Returns the
 * message's text and the files that differ from what they were then, which the agent has to be told: it reads nothing of
 * having changed them any more.
 */
export async function rewindTalk(s: Session, cwd: string, turnIndex: number, store?: SessionStore): Promise<{ text: string; stay: string[] }> {
  const { steps, skipped } = await stepsTo(s, cwd, turnIndex);
  const to = s.turns![turnIndex - 1];
  for (const t of to ? s.turns!.slice(turnIndex) : []) {
    for (const [file, text] of Object.entries(t.files)) {
      if (holds(to, file)) continue;
      to.files[file] = text;
      if (t.latin1?.includes(file)) to.latin1 = add(to.latin1, file);
    }
    for (const file of t.skipped ?? []) {
      if (holds(to, file)) continue;
      to.skipped = add(to.skipped, file);
      if (t.copies?.[file]) (to.copies ??= {})[file] = t.copies[file];
    }
    for (const file of t.others ?? []) to.others = add(to.others, file);
  }
  return { text: cutAt(s, turnIndex, store), stay: [...steps.map((f) => f.rel), ...skipped].sort() };
}

/**
 * Puts the session back to the checkpoint `turnIndex`: files the agent wrote or edited from then on go back to their
 * content at that point, as putBack does, and the messages from that user message on are dropped.
 * Returns the message's text so it can be edited and sent again. Paths in the result are relative to `cwd`.
 */
export async function rewindSession(s: Session, cwd: string, turnIndex: number, store?: SessionStore, agreed: string[] = []): Promise<RewindOutcome> {
  const { steps, skipped } = await stepsTo(s, cwd, turnIndex);
  const { out, kept } = await putBack(s, steps, skipped, agreed);
  // The turns that knew of a file left as it is go: what it holds stays not the session's own for a rewind further back
  for (const f of kept) {
    const snap = out.changed.includes(f.rel) ? snapshotOf(s, f.abs) : undefined;
    if (!snap) continue;
    delete snap.wrote;
    delete snap.over;
  }
  return { text: cutAt(s, turnIndex, store), ...out };
}
