// What the user changed in an installed plugin, and what an update does to it. Their files live in a layer over the
// plugin's (workspace/plugin-local.ts), which no update writes to; one changed in the plugin's own folder is seen by
// its hash and goes to that layer with the next update, unless they take the plugin's. What is not kept there goes to a
// folder beside the plugin, "fmt.edits-2026-12-25": so does all of a copy that was installed before the files were
// written down one by one, where nobody can tell which are theirs.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PluginEdit, PluginFileChange } from '../../shared/plugins';
import { decidesIn } from '../flows';
import { plain, textDiff, tilde } from '../platform';
import { dayOf, digestOf, freeName, installedFilesPath, isMade, isPluginName, localFiles, localLayer, looksLikePlugin, madeAnew, movedPath, pluginData, PluginError, type PluginFiles, readInstalledFiles, readPackage, versionDir, versionsDir } from '../workspace';

/** A file of the user's that an update meets */
export interface Mine {
  file: string;
  /** In their layer already, from an earlier update or put there by hand */
  kept?: boolean;
  /** What the new version does to the plugin's own file */
  theirs: 'same' | 'changed' | 'gone';
}

/** What an update would take away */
export interface Edits {
  /** Changed or added; 'all' when it cannot be told which */
  files: Mine[] | 'all';
  /** Taken out by the user: the update brings them back */
  removed: string[];
  /** The plugin's folder is a link to this one, which an update does not touch */
  link?: string;
}

const MAX_NAMED = 6;

/**
 * The files of a plugin's folder. Links are not followed. `known`: what was installed; other folders that a run makes
 * are passed by. The hash is the one copyPlugin (fetch.ts) gives the same files.
 */
export async function read(root: string, known?: PluginFiles): Promise<{ files: PluginFiles; hash: string }> {
  const files: PluginFiles = {};
  const all = createHash('sha256');
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const name of (await fs.promises.readdir(dir)).sort()) {
      if (name === '.git' || name === '.DS_Store') continue;
      const at = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = await fs.promises.lstat(at);
      if (st.isDirectory()) {
        if (!known || !isMade(known, r)) await walk(at, r);
      } else if (st.isSymbolicLink()) {
        files[r] = `link ${await fs.promises.readlink(at)}`;
        all.update(files[r]);
      } else if (st.isFile()) {
        const data = await fs.promises.readFile(at);
        files[r] = digestOf(data, st.mode);
        all.update(`${r}\0${files[r][0]}\0${data.length}\0`).update(data);
      }
    }
  };
  await walk(root, '');
  return { files, hash: all.digest('hex') };
}

export function forgetFiles(dir: string, name: string): void {
  for (const file of [installedFilesPath(dir, name), movedPath(dir, name)]) fs.rmSync(file, { force: true });
}

/** All that is kept of a plugin goes under another name, where nothing else is (`Setup` and `setup` are one folder on a Mac) */
export function renameFiles(dir: string, from: string, to: string): void {
  const places = (name: string) => [path.join(dir, name), localLayer(dir, name), versionsDir(dir, name), installedFilesPath(dir, name), movedPath(dir, name), pluginData(name, dir)];
  const id = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.ino;
  const [old, next] = [places(from), places(to)];
  if (id(next[0]) !== undefined && id(next[0]) !== id(old[0])) throw new PluginError(`${next[0]} is in the way.`);
  for (const [i, at] of old.entries()) if (id(at) !== undefined && (id(next[i]) === undefined || id(next[i]) === id(at))) fs.renameSync(at, next[i]);
}

/** What a folder with a plugin's name is that there is no record of */
export function inTheWay(root: string): string {
  const count = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  const pkg = looksLikePlugin(root) ? readPackage(root, { fallback: path.basename(root) }) : null;
  return `${tilde(root)} is in the way. Silo has no record of that folder: ${[pkg && plain([pkg.name, pkg.version].filter(Boolean).join(' ')), `${count} file${count === 1 ? '' : 's'}`].filter(Boolean).join(', ')}.`;
}

/** The files of the plugin's folder that are not as they were installed, or null when that cannot be told */
export async function changedIn(dir: string, name: string, hash: string): Promise<string[] | null> {
  const root = path.join(dir, name);
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return null;
  const known = readInstalledFiles(dir, name);
  const was = known?.hash === hash ? known.files : undefined;
  const now = await read(root, was);
  if (!was) return now.hash === hash ? [] : null;
  const other = Object.keys(now.files).filter((f) => now.files[f] !== was[f] && now.files[f] !== known?.laid?.[f] && !madeAnew(was, f));
  return [...other, ...Object.keys(was).filter((f) => !Object.hasOwn(now.files, f))].map(plain).sort();
}

/** What putting `next` in the place of the plugin's folder does to the user's files, or null. `hash`: its files' as they were installed. */
export async function editsOf(dir: string, name: string, hash: string, next: string): Promise<Edits | null> {
  const root = path.join(dir, name);
  const st = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink()) return { files: [], removed: [], link: path.resolve(dir, fs.readlinkSync(root)) };
  const known = readInstalledFiles(dir, name);
  const copy = versionDir(dir, name, hash);
  const was = known?.hash === hash ? known.files : fs.existsSync(copy) ? (await read(copy)).files : undefined;
  const now = await read(root, was);
  if (!was) return now.hash === hash ? null : { files: 'all', removed: [] };
  const then = (await read(next)).files;
  const theirs = (f: string): Mine['theirs'] => (was[f] === then[f] ? 'same' : then[f] === undefined ? 'gone' : 'changed');
  const files: Mine[] = Object.keys(now.files)
    .filter((f) => now.files[f] !== was[f] && now.files[f] !== known?.laid?.[f] && now.files[f] !== then[f] && !madeAnew(was, f))
    .map((file) => ({ file, theirs: theirs(file) }));
  // Of those kept already, the ones whose own file is another now
  for (const { file } of localFiles(dir, name)) {
    const at = path.join(localLayer(dir, name), file);
    const mine = digestOf(fs.readFileSync(at), fs.statSync(at).mode);
    if (theirs(file) !== 'same' && mine !== then[file] && !files.some((x) => x.file === file)) files.push({ file, kept: true, theirs: theirs(file) });
  }
  const removed = Object.keys(was).filter((f) => !Object.hasOwn(now.files, f) && Object.hasOwn(then, f));
  return files.length || removed.length ? { files, removed } : null;
}

/** Where a plugin's changed files go that are not kept over it: a folder that is not there yet */
export const placeFor = (dir: string, name: string, now: number): string => freeName(path.join(dir, `${name}.edits-${dayOf(now)}`));

/** Copies files, links as links. All of them, or it throws and leaves nothing new. */
export async function copyFiles(root: string, files: string[], to: string): Promise<() => void> {
  const had = new Map<string, Buffer | null>();
  const undo = () => {
    for (const [f, was] of had) {
      if (was) fs.writeFileSync(path.join(to, f), was);
      else fs.rmSync(path.join(to, f), { force: true });
    }
    dropEmpty(to);
  };
  try {
    for (const f of files) {
      const at = path.join(to, f);
      had.set(f, fs.statSync(at, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(at) : null);
      await fs.promises.mkdir(path.dirname(at), { recursive: true });
      await fs.promises.cp(path.join(root, f), at, { verbatimSymlinks: true, preserveTimestamps: true });
    }
  } catch (err) {
    undo();
    throw new PluginError(`The files you changed could not be kept, so nothing was updated: ${err instanceof Error ? err.message : String(err)}`);
  }
  return undo;
}

/** Takes out folders with nothing in them, from the bottom up, `dir` itself too */
export function dropEmpty(dir: string): void {
  let names: fs.Dirent[] = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of names) if (e.isDirectory()) dropEmpty(path.join(dir, e.name));
  if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
}

/** The newest folder of files put aside by an update of this plugin, or undefined */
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

/** What the user reads of it before they say yes, beside the files they are asked about */
export function editsText(e: Edits, place: string): string {
  if (e.link) return `Its folder here is a link to ${tilde(e.link)}. A copy takes the link's place; that folder stays as it is.`;
  if (e.files === 'all') return `The copy here is not as it was installed. What is in it now is kept in ${tilde(place)}.`;
  return e.removed.length ? `Taken out here, and back with the new version: ${named(e.removed)}.` : '';
}

// ---------- The texts ----------

/** Bigger files are named, not shown */
const MAX_TEXT = 512 * 1024;
/** Lines of difference in one review, and of one file */
const MAX_LINES = 4000;
export const MAX_FILE_LINES = 400;

/** A file's text; undefined when there is none, null when it is no text to show */
export function textAt(root: string, file: string): string | null | undefined {
  const at = path.join(root, file);
  const st = fs.lstatSync(at, { throwIfNoEntry: false });
  if (!st) return undefined;
  if (!st.isFile() || st.size > MAX_TEXT) return null;
  const data = fs.readFileSync(at);
  return data.includes(0) ? null : data.toString('utf8');
}

/** The difference of a file in two folders, as text; undefined when it cannot be shown */
function between(from: string, to: string, file: string, max = MAX_FILE_LINES): string | undefined {
  const [a, b] = [textAt(from, file), textAt(to, file)];
  return a === null || b === null ? undefined : plain(textDiff(a ?? '', b ?? '', max));
}

/** The plugin as it was installed, without what the user changed: the copy kept of it, or the folder itself */
export function asInstalled(dir: string, name: string, hash: string): string {
  const kept = versionDir(dir, name, hash);
  return fs.existsSync(kept) ? kept : path.join(dir, name);
}

/** The files an update changes, each with the difference of its text; first the flows that decide otherwise now */
export async function fileChanges(from: string, to: string): Promise<PluginFileChange[]> {
  const [was, now] = [(await read(from)).files, (await read(to)).files];
  let left = MAX_LINES;
  const out: PluginFileChange[] = [];
  for (const file of [...new Set([...Object.keys(now), ...Object.keys(was)])].sort((a, b) => a.localeCompare(b))) {
    if (was[file] === now[file]) continue;
    const kind = was[file] === undefined ? 'new' : now[file] === undefined ? 'gone' : 'changed';
    const program = now[file]?.startsWith('x') && !was[file]?.startsWith('x');
    // (what a file that goes had in it says little)
    const diff = kind === 'gone' ? undefined : left > 0 ? between(from, to, file, Math.min(left, MAX_FILE_LINES)) : undefined;
    left -= diff ? diff.split('\n').length : 0;
    const note = [program ? 'a program' : '', kind !== 'gone' && diff === undefined ? (left > 0 ? 'not text, or too long to show' : 'not shown: this update changes too much to show it all') : ''].filter(Boolean).join('; ');
    // (of a flow the review names who signs, what it may do and where it stops before the lines)
    const [old, next] = /^flows\/[^/]+\.md$/i.test(file) && kind === 'changed' ? [textAt(from, file), textAt(to, file)] : [];
    const decides = typeof old === 'string' && typeof next === 'string' ? decidesIn(old, next, file) : [];
    out.push({ file: plain(file), kind, ...(decides.length ? { decides } : {}), ...(diff ? { diff } : {}), ...(note ? { note } : {}) });
  }
  return [...out.filter((c) => c.decides), ...out.filter((c) => !c.decides)];
}

/** The files the user is asked about, with their change and the plugin's own */
export function editsShown(files: Mine[], dir: string, name: string, was: string, next: string): PluginEdit[] {
  const has = was !== path.join(dir, name);
  return files.map((m): PluginEdit => {
    const yours = has ? between(was, m.kept ? localLayer(dir, name) : path.join(dir, name), m.file) : undefined;
    const theirs = has && m.theirs === 'changed' ? between(was, next, m.file) : undefined;
    return { file: m.file, theirs: m.theirs, ...(m.kept ? { kept: true } : {}), ...(yours ? { yours } : {}), ...(theirs ? { diff: theirs } : {}) };
  });
}
