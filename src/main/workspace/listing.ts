// What the files of a folder were at a moment, for those git says nothing about: a folder without git, and what git ignores
// (since.ts). A size and the times say whether a file was touched, a hash whether it holds something else. There is a limit
// to it: a folder with too much in it is named as not looked at, and the others are looked at all the same.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WORKTREES_DIR } from '../platform';

export interface Listing {
  /** By their path from the root, with /: size and times, and fileHash of what it held when it is small enough to read */
  files: Record<string, [stat: string, hash?: string]>;
  /** What was not looked at: folders (with a / at the end) that hold too much or cannot be read, and such files; '': nothing was */
  left: string[];
  /** Of a repository: the folders in it that are repositories themselves */
  inside?: string[];
}

const LIMITS = {
  files: 10_000,
  /** The time to look, and to read what is hashed; past it the rest is not looked at, or counts by its size and times */
  ms: 10_000,
  /** The biggest file that is read, and all of them together */
  hashed: 1024 * 1024,
  total: 200 * 1024 * 1024,
};

/** Installed packages, caches and what belongs to git: they change by themselves, and nobody signs for them (docs/flows.md) */
const SKIPPED = new Set([
  'node_modules', 'bower_components', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.cache', '.parcel-cache', '.turbo', '.gradle', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.tox',
  '.terraform', '.yarn', '.pnpm-store', 'Pods', 'DerivedData', '.DS_Store', 'Thumbs.db', 'desktop.ini',
]);

/** Bigger files count by their size and time: a signature must not wait for gigabytes */
const MAX_HASHED = 32 * 1024 * 1024;

/** A write this short before the look may leave the times as they are: only what the file holds tells */
const JUST_NOW = 2000;

/** What stands for these contents wherever changed files are compared */
export const contentHash = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** In place of its hash: the file is not there */
export const GONE = 'gone';

/** What a file holds, in a few letters */
export function fileHash(file: string): string {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return `link ${fs.readlinkSync(file)}`;
    if (!st.isFile()) return 'no file';
    if (st.size > MAX_HASHED) return `${st.size} ${st.mtimeMs}`;
    return contentHash(fs.readFileSync(file));
  } catch {
    return GONE;
  }
}

/** The files below one entry; null: too many, no time left, or a folder that cannot be read */
async function below(root: string, entry: string, skip: (rel: string) => boolean, room: number, until: number): Promise<string[] | null> {
  if (!entry.endsWith('/')) return [entry];
  const out: string[] = [];
  const todo = [entry];
  for (let at = todo.pop(); at; at = todo.pop()) {
    if (Date.now() > until) return null;
    let list: fs.Dirent[];
    try {
      list = await fs.promises.readdir(path.join(root, at), { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return null;
    }
    for (const e of list) {
      const rel = `${at}${e.name}${e.isDirectory() ? '/' : ''}`;
      if (skip(rel)) continue;
      if (e.isDirectory()) todo.push(rel);
      else out.push(rel);
    }
    if (out.length > room) return null;
  }
  return out;
}

/** Whether git's worktrees of the app, a package folder, a cache or one of `skip` (whole paths) */
function skipper(root: string, skip: string[]): (rel: string) => boolean {
  const own = new Set(skip.map((p) => path.relative(root, p)));
  return (rel) => {
    const plain = rel.replace(/\/$/, '');
    return SKIPPED.has(path.posix.basename(plain)) || plain === WORKTREES_DIR || plain.endsWith(`/${WORKTREES_DIR}`) || own.has(plain);
  };
}

/** `entries`: only these of the root (a folder with a / at its end), and what is below them */
export async function listFiles(root: string, entries: string[] | null, skip: string[] = [], limits = LIMITS): Promise<Listing> {
  const until = Date.now() + limits.ms;
  const skipped = skipper(root, skip);
  const left: string[] = [];
  const found: string[] = [];
  const all = entries ?? (await fs.promises.readdir(root, { withFileTypes: true }).then((l) => l.map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`), () => null));
  if (!all || all.length > limits.files) return { files: {}, left: [''] };
  for (const entry of all.filter((e) => !skipped(e)).sort()) {
    const files = await below(root, entry, skipped, limits.files - found.length, until);
    if (files && found.length + files.length <= limits.files) found.push(...files);
    else left.push(entry);
  }
  const files: Listing['files'] = {};
  let total = 0;
  const look = async (rel: string): Promise<void> => {
    const file = path.join(root, rel);
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile() && !st.isSymbolicLink()) return;
      // A file iCloud keeps elsewhere has no blocks here: reading would fetch it, and that alone changes the last of its times
      const away = st.isFile() && st.size > 0 && st.blocks === 0;
      const small = !away && (st.isSymbolicLink() || (st.size <= limits.hashed && total + st.size <= limits.total && Date.now() < until));
      if (small) total += st.size;
      const hash = !small ? undefined : st.isSymbolicLink() ? `link ${await fs.promises.readlink(file)}` : contentHash(await fs.promises.readFile(file));
      const stat = hash && Date.now() - st.ctimeMs < JUST_NOW ? '' : `${st.size} ${st.mtimeMs}${away ? '' : ` ${st.ctimeMs}`}`;
      files[rel] = hash ? [stat, hash] : [stat];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') left.push(rel);
    }
  };
  for (let i = 0; i < found.length; i += 64) await Promise.all(found.slice(i, i + 64).map(look));
  return { files, left };
}

/** What may have changed between two listings of a folder, by its path from the root, and what neither can say anything of */
export function touched(before: Listing, now: Listing): { files: string[]; left: string[] } {
  const all = [...new Set([...before.left, ...now.left])].sort();
  const isIn = (rel: string, e: string): boolean => e === '' || (e.endsWith('/') ? rel.startsWith(e) : rel === e);
  const left = all.filter((e) => !all.some((o) => o !== e && isIn(e, o)));
  const same = (was: string, is: string): boolean => was !== '' && (is === was || is.startsWith(`${was} `));
  const files = Object.keys(now.files).filter((rel) => !before.files[rel] || !same(before.files[rel][0], now.files[rel][0]));
  for (const rel of Object.keys(before.files)) if (!now.files[rel]) files.push(rel);
  return { files: files.filter((rel) => !left.some((e) => isIn(rel, e))), left };
}
