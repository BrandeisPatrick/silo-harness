// Which files a session read, and what each held at that moment: a flow writes it into the record of its run
// (docs/flows.md). The hash is of the whole file, also when only a part of it was shown, so it can be held against a copy
// of the file; it is made from what was in memory anyway, and only for a session somebody listens to.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { Shown } from '../office';
import { leadsToSecret } from '../permissions';
import { localPart } from '../platform';

export interface FileRead {
  /** Its whole path, as the session has it */
  file: string;
  /** Not there for one that may hold keys (`secret`): with the hash anybody could try passwords on it */
  sha256?: string;
  secret?: true;
  bytes: number;
  /** Which part of it was shown: "lines 1 to 400 of 5200"; none: all of it */
  part?: string;
  /** Not opened by the agent: its message carried it (@ in the text), or it is the agent's own file or a skill's */
  as?: 'attached' | 'agent' | 'skill';
}

const listeners = new Map<string, (r: FileRead) => void>();

/** Hears of each file the session reads from now on. One at a time: a session is at work on one step */
export function hearReads(sessionId: string, cb: (r: FileRead) => void): () => void {
  listeners.set(sessionId, cb);
  return () => void (listeners.get(sessionId) === cb && listeners.delete(sessionId));
}

export function fileRead(file: string, data: Buffer, more: Pick<FileRead, 'part' | 'as'> = {}): FileRead {
  const at = localPart(file);
  const secret = leadsToSecret(at, '/', at);
  return { file, ...(secret ? { secret: true as const } : { sha256: createHash('sha256').update(data).digest('hex') }), bytes: data.length, ...(more.part ? { part: more.part } : {}), ...(more.as ? { as: more.as } : {}) };
}

/** `data`: all of the file, as it was read */
export function wasRead(sessionId: string, file: string, data: Buffer | undefined, more?: Pick<FileRead, 'part' | 'as'>): void {
  const cb = data && listeners.get(sessionId);
  if (cb) cb(fileRead(file, data, more));
}

/** One the app read into what a session is told (an agent's file, a skill's), by what it holds now; null: it cannot be read */
export function readFor(file: string, as: 'agent' | 'skill'): FileRead | null {
  try {
    return fileRead(file, fs.readFileSync(file), { as });
  } catch {
    return null;
  }
}

/** The same for a skill the session loads by itself */
export function skillRead(sessionId: string, file: string): void {
  const r = listeners.has(sessionId) ? readFor(file, 'skill') : null;
  if (r) listeners.get(sessionId)!(r);
}

/** "lines 1 to 40 of 120"; '' when it was all of it. `kind`: what is counted */
export const partOf = (kind: string, from: number, to: number, of: number): string => (from <= 1 && to >= of ? '' : `${kind} ${from} to ${to} of ${of}`);

/** The same of a document: "Rules: rows 1 to 40 of 120" */
export const partsOf = (kind: string, shown: readonly Shown[]): string =>
  shown
    .filter((s) => s.to > 0)
    .map((s) => ({ s, part: partOf(kind, s.from, s.to, s.of) }))
    .map(({ s, part }) => [s.name, part].filter(Boolean).join(': '))
    .filter(Boolean)
    .join(', ');
