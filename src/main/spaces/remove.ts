// Removing a space: its keys and sign-ins are deleted, its folder goes to the Trash, and a receipt says what was there
// and when it went, for a customer whose work has ended. First the folder leaves its place in one step, so that a removal
// that stops halfway leaves no space that looks whole.
//
// Only the app can use the Trash of every macOS; the command tries /usr/bin/trash, which newer ones have, and else leaves
// the folder in spaces/.removed, which the app sends to the Trash (sendRemoved) as soon as it is open.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { dropSpaceKeys, runningIn, spaceFolder, SpaceError, spacesDir, tempDir, trashItem, trashStandIn } from '../platform';
import { formatBytes } from '../tools';
import { secretFiles, spaceContents, type SpaceContents } from './contents';

const REMOVED_DIR = '.removed';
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
  settings: string[];
  deleted: { keys: string[]; signIns: string[] };
  /** Where the folder is: 'the Trash', or the folder the app takes it from */
  movedTo: string;
  problems: string[];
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

export async function removeSpace(name: string, was: SpaceContents = spaceContents(name)): Promise<Receipt> {
  const problem = removeProblem(name);
  if (problem) throw new SpaceError(problem);
  const aside = path.join(spacesDir(), REMOVED_DIR, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(path.dirname(aside), { recursive: true, mode: 0o700 });
  fs.renameSync(spaceFolder(name), aside);

  const problems: string[] = [];
  const keys = dropSpaceKeys(name);
  if (!keys.all) problems.push(`Not all of its keys could be deleted from the Keychain (is it locked?). They are the items named "Silo Harness (${name})" in Keychain Access.`);
  for (const file of secretFiles(aside)) {
    try {
      fs.rmSync(file, { force: true });
    } catch (err) {
      problems.push(`${path.basename(file)} could not be deleted (${err instanceof Error ? err.message : String(err)}); it goes to the Trash with the rest.`);
    }
  }
  // What sandboxed installs downloaded for its projects
  fs.rmSync(tempDir('cache', name), { recursive: true, force: true });

  let movedTo = 'the Trash';
  if (trashStandIn()) await trashItem(aside);
  else if (!trashed(aside)) movedTo = `${path.dirname(aside)} (the app moves it to the Trash the next time it is open)`;
  return {
    receipt: `The space "${name}" was removed from this computer.`,
    space: name,
    removedAt: new Date().toISOString(),
    folder: was.folder,
    size: formatBytes(was.bytes),
    sessions: was.sessions,
    runs: was.runs,
    settings: was.settings,
    deleted: { keys: was.keys, signIns: was.signIns },
    movedTo,
    problems,
    notes: [
      'What is in the Trash is gone for good once the Trash is emptied.',
      ...(was.keysInFiles ? [`${was.keysInFiles} ${was.keysInFiles === 1 ? 'key was' : 'keys were'} in its files, not in the Keychain, and went to the Trash with them.`] : []),
      'Projects in other folders of this computer were not touched, nor what model providers and other services keep.',
    ],
  };
}

/** For the app, which can use the Trash: sends there what the command removed */
export async function sendRemoved(trash: (p: string) => Promise<void> = trashItem): Promise<void> {
  const dir = path.join(spacesDir(), REMOVED_DIR);
  for (const n of fs.existsSync(dir) ? fs.readdirSync(dir) : []) await trash(path.join(dir, n)).catch((err: unknown) => console.warn('[spaces] not moved to the Trash:', err instanceof Error ? err.message : err));
}
