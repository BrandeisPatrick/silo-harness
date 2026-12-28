// The audit log of this process: notes become lines (when, who, which part of Silo) and are written at once, a moment
// after what they tell of. A write that fails never stops anything: the lines wait and are tried again, the user is told
// once, and what had to be given up is counted in a line of its own.

import fs from 'node:fs';
import os from 'node:os';
import type { AuditNote, AuditSource } from '../../shared/records';
import { appendToFile, appendToLog } from './audit-file';
import { BUSY_MS, untilWritten } from './lock';

/** It could not be written: a full disk is not empty at once */
const AGAIN_MS = 5000;
/** How many lines wait at most while nothing can be written */
const MOST = 5000;

export interface AuditLogOptions {
  dir: string;
  /** Silo's version */
  app: string;
  source: AuditSource;
  /** The log is on (audit-on.ts) */
  on: () => boolean;
  /** Told once, when lines could not be written */
  tell: (problem: string) => void;
  /** A file that gets every line too, whatever the setting says (`silo run --audit <file>`) */
  copy?: string;
  now?: () => Date;
}

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const userName = (): string => {
  try {
    return os.userInfo().username;
  } catch {
    return '';
  }
};

/** The note without the fields nobody filled in: they would only make the line longer */
const filled = (n: AuditNote): AuditNote => Object.fromEntries(Object.entries(n).filter(([, v]) => v !== undefined && v !== '')) as unknown as AuditNote;

export class AuditLog {
  private waiting: object[] = [];
  private lost = 0;
  private told = false;
  private soon = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly user = userName();

  constructor(private readonly o: AuditLogOptions) {
    // (asked for by name: a path that does not work is said before the run starts)
    if (o.copy) fs.closeSync(fs.openSync(o.copy, 'a', 0o600));
  }

  /** Adds a line. It never throws and never waits. `always`: also when the log is off now (it is what turned it off) */
  note(n: AuditNote, always = false): void {
    const line = { time: this.now().toISOString(), user: this.user, app: this.o.app, source: this.o.source, ...filled(n) };
    if (this.o.copy) {
      try {
        appendToFile(this.o.copy, [line]);
      } catch (err) {
        this.problem(err);
      }
    }
    if (!always && !this.o.on()) return;
    this.waiting.push(line);
    if (this.waiting.length > MOST) this.lost += this.waiting.splice(0, this.waiting.length - MOST).length;
    if (this.soon || this.timer) return;
    this.soon = true;
    // Several lines of one moment are one write
    queueMicrotask(() => {
      this.soon = false;
      this.write();
    });
  }

  /** Adds a line before it returns, also when the log is off. False: it could not be written now (it still waits to be) */
  noteNow(n: AuditNote): boolean {
    this.note(n, true);
    let how = 'busy';
    untilWritten(() => (how = this.write()) !== 'busy');
    return how === 'done';
  }

  /** The process ends: writes what waits, and waits for another one that is writing */
  close(): void {
    untilWritten(() => this.write() !== 'busy');
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private now(): Date {
    return this.o.now?.() ?? new Date();
  }

  private write(): 'done' | 'busy' | 'failed' {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.waiting.length) return 'done';
    const lines = this.lost ? [{ time: this.now().toISOString(), user: this.user, app: this.o.app, source: this.o.source, event: 'lost', count: { lines: this.lost } }, ...this.waiting] : this.waiting;
    try {
      if (!appendToLog(this.o.dir, lines, this.now())) return this.later(BUSY_MS, 'busy');
      this.waiting = [];
      this.lost = 0;
      return 'done';
    } catch (err) {
      this.problem(err);
      return this.later(AGAIN_MS, 'failed');
    }
  }

  private later(ms: number, why: 'busy' | 'failed'): 'busy' | 'failed' {
    this.timer = setTimeout(() => this.write(), ms);
    this.timer.unref?.();
    return why;
  }

  private problem(err: unknown): void {
    if (this.told) return;
    this.told = true;
    console.warn('[audit] could not be written:', words(err));
    this.o.tell(`The audit log could not be written: ${words(err)}. Silo keeps trying, and the work goes on without it.`);
  }
}
