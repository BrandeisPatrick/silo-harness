// schedules.json: the list, written atomically. A crash mid-write leaves either the old file or the new one,
// never half of one; a file that cannot be read is moved aside (so nothing is silently lost) and the list starts empty.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Schedule } from '../../shared/schedules';
import { readJson, sweepTemps, writeJsonAtomic } from '../json-file';

const VERSION = 1;

export interface StoreIo {
  /** Swappable so tests can simulate a crash between writing the temp file and renaming it */
  rename(from: string, to: string): void;
}

export class ScheduleStore {
  constructor(
    readonly file: string,
    private readonly io: StoreIo = { rename: (a, b) => fs.renameSync(a, b) },
  ) {}

  load(): Schedule[] {
    sweepTemps(this.file);
    try {
      const data = readJson(this.file) as { schedules?: unknown } | undefined;
      if (data === undefined) return [];
      if (!data || !Array.isArray(data.schedules)) throw new Error('no schedules list');
      return data.schedules.filter((s): s is Schedule => !!s && typeof s === 'object' && typeof (s as Schedule).id === 'string');
    } catch (err) {
      const aside = `${this.file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.file, aside);
      } catch {
        /* keep going with an empty list either way */
      }
      console.warn(`[schedules] could not read ${this.file} (kept as ${path.basename(aside)}):`, err);
      return [];
    }
  }

  save(list: Schedule[]): void {
    writeJsonAtomic(this.file, { version: VERSION, schedules: list }, { space: 2, rename: this.io.rename });
  }}
