// The app's own JSON files, and the ones it changes for somebody who also writes them by hand. A write goes to a new temp
// file beside the file, flushed to disk, then renamed over it: a crash mid-write leaves the old file or the new one, never
// half of one. A file that is a link (a dotfiles repo's settings.json or config.json) stays a link: the write goes to the
// file it points to.

import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from './json';
import { changeJson } from './json-edit';
import { BOM, decodeText } from './text-file';

/** The file's JSON; undefined when it cannot be read. Throws when it is there but not JSON. */
export function readJson(file: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  return parseJson(text);
}

/**
 * Writes `data` as JSON (`space`: its indent and a final newline, none by default). `mode` (0o600 for a file that may
 * hold a key) is the temp file's from the moment it exists. `rename` is for tests: a crash between the write and the rename.
 */
export function writeJsonAtomic(file: string, data: unknown, o: { mode?: number; space?: number; rename?: (from: string, to: string) => void } = {}): void {
  writeAtomic(file, o.space ? `${JSON.stringify(data, null, o.space)}\n` : JSON.stringify(data), o);
}

function writeAtomic(file: string, text: string, o: { mode?: number; rename?: (from: string, to: string) => void }): void {
  let target = file;
  try {
    target = fs.realpathSync(file);
  } catch {
    /* no file yet */
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const fd = fs.openSync(tmp, 'w', o.mode ?? 0o666);
    try {
      if (o.mode !== undefined) fs.fchmodSync(fd, o.mode);
      fs.writeSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    (o.rename ?? fs.renameSync)(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Where a path leads, through its links; one that is not there yet, by the folder it would be in */
function leadsTo(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    const up = path.dirname(p);
    return up === p ? p : path.join(leadsTo(up), path.basename(p));
  }
}

/**
 * Changes a JSON file somebody else writes too: only the lines of what `change` changed (json-edit.ts), its byte order mark
 * and its mode as they are. A file that is not there, or is empty, is {}. Refused, with nothing written, when it is no JSON
 * object, not UTF-8, or, for a file of a project (`within`: its folder), a link to one outside it. Gives back the text that
 * was there, read right before the write ('' for none), and the one that is there now.
 * `what`: how the user knows the file. `mode`: the one it gets, whatever it had.
 */
export function editJsonFile(file: string, change: (data: Record<string, unknown>) => void, o: { what: string; mode?: number; within?: string }): { was: string; now: string } {
  const refuse = (why: string) => new Error(`${o.what} ${why}`);
  if (o.within) {
    const top = leadsTo(o.within);
    if (!leadsTo(file).startsWith(top.endsWith(path.sep) ? top : top + path.sep)) throw refuse('is a link to a file outside this project. Open it in your editor; nothing was changed.');
  }
  let was = '';
  let mode = o.mode;
  try {
    const bytes = fs.readFileSync(file);
    const { text, encoding } = decodeText(bytes);
    if (encoding !== 'utf8') throw refuse('is not saved as UTF-8. Save it as UTF-8 in your editor first; nothing was changed.');
    was = text;
    mode ??= fs.statSync(file).mode & 0o777;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === undefined) throw err;
    if (code !== 'ENOENT') throw refuse(`could not be read (${code}). Nothing was changed.`);
  }
  let data: unknown = {};
  try {
    if (was.trim()) data = parseJson(was);
  } catch {
    throw refuse('is not valid JSON. Fix it first; nothing was changed.');
  }
  if (!isRecord(data)) throw refuse('must hold a JSON object. Fix it first; nothing was changed.');
  const now = changeJson(was, change);
  writeAtomic(file, now, { mode });
  return { was, now };
}

/** A JSON text without its byte order mark, which JSON.parse does not take */
export const parseJson = (text: string): unknown => JSON.parse(text.startsWith(BOM) ? text.slice(BOM.length) : text);

/** Removes the temp files a crash left beside `file` before their rename: they never became the file. */
export function sweepTemps(file: string): void {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.tmp-`;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      /* not ours to worry about */
    }
  }
}
