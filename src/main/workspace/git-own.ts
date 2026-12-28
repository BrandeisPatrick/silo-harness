// What git says nothing of when it is asked what changed: files it was told not to look at, its own settings and hooks,
// and where branches and tags point. A person who signs for the changes of a run is to hear of these too (since.ts).
// Nothing here writes into the repository.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, quiet } from '../machines';
import { onMachine } from '../platform';
import { gitChangedFiles, type GitFile } from './changes';
import { contentHash, fileHash, ofGit } from './listing';

/** The list of a very large repository's files is long, and is gone again at once */
const LONG = 512 * 1024 * 1024;
const lines = (out: string): string[] => out.split('\0').filter(Boolean);

export interface AllChanged {
  files: GitFile[];
  /** What a sparse checkout, or somebody with the same mark, leaves out of the folder: files, or folders with a / at the end */
  absent: string[];
  /** Files git does not look at, and nobody could look in its place: the repository is on another machine */
  unseen: string[];
}

/** The outermost folder that is missing, or the file itself; null when it is there */
function missing(top: string, rel: string, known: Map<string, boolean>): string | null {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dir = `${parts.slice(0, i).join('/')}/`;
    if (!known.has(dir)) known.set(dir, fs.existsSync(path.join(top, dir)));
    if (!known.get(dir)) return dir;
  }
  return fs.lstatSync(path.join(top, rel), { throwIfNoEntry: false }) ? null : rel;
}

/**
 * The changed files, those among them that git was told not to look at (git update-index --assume-unchanged and
 * --skip-worktree). Of these it is asked with a list of its own that has only them, without the marks and without their
 * times: so it compares what they hold.
 */
export async function allChanged(top: string): Promise<AllChanged> {
  const files = await gitChangedFiles(top);
  // (the mark of a file is a letter: S for skip-worktree, a small one for assume-unchanged)
  const told = lines(await git(['ls-files', '-v', '-z'], top, { max: LONG })).filter((l) => !/^[A-RT-Z] /.test(l));
  if (!told.length) return { files, absent: [], unseen: [] };
  if (onMachine(top)) return { files, absent: [], unseen: told.map((l) => l.slice(2)) };
  const known = new Map<string, boolean>();
  const absent = new Set<string>();
  const there = new Set<string>();
  for (const l of told) {
    const gone = /^s/i.test(l) ? missing(top, l.slice(2), known) : null;
    if (gone) absent.add(gone);
    else there.add(l.slice(2));
  }
  if (!there.size) return { files, absent: [...absent], unseen: [] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-index-'));
  try {
    const from: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete from[k];
    // "100644 <hash> 0<tab>path", as update-index takes it
    const held = lines(await git(['ls-files', '--stage', '-z'], top, { max: LONG })).filter((l) => there.has(l.slice(l.indexOf('\t') + 1)));
    await git(['update-index', '-z', '--index-info'], top, { from, input: held.map((l) => `${l}\0`).join('') });
    const changed = lines(await git(['diff', '--name-status', '--no-renames', '-z'], top, { from }));
    const have = new Set(files.map((f) => f.abs));
    for (let i = 0; i < changed.length; i += 2) {
      const abs = path.join(top, changed[i + 1]);
      if (!have.has(abs)) files.push({ abs, status: changed[i] === 'D' ? 'deleted' : 'modified', untracked: false });
    }
    return { files, absent: [...absent], unseen: [] };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** What is missing now and was not then: whole folders by their name */
export const wentMissing = (before: string[], now: string[]): string[] => {
  const old = new Set(before);
  return now.filter((rel) => !old.has(rel) && !before.some((b) => b.endsWith('/') && rel.startsWith(b)));
};

/** Git's settings for this repository, its hooks and those of its submodules, by their whole path, and the hash of each */
export async function gitsOwn(top: string): Promise<Record<string, string>> {
  if (onMachine(top)) return {};
  const said = await quiet(['rev-parse', '--absolute-git-dir', '--git-common-dir'], top);
  const own: Record<string, string> = {};
  const walk = (dir: string, rel: string): void => {
    let all: fs.Dirent[];
    try {
      all = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of all) {
      const at = `${rel}${e.name}${e.isDirectory() ? '/' : ''}`;
      if (!ofGit(at)) continue;
      if (e.isDirectory()) walk(dir, at);
      else own[path.join(dir, at)] = fileHash(path.join(dir, at));
    }
  };
  for (const dir of new Set((said ?? '').split('\n').filter(Boolean).map((d) => path.resolve(top, d)))) walk(dir, '');
  return own;
}

/** More of them are one entry, by the hash of all */
const MAX_REFS = 2000;
const MANY = '';

/** Where branches, tags and the stash point; those of other repositories (origin/main) come and go with each fetch */
export async function refsOf(top: string): Promise<Record<string, string>> {
  const out = await quiet(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/stash', 'refs/replace'], top);
  const all = (out ?? '').split('\n').filter(Boolean);
  return all.length > MAX_REFS ? { [MANY]: contentHash(all.join('\n')) } : Object.fromEntries(all.map((l) => l.split(' ')));
}

/** The names of those that are new, moved or gone; `but`: a ref that is told of another way */
export function movedRefs(before: Record<string, string>, now: Record<string, string>, but?: string): string[] {
  const names = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((r) => r !== but && before[r] !== now[r]);
  return names.includes(MANY) ? ['some of very many'] : names.map((r) => r.replace(/^refs\/(heads\/|tags\/)?/, '')).sort();
}
