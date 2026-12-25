// Which files of a project changed since a moment, commits made meanwhile included, and what they hold now: a flow
// shows them to the person who signs, and a signature is for exactly these contents (flows/signature.ts). What was
// already changed at that moment, and is as it was then, is not listed: it is somebody else's work. Git says it for the
// files it follows; for those it ignores, and in a folder without git, a listing from that moment does (listing.ts).
// What neither can say is put into words, for the person to read before they sign.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, quiet } from '../machines';
import { onMachine } from '../platform';
import { gitChangedFiles, gitTop, textOf } from './changes';
import { contentHash, fileHash, type Listing, listFiles, touched } from './listing';

export interface ProjectMark {
  /** The repository; none: there was no git */
  top?: string;
  /** Its commit; none: no git, or no commit yet */
  head?: string;
  /** The files already changed then, by their whole path, and the hash of what they held */
  dirty: Record<string, string>;
}

export interface Since {
  /** The changed files by their whole path, sorted, with the hash of what they hold now */
  files: Record<string, string>;
  /** Which changes would not be seen, and why, in a sentence or two; not there when all would be */
  uncovered?: string;
}

const hashOf = async (file: string): Promise<string> => {
  if (!onMachine(file)) return fileHash(file);
  const text = await textOf(file);
  return text === undefined ? 'gone' : text === null ? 'not text' : contentHash(text);
};

/** `skip`: folders of the app's own, which change all the time */
export async function markProject(cwd: string, skip: string[] = []): Promise<{ mark: ProjectMark; listing?: Listing }> {
  const top = await gitTop(cwd).catch(() => null);
  const listing = await listingOf(cwd, top, skip);
  if (!top) return { mark: { dirty: {} }, listing };
  const head = await quiet(['rev-parse', '--verify', 'HEAD'], top);
  const files = await gitChangedFiles(top).catch(() => []);
  return { mark: { top, ...(head ? { head } : {}), dirty: Object.fromEntries(await Promise.all(files.map(async (f) => [f.abs, await hashOf(f.abs)] as const))) }, listing };
}

/** Why no listing is made of this folder: so much else changes in it that nobody could sign */
function whyNone(root: string): string {
  if (onMachine(root)) return 'The folder is on another machine.';
  const home = os.homedir();
  const others = 'where other programs write all the time.';
  if (home === root) return `This is your home folder, ${others}`;
  return home.startsWith(root.endsWith(path.sep) ? root : root + path.sep) ? `Your home folder is in it, ${others}` : '';
}

const lines = (out: string): string[] => out.split('\0').filter(Boolean);

/** The files git says nothing about: all of a folder without git; what it ignores, and repositories inside of this one */
async function listingOf(cwd: string, top: string | null, skip: string[]): Promise<Listing | undefined> {
  const root = top ?? cwd;
  if (whyNone(root)) return undefined;
  if (!top) return listFiles(root, null, skip);
  try {
    const ignored = lines(await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], top));
    const inside = lines(await git(['ls-files', '--others', '--exclude-standard', '-z'], top)).filter((f) => f.endsWith('/'));
    const modules = fs.existsSync(path.join(top, '.gitmodules')) ? lines(await git(['ls-files', '--stage', '-z'], top)).filter((l) => l.startsWith('160000 ')).map((l) => `${l.slice(l.indexOf('\t') + 1)}/`) : [];
    return await listFiles(root, [...new Set([...ignored, ...inside, ...modules])], skip);
  } catch {
    return undefined;
  }
}

const NAMED = 3;
const named = (list: string[]): string => (list.length > NAMED ? `${list.slice(0, NAMED - 1).join(', ')} and ${list.length - NAMED + 1} more` : list.join(' and '));

/**
 * `listing`: the one taken with the mark. `also`: files known to be changed another way (by the agents' own file tools,
 * which may write anywhere). `skip`: as for the mark.
 */
export async function changedSince(cwd: string, mark: ProjectMark, listing?: Listing, also: Iterable<string> = [], skip: string[] = []): Promise<Since> {
  // (what was changed then may be put back, or removed, and git has nothing to say of it)
  const files = new Set([...also, ...Object.keys(mark.dirty)]);
  const held: Record<string, string | undefined> = {};
  let uncovered = '';
  const now = await gitTop(cwd).catch(() => null);
  const top = mark.top ?? now;
  const root = mark.top ?? cwd;
  if (top) {
    try {
      if (!now) throw new Error('no repository any more');
      for (const f of await gitChangedFiles(top)) files.add(f.abs);
      const committed = mark.head ? await git(['diff', '--name-only', '--no-renames', '-z', mark.head, 'HEAD', '--'], top) : mark.top && (await quiet(['rev-parse', '--verify', 'HEAD'], top)) ? await git(['ls-tree', '-r', '--name-only', '-z', 'HEAD'], top) : '';
      for (const rel of lines(committed)) files.add(path.join(top, rel));
    } catch {
      uncovered = `changes to files. ${now ? 'Git did not say which they are.' : 'The folder is no longer a git repository.'}`;
    }
  }
  const later = listing && (await listingOf(cwd, mark.top ?? null, skip));
  if (listing && later) {
    const { files: some, left } = touched(listing, later);
    for (const [rel, [, hash]] of Object.entries(listing.files)) held[path.join(root, rel)] = hash;
    for (const rel of some) files.add(path.join(root, rel));
    if (left.length) uncovered ||= `changes to files${left[0] ? ` in ${named(left)}` : ''}. There is too much to look at, or it cannot be read.`;
  } else uncovered ||= `changes to files${top ? ' that git ignores' : ''}. ${whyNone(root) || 'What they were when the run began is not known.'}`;
  const out: Record<string, string> = {};
  for (const f of [...files].sort()) {
    const hash = await hashOf(f);
    if ((mark.dirty[f] ?? held[f]) !== hash) out[f] = hash;
  }
  return { files: out, ...(uncovered ? { uncovered: `Not covered: ${uncovered}` } : {}) };
}
