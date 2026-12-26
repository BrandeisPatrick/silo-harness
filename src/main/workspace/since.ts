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
import { contentHash, fileHash, GONE, type Listing, listFiles, touched } from './listing';

export interface ProjectMark {
  /** The repository; none: there was no git */
  top?: string;
  /** Its commit; none: no git, or no commit yet */
  head?: string;
  /** The files already changed then, by their whole path, and the hash of what they held */
  dirty: Record<string, string>;
}

export interface Changed {
  /** Whole */
  path: string;
  how: 'changed' | 'new' | 'deleted';
  /** Of what it holds now */
  hash: string;
  /** Git ignores it: the outermost folder where it does, by its whole path; '' for a file that lies in none */
  ignored?: string;
}

export interface Since {
  /** Sorted by their path */
  files: Changed[];
  /** Which changes would not be seen, and why, in a sentence or two; not there when all would be */
  uncovered?: string;
}

const hashOf = async (file: string): Promise<string> => {
  if (!onMachine(file)) return fileHash(file);
  const text = await textOf(file);
  return text === undefined ? GONE : text === null ? 'not text' : contentHash(text);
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

/**
 * The files git says nothing about: all of a folder without git; what it ignores, and repositories inside of this one
 * (`inside`, folders with a / at their end)
 */
async function listingOf(cwd: string, top: string | null, skip: string[]): Promise<(Listing & { ignored?: string[] }) | undefined> {
  const root = top ?? cwd;
  if (whyNone(root)) return undefined;
  if (!top) return listFiles(root, null, skip);
  try {
    const ignored = lines(await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], top));
    const inside = lines(await git(['ls-files', '--others', '--exclude-standard', '-z'], top)).filter((f) => f.endsWith('/'));
    const modules = fs.existsSync(path.join(top, '.gitmodules')) ? lines(await git(['ls-files', '--stage', '-z'], top)).filter((l) => l.startsWith('160000 ')).map((l) => `${l.slice(l.indexOf('\t') + 1)}/`) : [];
    return { ...(await listFiles(root, [...new Set([...ignored, ...inside, ...modules])], skip)), inside: [...inside, ...modules], ignored };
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
  /** Whether it was there at the mark, by what git says of it */
  const was = new Map<string, boolean>();
  /** Of those only a listing knows: where git ignores it (Changed.ignored) */
  const ignored = new Map<string, string>();
  let uncovered = '';
  const now = await gitTop(cwd).catch(() => null);
  const top = mark.top ?? now;
  const root = mark.top ?? cwd;
  if (top) {
    try {
      if (!now) throw new Error('no repository any more');
      for (const f of await gitChangedFiles(top)) was.set(f.abs, !f.untracked && f.status !== 'added');
      const committed = mark.head ? lines(await git(['diff', '--name-status', '--no-renames', '-z', mark.head, 'HEAD', '--'], top)) : [];
      for (let i = 0; i < committed.length; i += 2) was.set(path.join(top, committed[i + 1]), committed[i] !== 'A');
      if (!mark.head && mark.top && (await quiet(['rev-parse', '--verify', 'HEAD'], top))) for (const rel of lines(await git(['ls-tree', '-r', '--name-only', '-z', 'HEAD'], top))) was.set(path.join(top, rel), false);
      for (const f of was.keys()) files.add(f);
    } catch {
      uncovered = `changes to files. ${now ? 'Git did not say which they are.' : 'The folder is no longer a git repository.'}`;
    }
  }
  const later = listing && (await listingOf(cwd, mark.top ?? null, skip));
  if (listing && later) {
    const { files: some, left } = touched(listing, later);
    for (const [rel, [, hash]] of Object.entries(listing.files)) held[path.join(root, rel)] = hash;
    const inside = [...(listing.inside ?? []), ...(later.inside ?? [])];
    const folders = new Set(later.ignored?.filter((e) => e.endsWith('/')));
    for (const rel of some) {
      const file = path.join(root, rel);
      files.add(file);
      if (!later.ignored || was.has(file) || inside.some((e) => rel.startsWith(e))) continue;
      const steps = rel.split('/').slice(0, -1).map((_, i, all) => `${all.slice(0, i + 1).join('/')}/`);
      const folder = steps.find((d) => folders.has(d)) ?? steps[0];
      ignored.set(file, folder ? path.join(root, folder) : '');
    }
    if (left.length) uncovered ||= `changes to files${left[0] ? ` in ${named(left)}` : ''}. There is too much to look at, or it cannot be read.`;
  } else uncovered ||= `changes to files${top ? ' that git ignores' : ''}. ${whyNone(root) || 'What they were when the run began is not known.'}`;
  const out: Changed[] = [];
  for (const f of [...files].sort()) {
    const hash = await hashOf(f);
    if ((mark.dirty[f] ?? held[f]) === hash) continue;
    // (a file only an agent's own tool knows of, outside the project perhaps: that it is new nobody can say)
    const before = f in mark.dirty ? mark.dirty[f] !== GONE : f in held || (was.get(f) ?? !later?.files[path.relative(root, f)]);
    out.push({ path: f, how: hash === GONE ? 'deleted' : before ? 'changed' : 'new', hash, ...(ignored.has(f) ? { ignored: ignored.get(f) } : {}) });
  }
  return { files: out, ...(uncovered ? { uncovered: `Not covered: ${uncovered}` } : {}) };
}
