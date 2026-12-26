// Your own files over an installed plugin's: <plugins>/local/<plugin>/<path> takes the place of the plugin's file at
// that path. An update never writes there. The plugin's folder is one a program runs in, so your files are put into it
// (its scripts find each other by their paths) whenever the layer changed; one you take out of the layer gives way to
// the plugin's own again, from the copy kept as it was installed (<plugins>/.versions/<plugin>/<hash>).
//
// <plugins>/.files/<plugin>.json has what each file was when it was installed, and which of yours lie over them. A file
// that is neither is one you changed in the plugin's folder itself: it is left alone, and the next update asks about it.
//
// Where an organisation allows a plugin only for who signed it, nothing of yours counts, and nothing of yours is touched
// either: a folder that is not as it came is passed by, and the kept copy is used in its place (asSigned).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord, readJson, writeJsonAtomic } from '../platform';

/** Each file by its path in the plugin, with what is in it (digestOf) */
export type PluginFiles = Record<string, string>;

export interface InstalledFiles {
  /** The copy's hash, as the plugin's record has it */
  hash: string;
  files: PluginFiles;
  /** Yours that lie over them, as they were put there */
  laid?: PluginFiles;
}

/** The name of the folder your layers are in: no plugin can have it */
export const LOCAL = 'local';
export const localLayer = (dir: string, name: string): string => path.join(dir, LOCAL, name);
/** The copies of a plugin's versions as each was installed */
export const versionsDir = (dir: string, name: string): string => path.join(dir, '.versions', name);
export const versionDir = (dir: string, name: string, hash: string): string => path.join(versionsDir(dir, name), hash.slice(0, 16));
export const installedFilesPath = (dir: string, name: string): string => path.join(dir, '.files', `${name}.json`);
/** What is kept of your files whose own one an update changed too (plugins/moved.ts) */
export const movedPath = (dir: string, name: string): string => path.join(dir, '.moved', `${name}.json`);

/** What was installed, file by file; undefined when that was not written down (an older install) */
export function readInstalledFiles(dir: string, name: string): InstalledFiles | undefined {
  try {
    const raw = readJson(installedFilesPath(dir, name));
    if (!isRecord(raw) || typeof raw.hash !== 'string' || !isRecord(raw.files)) return undefined;
    return { hash: raw.hash, files: raw.files as PluginFiles, ...(isRecord(raw.laid) ? { laid: raw.laid as PluginFiles } : {}) };
  } catch {
    return undefined;
  }
}

export function writeInstalledFiles(dir: string, name: string, files: InstalledFiles): void {
  fs.mkdirSync(path.dirname(installedFilesPath(dir, name)), { recursive: true, mode: 0o700 });
  writeJsonAtomic(installedFilesPath(dir, name), files, { mode: 0o600 });
}

/** What is in a file, and whether it is a program */
export const digestOf = (data: Buffer, mode: number): string => `${(mode & 0o111) !== 0 ? 'x' : '-'}${createHash('sha256').update(data).digest('hex')}`;

/** What a run or an install puts there, not the user */
const MADE = new Set(['node_modules', '__pycache__', '.venv']);
export const madeAnew = (was: PluginFiles, f: string): boolean => !Object.hasOwn(was, f) && f.split('/').some((part) => MADE.has(part));
/** A folder of such things that nobody has to look into */
export const isMade = (was: PluginFiles, folder: string): boolean => MADE.has(path.basename(folder)) && !Object.keys(was).some((f) => f.startsWith(`${folder}/`));

function digestAt(file: string): string | undefined {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  return st?.isFile() ? digestOf(fs.readFileSync(file), st.mode) : undefined;
}

const MAX_FILES = 5000;

/** The files of your layer over a plugin, in order */
export function localFiles(dir: string, name: string): { file: string; stamp: string }[] {
  const out: { file: string; stamp: string }[] = [];
  const walk = (at: string, rel: string): void => {
    for (const e of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === '.git' || e.name === '.DS_Store' || out.length >= MAX_FILES) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(at, e.name), r);
      else if (e.isFile()) {
        const st = fs.statSync(path.join(at, e.name));
        out.push({ file: r, stamp: `${st.size}:${st.mtimeMs}:${st.mode & 0o111}` });
      }
    }
  };
  try {
    walk(localLayer(dir, name), '');
  } catch {
    /* no layer */
  }
  return out;
}

interface Signed {
  /** The folder that is as it was installed: the plugin's own, or the kept copy; null when there is none */
  root: string | null;
  /** The files of yours that lie over it or in it, and are not used */
  unused: string[];
}

/** How long a look at a folder holds: it is asked for several times in each step of a run. (Not by the day's clock, which may be set back.) */
const LOOK_MS = 1000;
type Digests = Map<string, { stamp: string; digest: string }>;
const looks = new Map<string, { hash: string; at: number; digests: Digests; found: Signed }>();

/** The files of a folder that are not what was installed. A file is read again only when it changed since. */
function otherFiles(root: string, was: PluginFiles, digests: Digests): string[] {
  const now = new Set<string>();
  const other: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (e.name === '.git' || e.name === '.DS_Store') continue;
      const f = rel ? `${rel}/${e.name}` : e.name;
      const at = path.join(root, f);
      if (e.isDirectory()) {
        if (!isMade(was, f)) walk(f);
        continue;
      }
      const st = fs.lstatSync(at);
      const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
      const known = digests.get(f);
      const digest = known?.stamp === stamp ? known.digest : st.isSymbolicLink() ? `link ${fs.readlinkSync(at)}` : st.isFile() ? digestOf(fs.readFileSync(at), st.mode) : 'no file';
      digests.set(f, { stamp, digest });
      now.add(f);
      if (digest !== was[f] && !madeAnew(was, f)) other.push(f);
    }
  };
  walk('');
  return [...other, ...Object.keys(was).filter((f) => !now.has(f))];
}

/** Where a plugin is as it was signed: nothing of yours over it, and its own files as they came. `hash`: that of the copy that is installed. */
export function asSigned(dir: string, name: string, hash: string): Signed {
  const folder = path.join(dir, name);
  const known = looks.get(folder);
  if (known?.hash === hash && performance.now() - known.at < LOOK_MS) return known.found;
  const digests: Digests = known?.hash === hash ? known.digests : new Map();
  const was = readInstalledFiles(dir, name);
  const copy = versionDir(dir, name, hash);
  let other: string[] | null = null;
  try {
    // (a link in its place leads to a folder of somebody's, and what was installed may not be written down)
    if (was?.hash === hash && fs.lstatSync(folder).isDirectory()) other = otherFiles(folder, was.files, digests);
  } catch (err) {
    console.warn(`[plugins] ${folder} cannot be read:`, err instanceof Error ? err.message : err);
  }
  const unused = [...new Set([...localFiles(dir, name).map((f) => f.file), ...(other ?? [])])].sort();
  const found = { root: other?.length === 0 ? folder : fs.existsSync(copy) ? copy : null, unused };
  looks.set(folder, { hash, at: performance.now(), digests, found });
  return found;
}

/** Copies one file over another, whole or not at all */
function put(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = `${to}.${process.pid}.tmp`;
  try {
    fs.copyFileSync(from, tmp);
    fs.chmodSync(tmp, fs.statSync(from).mode & 0o111 ? 0o755 : 0o644);
    fs.renameSync(tmp, to);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** The real folder a file is written to is in the plugin's: a link in between could lead anywhere */
function staysIn(root: string, file: string): boolean {
  let at = path.dirname(path.join(root, file));
  while (!fs.existsSync(at)) at = path.dirname(at);
  const [home, real] = [fs.realpathSync(root), fs.realpathSync(at)];
  return real === home || real.startsWith(home + path.sep);
}

/** What each plugin's folder was last made to match */
const matched = new Map<string, { key: string; any: boolean }>();

/**
 * Makes a plugin's folder match your layer over it, when either changed. `rev` names the copy that is installed. Gives a
 * key that changes when the layer does.
 */
export function layLocal(dir: string, name: string, rev: string): string {
  const root = path.join(dir, name);
  const known = matched.get(root);
  if (known && !known.any && known.key === rev && !fs.existsSync(localLayer(dir, name))) return '';
  // (a folder of yours that a link leads to is not written to)
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return '';
  const mine = localFiles(dir, name);
  const layer = mine.map((f) => `${f.file}:${f.stamp}`).join('\n');
  if (known?.key === rev + layer) return layer;
  const was = readInstalledFiles(dir, name);
  const laid: PluginFiles = { ...was?.laid };
  try {
    for (const { file } of mine) {
      const from = path.join(localLayer(dir, name), file);
      const want = digestAt(from);
      const now = digestAt(path.join(root, file));
      if (!want || !staysIn(root, file)) continue;
      if (now !== want) {
        // One changed in the plugin's own folder since is the newer: the next update asks about it
        if (now !== undefined && now !== was?.files[file] && now !== was?.laid?.[file]) continue;
        put(from, path.join(root, file));
      }
      laid[file] = want;
    }
    for (const file of Object.keys(laid)) {
      if (mine.some((f) => f.file === file)) continue;
      const at = path.join(root, file);
      const own = path.join(versionDir(dir, name, was?.hash ?? ''), file);
      if (digestAt(at) === laid[file] && staysIn(root, file)) {
        if (was?.files[file] !== undefined && fs.existsSync(own)) put(own, at);
        else if (was?.files[file] === undefined) fs.rmSync(at, { force: true });
        else continue; // (its own version is not here: yours stays until the next update)
      }
      delete laid[file];
    }
    if (was && JSON.stringify(laid) !== JSON.stringify(was.laid ?? {})) writeInstalledFiles(dir, name, { hash: was.hash, files: was.files, ...(Object.keys(laid).length ? { laid } : {}) });
  } catch (err) {
    console.warn(`[plugins] your files over ${name} were not all put in place:`, err instanceof Error ? err.message : err);
  }
  matched.set(root, { key: rev + layer, any: mine.length > 0 || Object.keys(laid).length > 0 });
  return layer;
}
