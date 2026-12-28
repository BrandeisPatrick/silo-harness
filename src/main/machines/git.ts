// Runs git in a repository of the user's, for all the app does there itself: what changed (workspace/changes.ts), commits
// (commit.ts), worktrees (worktrees.ts) and the files @ finds (files.ts), here and on another machine. These commands run
// outside the shell sandbox, with nobody asked, so no program that the repository's own config names may start: the keys,
// and what closes each, are in git-programs.ts. Also what a repository names, for the git the agent runs (lookAt).
//
// `asked`: the user pressed a button that is this very command: Commit (commit), the push of its branch (push; gh, which
// runs git itself, opens the pull request after it) and Revert on a file of the last commit (checkout). Those run what the
// repository names, hooks and filters included, as in a terminal: a commit without the project's own filter would store the
// wrong content. Everything around them is not `asked`: listing the files, making the branch, adding a new file's name.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gitHint, loginPath, type MachinePath, onMachine, spaceGitEnv } from '../platform';
import { diskOf } from './disk';
import { ALWAYS_OFF, MAY_NAME, type Named, NAMES, type Repo, type Setting, switchedOff } from './git-programs';
import { machine, quoted } from './ssh';

/** What the user (or the model) reads: git's own words, without "fatal:" */
export class GitError extends Error {
  /** All it printed, hooks included */
  output = '';
  /** It was stopped: it took too long */
  slow = false;
}

interface RunOptions {
  timeout?: number;
  input?: string;
  /** The user asked for this very command (above) */
  asked?: boolean;
  env?: Record<string, string>;
  /** The environment it runs in, whole, GIT_DIR and the like included: that of a command of the agent's */
  from?: NodeJS.ProcessEnv;
  PATH?: string;
  /** The answer is a file that is no text: a character for each byte (not from another machine) */
  bytes?: boolean;
  /** So many bytes of an answer are taken, when 20 MB may be too few */
  max?: number;
}

/** Anything but a checkout, a commit or a push is quick */
const TIMEOUT = 15_000;

const ENV_OFF = { GIT_ASKPASS: '', GIT_EDITOR: ':', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' };
/** What a command is given beside its own arguments */
const FLAGS: Record<string, string[]> = {
  status: ['--ignore-submodules=dirty'],
  diff: ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short'],
  show: ['--no-ext-diff', '--no-textconv'],
  log: ['--no-ext-diff', '--no-textconv'],
};
/** Commands that neither read a file through a filter nor write a ref or the index (which runs a hook): they need no list of what the config names */
const READS_ONLY = new Set(['rev-parse', 'rev-list', 'config', 'show-ref', 'remote', 'cat-file', 'check-ignore', 'check-ref-format', 'ls-files', 'log', 'show']);

/** Lists under way: two commands started together read the config once */
const listing = new Map<string, Promise<Named[]>>();

function namedIn(cwd: string): Promise<Named[]> {
  let list = listing.get(cwd);
  if (!list) listing.set(cwd, (list = readNamed(cwd).finally(() => listing.delete(cwd))));
  return list;
}

/** `before`: git's options before the command. A git that says no is an error: nothing of the config may go unseen */
async function readNamed(cwd: string, before = ['-c', 'safe.bareRepository=explicit'], opts: RunOptions = {}): Promise<Named[]> {
  const ask = (...how: string[]) => run([...before, 'config', ...how, '-z', '--get-regexp', NAMES], cwd, opts);
  let scoped = true;
  let r = await ask('--show-scope');
  // A git before 2.26 cannot say whose a line is: then all of them are the repository's
  if (r.code === 129) [scoped, r] = [false, await ask()];
  // (1: there are none)
  if (r.code !== 0 && r.code !== 1) throw failure(r);
  const parts = r.stdout.split('\0').slice(0, -1);
  const found: Named[] = [];
  for (let i = 0; i < parts.length; i += scoped ? 2 : 1) {
    // (Apple's git calls the config it comes with "unknown")
    const theirs = !scoped || parts[i] === 'local' || parts[i] === 'worktree';
    const line = parts[scoped ? i + 1 : i];
    const at = line.indexOf('\n');
    found.push(at < 0 ? { theirs, key: line, value: '' } : { theirs, key: line.slice(0, at), value: line.slice(at + 1) });
  }
  return found;
}

/** Settings as git takes them from its environment, after those that are there */
export function configEnv(settings: Setting[], from: NodeJS.ProcessEnv = {}): Record<string, string> {
  const first = Number(from.GIT_CONFIG_COUNT) || 0;
  if (!settings.length) return {};
  return Object.fromEntries([['GIT_CONFIG_COUNT', String(first + settings.length)], ...settings.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${first + i}`, k], [`GIT_CONFIG_VALUE_${first + i}`, v]])]);
}

/** A hook as `git lfs install` writes it */
const LFS_HOOK = /^#!\/bin\/sh\ncommand -v git-lfs >\/dev\/null 2>&1 \|\| \{ [^`$\n]* exit 2; \}\ngit lfs [a-z-]+ "\$@"\n?$/;
/** Submodules looked into, at most */
const MAX_INSIDE = 200;

/** What a repository names; null where there is none (or git itself stops); 'slow': git did not come back in time */
export type Look = Repo | null | 'slow';
/** `before`: the command's own --git-dir and the like; `from` and `PATH`: the environment it gets */
interface LookOptions {
  before?: string[];
  PATH?: string;
  from?: NodeJS.ProcessEnv;
}

/** What the repository names that git itself finds from `dir`, a bare one too, for a command the agent runs. It starts none of it. */
export async function lookAt(dir: string, opts: LookOptions = {}, depth = 0): Promise<Look> {
  const { before = [], PATH, from } = opts;
  const { disk, at } = diskOf(dir);
  if ((await disk.stat(at))?.kind !== 'dir') return null;
  // (the probe: a git that does not list it takes no settings from the environment)
  const [found, placed] = await Promise.all([
    readNamed(dir, before, { PATH, from, env: configEnv([['silo.probe', '1']], from) }).catch((err: GitError) => (err.slow ? ('slow' as const) : null)),
    run([...before, 'rev-parse', '--git-common-dir', '--git-path', 'index', '--show-toplevel'], dir, { PATH, from }),
  ]);
  if (!found || found === 'slow') return found;
  const [common, index, top] = placed.stdout.split('\n').filter(Boolean).map((p) => path.resolve(at, p));
  if (!common) return null;
  const set = found.filter((e) => e.key === 'core.hookspath').pop();
  const own = set && !set.theirs;
  const hooks = set ? path.resolve(top ?? common, set.value.replace(/^~(?=$|\/)/, set.value.startsWith('~') ? await disk.home() : '')) : path.join(common, 'hooks');
  const read = (p: string, max?: number) => disk.read(p, max).then(String, () => '');
  const names = own ? [] : await disk.list(hooks).then((l) => l.map((e) => e.name).filter((n) => /^[a-z-]+$/.test(n)), () => []);
  const runs = await Promise.all(names.map(async (n) => {
    const file = path.join(hooks, n);
    // (git leaves out a file that is not a program; over SSH that is not looked at)
    if (!disk.host && !(await fs.promises.access(file, fs.constants.X_OK).then(() => true, () => false))) return false;
    return !LFS_HOOK.test(await read(file, 1000));
  }));
  const inside: Repo['inside'] = [];
  const subs = top && depth < 3 ? await submodules(dir, index, opts) : [];
  let slow = false;
  if (subs.length) {
    await Promise.all(subs.slice(0, MAX_INSIDE).map(async (name) => {
      const sub = path.join(top, name);
      // Read as text first: most name nothing, and there can be many
      const link = /^gitdir: (.+)$/m.exec(await read(path.join(sub, '.git'), 5000))?.[1];
      const git = link ? path.resolve(sub, link) : path.join(sub, '.git');
      const text = `${await read(path.join(git, 'config'))}\n${await read(path.join(git, 'config.worktree'))}`;
      if (!text.trim()) return;
      const hooked = await disk.list(path.join(git, 'hooks')).then((l) => l.some((e) => e.name === 'post-index-change'), () => false);
      if (!MAY_NAME.test(text) && !hooked && !(await disk.stat(path.join(git, 'modules')))) return;
      const repo = await lookAt(disk.full(sub), { PATH, from }, depth + 1);
      if (repo === 'slow') slow = true;
      else if (repo) inside.push({ path: name, repo }, ...repo.inside.map((i) => ({ path: path.join(name, i.path), repo: i.repo })));
    }));
  }
  if (slow) return 'slow';
  return {
    found: found.filter((e) => e.key !== 'silo.probe'),
    takesEnv: found.some((e) => e.key === 'silo.probe'),
    hooks: own ? null : { dir: top && hooks.startsWith(`${top}/`) ? path.relative(top, hooks) : hooks, names: names.filter((_, i) => runs[i]) },
    inside,
    ...(subs.length > MAX_INSIDE ? { more: true } : {}),
  };
}

/** The folders of the repository that are commits of others: its submodules, declared in .gitmodules or not */
async function submodules(dir: string, index: string, opts: LookOptions): Promise<string[]> {
  const there = onMachine(dir);
  const LINK = '160000';
  const args = [...(opts.before ?? []), '-c', 'core.fsmonitor=false', 'ls-files', '-s', '-z'];
  let list = '';
  if (there) {
    const line = ['git', ...args].map(quoted).join(' ');
    list = (await machine(there.host).run(`cd ${quoted(there.dir)} && ${line} | tr '\\0\\n' '\\n?' | grep '^${LINK}'`, { timeout: TIMEOUT })).stdout;
  } else {
    // (the mode as the index has it: a repository without one, which is most, costs one read)
    const held = await fs.promises.readFile(index).catch(() => null);
    if (!held?.includes(Buffer.from([0, 0, 0xe0, 0]))) return [];
    list = (await run(args, dir, { PATH: opts.PATH, from: opts.from })).stdout.replaceAll('\0', '\n');
  }
  return list.split('\n').filter((l) => l.startsWith(LINK)).map((l) => l.slice(l.indexOf('\t') + 1));
}

/** The arguments with which git starts none of the programs a repository names; `filters`: it may start one of the user's */
async function guarded(args: string[], configOf: string): Promise<{ args: string[]; filters: boolean }> {
  const at = args.findIndex((a) => !a.startsWith('-'));
  const named = READS_ONLY.has(args[at]) ? [] : await namedIn(configOf);
  const settings = [...ALWAYS_OFF, ...switchedOff(named)];
  // `git -c` takes the name up to its first "="
  const odd = settings.find(([key]) => key.includes('='));
  if (odd) throw new GitError(`git was not run: this repository's config has a name with a “=” in it (${odd[0]}), which cannot be switched off.`);
  return {
    args: ['--no-pager', ...settings.flatMap(([key, value]) => ['-c', `${key}=${value}`]), ...args.slice(0, at + 1), ...(FLAGS[args[at]] ?? []), ...args.slice(at + 1)],
    filters: named.some((e) => e.key.startsWith('filter.')),
  };
}

/** `configOf`: the folder whose config counts, when git works on another than the one it runs in */
export async function git(args: string[], cwd: string, opts: RunOptions & { configOf?: string } = {}): Promise<string> {
  const how = opts.asked ? { args: ['-c', 'core.fsmonitor=false', ...args], filters: true } : await guarded(args, opts.configOf ?? cwd);
  // Hooks, filters (git-lfs) and gh as a credential helper are often only on the login shell's PATH
  const PATH = how.filters && !onMachine(cwd) ? await loginPath() : undefined;
  const r = await run(how.args, cwd, { ...opts, PATH });
  if (r.code !== 0) throw failure(r);
  return r.stdout;
}

/** The answer trimmed, or null when git says no */
export const quiet = (args: string[], cwd: string): Promise<string | null> => git(args, cwd).then((s) => s.trim(), () => null);

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  /** What to say when git says nothing itself */
  otherwise: string;
  slow: boolean;
}

function run(args: string[], cwd: string, opts: RunOptions): Promise<Ran> {
  const there = onMachine(cwd);
  if (there) return runThere(there, args, opts);
  const env = { ...(opts.from ?? process.env), ...(opts.PATH ? { PATH: opts.PATH } : {}), ...(opts.asked ? {} : ENV_OFF), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...opts.env };
  // A git command that runs the app (a hook, an alias) must not point these at its own repository
  if (!opts.from) for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete (env as Record<string, string | undefined>)[k];
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, env, timeout: opts.timeout ?? TIMEOUT, maxBuffer: opts.max ?? 20 * 1024 * 1024, encoding: opts.bytes ? 'latin1' : 'utf8' }, (err, stdout, stderr) => {
      const e = err as (Error & { killed?: boolean; code?: unknown }) | null;
      const otherwise = !e ? '' : e.killed ? 'git took too long.' : e.code === 'ENOENT' ? 'git could not be run (is it installed, and is the folder still there?).' : `git failed: ${e.message.split('\n')[0]}`;
      resolve({ code: !e ? 0 : typeof e.code === 'number' ? e.code : null, stdout: String(stdout), stderr: String(stderr), otherwise, slow: !!e?.killed });
    });
    if (opts.input !== undefined) child.stdin?.on('error', () => undefined).end(opts.input);
  });
}

/** What git said is wrong, in its own words */
function failure({ stdout, stderr, otherwise, slow }: Ran): GitError {
  const said = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const line = said.find((l) => /^(fatal|error):/.test(l)) ?? said[said.length - 1];
  const failed = new GitError(line ? `${line.replace(/^(fatal|error):\s*/, 'git: ')}${gitHint(stderr)}` : otherwise);
  failed.slow = slow;
  failed.output = [stdout, stderr].map((s) => s.trim()).filter(Boolean).join('\n');
  return failed;
}

/** On another machine, with its own git and sign-ins, and the name of the space this process is in (the hooks of what the user asked for find what the login profile sets up) */
async function runThere({ host, dir }: MachinePath, args: string[], opts: RunOptions): Promise<Ran> {
  const m = machine(host);
  const { shell } = await m.connect();
  const line = ['git', ...args].map(quoted).join(' ');
  const env = Object.entries({ ...(opts.asked ? {} : ENV_OFF), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...spaceGitEnv(), ...opts.env }).map(([k, v]) => `${k}=${quoted(v)}`).join(' ');
  const r = await m.run(`cd ${quoted(dir)} || exit 1\nexport ${env}\n${opts.asked ? `${quoted(shell)} -lc ${quoted(line)}` : line}`, { timeout: opts.timeout ?? TIMEOUT, input: opts.input });
  const otherwise = r.lost ? `The connection to ${host} was lost.` : r.stopped ? 'git took too long.' : r.code === 127 ? `There is no git on ${host}.` : `git failed on ${host}.`;
  return { code: r.code, stdout: r.stdout, stderr: r.stderr, otherwise, slow: !!r.stopped };
}
