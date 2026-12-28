// Copies of files that are too large for a session's own file, which is written again at every step: a document with
// pictures, a long table. Each is a file under its size and hash in one folder beside the sessions, so the same content
// is there once however many sessions and turns had it before them. Which of them are still needed: sessions/copies.ts.

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** The largest file that is copied; a larger one goes to the Trash before it is changed */
export const MAX_COPY = 50 * 1024 * 1024;
/** All copies together. The ones that were used last stay */
const MAX_COPIES = 500 * 1024 * 1024;

const nameOf = (data: Buffer): string => `${data.length}-${createHash('sha256').update(data).digest('hex')}`;

/** The copies of a folder, with what else a clean-up asks of them */
export function copiesIn(dir: string): { name: string; size: number; used: number }[] {
  try {
    return fs.readdirSync(dir).flatMap((name) => {
      const st = fs.statSync(path.join(dir, name), { throwIfNoEntry: false });
      return st?.isFile() ? [{ name, size: st.size, used: st.mtimeMs }] : [];
    });
  } catch {
    return [];
  }
}

/** Puts a copy into the folder and says where it is; null when it cannot (the disk is full) */
export function copyInto(dir: string, data: Buffer, most = MAX_COPIES): string | null {
  const name = nameOf(data);
  const file = path.join(dir, name);
  const now = new Date();
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.statSync(file, { throwIfNoEntry: false })?.size !== data.length) {
      const part = path.join(dir, `.${randomUUID()}`);
      try {
        fs.writeFileSync(part, data, { mode: 0o600 });
        fs.renameSync(part, file);
      } catch (err) {
        fs.rmSync(part, { force: true });
        throw err;
      }
    }
    fs.utimesSync(file, now, now);
  } catch (err) {
    console.warn('[changes] no copy could be made:', err);
    return null;
  }
  const all = copiesIn(dir).sort((a, b) => b.used - a.used);
  let size = 0;
  for (const c of all) if ((size += c.size) > most && c.name !== name) fs.rmSync(path.join(dir, c.name), { force: true });
  return file;
}

/** What a copy holds. Throws when it is gone, or is not what was put there: a file is never put back as something else */
export function copyAt(file: string): Buffer {
  const data = fs.existsSync(file) ? fs.readFileSync(file) : null;
  if (data && nameOf(data) === path.basename(file)) return data;
  throw new Error('The copy from before the change is no longer there (the oldest go when they are more than 500 MB together), so the file cannot be put back here.');
}

/** The same as markOf() of what the copy holds, without reading it */
export const markAt = (file: string): string => path.basename(file).replace('-', ':');
