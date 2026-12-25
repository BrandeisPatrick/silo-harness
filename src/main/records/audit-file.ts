// The audit log's files: <dir>/<YYYY-MM-DD>.jsonl, one JSON object a line, days in UTC, readable by you only. Lines are
// only ever added, and each carries the SHA-256 of the line before it, across the days: a line changed, taken out or put
// in later shows. That tells of tampering and does not prevent it: whoever can write the files can work out new hashes.
//
// Several processes write here at once (the app, a `silo run` of a script, an editor's panel), so a line is added under a
// lock: the hash it carries has to be the last line's. A lock is held for one write; one left by a crash is taken over.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DAY = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
/** A write takes a millisecond: a lock this old belongs to a process that is gone */
const LOCK_STALE_MS = 5000;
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

function lock(file: string): boolean {
  for (let tries = 0; tries < 2; tries++) {
    try {
      fs.closeSync(fs.openSync(file, 'wx', 0o600));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const held = fs.statSync(file, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs < LOCK_STALE_MS) return false;
      fs.rmSync(file, { force: true });
    }
  }
  return false;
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
  const held = path.join(dir, '.lock');
  if (!lock(held)) return false;
  try {
    const today = `${now.toISOString().slice(0, 10)}.jsonl`;
    append(path.join(dir, today), lines, () => {
      const before = dayFiles(dir).filter((d) => d < today);
      for (const day of before.reverse()) {
        const last = lastLine(path.join(dir, day));
        if (last) return last.hash;
      }
      return '';
    });
    return true;
  } finally {
    fs.rmSync(held, { force: true });
  }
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
 * Reads the days, oldest first, and checks each line against the one before it. The first line there is has nothing to be
 * checked against: the days before it may be gone (`retention.auditDays`).
 */
export function readLog(dir: string, each: (line: Record<string, unknown>) => void): Broken[] {
  const broken: Broken[] = [];
  let before: string | null = null;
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
        if (before !== null && (line as { prev?: unknown }).prev !== hashOf(before)) broken.push({ file, line: i + 1, why: 'the line before it was changed, or lines between them are missing' });
        each(line as Record<string, unknown>);
      }
      before = raw;
    });
  }
  return broken;
}
