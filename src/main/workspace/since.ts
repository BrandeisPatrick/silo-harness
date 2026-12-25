// Which files of a project changed since a moment, commits made meanwhile included, and what they hold now: a flow
// shows them to the person who signs, and a signature is for exactly these contents (flows/signature.ts). What was
// already changed at that moment, and is as it was then, is not listed: it is somebody else's work.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { onMachine } from '../platform';
import { gitChangedFiles, gitTop, textOf } from './changes';
import { quiet } from '../machines';

export interface ProjectMark {
  /** The commit; none: no git repository, or one with no commit yet */
  head?: string;
  /** The files already changed then, by their whole path, and the hash of what they held */
  dirty: Record<string, string>;
}

/** Bigger files count by their size and time: a signature must not wait for gigabytes */
const MAX_HASHED = 32 * 1024 * 1024;

const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** What a file holds, in a few letters; 'gone' when it is not there */
async function fileHash(file: string): Promise<string> {
  if (onMachine(file)) {
    const text = await textOf(file);
    return text === undefined ? 'gone' : text === null ? 'not text' : sha(text);
  }
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return `link ${fs.readlinkSync(file)}`;
    if (!st.isFile()) return 'no file';
    if (st.size > MAX_HASHED) return `${st.size} ${st.mtimeMs}`;
    return sha(fs.readFileSync(file));
  } catch {
    return 'gone';
  }
}

export async function markProject(cwd: string): Promise<ProjectMark> {
  const top = await gitTop(cwd).catch(() => null);
  if (!top) return { dirty: {} };
  const head = await quiet(['rev-parse', '--verify', 'HEAD'], top);
  const files = await gitChangedFiles(top).catch(() => []);
  return { ...(head ? { head } : {}), dirty: Object.fromEntries(await Promise.all(files.map(async (f) => [f.abs, await fileHash(f.abs)] as const))) };
}

/**
 * The files changed since the mark, by their whole path with the hash of what they hold now, sorted. `also`: files known
 * to be changed another way (by the agents' own file tools: git may ignore them, or there is none).
 */
export async function changedSince(cwd: string, mark: ProjectMark, also: Iterable<string> = []): Promise<Record<string, string>> {
  const files = new Set(also);
  const top = await gitTop(cwd).catch(() => null);
  if (top) {
    for (const f of await gitChangedFiles(top).catch(() => [])) files.add(f.abs);
    if (mark.head) for (const rel of ((await quiet(['diff', '--name-only', '--no-renames', '-z', mark.head, 'HEAD', '--'], top)) ?? '').split('\0')) if (rel) files.add(path.join(top, rel));
  }
  const out: Record<string, string> = {};
  for (const f of [...files].sort()) {
    const hash = await fileHash(f);
    if (mark.dirty[f] !== hash) out[f] = hash;
  }
  return out;
}
