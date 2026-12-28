// What the files of a folder were at a moment, for those git says nothing about: a folder without git, and what git ignores
// (since.ts). A size and the times say whether a file was touched, a hash whether it holds something else. There is a limit
// to it: what there is no room for is named as not looked at, a whole folder each, and the rest is looked at all the same.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WORKTREES_DIR } from '../platform';

export interface Listing {
  /** By their path from the root, with /: size and times, and fileHash of what it held when it is small enough to read */
  files: Record<string, [stat: string, hash?: string]>;
  /**
   * What was not looked at, and why: folders (with a / at the end) and files. './': the files at the top, but not the
   * folders there; '': all of it. many: with it there would be too many files; time: looking took too long
   */
  left: [entry: string, why: 'many' | 'time' | 'unread'][];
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

/**
 * What of git's own folder a run is not to change unseen, by its path in there: the settings and the hooks, also those of
 * submodules. The rest changes with every commit; a folder is one that such a file may be in.
 */
const OF_GIT = /^(modules\/((?!(objects|refs|logs|lfs)\/)[^/]+\/)*)?(config|config\.worktree|info\/(attributes)?|hooks\/(.*(?<!\.sample))?)?$/;
export const ofGit = (rel: string): boolean => OF_GIT.test(rel);

/** Bigger files count by their size and time: a signature must not wait for gigabytes */
const MAX_HASHED = 32 * 1024 * 1024;

/** A write this short before the look may leave the times as they are: only what the file holds tells */
const JUST_NOW = 2000;

/** What stands for these contents wherever changed files are compared */
export const contentHash = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** In place of its hash: the file is not there */
export const GONE = 'gone';

/** A file that may be run now, or read by everybody, is not as it was. (An own word: the hash of a text alone is not enough to tell) */
const withMode = (hash: string, { mode }: { mode: number }): string => `${hash} ${(mode & 0o777).toString(8)}`;
/** Whether a file with this hash holds this text, whatever its mode */
export const holds = (hash: string, text: string): boolean => hash.split(' ')[0] === text;

/** What a file holds, in a few letters, and its mode */
export function fileHash(file: string): string {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return `link ${fs.readlinkSync(file)}`;
    if (!st.isFile()) return 'no file';
    if (st.size > MAX_HASHED) return `${st.size} ${st.mtimeMs}`;
    return withMode(contentHash(fs.readFileSync(file)), st);
  } catch {
    return GONE;
  }
}

/** Whether git's worktrees of the app, a package folder, a cache or one of `skip` (whole paths) */
function skipper(root: string, skip: string[]): (rel: string) => boolean {
  const own = new Set(skip.map((p) => path.relative(root, p)));
  return (rel) => {
    const git = /(?:^|\/)\.git\/(.*)$/.exec(rel);
    if (git) return !ofGit(git[1]);
    const plain = rel.replace(/\/$/, '');
    return SKIPPED.has(path.posix.basename(plain)) || plain === WORKTREES_DIR || plain.endsWith(`/${WORKTREES_DIR}`) || own.has(plain);
  };
}

/** A folder that is looked at whole or not at all, and how far it has been counted */
interface Part {
  key: string;
  /** Files of its own that are known already */
  files: string[];
  count: number;
  todo: string[];
}

/** What is in one folder; none when it is gone meanwhile, null when it cannot be read */
async function inFolder(root: string, at: string, skip: (rel: string) => boolean): Promise<{ files: string[]; folders: string[] } | null> {
  try {
    const all = (await fs.promises.readdir(path.join(root, at), { withFileTypes: true })).map((e) => `${at}${e.name}${e.isDirectory() ? '/' : ''}`).filter((rel) => !skip(rel));
    return { files: all.filter((rel) => !rel.endsWith('/')), folders: all.filter((rel) => rel.endsWith('/')) };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { files: [], folders: [] } : null;
  }
}

/**
 * Which files there is room for: those at the top, then the folders, the one with the fewest files first. So a folder
 * that is full keeps no other one from being looked at. They are counted a little further each time around: a folder of
 * a million files costs no more than the others need.
 */
async function pick(root: string, entries: string[], skip: (rel: string) => boolean, max: number, until: number, known: Set<string>): Promise<{ files: string[]; left: Listing['left'] }> {
  const files: string[] = [];
  const left: Listing['left'] = [];
  const parts = new Map<string, Part>();
  for (const e of [...new Set(entries)].sort()) {
    const folder = e.endsWith('/');
    const key = folder ? e : `${path.posix.dirname(e)}/`;
    if (known.has(key) || skip(e)) continue;
    if (!parts.has(key)) parts.set(key, { key, files: [], count: 0, todo: [] });
    const part = parts.get(key)!;
    if (folder) part.todo.push(e);
    else part.count = part.files.push(e);
  }
  /** Its files by name, now that there is room for them */
  const take = async (p: Part): Promise<void> => {
    if (p.count > max - files.length) return void left.push([p.key, 'many']);
    const found = [...p.files];
    const todo = p.key === './' || p.files.length === p.count ? [] : [p.key];
    for (let at = todo.pop(); at; at = todo.pop()) {
      const here = await inFolder(root, at, skip);
      found.push(...(here?.files ?? []));
      todo.push(...(here?.folders ?? []));
    }
    if (found.length > max - files.length) left.push([p.key, 'many']);
    else files.push(...found);
  };
  const top = parts.get('./');
  if (top) await take(top);
  let open = [...parts.values()].filter((p) => p !== top);
  for (let upTo = 16; open.length; upTo *= 4) {
    const done: Part[] = [];
    const more: Part[] = [];
    for (const p of open) {
      let why: Listing['left'][number][1] | undefined;
      while (p.todo.length && p.count <= upTo && !why) {
        const here = Date.now() > until ? null : await inFolder(root, p.todo.pop()!, skip);
        if (!here) why = Date.now() > until ? 'time' : 'unread';
        else {
          p.count += here.files.length;
          p.todo.push(...here.folders);
        }
      }
      if (why) left.push([p.key, why]);
      else (p.todo.length || p.count > upTo ? more : done).push(p);
    }
    for (const p of done.sort((a, b) => a.count - b.count || (a.key < b.key ? -1 : 1))) await take(p);
    // (the ones that are left have more than that)
    open = upTo < max - files.length ? more : [];
    if (!open.length) left.push(...more.map((p): Listing['left'][number] => [p.key, 'many']));
  }
  return { files, left };
}

/**
 * `entries`: only these of the root (a folder with a / at its end), and what is below them. `before`: an earlier listing
 * of it: what was left out of that one cannot be compared, so it is left out here too, and makes room.
 */
export async function listFiles(root: string, entries: string[] | null, skip: string[] = [], limits = LIMITS, before?: Listing): Promise<Listing> {
  const until = Date.now() + limits.ms;
  const all = entries ?? (await fs.promises.readdir(root, { withFileTypes: true }).then((l) => l.map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`), () => null));
  if (!all) return { files: {}, left: [['', 'unread']] };
  if (before?.left.some(([e]) => e === '')) return { files: {}, left: before.left };
  const { files: found, left } = await pick(root, all, skipper(root, skip), limits.files, until, new Set(before?.left.map(([e]) => e)));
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
      const hash = !small ? undefined : st.isSymbolicLink() ? `link ${await fs.promises.readlink(file)}` : withMode(contentHash(await fs.promises.readFile(file)), st);
      const stat = hash && Date.now() - st.ctimeMs < JUST_NOW ? '' : `${st.size} ${st.mtimeMs}${away ? '' : ` ${st.ctimeMs}`}`;
      files[rel] = hash ? [stat, hash] : [stat];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') left.push([rel, 'unread']);
    }
  };
  for (let i = 0; i < found.length; i += 64) await Promise.all(found.slice(i, i + 64).map(look));
  return { files, left: left.sort(([a], [b]) => (a < b ? -1 : 1)) };
}

/** Whether a file, or a folder, is among what an entry of `left` stands for */
export const isIn = (rel: string, e: string): boolean => e === '' || (e === './' ? !rel.includes('/') : e.endsWith('/') ? rel.startsWith(e) : rel === e);

/** What may have changed between two listings of a folder, by its path from the root, and what neither can say anything of */
export function touched(before: Listing, now: Listing): { files: string[]; left: Listing['left'] } {
  const all = [...new Map([...now.left, ...before.left])].sort(([a], [b]) => (a < b ? -1 : 1));
  const left = all.filter(([e]) => !all.some(([o]) => o !== e && isIn(e, o)));
  const same = (was: string, is: string): boolean => was !== '' && (is === was || is.startsWith(`${was} `));
  const files = Object.keys(now.files).filter((rel) => !before.files[rel] || !same(before.files[rel][0], now.files[rel][0]));
  for (const rel of Object.keys(before.files)) if (!now.files[rel]) files.push(rel);
  return { files: files.filter((rel) => !left.some(([e]) => isIn(rel, e))), left };
}
