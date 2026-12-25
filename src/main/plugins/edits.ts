// What the user changed in an installed plugin's folder. An update puts another copy in its place, so before it the
// changes are named, and the changed files go to a folder beside the plugin: "fmt.edits-2026-12-25". What was installed
// is written down file by file (<plugins>/.files/<name>.json) to tell; for a copy from before that, its hash alone
// says whether anything was changed, and then all of it is kept.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord, readJson, tilde, writeJsonAtomic } from '../platform';
import { isPluginName, PluginError } from '../workspace';
import { plain } from './plain';

/** Each file by its path in the plugin, with what is in it */
type Files = Record<string, string>;

/** What an update would take away */
export interface Edits {
  /** Changed or added; 'all' when it cannot be told which */
  files: string[] | 'all';
  /** Taken out by the user: the update brings them back */
  removed: string[];
  /** The plugin's folder is a link to this one, which an update does not touch */
  link?: string;
}

/** What a run or an install puts there, not the user */
const MADE = new Set(['node_modules', '__pycache__', '.venv']);
const MAX_NAMED = 6;

const recordOf = (dir: string, name: string): string => path.join(dir, '.files', `${name}.json`);

/**
 * The files of a plugin's folder. Links are not followed. `known`: what was installed; other folders that a run makes
 * are passed by. The hash is the one copyPlugin (fetch.ts) gives the same files.
 */
async function read(root: string, known?: Files): Promise<{ files: Files; hash: string }> {
  const files: Files = {};
  const all = createHash('sha256');
  const own = known && Object.keys(known);
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const name of (await fs.promises.readdir(dir)).sort()) {
      if (name === '.git' || name === '.DS_Store') continue;
      const at = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = await fs.promises.lstat(at);
      if (st.isDirectory()) {
        if (!own || !MADE.has(name) || own.some((f) => f.startsWith(`${r}/`))) await walk(at, r);
      } else if (st.isSymbolicLink()) {
        files[r] = `link ${await fs.promises.readlink(at)}`;
        all.update(files[r]);
      } else if (st.isFile()) {
        const data = await fs.promises.readFile(at);
        const program = (st.mode & 0o111) !== 0 ? 'x' : '-';
        files[r] = `${program}${createHash('sha256').update(data).digest('hex')}`;
        all.update(`${r}\0${program}\0${data.length}\0`).update(data);
      }
    }
  };
  await walk(root, '');
  return { files, hash: all.digest('hex') };
}

/** Writes down what was just installed */
export async function recordFiles(dir: string, name: string, hash: string): Promise<void> {
  const { files } = await read(path.join(dir, name));
  fs.mkdirSync(path.dirname(recordOf(dir, name)), { recursive: true, mode: 0o700 });
  writeJsonAtomic(recordOf(dir, name), { hash, files }, { mode: 0o600 });
}

export function forgetFiles(dir: string, name: string): void {
  fs.rmSync(recordOf(dir, name), { force: true });
}

/** The files as they were installed, when that was written down for this very copy */
function installed(dir: string, name: string, hash: string): Files | undefined {
  try {
    const raw = readJson(recordOf(dir, name));
    return isRecord(raw) && raw.hash === hash && isRecord(raw.files) ? (raw.files as Files) : undefined;
  } catch {
    return undefined;
  }
}

/** What putting `next` in the place of the plugin's folder would lose, or null. `hash`: its files' as they were installed. */
export async function editsOf(dir: string, name: string, hash: string, next: string): Promise<Edits | null> {
  const root = path.join(dir, name);
  const st = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink()) return { files: [], removed: [], link: path.resolve(dir, fs.readlinkSync(root)) };
  const was = installed(dir, name, hash);
  const now = await read(root, was);
  if (!was) return now.hash === hash ? null : { files: 'all', removed: [] };
  const then = (await read(next)).files;
  const made = (f: string): boolean => !Object.hasOwn(was, f) && f.split('/').some((part) => MADE.has(part));
  const files = Object.keys(now.files).filter((f) => now.files[f] !== was[f] && now.files[f] !== then[f] && !made(f));
  const removed = Object.keys(was).filter((f) => !Object.hasOwn(now.files, f) && Object.hasOwn(then, f));
  return files.length || removed.length ? { files, removed } : null;
}

/** Where a plugin's changed files go now: a folder that is not there yet */
export function placeFor(dir: string, name: string, now: number): string {
  const d = new Date(now);
  const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const at = path.join(dir, `${name}.edits-${day}`);
  for (let n = 1; ; n++) if (!fs.existsSync(n > 1 ? `${at}-${n}` : at)) return n > 1 ? `${at}-${n}` : at;
}

/** Copies the changed files, links as links. All of them, or it throws and leaves nothing. */
export async function keepFiles(root: string, files: string[], to: string): Promise<void> {
  try {
    for (const f of files) {
      await fs.promises.mkdir(path.dirname(path.join(to, f)), { recursive: true });
      await fs.promises.cp(path.join(root, f), path.join(to, f), { verbatimSymlinks: true, preserveTimestamps: true });
    }
  } catch (err) {
    fs.rmSync(to, { recursive: true, force: true });
    throw new PluginError(`The files you changed could not be kept, so nothing was updated: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The newest folder of files kept from before an update of this plugin, or undefined */
export function keptOf(dir: string, name: string): string | undefined {
  const mine = new RegExp(`^${name.replace(/[.]/g, '\\.')}\\.edits-(\\d{4}-\\d\\d-\\d\\d)(?:-(\\d+))?$`);
  let names: string[] = [];
  try {
    names = isPluginName(name) ? fs.readdirSync(dir) : [];
  } catch {
    /* none */
  }
  const found = names.flatMap((n) => {
    const m = mine.exec(n);
    return m ? [{ n, day: m[1], nth: Number(m[2] ?? 1) }] : [];
  });
  const last = found.sort((a, b) => a.day.localeCompare(b.day) || a.nth - b.nth).pop();
  return last && path.join(dir, last.n);
}

const named = (files: string[]): string => `${files.slice(0, MAX_NAMED).map(plain).join(', ')}${files.length > MAX_NAMED ? ` and ${files.length - MAX_NAMED} more` : ''}`;

/** What the user reads of it before they say yes */
export function editsText(e: Edits, place: string): string {
  if (e.link) return `Its folder here is a link to ${tilde(e.link)}. A copy takes the link's place; that folder stays as it is.`;
  const at = tilde(place);
  if (e.files === 'all') return `The copy here is not as it was installed. What is in it now is kept in ${at}.`;
  const one = e.files.length === 1;
  return [
    e.files.length ? `Changed here since it was installed: ${named(e.files)}. The new version replaces ${one ? 'it; yours is' : 'them; yours are'} kept in ${at}.` : '',
    e.removed.length ? `Taken out here, and back with the new version: ${named(e.removed)}.` : '',
  ].filter(Boolean).join(' ');
}
