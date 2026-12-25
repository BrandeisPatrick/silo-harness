// Git on something a link points at: no hooks, no transports but https and ssh, no questions in a terminal nobody sees,
// and nothing of the system's configuration. Used to fetch mods and plugins.

import { execFile } from 'node:child_process';
import { loginPath } from './login-path';
import { gitHint, gitNetwork } from './network-git';

const FLAGS = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'protocol.allow=never', 'protocol.https.allow=always', 'protocol.ssh.allow=always'].flatMap((c) => ['-c', c]);

/** Whether `source` names a Git repository rather than a folder */
export function isGitUrl(source: string): boolean {
  return /^(https:\/\/|ssh:\/\/|git@[\w.-]+:)/i.test(source.trim());
}

/** Runs git, and gives what it printed. Throws an Error with the last lines of what went wrong. */
export async function safeGit(args: string[], cwd: string, timeoutMs = 90_000): Promise<string> {
  const network = await gitNetwork(args.find((a) => /^https:\/\//i.test(a)), cwd);
  const PATH = await loginPath();
  return new Promise((resolve, reject) => {
    const env = { GIT_SSH_COMMAND: 'ssh -oBatchMode=yes', ...process.env, PATH, ...network.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', GIT_CONFIG_NOSYSTEM: '1' };
    execFile('git', [...FLAGS, ...network.flags, ...args], { cwd, timeout: timeoutMs, env, maxBuffer: 8 * 1024 * 1024 }, (err, out, stderr) => {
      if (!err) return resolve(String(out));
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('git is not installed'));
      const timedOut = (err as { killed?: boolean }).killed;
      reject(new Error(timedOut ? `git ${args[0]} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped` : `git ${args[0]} failed: ${String(stderr || err.message).trim().split('\n').slice(-3).join(' ')}${gitHint(String(stderr))}`));
    });
  });
}
