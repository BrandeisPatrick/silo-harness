// Where the user's own programs are. An app opened from the Dock inherits only the system's PATH, so npx, gh and git-lfs from
// Homebrew, nvm or uv would not be found without this. Elsewhere than on a Mac Silo is started from a shell, a job or an
// editor, and has their PATH.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const COMMON_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '~/.local/bin', '~/.cargo/bin', '~/.bun/bin', '~/.deno/bin', '~/go/bin'];

const withCommon = (found: string): string => {
  const parts = (found || process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean);
  for (const dir of COMMON_BIN_DIRS.map((d) => d.replace(/^~/, os.homedir()))) if (!parts.includes(dir) && fs.existsSync(dir)) parts.push(dir);
  return parts.join(':');
};

let asked: Promise<string> | null = null;

/** PATH as the user's login shell sets it. The shell is asked once, which can take a second. */
export function loginPath(): Promise<string> {
  if (asked) return asked;
  if (process.platform !== 'darwin') return Promise.resolve(withCommon(''));
  asked = new Promise((resolve) => {
    const done = (raw: string) => {
      const line = raw.split('\n').reverse().find((l) => l.startsWith('__OC_PATH__'));
      resolve(withCommon(line ? line.slice('__OC_PATH__'.length).trim() : ''));
    };
    try {
      execFile(process.env.SHELL || '/bin/zsh', ['-ilc', 'echo "__OC_PATH__$PATH"'], { timeout: 6000, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } }, (_err, stdout) => done(String(stdout ?? '')));
    } catch {
      done('');
    }
  });
  return asked;
}
