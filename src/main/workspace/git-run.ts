// Runs git in a repository of the user's, for what the app does there itself (worktrees.ts, commit.ts).

import { execFile } from 'node:child_process';
import { machine, quoted } from '../machines';
import { type MachinePath, onMachine } from '../platform';

/** What the user (or the model) reads: git's own words, without "fatal:" */
export class GitError extends Error {
  /** All it printed, hooks included */
  output = '';
}

export interface GitOptions {
  /** PATH for git, whose checkout may need a filter that is only on the login shell's (git-lfs) */
  PATH?: string;
}

/** Anything but a checkout, a commit or a push is quick */
const TIMEOUT = 15_000;

/**
 * Runs git with the repository's hooks and file monitor off: they are programs, some of them files of the project
 * (.husky), and this runs outside the shell sandbox. `hooks`: a commit or a push the user asked for, which runs them as
 * it does in a terminal.
 */
export function git(args: string[], cwd: string, opts: GitOptions & { timeout?: number; input?: string; hooks?: boolean } = {}): Promise<string> {
  const there = onMachine(cwd);
  if (there) return gitThere(there, args, opts);
  const env = { ...process.env, ...(opts.PATH ? { PATH: opts.PATH } : {}), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  // A git command that runs the app (a hook, an alias) must not point these at its own repository
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete (env as Record<string, string | undefined>)[k];
  const off = opts.hooks ? [] : ['-c', 'core.hooksPath=/dev/null'];
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...off, '-c', 'core.fsmonitor=false', ...args], { cwd, env, timeout: opts.timeout ?? TIMEOUT, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const e = err as Error & { killed?: boolean; code?: unknown };
      reject(failure(String(stdout), String(stderr), e.killed ? 'git took too long.' : e.code === 'ENOENT' ? 'git could not be run (is it installed, and is the folder still there?).' : `git failed: ${e.message.split('\n')[0]}`));
    });
    if (opts.input !== undefined) child.stdin?.on('error', () => undefined).end(opts.input);
  });
}

/** What git said is wrong, in its own words, else `otherwise` */
function failure(stdout: string, stderr: string, otherwise: string): GitError {
  const said = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const line = said.find((l) => /^(fatal|error):/.test(l)) ?? said[said.length - 1];
  const failed = new GitError(line ? line.replace(/^(fatal|error):\s*/, 'git: ') : otherwise);
  failed.output = [stdout, stderr].map((s) => s.trim()).filter(Boolean).join('\n');
  return failed;
}

/** The same git command on another machine, with its own git, hooks and sign-ins (a commit's hooks find what the login profile sets up) */
async function gitThere({ host, dir }: MachinePath, args: string[], opts: { timeout?: number; input?: string; hooks?: boolean }): Promise<string> {
  const m = machine(host);
  const { shell } = await m.connect();
  const line = ['git', ...(opts.hooks ? [] : ['-c', 'core.hooksPath=/dev/null']), '-c', 'core.fsmonitor=false', ...args].map(quoted).join(' ');
  const r = await m.run(`cd ${quoted(dir)} || exit 1\nexport GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 LC_ALL=C\n${opts.hooks ? `${quoted(shell)} -lc ${quoted(line)}` : line}`, { timeout: opts.timeout ?? TIMEOUT, input: opts.input });
  if (r.code === 0) return r.stdout;
  throw failure(r.stdout, r.stderr, r.lost ? `The connection to ${host} was lost.` : r.stopped ? 'git took too long.' : r.code === 127 ? `There is no git on ${host}.` : `git failed on ${host}.`);
}

/** The answer trimmed, or null when git says no */
export const quiet = (args: string[], cwd: string): Promise<string | null> => git(args, cwd).then((s) => s.trim(), () => null);
