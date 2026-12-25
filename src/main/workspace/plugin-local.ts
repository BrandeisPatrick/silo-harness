// Your own files over an installed plugin's: <plugins>/local/<plugin>/<path> takes the place of the plugin's file at
// that path. An update never writes there. The plugin's folder is one a program runs in, so your files are put into it
// (its scripts find each other by their paths) whenever the layer changed; one you take out of the layer gives way to
// the plugin's own again, from the copy kept as it was installed (<plugins>/.versions/<plugin>/<hash>).
//
// <plugins>/.files/<plugin>.json has what each file was when it was installed, and which of yours lie over them. A file
// that is neither is one you changed in the plugin's folder itself: it is left alone, and the next update asks about it.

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
/** The copy of a plugin's version as it was installed */
export const versionDir = (dir: string, name: string, hash: string): string => path.join(dir, '.versions', name, hash.slice(0, 16));
export const installedFilesPath = (dir: string, name: string): string => path.join(dir, '.files', `${name}.json`);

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
