// The app's own JSON files. A write goes to a new temp file beside the file, flushed to disk, then renamed over it: a
// crash mid-write leaves the old file or the new one, never half of one. A file that is a link (a dotfiles repo's
// settings.json or config.json) stays a link: the write goes to the file it points to.

import fs from 'node:fs';
import path from 'node:path';

/** The file's JSON; undefined when it cannot be read. Throws when it is there but not JSON. */
export function readJson(file: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  return JSON.parse(text);
}

/**
 * Writes `data` as JSON (`space`: its indent and a final newline, none by default). `mode` (0o600 for a file that may
 * hold a key) is the temp file's from the moment it exists. `rename` is for tests: a crash between the write and the rename.
 */
export function writeJsonAtomic(file: string, data: unknown, o: { mode?: number; space?: number; rename?: (from: string, to: string) => void } = {}): void {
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
      fs.writeSync(fd, o.space ? `${JSON.stringify(data, null, o.space)}\n` : JSON.stringify(data));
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
