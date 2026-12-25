// Removing a space: its keys and sign-ins are deleted, its folder goes to the Trash, and a receipt says what was there
// and when it went, for a customer whose work has ended. What is secret goes first, while the folder is still a space: a
// removal that is cut off, or that the Keychain refuses, can be run again. Only then does the folder leave its place, in
// one step: from there on the app may take it to the Trash at any moment (sendRemoved).
//
// Only the app can use the Trash of every macOS; the command tries /usr/bin/trash, which newer ones have, and else leaves
// the folder in spaces/.removed, which the app sends to the Trash as soon as it is open.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { dropSpaceKeys, REMOVED_SPACES, runningIn, spaceFolder, SpaceError, spacesDir, tempDir, trashItem, trashStandIn } from '../platform';
import { formatBytes } from '../tools';
import { secretsIn, spaceContents, type SpaceContents } from './contents';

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
  /** Days of its audit log and of its usage totals, which went with the folder */
  auditDays: number;
  usageDays: number;
  settings: string[];
  deleted: { keys: string[]; signIns: string[] };
  /** Where the folder is: 'the Trash', or the folder the app takes it from */
  movedTo: string;
  notes: string[];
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

/** Throws a SpaceError, and leaves the space where it is, when something secret of it could not be deleted */
export async function removeSpace(name: string, was: SpaceContents = spaceContents(name)): Promise<Receipt> {
  const problem = removeProblem(name);
  if (problem) throw new SpaceError(problem);
  const again = `The space "${name}" is still there: run the same command again`;
  if (!dropSpaceKeys(name).all) throw new SpaceError(`Not all of its keys could be deleted from the Keychain (is it locked?). They are the items named "Silo Harness (${name})" in Keychain Access. ${again} when the Keychain is open.`);
  const left = deleteSecrets(spaceFolder(name));
  if (left.length) throw new SpaceError(`Its sign-ins could not all be deleted: ${left.join(', ')}. ${again}.`);
  // What sandboxed installs downloaded for its projects
  fs.rmSync(tempDir('cache', name), { recursive: true, force: true });

  const aside = path.join(spacesDir(), REMOVED_SPACES, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(path.dirname(aside), { recursive: true, mode: 0o700 });
  fs.renameSync(spaceFolder(name), aside);

  let movedTo = 'the Trash';
  if (trashStandIn()) await trashItem(aside);
  // (or the app was quicker: then it is in the Trash)
  else if (!trashed(aside) && fs.existsSync(aside)) movedTo = `${path.dirname(aside)} (the app moves it to the Trash the next time it is open)`;
  return {
    receipt: `The space "${name}" was removed from this computer.`,
    space: name,
    removedAt: new Date().toISOString(),
    folder: was.folder,
    size: formatBytes(was.bytes),
    sessions: was.sessions,
    runs: was.runs,
    auditDays: was.auditDays,
    usageDays: was.usageDays,
    settings: was.settings,
    deleted: { keys: was.keys, signIns: was.signIns },
    movedTo,
    notes: [
      'What is in the Trash is gone for good once the Trash is emptied.',
      ...(was.auditDays || was.usageDays ? ['Its audit log and usage totals went to the Trash with its folder.'] : []),
      ...(was.keysInFiles ? [`${was.keysInFiles} ${was.keysInFiles === 1 ? 'key was' : 'keys were'} in its files, not in the Keychain, and went to the Trash with them.`] : []),
      'Projects in other folders of this computer were not touched, nor what model providers and other services keep.',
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
    await trash(path.join(dir, n)).catch((err: unknown) => console.warn('[spaces] not moved to the Trash:', err instanceof Error ? err.message : err));
  }
}
