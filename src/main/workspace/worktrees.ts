// Git worktrees for sessions: a copy of the repository with a branch of its own at <repo>/.claude/worktrees/<name>, so
// sessions that change the same files side by side do not meet. Git keeps all there is to know about them (the
// folders, the branches); what git does not know, which files were copied and whether the setup command ran, is in a
// file among git's own for that worktree, which goes with it. Nothing is ever forced: git refuses to remove a worktree with
// changes that are not committed, and a branch with commits that are merged nowhere stays.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { WorktreeInfo } from '../../shared/worktrees';
import { projectFolder, worktreeOf, WORKTREES_DIR } from '../platform';

/** What the user (or the model) reads: not a repository, no commit yet, what git said */
export class WorktreeError extends Error {}

const BRANCH_PREFIX = 'silo/';
/** Checking out a big repository takes a while; anything else is quick */
const ADD_TIMEOUT = 5 * 60_000;
const TIMEOUT = 15_000;

export interface GitOptions {
  /** PATH for git, whose checkout may need a filter that is only on the login shell's (git-lfs) */
  PATH?: string;
}

/**
 * Runs git with the repository's hooks and file monitor off: they are programs, some of them files of the project
 * (.husky), and this runs outside the shell sandbox.
 */
function git(args: string[], cwd: string, opts: GitOptions & { timeout?: number; input?: string } = {}): Promise<string> {
  const env = { ...process.env, ...(opts.PATH ? { PATH: opts.PATH } : {}), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  // A git command that runs the app (a hook, an alias) must not point these at its own repository
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete (env as Record<string, string | undefined>)[k];
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, env, timeout: opts.timeout ?? TIMEOUT, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const said = String(stderr).split('\n').map((l) => l.trim()).filter(Boolean);
      const line = said.find((l) => /^(fatal|error):/.test(l)) ?? said[said.length - 1];
      const e = err as Error & { killed?: boolean; code?: unknown };
      reject(new WorktreeError(line ? line.replace(/^(fatal|error):\s*/, 'git: ') : e.killed ? 'git took too long.' : e.code === 'ENOENT' ? 'git could not be run (is it installed, and is the folder still there?).' : `git failed: ${e.message.split('\n')[0]}`));
    });
    if (opts.input !== undefined) child.stdin?.on('error', () => undefined).end(opts.input);
  });
}

const quiet = (args: string[], cwd: string): Promise<string | null> => git(args, cwd).then((s) => s.trim(), () => null);
const lines = (s: string): string[] => s.split('\n').filter((l) => l.trim());
/** What git prints with -z */
const names = (s: string): string[] => s.split('\0').filter(Boolean);
const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/** "Fix the login redirect!" → "fix-the-login-redirect"; at most 40 characters, cut between words */
export function worktreeSlug(text: string): string {
  const words = String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let out = '';
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > 40) break;
    out = next;
  }
  return out || words[0]?.slice(0, 40) || 'session';
}

interface Source {
  /** The folder that holds .claude/worktrees: the repository's root, or the project's when `from` is in a worktree */
  home: string;
  /** `from` below the repository's root ('' for the root) */
  sub: string;
  head: string;
}

/** Whether a worktree can be made from a folder, and from what; throws a WorktreeError that says why not. */
async function sourceOf(from: string): Promise<Source> {
  const top = await quiet(['rev-parse', '--show-toplevel'], from);
  if (!top) throw new WorktreeError('This folder is not in a git repository.');
  const sub = ((await quiet(['rev-parse', '--show-prefix'], from)) ?? '').replace(/\/+$/, '');
  const head = await quiet(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], from);
  if (!head) throw new WorktreeError('The repository has no commit yet. Commit something first: a worktree starts from the last commit.');
  if (sub && (await quiet(['cat-file', '-t', `HEAD:${sub}`], top)) !== 'tree') throw new WorktreeError(`${sub} is not in the last commit, so it would be missing in the worktree. Commit it first.`);
  // The root as the session's own path names it (/tmp/x, not git's /private/tmp/x): rules and trust go by that path
  const clean = from.replace(/\/+$/, '');
  const root = !sub ? clean : clean.endsWith(`/${sub}`) ? clean.slice(0, -sub.length - 1) : top;
  const home = worktreeOf(root)?.home ?? root;
  if (path.join(projectFolder(root), sub) !== projectFolder(clean)) throw new WorktreeError(`This folder is a link into a repository. Open ${path.join(top, sub)} itself to use a worktree.`);
  return { home, sub, head };
}

/** Why a session in this folder cannot start in a worktree, or null when it can */
export async function whyNoWorktree(from: string): Promise<string | null> {
  try {
    await sourceOf(from);
    return null;
  } catch (err) {
    if (err instanceof WorktreeError) return err.message;
    throw err;
  }
}

/** git status, one line per path: what is not committed (and with `ignored`, what git ignores, as `!! path`) */
async function statusLines(cwd: string, ignored = false): Promise<string[]> {
  return lines(await git(['status', '--porcelain', ...(ignored ? ['--ignored'] : [])], cwd));
}

export interface NewWorktree {
  name: string;
  branch: string;
  root: string;
  /** Where the session works: the same folder as `from`, in the worktree */
  dir: string;
  /** Files with changes in the folder it was made from that are not committed, so not in the worktree */
  uncommitted: number;
  /** Ignored files it got a copy of (see copyIncluded) */
  copied: string[];
}

/** One at a time: two sub-sessions started together may ask for the same name */
let turn: Promise<unknown> = Promise.resolve();

/** Makes a worktree from the last commit of `from`, on a new branch named after `title`. */
export function createWorktree(from: string, title: string, opts: GitOptions = {}): Promise<NewWorktree> {
  const next = turn.then(() => create(from, title, opts));
  turn = next.catch(() => undefined);
  return next;
}

async function create(from: string, title: string, opts: GitOptions): Promise<NewWorktree> {
  const { home, sub, head } = await sourceOf(from);
  // A branch named "silo" leaves no room for silo/…
  const prefix = (await quiet(['show-ref', '--verify', 'refs/heads/silo'], home)) === null ? BRANCH_PREFIX : 'silo-';
  const slug = worktreeSlug(title);
  const taken = async (n: string) => fs.existsSync(path.join(home, WORKTREES_DIR, n)) || (await quiet(['show-ref', '--verify', `refs/heads/${prefix}${n}`], home)) !== null;
  let name = slug;
  for (let i = 2; await taken(name); i++) name = `${slug}-${i}`;
  const branch = `${prefix}${name}`;
  const root = path.join(home, WORKTREES_DIR, name);
  await ignoreWorktrees(home, root);
  const uncommitted = (await statusLines(from)).length;
  fs.mkdirSync(path.dirname(root), { recursive: true });
  try {
    await git(['worktree', 'add', '--no-track', '-b', branch, root, head], home, { ...opts, timeout: ADD_TIMEOUT });
  } catch (err) {
    // git takes back the folder; the branch goes too while it is still where it was made
    if (!fs.existsSync(root)) await quiet(['update-ref', '-d', `refs/heads/${branch}`, head], home);
    throw err;
  }
  const copied = await copyIncluded(home, root);
  if (copied.length) await noteWorktree(root, { copied });
  return { name, branch, root, dir: path.join(root, sub), uncommitted, copied };
}

/** At the repository's root: which ignored files a worktree gets a copy of, in .gitignore's syntax. Claude Code reads the same file. */
export const INCLUDE_FILE = '.worktreeinclude';

/**
 * Copies the files INCLUDE_FILE names from the project into a new worktree: only those git ignores, so nothing shows
 * up as a change there. Returns their paths. One that cannot be copied is left out.
 */
async function copyIncluded(home: string, root: string): Promise<string[]> {
  if (!fs.existsSync(path.join(home, INCLUDE_FILE))) return [];
  const named = names(await git(['ls-files', '-z', '--others', '--ignored', `--exclude-from=${INCLUDE_FILE}`], home, { timeout: ADD_TIMEOUT })).filter((f) => !f.startsWith(`${WORKTREES_DIR}/`));
  if (!named.length) return [];
  // (check-ignore fails when it ignores none of them)
  const files = names(await git(['check-ignore', '-z', '--stdin'], home, { timeout: ADD_TIMEOUT, input: named.join('\0') }).catch(() => ''));
  const top = real(root);
  const folders = new Map<string, Promise<boolean>>();
  /** Makes a file's folder; false when a link in the commit leads it out of the worktree */
  const folder = (dir: string): Promise<boolean> => {
    let made = folders.get(dir);
    if (!made) folders.set(dir, (made = fs.promises.mkdir(dir, { recursive: true }).then(() => `${real(dir)}/`.startsWith(`${top}/`))));
    return made;
  };
  const copied: string[] = [];
  const next = files.values();
  const work = async () => {
    for (const f of next) {
      const from = path.join(home, f);
      const to = path.join(root, f);
      try {
        if (!(await folder(path.dirname(to)))) continue;
        const link = (await fs.promises.lstat(from)).isSymbolicLink() ? await fs.promises.readlink(from) : null;
        const target = link === null ? '' : path.resolve(path.dirname(from), link);
        // A link within the project leads to the same place in the copy; one that leaves it keeps where it led
        if (link !== null) await fs.promises.symlink(`${target}/`.startsWith(`${home}/`) ? link : target, to);
        else await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        copied.push(f);
      } catch (err) {
        console.warn('[worktrees] not copied:', f, err instanceof Error ? err.message : String(err));
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, work));
  return copied.sort();
}

/** What Silo did in a worktree when it was made */
export interface WorktreeNote {
  /** The first files it got a copy of, and how many there were */
  copied: string[];
  copies: number;
  /** The setup command: still to run, or the command that ran */
  setup: 'to run' | { ran: string } | null;
  /** What its ignored files were after that (ignoredState) */
  state: string;
}

const noteFile = (root: string): string | null => {
  const dir = gitDirOf(root);
  return dir && path.join(dir, 'silo.json');
};

export function worktreeNote(root: string): WorktreeNote | null {
  try {
    const n = JSON.parse(fs.readFileSync(noteFile(root) ?? '', 'utf8')) as WorktreeNote;
    return Array.isArray(n.copied) && typeof n.state === 'string' ? n : null;
  } catch {
    return null;
  }
}

/** Writes down what was done in a worktree, and what its ignored files are now: up to here nothing in it is the session's. */
export async function noteWorktree(root: string, change: { copied?: string[]; setup?: WorktreeNote['setup'] }): Promise<void> {
  const was = worktreeNote(root);
  const note: WorktreeNote = {
    copied: change.copied?.slice(0, 20) ?? was?.copied ?? [],
    copies: change.copied?.length ?? was?.copies ?? 0,
    setup: change.setup === undefined ? (was?.setup ?? null) : change.setup,
    state: await ignoredState(root),
  };
  const file = noteFile(root);
  if (file) await fs.promises.writeFile(file, JSON.stringify(note));
}

/** The ignored files of a worktree in one value, by name, size and time; node_modules by its name alone (it can be installed again). */
async function ignoredState(root: string): Promise<string> {
  const seen: string[] = [];
  const add = async (rel: string): Promise<void> => {
    const st = await fs.promises.lstat(path.join(root, rel)).catch(() => null);
    if (!st) return;
    const dir = st.isDirectory();
    seen.push(dir ? rel : `${rel}:${st.size}:${st.mtimeMs}`);
    if (dir && path.basename(rel) !== 'node_modules') for (const e of await fs.promises.readdir(path.join(root, rel))) await add(path.join(rel, e));
  };
  for (const l of names(await git(['status', '--porcelain', '-z', '--ignored'], root))) if (l.startsWith('!! ')) await add(l.slice(3).replace(/\/$/, ''));
  return crypto.createHash('sha256').update(seen.sort().join('\n')).digest('hex');
}

/** Keeps the worktrees out of the project's own git status, in the repository's private exclude file: no file of the project changes. */
async function ignoreWorktrees(home: string, root: string): Promise<void> {
  if ((await quiet(['check-ignore', '-q', root], home)) !== null) return;
  const common = await git(['rev-parse', '--git-common-dir'], home);
  const file = path.join(path.resolve(home, common.trim()), 'info', 'exclude');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}/${WORKTREES_DIR}/\n`);
}

/** The branch a worktree is on, read from its files (for the prompt, which cannot wait for git); '' when it is on none */
export function worktreeBranch(root: string): string {
  try {
    const dir = gitDirOf(root);
    return (dir && /^ref: refs\/heads\/(.+)$/m.exec(fs.readFileSync(path.join(dir, 'HEAD'), 'utf8'))?.[1]) || '';
  } catch {
    return '';
  }
}

/** Git's own folder for a worktree (.git/worktrees/<name> in the repository), or null */
function gitDirOf(root: string): string | null {
  try {
    const dir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(root, '.git'), 'utf8'))?.[1];
    return dir ? path.resolve(root, dir) : null;
  } catch {
    return null;
  }
}

async function describe(home: string, root: string, name: string): Promise<WorktreeInfo> {
  const main = await quiet(['rev-parse', 'HEAD'], home);
  const ahead = main ? Number(await quiet(['rev-list', '--count', `${main}..HEAD`], root)) || 0 : 0;
  return { name, root, home, branch: worktreeBranch(root), ahead, uncommitted: (await statusLines(root)).length };
}

/** How the worktree a folder is in stands against the project's own checkout; null when the folder is in none */
export async function worktreeInfo(dir: string): Promise<WorktreeInfo | null> {
  const w = worktreeOf(dir);
  return w && fs.existsSync(path.join(w.root, '.git')) ? describe(w.home, w.root, w.name) : null;
}

/** The project's worktrees under .claude/worktrees, by name (Claude Code's are in the same folder and listed too) */
export async function listWorktrees(from: string): Promise<WorktreeInfo[]> {
  const top = await quiet(['rev-parse', '--show-toplevel'], from);
  if (!top) throw new WorktreeError('This folder is not in a git repository.');
  const home = worktreeOf(from)?.home ?? top;
  const base = real(path.join(home, WORKTREES_DIR));
  const roots = lines(await git(['worktree', 'list', '--porcelain'], home))
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length))
    .filter((p) => path.dirname(real(p)) === base && fs.existsSync(p));
  return Promise.all(roots.sort().map((p) => describe(home, path.join(home, WORKTREES_DIR, path.basename(p)), path.basename(p))));
}

export interface RemovedWorktree {
  branch: string;
  /** The branch went too: all of it is in the project's branch */
  branchDeleted: boolean;
  /** Commits only the branch has (it stays) */
  ahead: number;
  /** Files git ignores that went with the folder (node_modules/, .env) */
  ignored: string[];
}

/** Removes a worktree with nothing left to commit. Its branch goes with it only when the project's branch has all of it. */
export async function removeWorktree(w: WorktreeInfo): Promise<RemovedWorktree> {
  const status = await statusLines(w.root, true);
  const open = status.filter((l) => !l.startsWith('!! ')).length;
  if (open) throw new WorktreeError(`${w.name} has ${open} file${open === 1 ? '' : 's'} with changes that are not committed. Commit them (or undo them) first.`);
  await git(['worktree', 'remove', w.root], w.home, { timeout: ADD_TIMEOUT });
  // -d, never -D: git keeps a branch with commits that are merged nowhere
  const branchDeleted = !!w.branch && w.ahead === 0 && (await quiet(['branch', '-d', w.branch], w.home)) !== null;
  return { branch: w.branch, branchDeleted, ahead: w.ahead, ignored: status.map((l) => l.slice(3)) };
}

/**
 * Removes a worktree nothing was done in: no commit, no changed file, not even an ignored one but those it was made with
 * (copies, what the setup command installed). True when it went.
 */
export async function removeUntouched(dir: string): Promise<boolean> {
  const w = await worktreeInfo(dir);
  if (!w || !w.branch.startsWith('silo') || w.ahead > 0 || w.uncommitted) return false;
  if ((await statusLines(w.root, true)).length && worktreeNote(w.root)?.state !== (await ignoredState(w.root))) return false;
  await removeWorktree(w);
  return true;
}
