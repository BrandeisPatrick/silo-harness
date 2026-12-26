// The audit logs of spaces that were removed, where an organisation keeps the log on (docs/records.md). Each is a folder
// beside your own days, <data folder>/audit/spaces/<name>-<day>/, with the files as they were in the space. Your own log
// has a line with the hash of its last line, so what was cut off its end, or the whole of it, is missed too.

import fs from 'node:fs';
import path from 'node:path';
import type { AuditLine } from '../../shared/records';
import { auditDir, type Broken, dayFiles, endOf, readLog } from './audit-file';
import { BUSY_MS, locked, untilWritten } from './lock';

/** Beside the days of your own log */
export const KEPT = 'spaces';
/** The `change` of the line in your own log that says where one went */
export const LOG_KEPT = 'log kept';
/** Another process may be writing a line into it: so long */
const WAIT_MS = 250 * BUSY_MS;

export interface KeptLog {
  space: string;
  /** The day it was removed (UTC) */
  removed: string;
  folder: string;
  /** How many days of it there are */
  days: number;
}

const NAME = /^([A-Za-z0-9].*)-(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/;
const order = (folder: string): string => {
  const [, , day, n] = NAME.exec(path.basename(folder)) ?? [];
  return `${day} ${(n ?? '1').padStart(6, '0')}`;
};

/** Those there are, oldest first */
export function keptLogs(dataDir: string): KeptLog[] {
  const dir = path.join(auditDir(dataDir), KEPT);
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => NAME.test(n));
  } catch {
    /* none */
  }
  return names
    .map((n) => ({ space: NAME.exec(n)![1], removed: NAME.exec(n)![2], folder: path.join(dir, n), days: dayFiles(path.join(dir, n)).length }))
    .sort((a, b) => (order(a.folder) < order(b.folder) ? -1 : 1));
}

/** The one named so: by its folder, or the newest of a space's name */
export const keptLog = (dataDir: string, name: string): KeptLog | undefined => {
  const all = keptLogs(dataDir);
  const is = (s: string): boolean => s.toLowerCase() === name.toLowerCase();
  return all.find((k) => is(path.basename(k.folder))) ?? all.filter((k) => is(k.space)).at(-1);
};

/** Whether all that is in the log in `dir` is in the one in `log` too: then nothing is lost when that takes its place */
const within = (dir: string, log: string): boolean =>
  dayFiles(dir).every((f) => {
    const there = path.join(log, f);
    const text = fs.readFileSync(path.join(dir, f));
    return fs.existsSync(there) && fs.readFileSync(there).subarray(0, text.length).equals(text);
  });

/**
 * Copies the log in the data folder `from` of a space to where it is kept, and reads it back; null when it has none. The
 * space goes only after that. `before`: the folder an earlier try put it in, which gets what was written since. Throws
 * when it is not there whole.
 */
export function keepLog(space: string, from: string, dataDir: string, before?: string, now = new Date()): { days: number; movedTo: string; lastLine: string } | null {
  const log = auditDir(from);
  if (!dayFiles(log).length) return null;
  const all = path.join(auditDir(dataDir), KEPT);
  fs.mkdirSync(all, { recursive: true, mode: 0o700 });
  let to = before && path.dirname(before) === all && NAME.exec(path.basename(before))?.[1] === space && within(before, log) ? before : '';
  for (let n = 1; !to; n++) {
    const name = path.join(all, `${space}-${now.toISOString().slice(0, 10)}${n > 1 ? `-${n}` : ''}`);
    if (!fs.existsSync(name)) to = name;
  }
  const part = path.join(all, `.${path.basename(to)}`);
  let lastLine = '';
  let days = 0;
  const copy = (): void => {
    fs.rmSync(part, { recursive: true, force: true });
    fs.mkdirSync(part, { mode: 0o700 });
    const files = dayFiles(log);
    for (const f of files) {
      const text = fs.readFileSync(path.join(log, f));
      fs.writeFileSync(path.join(part, f), text, { mode: 0o600, flush: true });
      if (!fs.readFileSync(path.join(part, f)).equals(text)) throw new Error(`${f} is not what was written`);
    }
    days = files.length;
    lastLine = endOf(part, files);
    // (the space still has all of it)
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(part, to);
  };
  if (!untilWritten(() => locked(path.join(log, '.lock'), copy), WAIT_MS)) throw new Error('something is writing in it');
  return { days, movedTo: to, lastLine };
}

/** What is wrong with the logs that are kept, by their own lines and by those of your log that say where they went */
export function checkKept(dataDir: string, own: readonly AuditLine[]): Broken[] {
  const said = new Map<string, string | undefined>();
  for (const l of own) {
    if (l.event === 'space' && l.change === LOG_KEPT && l.folder) said.set(l.folder, l.value);
    if (l.event === 'retention' && l.folder) said.delete(l.folder);
  }
  const broken: Broken[] = [];
  for (const { folder } of keptLogs(dataDir)) {
    const name = path.basename(folder);
    const file = (day: string): string => `${KEPT}/${name}/${day}`;
    broken.push(...readLog(folder, () => {}).map((b) => ({ ...b, file: file(b.file) })));
    const days = dayFiles(folder);
    const last = said.get(name);
    if (last && last !== endOf(folder, days)) broken.push({ file: file(days.at(-1) ?? ''), line: days.length ? fs.readFileSync(path.join(folder, days.at(-1)!), 'utf8').trimEnd().split('\n').length : 1, why: 'the log does not end where it did when its space was removed' });
    said.delete(name);
  }
  for (const name of said.keys()) broken.push({ file: `${KEPT}/${name}`, line: 1, why: 'the log of a removed space is gone, and no line says that it went for its age' });
  return broken;
}
