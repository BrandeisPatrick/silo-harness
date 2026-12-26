// Who works on a run of the command line: the process whose number is in its `lock`. Two at once would do its steps
// twice, and write one journal. The app takes the lock too when it takes such a run over (taken.ts).

import fs from 'node:fs';
import path from 'node:path';
import { isOurs } from '../platform';

/** Asked for in a way that does not do (`usage`), or it cannot start as Silo is set up */
export class FlowError extends Error {
  constructor(message: string, readonly usage = true) {
    super(message);
  }
}

/** The locks this process holds: one with its number that is not among them is of an earlier process that had it */
const held = new Set<string>();

/** Whether a command has this run: two at once would do its steps twice */
export function lockRun(dir: string): () => void {
  const file = path.join(dir, 'lock');
  for (let i = 0; i < 3; i++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
      held.add(file);
      return () => {
        held.delete(file);
        fs.rmSync(file, { force: true });
      };
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      // (it was there a moment ago: the app took it over between the two looks)
      if (code === 'ENOENT') throw new FlowError('This run was just taken over by the app, and goes on there.', false);
      if (code !== 'EEXIST') throw err;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      if (pid === process.pid ? held.has(file) : isOurs(pid)) throw new FlowError(`Another command (process ${pid}) works on this run already.`, false);
      // (it was killed, and another program may have its number by now: its lock stands for nothing)
      fs.rmSync(file, { force: true });
    }
  }
  throw new FlowError('Another command works on this run already.', false);
}

/** Whether a command works on this run now */
export function workedOn(dir: string): boolean {
  try {
    return isOurs(Number(fs.readFileSync(path.join(dir, 'lock'), 'utf8')));
  } catch {
    return false;
  }
}
