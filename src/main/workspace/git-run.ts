// Runs git in a repository of the user's, for all the app does there itself: what changed (changes.ts), commits
// (commit.ts), worktrees (worktrees.ts) and the files @ finds (files.ts), here and on another machine.
//
// A repository's own config (.git/config, a worktree's config.worktree, what they include) can name programs, and git
// starts them. A clone does not bring that file, but a zip, a shared folder or a folder laid out like a bare repository
// does, and four files the agent writes are such a folder. These commands run outside the shell sandbox, with nobody
// asked, so none of those programs may start. The keys, and what closes each:
//
//   the four files themselves      safe.bareRepository=explicit: a folder counts as a repository by its .git alone
//   core.fsmonitor                 off
//   core.hooksPath, .git/hooks     core.hooksPath=/dev/null
//   hook.<name>.command            each one named is disabled (git's newer hooks, kept in the config)
//   filter.<name>.clean, smudge,   those the repository names go back to what the user's own config has for that name, or to
//     process                      nothing (LFS's own lines stay: `git lfs install --local` writes them there)
//   lfs.extension.*,               programs git-lfs starts: with any of them in the repository's config no filter runs at
//     lfs.customtransfer.*,        all, not even the user's own git-lfs
//     lfs.*standalonetransferagent
//   credential.helper,             (git-lfs asks them when it fetches a file) the list is emptied and the user's own put back
//     credential.<url>.helper
//   core.sshCommand                (git-lfs too) the user's own, or ssh
//   core.askPass                   GIT_ASKPASS set to nothing, which git and git-lfs take before it
//   core.editor                    GIT_EDITOR, the same way
//   core.pager, pager.<command>    --no-pager
//   diff.external,                 --no-ext-diff and --no-textconv
//     diff.<name>.command, textconv
//   gpg.program and its kin        log.showSignature=false: only `log` would check a signature here, and only by that key
//   remote.<name>.url (ext::…),    no transport at all (GIT_ALLOW_PROTOCOL, GIT_NO_LAZY_FETCH): git fetches by itself when a
//     vcs, uploadpack,             repository says it is a partial clone and an object is missing
//     core.gitProxy, protocol.*
//   a submodule's own config       git goes into none: --ignore-submodules=dirty, --submodule=short, submodule.recurse=false
//
// merge.<name>.driver, mergetool, difftool, sequence.editor, interactive.diffFilter, submodule.<name>.update, trailer.*,
// core.alternateRefsCommand, gc.recentObjectsHook and alias.* are read by commands nobody here runs, or only `asked`.
//
// `asked`: the user pressed a button that is this very command: Commit (commit), the push of its branch (push; gh, which
// runs git itself, opens the pull request after it) and Revert on a file of the last commit (checkout). Those run what the
// repository names, hooks and filters included, as in a terminal: a commit without the project's own filter would store the
// wrong content. Everything around them is not `asked`: listing the files, making the branch, adding a new file's name.

import { execFile } from 'node:child_process';
import { machine, quoted } from '../machines';
import { gitHint, type MachinePath, onMachine } from '../platform';

/** What the user (or the model) reads: git's own words, without "fatal:" */
export class GitError extends Error {
  /** All it printed, hooks included */
  output = '';
}

export interface GitOptions {
  /** PATH for git, whose checkout may need a filter that is only on the login shell's (git-lfs) */
  PATH?: string;
  /** More of the environment (the proxy only macOS names) */
  env?: Record<string, string>;
}

interface RunOptions extends GitOptions {
  timeout?: number;
  input?: string;
  /** The user asked for this very command (above) */
  asked?: boolean;
}

/** Anything but a checkout, a commit or a push is quick */
const TIMEOUT = 15_000;

type Setting = [key: string, value: string];
const ALWAYS_OFF: Setting[] = [
  ['safe.bareRepository', 'explicit'],
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['log.showSignature', 'false'],
  ['submodule.recurse', 'false'],
];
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

/** One line of git's config; `theirs`: the repository's, not the user's or the machine's */
interface Named {
  theirs: boolean;
  key: string;
  value: string;
}
const NAMES_PROGRAMS = '^(filter|hook|lfs|credential)\\.|^core\\.sshcommand$';
/** What `git lfs install` writes, to the letter */
const LFS = /^git-lfs ((clean|smudge)( --skip)? -- %f|filter-process( --skip)?)$/;
const LFS_PROGRAM = /^lfs\.((extension|customtransfer)\.|(.+\.)?standalonetransferagent$)/i;

/** The settings that switch off the programs a repository's config names. Exported for the test. */
export function switchedOff(found: Named[]): Setting[] {
  const out: Setting[] = [];
  const users = (key: string) => found.filter((e) => !e.theirs && e.key === key).pop()?.value;
  const under = (section: string) => new Set(found.map((e) => new RegExp(`^${section}\\.([^]+)\\.[^.]+$`).exec(e.key)?.[1]).filter((n): n is string => !!n));
  const lfsRuns = found.some((e) => e.theirs && LFS_PROGRAM.test(e.key));
  for (const name of under('filter')) {
    const programs = ['clean', 'smudge', 'process'].map((v) => `filter.${name}.${v}`);
    const set = (key: string) => found.some((e) => e.theirs && e.key === key);
    if (!lfsRuns && !found.some((e) => e.theirs && programs.includes(e.key) && !LFS.test(e.value))) continue;
    // (with a process set, an empty one too, git runs neither of the others: that one cannot be taken back)
    const off = lfsRuns || (set(programs[2]) && !users(programs[2]));
    for (const key of programs) if (off || set(key)) out.push([key, (!off && users(key)) || '']);
    out.push([`filter.${name}.required`, (!off && users(`filter.${name}.required`)) || 'false']);
  }
  for (const name of under('hook')) out.push([`hook.${name}.enabled`, 'false'], [`hook.${name}.event`, '']);
  const helpers = found.filter((e) => /^credential\.([^]+\.)?helper$/.test(e.key));
  // (an empty one empties the list, for every address)
  if (helpers.some((e) => e.theirs)) out.push(['credential.helper', ''], ...helpers.filter((e) => !e.theirs && !e.key.includes('=')).map((e): Setting => [e.key, e.value]));
  if (found.some((e) => e.theirs && e.key === 'core.sshcommand')) out.push(['core.sshCommand', users('core.sshcommand') || 'ssh']);
  return out;
}

/** Lists under way: two commands started together read the config once */
const listing = new Map<string, Promise<Named[]>>();

function namedIn(cwd: string): Promise<Named[]> {
  let list = listing.get(cwd);
  if (!list) listing.set(cwd, (list = readNamed(cwd).finally(() => listing.delete(cwd))));
  return list;
}

async function readNamed(cwd: string): Promise<Named[]> {
  const ask = (...how: string[]) => run(['-c', 'safe.bareRepository=explicit', 'config', ...how, '-z', '--get-regexp', NAMES_PROGRAMS], cwd, {});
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

/** The arguments with which git starts none of the programs above */
async function guarded(args: string[], configOf: string): Promise<string[]> {
  const at = args.findIndex((a) => !a.startsWith('-'));
  const settings = [...ALWAYS_OFF, ...(READS_ONLY.has(args[at]) ? [] : switchedOff(await namedIn(configOf)))];
  // `git -c` takes the name up to its first "="
  const odd = settings.find(([key]) => key.includes('='));
  if (odd) throw new GitError(`git was not run: this repository's config has a name with a “=” in it (${odd[0]}), which cannot be switched off.`);
  return ['--no-pager', ...settings.flatMap(([key, value]) => ['-c', `${key}=${value}`]), ...args.slice(0, at + 1), ...(FLAGS[args[at]] ?? []), ...args.slice(at + 1)];
}

/** `configOf`: the folder whose config counts, when git works on another than the one it runs in */
export async function git(args: string[], cwd: string, opts: RunOptions & { configOf?: string } = {}): Promise<string> {
  const r = await run(opts.asked ? ['-c', 'core.fsmonitor=false', ...args] : await guarded(args, opts.configOf ?? cwd), cwd, opts);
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
}

function run(args: string[], cwd: string, opts: RunOptions): Promise<Ran> {
  const there = onMachine(cwd);
  if (there) return runThere(there, args, opts);
  const env = { ...process.env, ...opts.env, ...(opts.PATH ? { PATH: opts.PATH } : {}), ...(opts.asked ? {} : ENV_OFF), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  // A git command that runs the app (a hook, an alias) must not point these at its own repository
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete (env as Record<string, string | undefined>)[k];
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, env, timeout: opts.timeout ?? TIMEOUT, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (Error & { killed?: boolean; code?: unknown }) | null;
      const otherwise = !e ? '' : e.killed ? 'git took too long.' : e.code === 'ENOENT' ? 'git could not be run (is it installed, and is the folder still there?).' : `git failed: ${e.message.split('\n')[0]}`;
      resolve({ code: !e ? 0 : typeof e.code === 'number' ? e.code : null, stdout: String(stdout), stderr: String(stderr), otherwise });
    });
    if (opts.input !== undefined) child.stdin?.on('error', () => undefined).end(opts.input);
  });
}

/** What git said is wrong, in its own words */
function failure({ stdout, stderr, otherwise }: Ran): GitError {
  const said = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const line = said.find((l) => /^(fatal|error):/.test(l)) ?? said[said.length - 1];
  const failed = new GitError(line ? `${line.replace(/^(fatal|error):\s*/, 'git: ')}${gitHint(stderr)}` : otherwise);
  failed.output = [stdout, stderr].map((s) => s.trim()).filter(Boolean).join('\n');
  return failed;
}

/** On another machine, with its own git and sign-ins (the hooks of what the user asked for find what the login profile sets up) */
async function runThere({ host, dir }: MachinePath, args: string[], opts: RunOptions): Promise<Ran> {
  const m = machine(host);
  const { shell } = await m.connect();
  const line = ['git', ...args].map(quoted).join(' ');
  const env = Object.entries({ ...(opts.asked ? {} : ENV_OFF), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }).map(([k, v]) => `${k}=${quoted(v)}`).join(' ');
  const r = await m.run(`cd ${quoted(dir)} || exit 1\nexport ${env}\n${opts.asked ? `${quoted(shell)} -lc ${quoted(line)}` : line}`, { timeout: opts.timeout ?? TIMEOUT, input: opts.input });
  const otherwise = r.lost ? `The connection to ${host} was lost.` : r.stopped ? 'git took too long.' : r.code === 127 ? `There is no git on ${host}.` : `git failed on ${host}.`;
  return { code: r.code, stdout: r.stdout, stderr: r.stderr, otherwise };
}
