// Which programs are in a space just now: its window, a `silo run`, an editor's panel. Each leaves a file named by its
// process id in <space>/running/, so that `silo space remove` does not take the folder from under it.

import fs from 'node:fs';
import path from 'node:path';
import { spaceFolder, spaceName } from './paths';
import { isOurs } from './process';

const folder = (space: string): string => path.join(spaceFolder(space), 'running');

/** Notes that this process is in its space, until it ends. `what`: "its window", "silo run", as the user reads it. */
export function noteRunning(what: string): void {
  const space = spaceName();
  if (!space) return;
  const file = path.join(folder(space), String(process.pid));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, what, { mode: 0o600 });
  } catch (err) {
    console.warn(`[space] could not note that this program is in "${space}":`, err instanceof Error ? err.message : String(err));
    return;
  }
  process.once('exit', () => fs.rmSync(file, { force: true }));
}

/** What runs in the space, as noteRunning named it; this process is not counted. */
export function runningIn(space: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(folder(space));
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const pid = Number(n);
    if (pid === process.pid || !isOurs(pid)) return [];
    try {
      return [fs.readFileSync(path.join(folder(space), n), 'utf8')];
    } catch {
      return [];
    }
  });
}
