// One change of the plugins at a time: the app and every silo command write the same folders and the same record. The
// lock is a file with the number of the process that holds it. Another one waits for it, and takes over the lock of a
// process that is gone.

import fs from 'node:fs';
import path from 'node:path';
import { isOurs } from '../platform';
import { PluginError } from '../workspace';

const LOCK = '.lock';
/** An install copies files and may write to the Keychain: it is waited for this long */
const WAIT_MS = 60_000;
const TRY_MS = 50;
/** Whether its process still runs is looked at this often (on a Mac that starts a program) */
const LOOK_MS = 1000;
/** A lock without a number: its process is about to write it, or was killed right there */
const YOUNG_MS = 5000;

/** The locks this process holds: one with its number that is not among them is of an earlier process that had it */
const held = new Set<string>();

/** Whose it is, or null when it is nobody's any more */
function holder(file: string): number | null {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) return 0;
  const pid = Number(fs.readFileSync(file, 'utf8'));
  if (!pid) return Date.now() - st.mtimeMs < YOUNG_MS ? 0 : null;
  return (pid === process.pid ? held.has(file) : isOurs(pid)) ? pid : null;
}

/** Takes a lock nobody holds any more out of the way: moved first, so that of two that see it one alone does */
function clear(file: string): void {
  const aside = `${file}.${process.pid}`;
  fs.renameSync(file, aside);
  // (another was quicker, and this one is its own by now)
  if (holder(aside) !== null && !fs.existsSync(file)) fs.renameSync(aside, file);
  else fs.rmSync(aside, { force: true });
}

async function take(file: string): Promise<void> {
  const until = Date.now() + WAIT_MS;
  for (let look = 0; ; ) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
      return void held.add(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    try {
      if (Date.now() >= look) {
        look = Date.now() + LOOK_MS;
        if (holder(file) === null) {
          clear(file);
          continue;
        }
      }
      if (Date.now() > until) throw new PluginError(`Another Silo is still changing your plugins (process ${holder(file) || 'unknown'}). Try again.`);
    } catch (err) {
      // (given back meanwhile)
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, TRY_MS));
  }
}

/** Runs `fn` while no other process changes the plugins in `dir` */
export async function alone<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const file = path.join(dir, LOCK);
  fs.mkdirSync(dir, { recursive: true });
  await take(file);
  try {
    return await fn();
  } finally {
    held.delete(file);
    fs.rmSync(file, { force: true });
  }
}
