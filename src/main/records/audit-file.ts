// The audit log's files: <dir>/<YYYY-MM-DD>.jsonl, one JSON object a line, days in UTC, readable by you only. Lines are
// only ever added, and each carries the SHA-256 of the line before it, across the days: a line changed, taken out or put
// in later shows. That tells of tampering and does not prevent it: whoever can write the files can work out new hashes.
//
// Several processes write here at once, so a line is added under a lock (lock.ts): the hash it carries has to be the last
// line's.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { locked } from './lock';

const DAY = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
/** A line is a few hundred bytes; the last one is looked for in this much of the file's end */
const TAIL = 256 * 1024;

/** Where the log is, in the app's data folder */
export const auditDir = (dataDir: string): string => path.join(dataDir, 'audit');

export const hashOf = (line: string): string => createHash('sha256').update(line, 'utf8').digest('hex');

/** The files of the days there are, oldest first */
export function dayFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((n) => DAY.test(n)).sort();
  } catch {
    return [];
  }
}

/** The hash of the last line of the newest of these days that has one; '' when none has */
export function endOf(dir: string, days: readonly string[]): string {
  for (const day of [...days].reverse()) {
    const last = lastLine(path.join(dir, day));
    if (last) return last.hash;
  }
  return '';
}

/** How long each file was and the hash of its last line after this process wrote it: good as long as it is that long */
const wrote = new Map<string, { size: number; hash: string }>();

/** The hash of a file's last line, and whether a line break ends it (a crash in the middle of a write leaves none); null: no lines */
function lastLine(file: string): { hash: string; whole: boolean } | null {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    const { size } = fs.fstatSync(fd);
    if (!size) return null;
    const mine = wrote.get(file);
    if (mine?.size === size) return { hash: mine.hash, whole: true };
    const buf = Buffer.alloc(Math.min(size, TAIL));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    const whole = buf[buf.length - 1] === 10;
    const text = buf.subarray(0, whole ? buf.length - 1 : buf.length);
    return { hash: hashOf(text.subarray(text.lastIndexOf(10) + 1).toString('utf8')), whole };
  } finally {
    fs.closeSync(fd);
  }
}

/** Adds lines to one file, each with the hash of the one before it; `first`: what the first line of a new file carries */
function append(file: string, lines: readonly object[], first: () => string): void {
  const last = lastLine(file);
  let prev = last ? last.hash : first();
  let text = last && !last.whole ? '\n' : '';
  for (const line of lines) {
    const one = JSON.stringify({ ...line, prev });
    text += `${one}\n`;
    prev = hashOf(one);
  }
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    fs.writeSync(fd, text);
    wrote.set(file, { size: fs.fstatSync(fd).size, hash: prev });
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Adds lines to today's file of the log in `dir`. False: another process is writing, try again. Throws when it cannot be
 * written.
 */
export function appendToLog(dir: string, lines: readonly object[], now = new Date()): boolean {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return locked(path.join(dir, '.lock'), () => {
    const today = `${now.toISOString().slice(0, 10)}.jsonl`;
    append(path.join(dir, today), lines, () => endOf(dir, dayFiles(dir).filter((d) => d < today)));
  });
}

/** Adds lines to one file with a chain of its own (`silo run --audit <file>`) */
export function appendToFile(file: string, lines: readonly object[]): void {
  append(file, lines, () => '');
}

/** A line that is not what the one after it says it was, or that cannot be read */
export interface Broken {
  file: string;
  /** Counted from 1 */
  line: number;
  why: string;
}

/**
 * Reads the days, oldest first, and checks each line against the one before it. When the first line there is names one
 * before it, only the line that `retention.auditDays` left when it removed that one explains it. That line also has the
 * gaps that were in what it removed: they do not go for their age.
 */
export function readLog(dir: string, each: (line: Record<string, unknown>) => void): Broken[] {
  const broken: Broken[] = [];
  let before: string | null = null;
  /** Where the log begins now, and the hash of what came before it */
  let start: { file: string; prev: unknown } | null = null;
  const cuts = new Set<unknown>();
  for (const file of dayFiles(dir)) {
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    lines.forEach((raw, i) => {
      let line: unknown;
      try {
        line = JSON.parse(raw);
      } catch {
        line = null;
      }
      if (!line || typeof line !== 'object') broken.push({ file, line: i + 1, why: 'it is not a whole line' });
      else {
        const { prev, event, cut, count } = line as { prev?: unknown; event?: unknown; cut?: unknown; count?: { gaps?: unknown } };
        if (event === 'retention' && cut) cuts.add(cut);
        if (event === 'retention' && count?.gaps) broken.push({ file, line: i + 1, why: `in the days that went for their age here, lines had been changed or were missing already (${String(count.gaps)} ${count.gaps === 1 ? 'place' : 'places'})` });
        if (before === null) start = { file, prev };
        else if (prev !== hashOf(before)) broken.push({ file, line: i + 1, why: 'the line before it was changed, or lines between them are missing' });
        each(line as Record<string, unknown>);
      }
      before = raw;
    });
  }
  const first = start as { file: string; prev: unknown } | null;
  if (first && first.prev !== '' && !cuts.has(first.prev)) broken.unshift({ file: first.file, line: 1, why: 'lines before it are missing, and no line says that they went for their age' });
  return broken;
}
