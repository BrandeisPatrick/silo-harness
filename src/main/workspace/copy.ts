// A copy of a project that nothing leads back from, for work that must not touch it (cases/). A git worktree would not do:
// it has the project's own branches and remotes, so a commit there is one of the project's and a push is a push. This is
// a folder outside the project with the files as they are now, changes that are not committed included, but not what git
// ignores (as in a new worktree: only what .worktreeinclude names). It has a repository of its own: the same commits and
// branches, read from the project's, and no remote.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, GitError, quiet } from '../machines';
import { onMachine, WORKTREES_DIR } from '../platform';
import { copyIncluded } from './worktrees';

/** What is no longer a project but a disk */
const MAX_FILES = 150_000;
const MAX_BYTES = 3 * 1024 ** 3;
const AT_ONCE = 16;
const SLOW = 5 * 60_000;
/** Settings of the repository that say how its files are read, and whose name a commit carries */
const KEPT_SETTINGS = ['core.autocrlf', 'core.eol', 'user.name', 'user.email'];

const names = (s: string): string[] => s.split('\0').filter(Boolean);
const inside = (dir: string, p: string): boolean => p === dir || p.startsWith(dir + path.sep);

export interface ProjectCopy {
  /** The copy of the repository's root, or of the folder */
  root: string;
  /** The copy of the folder that was asked for */
  dir: string;
  /** The project: the same two */
  of: { root: string; dir: string };
  git: boolean;
}

export interface CopyOptions {
  /** Folders of the project that stay out, and that its git status then says nothing of */
  without?: readonly string[];
  /** Files and folders of the project that come along also when git ignores them */
  also?: readonly string[];
}

/** Copies the project `from` is in into the empty folder `to`. Throws a GitError with why it cannot be. */
export async function copyProject(from: string, to: string, { without = [], also = [] }: CopyOptions = {}): Promise<ProjectCopy> {
  if (onMachine(from)) throw new GitError('Only a project on this computer can be copied. This one is on another machine.');
  const here = fs.realpathSync(from);
  const top = await quiet(['rev-parse', '--show-toplevel'], here);
  const root = top ? fs.realpathSync(top) : here;
  if (inside(root, fs.realpathSync(os.homedir()))) throw new GitError(`${root} is not a project but ${root === fs.realpathSync(os.homedir()) ? 'your home folder' : 'has your home folder in it'}, which is not copied. Open the project's own folder.`);
  const out = without.map((d) => path.resolve(root, d));
  const left = (rel: string): boolean => rel === WORKTREES_DIR || rel.startsWith(`${WORKTREES_DIR}/`) || out.some((d) => inside(d, path.join(root, rel)));
  const named = also.map((d) => path.relative(root, path.resolve(root, d))).filter((r) => r && !r.startsWith('..'));
  const files = (top ? names(await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root, { timeout: SLOW })).concat(named) : ['.']).filter((f) => !left(f));
  const size = { files: 0, bytes: 0 };
  await copyAll(root, to, files, left, size);
  if (top) {
    await copyIncluded(root, to);
    await ownRepository(root, to, out);
  }
  return { root: to, dir: path.join(to, path.relative(root, here)), of: { root, dir: here }, git: !!top };
}

/** Copies files, links and whole folders, some at a time. What is gone meanwhile, or was never on the disk, is left out. */
async function copyAll(root: string, to: string, first: string[], left: (rel: string) => boolean, size: { files: number; bytes: number }): Promise<void> {
  const seen = new Set(first);
  const waiting = [...seen].reverse();
  const take = (rel: string): boolean => !seen.has(rel) && !!seen.add(rel);
  const made = new Map<string, Promise<unknown>>();
  const folder = (dir: string): Promise<unknown> => {
    if (!made.has(dir)) made.set(dir, fs.promises.mkdir(dir, { recursive: true }));
    return made.get(dir)!;
  };
  const one = async (rel: string): Promise<void> => {
    const at = path.join(root, rel);
    const st = await fs.promises.lstat(at).catch(() => null);
    if (!st) return;
    const target = path.join(to, rel);
    if (st.isDirectory()) {
      // (a folder among the files of git is another repository in this one: its own .git stays out)
      await folder(target);
      for (const n of await fs.promises.readdir(at)) if (n !== '.git' && !left(path.join(rel, n)) && take(path.join(rel, n))) waiting.push(path.join(rel, n));
      return;
    }
    await folder(path.dirname(target));
    if (st.isSymbolicLink()) {
      const link = await fs.promises.readlink(at);
      const leads = path.resolve(path.dirname(at), link);
      // A link within the project leads to the same place in the copy; one that leaves it keeps where it led
      const own = inside(root, leads);
      await fs.promises.symlink(!own ? leads : path.isAbsolute(link) ? path.join(to, path.relative(root, leads)) : link, target);
      return;
    }
    if (!st.isFile()) return;
    size.files++;
    size.bytes += st.size;
    if (size.files > MAX_FILES || size.bytes > MAX_BYTES) throw new GitError(`${root} is too large to copy (more than ${size.files > MAX_FILES ? `${MAX_FILES} files` : `${MAX_BYTES / 1024 ** 3} GB`}). What git ignores is not copied, so name what is not needed in .gitignore.`);
    await fs.promises.copyFile(at, target, fs.constants.COPYFILE_FICLONE);
    // The same times: git, make and others go by them
    await fs.promises.utimes(target, st.atime, st.mtime);
  };
  let failed: unknown;
  let busy = 0;
  const work = async (): Promise<void> => {
    // (a folder that another is still reading may bring more)
    while (failed === undefined && (waiting.length || busy)) {
      const rel = waiting.pop();
      if (rel === undefined) {
        await new Promise((r) => setTimeout(r, 1));
        continue;
      }
      busy++;
      await one(rel).catch((err: unknown) => (failed ??= err));
      busy--;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  if (failed !== undefined) throw failed;
}

/** Gives the copy a repository that reads the project's commits and writes its own. `out`: folders of the project it lacks */
async function ownRepository(root: string, to: string, out: string[]): Promise<void> {
  const at = async (name: string): Promise<string> => path.resolve(root, (await git(['rev-parse', '--git-path', name], root)).trim());
  const format = await quiet(['rev-parse', '--show-object-format'], root);
  await git(['init', '--quiet', '--template=', ...(format && format !== 'sha1' ? [`--object-format=${format}`] : [])], to);
  const own = path.join(to, '.git');
  await fs.promises.mkdir(path.join(own, 'objects/info'), { recursive: true });
  await fs.promises.writeFile(path.join(own, 'objects/info/alternates'), `${await at('objects')}\n`);
  for (const f of ['shallow', 'info/exclude']) {
    await fs.promises.mkdir(path.dirname(path.join(own, f)), { recursive: true });
    await fs.promises.copyFile(await at(f), path.join(own, f)).catch(() => undefined);
  }
  for (const key of KEPT_SETTINGS) {
    const value = await quiet(['config', '--get', key], root);
    if (value) await git(['config', key, value], to);
  }
  const refs = (await git(['for-each-ref', '--format=create %(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/remotes'], root)).split('\n').filter((l) => l && !/^create refs\/remotes\/[^ ]*\/HEAD /.test(l));
  if (refs.length) await git(['update-ref', '--stdin'], to, { input: `${refs.join('\n')}\n`, timeout: SLOW });
  const head = await quiet(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], root);
  const branch = await quiet(['symbolic-ref', '--quiet', 'HEAD'], root);
  if (branch) await git(['symbolic-ref', 'HEAD', branch], to);
  else if (head) await git(['update-ref', '--no-deref', 'HEAD', head], to);
  if (!head) return;
  await git(['read-tree', 'HEAD'], to, { timeout: SLOW });
  // What was left out on purpose is not missing
  const missing = names(await git(['ls-files', '-z'], to)).filter((f) => out.some((d) => inside(d, path.join(root, f))));
  if (missing.length) await git(['update-index', '-z', '--skip-worktree', '--stdin'], to, { input: missing.join('\0') });
}

/** The copy once more, as it is now: both can then be worked in apart */
export async function copyAgain(c: ProjectCopy, to: string): Promise<ProjectCopy> {
  await fs.promises.cp(c.root, to, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, preserveTimestamps: true, verbatimSymlinks: true });
  // (its links to itself lead into the first copy)
  await relink(c.root, to);
  return { ...c, root: to, dir: path.join(to, path.relative(c.root, c.dir)) };
}

async function relink(from: string, to: string): Promise<void> {
  for (const e of await fs.promises.readdir(to, { withFileTypes: true, recursive: true })) {
    if (!e.isSymbolicLink()) continue;
    const at = path.join(e.parentPath, e.name);
    const link = await fs.promises.readlink(at);
    if (!path.isAbsolute(link) || !inside(from, link)) continue;
    await fs.promises.rm(at);
    await fs.promises.symlink(path.join(to, path.relative(from, link)), at);
  }
}
