// What a session keeps of a file it changes: the content before, byte for byte, to revert and rewind to, and a mark of
// what it last wrote, to tell whether something else (the user, another session, a command) has changed the file since.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { diskOf } from '../machines';
import { decodeText, isBinary, onMachine, realPlace, trashCopy, trashItem } from '../platform';
import { copyAt, copyInto, markAt, MAX_COPY } from './copies';

/** Content told apart without keeping it: its size and a hash. null: no file */
export type Mark = string | null;
export const markOf = (data: Buffer | null): Mark => data && `${data.length}:${createHash('sha256').update(data).digest('hex')}`;

/** A file's content as a session can store it */
export interface Kept {
  /** null when there was no file */
  text: string | null;
  /** The file was not UTF-8: `text` has one character for each byte */
  latin1?: true;
  /** Too large, or neither text nor a document: not in `text` */
  skipped?: true;
  /** Then the file that has it (copies.ts); unset: only that it was there. (`skipped` is set too, so that an older version of the app does not take it for a file that was not there) */
  copy?: string;
}

export interface Snapshot {
  /** Content before the agent's first change; null when the file did not exist */
  original: string | null;
  latin1?: true;
  /** Too large, or neither text nor a document: in `copy` (see Kept), or tracked by name only */
  skipped?: boolean;
  copy?: string;
  /** What the session last wrote there, and what that replaced. Unset on sessions saved before these were kept */
  wrote?: Mark;
  over?: Mark;
  /** Something else changed the file between two changes of the session's own */
  others?: true;
  /**
   * Each write of its own file tools, oldest first, the newest MAX_LOG of them: when, what was there, what it wrote. Whose
   * a file is that several sessions work on is told from these alone (flows/meanwhile.ts), so what a hook made of the file
   * is not among them, and a fork starts without any.
   */
  log?: Written[];
}

export type Written = [at: number, over: Mark, wrote: Mark];
export const MAX_LOG = 100;

/** For a fork: the files as they are, and nothing that says it wrote them */
export const forked = (changes: Record<string, Snapshot>): Record<string, Snapshot> => Object.fromEntries(Object.entries(changes).map(([file, { log: _log, ...snap }]) => [file, structuredClone(snap)]));

/** The most that is kept in the session's own file */
export const MAX_SNAPSHOT = 2 * 1024 * 1024;

/** A Word, Excel or PowerPoint file (a zip) or a PDF: the tools for documents write these, so they are kept as a text is */
const isDocument = (data: Buffer): boolean => /^(PK\x03\x04|%PDF-)/.test(data.toString('latin1', 0, 5));

/** `copies`: the folder for what is too large for the session's own file */
export function keep(data: Buffer | null, copies?: string): Kept {
  if (!data) return { text: null };
  if (data.length > MAX_SNAPSHOT || (isBinary(data) && !isDocument(data))) {
    const copy = copies && data.length <= MAX_COPY ? copyInto(copies, data) : null;
    return { text: null, skipped: true, ...(copy ? { copy } : {}) };
  }
  const { text, encoding } = decodeText(data);
  return { text, ...(encoding === 'latin1' ? { latin1: true as const } : {}) };
}

/** Whether what was there can be put back (or was nothing) */
export const isKept = (k: Pick<Kept, 'copy'> & { skipped?: boolean }): boolean => !k.skipped || Boolean(k.copy);

/** What was there (null: no file). Throws when it is not kept, or no longer */
export function keptBytes(k: Kept): Buffer | null {
  if (k.copy) return copyAt(k.copy);
  if (k.skipped) throw new Error('No copy of this file was kept, so it cannot be put back here. Look in the Trash: a file over 50 MB goes there before it is changed.');
  return k.text === null ? null : Buffer.from(k.text, k.latin1 ? 'latin1' : 'utf8');
}

const before = (snap: Snapshot): Kept => ({ text: snap.original, ...(snap.latin1 ? { latin1: snap.latin1 } : {}), ...(snap.skipped ? { skipped: true as const } : {}), ...(snap.copy ? { copy: snap.copy } : {}) });
/** The file before the session's first change of it, as keptBytes says it */
export const originalOf = (snap: Snapshot): Buffer | null => keptBytes(before(snap));
/** Its mark; undefined when it is not known */
export const originalMark = (snap: Snapshot): Mark | undefined => (snap.copy ? markAt(snap.copy) : snap.skipped ? undefined : markOf(originalOf(snap)));

/** A file's content now; null when there is none. Throws for what is not a file, and when it cannot be read */
export async function readNow(file: string): Promise<Buffer | null> {
  const { disk, at } = diskOf(file);
  const st = await disk.stat(at);
  if (!st) return null;
  if (st.kind !== 'file') throw new Error(`${at} is not a file.`);
  return disk.read(at);
}

/**
 * Whether a file is as the session left it: what it last wrote, or what that write replaced (it failed, or a crash came
 * first). A session from before the marks cannot tell, which counts as no.
 */
export const asLeft = (snap: Snapshot | undefined, now: Buffer | null): boolean => snap?.wrote !== undefined && [snap.wrote, snap.over].includes(markOf(now));

/** The file holds this now, by the session's own doing */
export function setLeft(snap: Snapshot, now: Buffer | null): void {
  snap.wrote = snap.over = markOf(now);
}

/**
 * Puts `next` where `now` was read (null: no file). `trash`: what is there may be somebody's work, and goes to the Trash
 * first; when it cannot, nothing is changed. False when the file changed meanwhile.
 */
export async function replaceFile(file: string, now: Buffer | null, next: Buffer | null, trash: boolean): Promise<boolean> {
  const { disk, at } = diskOf(file);
  if (trash && now) {
    if (!next && !disk.host) {
      await trashItem(at);
      return true;
    }
    await trashCopy(path.basename(at), now);
  }
  return disk.swap(at, now, next);
}

/**
 * The real path of a file that may not exist yet: the nearest folder that exists is resolved and the rest is kept.
 * A file about to be written into a new folder then gets the same key as it has once it exists, also when the
 * project is reached through a symlink (/tmp and /var on macOS).
 */
export function realFile(p: string): string {
  const abs = path.resolve(p);
  // (a file tool has resolved it on its machine)
  if (onMachine(abs)) return abs;
  return realPlace(abs);
}

/** The snapshot of a file. Sessions saved by earlier versions may hold a key that was never resolved; those match too. */
export function snapshotOf(session: { changes?: Record<string, Snapshot> }, file: string): Snapshot | undefined {
  const direct = session.changes?.[file];
  if (direct) return direct;
  for (const [key, snap] of Object.entries(session.changes ?? {})) if (key !== file && realFile(key) === file) return snap;
  return undefined;
}
