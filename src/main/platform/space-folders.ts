// The folders each space has worked in. They are elsewhere on the disk, ~/work/acme, and no space's own, but what is in one
// is that customer's: another space asks before it goes there, and so does what runs outside every space (docs/spaces.md).
//
// Each place writes down where its sessions work, <data folder>/folders.json; outside every space, from the first space on.
// A folder two have worked in belongs to both. The deepest folder counts: ~/work/acme is acme's alone, also for a space
// that works in ~/work.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRecord } from './json';
import { readJson, writeJsonAtomic } from './json-file';
import { homes, localPart, onMachine } from './machine-path';
import { outerConfigDir, SPACE_NAME, spaceName, spacesDir } from './paths';
import { realPlace } from './real-place';
import { dataDir, FOLDERS_FILE, forASecond, outerDataDir, spaceDataDir, tempDir } from './space';
import { projectFolder } from './worktree-path';

/** What sessions of this process worked in, by its data folder: it counts also where it could not be written down */
const here = new Map<string, Set<string>>();

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
function read(file: string): Record<string, unknown> | null {
  try {
    const raw = readJson(file);
    return isRecord(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * …and what a space works in, or you do outside every space (null). A space from before they were written down has those its
 * window opened last; what you worked in before you made the space says nothing of whose it is.
 */
export function workedIn(space: string | null): string[] {
  const data = space ? spaceDataDir(space) : outerDataDir();
  const kept = read(path.join(data, FOLDERS_FILE));
  if (kept) return strings(kept.folders);
  const config = space && read(path.join(data, 'config.json'));
  return config ? [...strings(config.recentDirs), ...strings([config.workingDirectory])].map(projectFolder) : [];
}

const under = (dir: string, p: string): boolean => p === dir || p.startsWith(dir === '/' ? dir : `${dir}/`);

/**
 * Tells which folders can be one customer's. Too wide are the home folder and those above it, those everything is put in, and
 * the temp folder. The app's own have rules of their own: the config folder with the spaces in it, and the copies cases run in.
 */
function customers(): (dir: string) => boolean {
  const real = (dirs: string[]) => [...new Set(dirs.flatMap((d) => [d, realPlace(d)]))];
  const wide = [...real([...homes(), os.tmpdir(), '/tmp', '/Users/Shared']), ...real(homes()).flatMap((h) => ['Desktop', 'Documents', 'Downloads'].map((d) => path.join(h, d)))];
  const own = real([outerConfigDir(), tempDir('', null)]);
  return (dir) => ((at) => !wide.some((d) => under(at, d)) && !own.some((d) => under(d, at)))(localPart(dir));
}

/** Writes down that a session of this process works in these folders (a worktree is its project) */
export function noteWorkedIn(dirs: readonly string[]): void {
  if (!spaceName() && !fs.existsSync(spacesDir())) return;
  const data = dataDir();
  const mine = here.get(data) ?? new Set<string>();
  here.set(data, mine);
  const known = mine.size;
  for (const d of dirs.map((dir) => projectFolder(dir)).map((dir) => (onMachine(dir) ? dir : realPlace(dir))).filter(customers())) mine.add(d);
  if (mine.size > known) whose = forASecond(everyFolder);
  const was = workedIn(spaceName());
  const all = [...new Set([...was, ...mine])];
  if (all.length === was.length && fs.existsSync(path.join(data, FOLDERS_FILE))) return;
  try {
    writeJsonAtomic(path.join(data, FOLDERS_FILE), { folders: all }, { mode: 0o600, space: 2 });
  } catch (err) {
    console.warn('[space] the folders worked in could not be written down:', err instanceof Error ? err.message : String(err));
  }
}

interface Whose {
  dir: string;
  /** This process's place has worked in it too */
  mine: boolean;
  /** The other spaces that have */
  spaces: string[];
}

/**
 * Every folder that was worked in, by its path in lower case, as a Mac's disk has it. One on another machine counts by its
 * path there, while a machine is connected: the rules that ask know no more of it.
 */
function everyFolder(): Map<string, Whose> {
  const out = new Map<string, Whose>();
  const own = spaceName();
  let others: string[] = [];
  try {
    others = fs.readdirSync(spacesDir()).filter((n) => SPACE_NAME.test(n) && n !== own);
  } catch {
    /* no space yet */
  }
  if (!others.length) return out;
  const theirs = customers();
  const remote = homes().length > 1;
  const add = (dirs: Iterable<string>, space: string | null): void => {
    for (const d of dirs) {
      if (!path.isAbsolute(d) || !theirs(d) || (onMachine(d) && !remote)) continue;
      const dir = localPart(d).replace(/(?<=.)\/+$/, '');
      const is = out.get(dir.toLowerCase()) ?? { dir, mine: false, spaces: [] };
      if (space === null) is.mine = true;
      else if (!is.spaces.includes(space)) is.spaces.push(space);
      out.set(dir.toLowerCase(), is);
    }
  };
  for (const n of others) add(workedIn(n), n);
  if (out.size) add([...workedIn(own), ...(here.get(dataDir()) ?? [])], null);
  return out;
}
let whose = forASecond(everyFolder);

/** The deepest of them a path (absolute) is in */
function folderOf(p: string): Whose | undefined {
  const all = whose();
  if (!all.size) return undefined;
  for (let at = p.toLowerCase(); ; at = path.dirname(at)) {
    const is = all.get(at);
    if (is || at === path.dirname(at)) return is;
  }
}

/** The spaces a path belongs to: those that worked in its folder, when this process's place did not. Mostly none */
export function spacesOf(p: string): string[] {
  const is = folderOf(p);
  return is && !is.mine ? is.spaces : [];
}

/** Whether this process's place worked in the folder a path is in, as far as that has to be known: with another space's on this computer */
export const worksHere = (p: string): boolean => folderOf(p)?.mine === true;

/** The folders that belong to other spaces alone */
export const othersFolders = (): string[] => [...whose().values()].filter((w) => !w.mine).map((w) => w.dir);

/** …those a sandbox can close, which it does whole: not one with a folder in it that this place works in */
export function closedFolders(): string[] {
  const mine = [...whose().values()].filter((w) => w.mine);
  return othersFolders().filter((d) => !mine.some((w) => under(d.toLowerCase(), w.dir.toLowerCase())));
}
