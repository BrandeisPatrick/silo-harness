// The other folders of a session (Session.folders): a second repository it works in as in its own folder. The user adds
// them (/add-dir, the folder menu, the answer on a card); the agent cannot.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realish, sandboxableFolder } from '../permissions';
import { gitRoot } from './instructions';

const holds = (dir: string, p: string): boolean => dir === p || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** `list` with the folder `raw` (~ and paths from `cwd` are understood), or why it cannot be added. Folders inside it are then part of it. */
export function withFolder(raw: string, cwd: string, list: readonly string[] = []): { dir: string; folders: string[] } | { error: string } {
  const text = raw.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!text) return { error: 'Which folder?' };
  const dir = path.resolve(cwd, text.replace(/^~(?=$|\/)/, os.homedir()));
  if (!isDir(dir)) return { error: `There is no folder ${dir}.` };
  if (!sandboxableFolder(realish(dir))) return { error: `${dir} is too much to add. Add the project's own folder.` };
  const at = [cwd, ...list].find((f) => holds(path.resolve(f), dir));
  if (at) return { error: `This session works in ${at} already.` };
  return { dir, folders: [...list.filter((f) => !holds(dir, f)), dir] };
}

/** The repository a file outside the session's folders is in, for the card that asks about writing it; null when it is in none that could be added */
export function repositoryOf(file: string, cwd: string): string | null {
  let dir = path.dirname(path.resolve(cwd, file.replace(/^~(?=$|\/)/, os.homedir())));
  while (!isDir(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const root = gitRoot(dir, os.homedir());
  return root && sandboxableFolder(realish(root)) ? root : null;
}
