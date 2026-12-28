// Whose process a number is. A program that notes its number in a file and is killed leaves the file behind, and the
// system gives the number to another program some time later: that one is running, and has nothing to do with the file.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Whether the process of this number runs and may be one of the app's: its window, a command of `silo` */
export function isOurs(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    // (EPERM: it runs, as another user, as `sudo silo` does)
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  try {
    // The program alone, not what it was given: a shell in a folder named silo is none of ours. (A small Linux image has no ps.)
    const program = process.platform === 'linux' ? fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0] : execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 5000 });
    return /^(silo|electron|node)/i.test(path.basename(program.trim()));
  } catch {
    return true;
  }
}
