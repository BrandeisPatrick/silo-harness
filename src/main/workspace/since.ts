// Which files of a project changed since a moment, commits made meanwhile included, and what they hold now: a flow
// shows them to the person who signs, and a signature is for exactly these contents (flows/signature.ts). What was
// already changed at that moment, and is as it was then, is not listed: it is somebody else's work. Git says it for the
// files it follows, asked the right way (git-own.ts, which has its settings, hooks and branches too); for those it ignores,
// and in a folder without git, a listing from that moment does (listing.ts).
// What neither can say is put into words, for the person to read before they sign.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, quiet } from '../machines';
import { onMachine } from '../platform';
import { gitChangedFiles, gitTop, textOf } from './changes';
import { allChanged, gitsOwn, movedRefs, refsOf, wentMissing } from './git-own';
import { contentHash, fileHash, GONE, isIn, type Listing, listFiles, touched } from './listing';

export interface ProjectMark {
  /** The repository; none: there was no git */
  top?: string;
  /** Its commit; none: no git, or no commit yet */
  head?: string;
  /** The files already changed then, by their whole path, and the hash of what they held */
  dirty: Record<string, string>;
  /** Not there although git has them, as in a sparse checkout (AllChanged.absent) */
  absent?: string[];
  /** Git's own settings and hooks, by their whole path, and the hash of each */
  own?: Record<string, string>;
  /** Where its branches and tags pointed */
  refs?: Record<string, string>;
}

export interface Changed {
  /** Whole */
  path: string;
  how: 'changed' | 'new' | 'deleted';
  /** Of what it holds now */
  hash: string;
  /** Git ignores it: the outermost folder where it does, by its whole path; '' for a file that lies in none */
  ignored?: string;
  /** Git's own settings and hooks: they work on whoever uses the repository next */
  gits?: true;
}

export interface Since {
  /** Sorted by their path */
  files: Changed[];
  /** Which changes would not be seen, and why, in a sentence or two; not there when all would be */
  uncovered?: string;
  /** The folders, by their whole path, and files that were not looked at: `uncovered` names only the first of many */
  left?: string[];
  /** Branches and tags that are new, moved or gone; what is on them was not looked at */
  refs?: string[];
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
  const { files, absent } = await allChanged(top).catch(async () => ({ files: await gitChangedFiles(top).catch(() => []), absent: [] }));
  return {
    mark: { top, ...(head ? { head } : {}), dirty: Object.fromEntries(await Promise.all(files.map(async (f) => [f.abs, await hashOf(f.abs)] as const))), ...(absent.length ? { absent } : {}), own: await gitsOwn(top), refs: await refsOf(top) },
    listing,
  };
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
async function listingOf(cwd: string, top: string | null, skip: string[], before?: Listing): Promise<(Listing & { ignored?: string[] }) | undefined> {
  const root = top ?? cwd;
  if (whyNone(root)) return undefined;
  if (!top) return listFiles(root, null, skip, undefined, before);
  try {
    const ignored = lines(await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], top));
    const inside = lines(await git(['ls-files', '--others', '--exclude-standard', '-z'], top)).filter((f) => f.endsWith('/'));
    const modules = fs.existsSync(path.join(top, '.gitmodules')) ? lines(await git(['ls-files', '--stage', '-z'], top)).filter((l) => l.startsWith('160000 ')).map((l) => `${l.slice(l.indexOf('\t') + 1)}/`) : [];
    return { ...(await listFiles(root, [...ignored, ...inside, ...modules], skip, undefined, before)), inside: [...inside, ...modules], ignored };
  } catch {
    return undefined;
  }
}

/** The folders of `uncovered` that are named, at most */
export const NAMED_LEFT = 10;
const WHY: Record<Listing['left'][number][1], string> = { many: 'too many files to look at', time: 'looking at it took too long', unread: 'it cannot be read' };

/** "a, b and c" */
const list = (all: string[]): string => (all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0]);
/** The same, and of very many only how many more there are */
const counted = (all: string[]): string => list(all.length > NAMED_LEFT ? [...all.slice(0, NAMED_LEFT - 1), `${all.length - NAMED_LEFT + 1} more`] : all);

/** "in data/ and old/ (too many files to look at), and in private/ (it cannot be read)" */
export function inWords(left: Listing['left']): string {
  const first = left.length > NAMED_LEFT ? left.slice(0, NAMED_LEFT - 1) : left;
  const rest = left.slice(first.length);
  const more = rest.length ? `${rest.length} more ${rest.every(([e]) => e.endsWith('/')) ? 'folders' : 'folders or files'}` : '';
  const groups = (Object.keys(WHY) as (keyof typeof WHY)[]).map((why) => ({ why, all: first.filter((l) => l[1] === why).map(([e]) => (e === './' ? 'the top folder itself' : e)) })).filter((g) => g.all.length);
  // One reason for all of them goes for those that are only counted as well; of several, none is said of those
  const one = more && left.every((l) => l[1] === left[0][1]);
  const parts = groups.map(({ why, all }) => `in ${list(one ? [...all, more] : all)} (${WHY[why]})`);
  if (more && !one) parts.push(`in ${more}`);
  return parts.map((p, i) => (i && i === parts.length - 1 ? `and ${p}` : p)).join(', ');
}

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
  let told = '';
  let refs: string[] = [];
  const now = await gitTop(cwd).catch(() => null);
  const top = mark.top ?? now;
  const root = mark.top ?? cwd;
  if (top) {
    try {
      if (!now) throw new Error('no repository any more');
      const all = await allChanged(top);
      for (const f of all.files) was.set(f.abs, !f.untracked && f.status !== 'added');
      for (const rel of wentMissing(mark.absent ?? [], all.absent)) was.set(path.join(top, rel), true);
      if (all.unseen.length) told = `what changed in files git was told not to look at: ${counted(all.unseen)}`;
      const committed = mark.head ? lines(await git(['diff', '--name-status', '--no-renames', '-z', mark.head, 'HEAD', '--'], top)) : [];
      for (let i = 0; i < committed.length; i += 2) was.set(path.join(top, committed[i + 1]), committed[i] !== 'A');
      if (!mark.head && mark.top && (await quiet(['rev-parse', '--verify', 'HEAD'], top))) for (const rel of lines(await git(['ls-tree', '-r', '--name-only', '-z', 'HEAD'], top))) was.set(path.join(top, rel), false);
      for (const f of was.keys()) files.add(f);
      // (this branch may have moved too: what its commits changed is in the files)
      const here = committed.length || !mark.head ? await quiet(['symbolic-ref', 'HEAD'], top) : null;
      if (mark.refs) refs = movedRefs(mark.refs, await refsOf(top), here ?? undefined);
    } catch {
      uncovered = `changes to files. ${now ? 'Git did not say which they are.' : 'The folder is no longer a git repository.'}`;
    }
  }
  const later = listing && (await listingOf(cwd, mark.top ?? null, skip, listing));
  let left: string[] = [];
  if (listing && later) {
    const { files: some, left: unseen } = touched(listing, later);
    left = unseen.map(([e]) => path.join(root, e));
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
    if (left.length) uncovered ||= unseen[0][0] ? `changes${mark.top ? ' that git does not tell of,' : ''} ${inWords(unseen)}.` : 'changes to files. The folder cannot be read.';
  } else uncovered ||= `changes to files${top ? ' that git ignores' : ''}${top && onMachine(root) ? ", and to git's settings and hooks there" : ''}. ${whyNone(root) || 'What they were when the run began is not known.'}`;
  const out: Changed[] = [];
  for (const f of [...files].sort()) {
    const hash = await hashOf(f);
    if ((mark.dirty[f] ?? held[f]) === hash) continue;
    // (a file only an agent's own tool knows of, outside the project perhaps: that it is new nobody can say)
    const before = f in mark.dirty ? mark.dirty[f] !== GONE : f in held || (was.get(f) ?? !later?.files[path.relative(root, f)]);
    out.push({ path: f, how: hash === GONE ? 'deleted' : before ? 'changed' : 'new', hash, ...(ignored.has(f) ? { ignored: ignored.get(f) } : {}) });
  }
  const own = mark.top && mark.own ? await gitsOwn(mark.top) : {};
  for (const f of new Set([...Object.keys(mark.own ?? {}), ...Object.keys(own)])) {
    const before = mark.own![f];
    if (before !== own[f]) out.push({ path: f, how: !own[f] ? 'deleted' : before ? 'changed' : 'new', hash: own[f] ?? GONE, gits: true });
  }
  const not = [uncovered, told && `${told}.`, refs.length ? `what is on branches and tags that are new, moved or gone since the run began: ${counted(refs)}.` : ''].filter(Boolean);
  return { files: out.sort((a, b) => (a.path < b.path ? -1 : 1)), ...(not.length ? { uncovered: `Not covered: ${not.join(' Not covered either: ')}` } : {}), ...(left.length ? { left } : {}), ...(refs.length ? { refs } : {}) };
}

/** What a file held at the mark, as far as it can be proved. `sha`: contentHash of it, or GONE; `mode`: whether this one is what it had */
export interface Held {
  sha: string;
  mode(now: number): boolean;
}

/** The mode git, or a tool of the app, makes a file with */
const made = (runs = false): number => (runs ? 0o777 : 0o666) & ~process.umask();

/** What a changed file held at the mark; undefined: nobody can say for sure, or it is of a kind that is not told by what it holds */
export async function heldAt(cwd: string, mark: ProjectMark, listing: Listing | undefined, f: Changed): Promise<Held | undefined> {
  const root = mark.top ?? cwd;
  if (f.gits || onMachine(root)) return undefined;
  const rel = path.relative(root, f.path);
  const none: Held = { sha: GONE, mode: (now) => now === made() };
  const known = mark.dirty[f.path] ?? listing?.files[rel]?.[1];
  if (known === GONE) return none;
  if (known !== undefined) {
    const [, sha, mode] = /^([0-9a-f]{64}) ([0-7]+)$/.exec(known) ?? [];
    return sha ? { sha, mode: (now) => now === parseInt(mode, 8) } : undefined;
  }
  // (new to git, but it may have been there, ignored, where nobody looked)
  if (f.how === 'new') return listing && !listing.left.some(([e]) => isIn(rel, e)) ? none : undefined;
  if (!mark.top || !mark.head) return undefined;
  try {
    // "100644 blob <id><tab>path". What a filter makes of it (line ends, git-lfs) is not looked at: then it is not the same,
    // and not proved. Of the mode git only knows whether it runs; one that git would not have made is not proved either
    const [, perm, id] = /^(100644|100755) blob ([0-9a-f]+)\t/.exec(await git(['ls-tree', '-z', mark.head, '--', rel], mark.top)) ?? [];
    if (!id) return undefined;
    const text = await git(['cat-file', 'blob', id], mark.top, { bytes: true });
    return { sha: contentHash(Buffer.from(text, 'latin1')), mode: (now) => now === made(perm === '100755') };
  } catch {
    return undefined;
  }
}
