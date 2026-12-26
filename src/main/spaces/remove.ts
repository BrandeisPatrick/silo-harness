// Removing a space: its keys and sign-ins are deleted, those in its settings files too, its folder goes to the Trash, and a receipt says what was there
// and when it went, for a customer whose work has ended. What is secret goes first, while the folder is still a space: a
// removal that is cut off, or that the Keychain refuses, can be run again. Only then does the folder leave its place, in
// one step: from there on the app may take it to the Trash at any moment (sendRemoved).
//
// Only the app can use the Trash of every macOS; the command tries /usr/bin/trash, which newer ones have, and else leaves
// the folder in spaces/.removed, which the app sends to the Trash as soon as it is open.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { dropSpaceKeys, REMOVED_SPACES, runningIn, shownPath, spaceFolder, SpaceError, spacesDir, tempDir, trashItem, trashStandIn, writeJsonAtomic } from '../platform';
import { formatBytes } from '../tools';
import { readRemoving, removingFile, secretsIn, signInsOf, type SpaceContents } from './contents';
import { fileKeys, takeKeysOut } from './file-keys';

const TRASH_TOOL = '/usr/bin/trash';

/** What `--receipt` writes: plain JSON, its keys in the order one reads them */
export interface Receipt {
  receipt: string;
  space: string;
  removedAt: string;
  folder: string;
  size: string;
  sessions: number;
  runs: number;
  /** Runs of flows: how many there were, how many waited for a signature, and how many somebody had signed */
  flowRuns: SpaceContents['flowRuns'];
  /** Days of its audit log and of its usage totals, which went with the folder (but for `auditLog`) */
  auditDays: number;
  usageDays: number;
  settings: string[];
  deleted: { keys: string[]; signIns: string[] };
  /** Its audit log, where an organisation keeps that: not in the Trash, but here. `lastLine`: the SHA-256 of its last line */
  auditLog?: KeptAs;
  /** Where the folder is: 'the Trash', or the folder the app takes it from */
  movedTo: string;
  notes: string[];
}

/** "5 runs, 2 of them waiting for a signature, 3 signed" */
export function flowRunsText({ runs, waiting, signed }: SpaceContents['flowRuns']): string {
  return [`${runs} ${runs === 1 ? 'run' : 'runs'}`, waiting && `${waiting} of them waiting for a signature`, signed && `${signed} signed`].filter(Boolean).join(', ');
}

export interface KeptAs {
  days: number;
  movedTo: string;
  lastLine: string;
}

/** Why the space cannot be removed now, or null: a window or a run has it open */
export function removeProblem(name: string): string | null {
  const [first] = runningIn(name);
  if (!first) return null;
  return first === 'its window' ? `The window of "${name}" is open. Close it, then remove the space.` : `${first} is under way in "${name}". Remove the space when it is over.`;
}

function trashed(folder: string): boolean {
  if (process.platform !== 'darwin' || !fs.existsSync(TRASH_TOOL)) return false;
  return spawnSync(TRASH_TOOL, [folder], { stdio: 'ignore', timeout: 60_000 }).status === 0 && !fs.existsSync(folder);
}

/** Deletes the files that hold sign-ins; the names of those that are still there, with why */
function deleteSecrets(folder: string): string[] {
  return secretsIn(folder).flatMap((p) => {
    try {
      fs.rmSync(p, { recursive: true, force: true });
      return [];
    } catch (err) {
      return [`${path.basename(p)} (${err instanceof Error ? err.message : String(err)})`];
    }
  });
}

const both = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];

/**
 * Throws a SpaceError, and leaves the space where it is, when something secret of it could not be deleted. What it had
 * deleted by then is written down in the space, for the receipt of the try that finishes.
 *
 * `keepLog`: puts the audit log where it stays, for an organisation that keeps it. It is given where an earlier try put
 * it, and called before anything is deleted: when it throws, nothing is.
 */
export async function removeSpace(name: string, was: SpaceContents, keepLog?: (before?: string) => KeptAs | null): Promise<Receipt> {
  const problem = removeProblem(name);
  if (problem) throw new SpaceError(problem);
  const nothing = (what: string, err: unknown): never => {
    throw new SpaceError(`${what}: ${err instanceof Error ? err.message : String(err)}. Nothing was removed.`);
  };
  const first = readRemoving(name);
  let log: KeptAs | null = null;
  try {
    log = keepLog?.(first?.log) ?? null;
  } catch (err) {
    nothing('Your organisation keeps the audit log, and the one of this space could not be moved to yours', err);
  }
  const gone = first && [...(was.gone?.keys ?? []), ...(was.gone?.signIns ?? [])];
  const deleted = { keys: both(first?.keys ?? [], [...was.keys, ...was.keysInFiles]), signIns: both(first?.signIns ?? [], was.signIns) };
  const list = (names: { keys: string[]; signIns: string[] }): void => writeJsonAtomic(removingFile(name), { at: first?.at ?? new Date().toISOString(), ...names, ...(log ? { log: log.movedTo } : {}) }, { mode: 0o600 });
  try {
    list(deleted);
  } catch (err) {
    nothing('What is deleted could not be written down', err);
  }
  /** Ends the try. On the list stays only what is gone: the rest may be deleted by hand, or used again, before the next */
  const stop = (keys: string[], why: string): never => {
    const signIns = signInsOf(name);
    const { held } = fileKeys(spaceFolder(name));
    list({ keys: keys.filter((k) => !held.includes(k)), signIns: deleted.signIns.filter((s) => !signIns.includes(s)) });
    throw new SpaceError(why);
  };
  const again = `The space "${name}" is still there: run the same command again`;
  const dropped = dropSpaceKeys(name);
  if (!dropped.all) stop(dropped.removed ? deleted.keys : (first?.keys ?? []), `Not all of its keys could be deleted from the Keychain (is it locked?). They are the items named "Silo Harness (${name})" in Keychain Access. ${again} when the Keychain is open.`);
  const left = deleteSecrets(spaceFolder(name));
  if (left.length) stop(deleted.keys, `Its sign-ins could not all be deleted: ${left.join(', ')}. ${again}.`);
  const unwritten = takeKeysOut(spaceFolder(name));
  if (unwritten.length) stop(deleted.keys, `The keys in its files could not all be taken out: ${unwritten.join(', ')}. ${again}.`);
  // What sandboxed installs downloaded for its projects
  fs.rmSync(tempDir('cache', name), { recursive: true, force: true });

  const aside = path.join(spacesDir(), REMOVED_SPACES, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(path.dirname(aside), { recursive: true, mode: 0o700 });
  fs.renameSync(spaceFolder(name), aside);
  // (a log that is kept is not in the Trash as well)
  for (const f of [path.basename(removingFile(name)), ...(log ? ['audit'] : [])]) fs.rmSync(path.join(aside, 'data', f), { recursive: true, force: true });

  let movedTo = 'the Trash';
  // (or the app was quicker: then it is in the Trash)
  if (trashStandIn()) await trashItem(aside).catch((err: unknown) => {
    if (fs.existsSync(aside)) throw err;
  });
  else if (!trashed(aside) && fs.existsSync(aside)) movedTo = `${path.dirname(aside)} (the app moves it to the Trash the next time it is open)`;
  return {
    receipt: `The space "${name}" was removed from this computer.`,
    space: name,
    removedAt: new Date().toISOString(),
    folder: was.folder,
    size: formatBytes(was.bytes),
    sessions: was.sessions,
    runs: was.runs,
    flowRuns: was.flowRuns,
    auditDays: was.auditDays,
    usageDays: was.usageDays,
    settings: was.settings,
    deleted,
    ...(log ? { auditLog: log } : {}),
    movedTo,
    notes: [
      'What is in the Trash is gone for good once the Trash is emptied.',
      ...(log ? [`Your organisation keeps the audit log: the one of this space was moved to ${log.movedTo}. Read it with: silo audit --removed ${name}`] : []),
      ...(log ? (was.usageDays ? ['Its usage totals went to the Trash with its folder.'] : []) : was.auditDays || was.usageDays ? ['Its audit log and usage totals went to the Trash with its folder.'] : []),
      ...(was.flowRuns.runs ? [`Its runs of flows went to the Trash with its folder, and their records with them: ${flowRunsText(was.flowRuns)}.`] : []),
      ...(gone?.length ? [`A first try, on ${first!.at.slice(0, 10)}, had already deleted ${gone.join(', ')}.`] : []),
      ...(was.keysInFiles.length ? [`Not in the Keychain but in its files, and taken out of them before they went to the Trash: ${was.keysInFiles.join(', ')}.`] : []),
      ...(was.filesUnread.length ? [`${was.filesUnread.join(' and ')} could not be read: keys that were in there may still be in the Trash.`] : []),
      `Projects in other folders of this computer were not touched${was.worksIn.length ? ` (${was.worksIn.map(shownPath).join(', ')})` : ''}, nor what model providers and other services keep.`,
    ],
  };
}

/** The receipt as `--receipt` writes it, byte for byte: your own audit log has the SHA-256 of this text */
export const receiptText = (r: Receipt): string => `${JSON.stringify(r, null, 2)}\n`;

/** For the app, which can use the Trash: sends there what the command removed. (An older one could leave sign-ins in it.) */
export async function sendRemoved(trash: (p: string) => Promise<void> = trashItem): Promise<void> {
  const dir = path.join(spacesDir(), REMOVED_SPACES);
  for (const n of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    deleteSecrets(path.join(dir, n));
    takeKeysOut(path.join(dir, n));
    await trash(path.join(dir, n)).catch((err: unknown) => console.warn('[spaces] not moved to the Trash:', err instanceof Error ? err.message : err));
  }
}
