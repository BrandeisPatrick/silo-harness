// Moving things to the macOS Trash, never deleting them: every place the app sends a file or a folder there goes
// through trashItem. SILO_HARNESS_TRASH_DIR names a stand-in folder (the tests, so nothing of theirs lands in your
// Trash): the item is moved into it instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envVar } from './paths';

/** The stand-in for the Trash, when one is set */
export function trashStandIn(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = envVar('TRASH_DIR', env)?.trim();
  return v ? path.resolve(v) : null;
}

/** Moves `p` to the Trash (or the stand-in); a path that is not there is no error. */
export async function trashItem(p: string): Promise<void> {
  if (!fs.existsSync(p)) return;
  const stand = trashStandIn();
  if (stand) {
    fs.mkdirSync(stand, { recursive: true });
    fs.renameSync(p, path.join(stand, `${path.basename(p)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`));
    return;
  }
  const { shell } = require('electron') as typeof import('electron');
  await shell.trashItem(p);
}

/** Puts a copy of a file's content in the Trash under its own name, before something is written over it. Throws when it cannot. */
export async function trashCopy(name: string, data: Buffer): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-replaced-'));
  try {
    const copy = path.join(dir, name);
    fs.writeFileSync(copy, data, { mode: 0o600 });
    await trashItem(copy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
