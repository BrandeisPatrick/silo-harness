// One writer at a time for the records' files: the app, a script's `silo run` and an editor's panel write to the same
// ones. The lock is a file held for one write, a millisecond; one left by a crash is taken over.

import fs from 'node:fs';

/** A lock this old belongs to a process that is gone */
const STALE_MS = 5000;

function take(file: string): boolean {
  for (let tries = 0; tries < 2; tries++) {
    try {
      fs.closeSync(fs.openSync(file, 'wx', 0o600));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const held = fs.statSync(file, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs < STALE_MS) return false;
      fs.rmSync(file, { force: true });
    }
  }
  return false;
}

/** Does the write; false: another process is writing, try again. Throws what the write throws. */
export function locked(file: string, write: () => void): boolean {
  if (!take(file)) return false;
  try {
    write();
    return true;
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Another process is writing: a moment */
export const BUSY_MS = 20;

/** At quit: tries until it is written, or another process has been writing for a second */
export function untilWritten(write: () => boolean, most = 1000): boolean {
  const until = Date.now() + most;
  for (;;) {
    if (write()) return true;
    if (Date.now() > until) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BUSY_MS);
  }
}
