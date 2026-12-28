// What the sessions of another process wrote: the app reads it of a run of `silo run`, and a command of the app and of
// the other commands. Their files are only read. The line about a write is on the disk before the write itself
// (checkpoints.ts), so what is missing here is a write nobody can be named for, never one that is somebody else's.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Written } from '../workspace';
import { NOTES, type Session } from './sessions';

/** A session as far as it says who wrote a file */
export type Writer = Pick<Session, 'id' | 'title' | 'parentId' | 'forkedFrom' | 'flow'> & { changes?: Record<string, { log?: Written[] }> };

/** Files are dated a little coarser than the clock on some disks */
const COARSE_MS = 2000;

/** What was read last, by file: a chat of days is long, and most of them did not change since */
const known = new Map<string, { key: string; writer: Writer }>();

const text = (file: string): Promise<string> => fs.readFile(file, 'utf8').catch(() => '');
const dated = async (file: string): Promise<{ at: number; key: string }> => {
  const st = await fs.stat(file).catch(() => null);
  return { at: st?.mtimeMs ?? 0, key: st ? `${st.mtimeMs}:${st.size}` : '' };
};

async function read(dir: string, id: string): Promise<Writer> {
  // (the notes first: once the session is saved it holds them, and they go)
  const notes = (await text(path.join(dir, id + NOTES))).split('\n');
  const writer: Writer = { id, title: '' };
  try {
    const { title, parentId, forkedFrom, flow, changes } = JSON.parse(await text(path.join(dir, `${id}.json`))) as Session;
    Object.assign(writer, { title, parentId, forkedFrom, flow, changes: Object.fromEntries(Object.entries(changes ?? {}).map(([file, { log }]) => [file, { log }])) });
  } catch {
    /* not saved yet: its notes are all there is */
  }
  for (const line of notes) {
    try {
      const n = JSON.parse(line) as { file: string; at?: number; over: Written[1]; wrote: Written[2] };
      if (typeof n.file !== 'string' || n.at === undefined) continue;
      const of = ((writer.changes ??= {})[n.file] ??= {});
      if (!of.log?.some(([at, , wrote]) => at === n.at && wrote === n.wrote)) of.log = [...(of.log ?? []), [n.at, n.over, n.wrote]];
    } catch {
      /* the end of the file, or a line that is being written */
    }
  }
  return writer;
}

/** The sessions kept in `dir` that may have written something since then */
export async function writersIn(dir: string, since: number): Promise<Writer[]> {
  const names = await fs.readdir(dir).catch((): string[] => []);
  const ids = new Set(names.flatMap((f) => (f.endsWith(NOTES) ? [f.slice(0, -NOTES.length)] : f.endsWith('.json') ? [f.slice(0, -'.json'.length)] : [])));
  const out: Writer[] = [];
  for (const id of ids) {
    const file = path.join(dir, `${id}.json`);
    const [saved, noted] = await Promise.all([dated(file), dated(path.join(dir, id + NOTES))]);
    if (Math.max(saved.at, noted.at) < since - COARSE_MS) continue;
    const key = `${saved.key} ${noted.key}`;
    let had = known.get(file);
    if (had?.key !== key) {
      had = { key, writer: await read(dir, id) };
      known.set(file, had);
      if (known.size > 500) known.delete(known.keys().next().value!);
    }
    out.push(had.writer);
  }
  return out;
}
