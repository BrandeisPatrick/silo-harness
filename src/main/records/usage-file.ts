// What the model calls of a day came to, in <data folder>/usage/<YYYY-MM-DD>.json (the day where the computer is): a sum
// for each project, cost code, model and purpose. Added to as calls are counted, so a deleted session or a changed price
// does not change the past. Numbers, folders and model names only.

import fs from 'node:fs';
import path from 'node:path';
import type { UsageGroup, UsageKeys, UsageRow, UsageSum } from '../../shared/records';
import { isRecord, writeJsonAtomic } from '../platform';
import { locked } from './lock';

const DAY = /^(\d{4}-\d{2}-\d{2})\.json$/;
const SUMS = ['calls', 'unpriced', 'input', 'cacheRead', 'cacheWrite', 'output', 'usd'] as const;

export const usageDir = (dataDir: string): string => path.join(dataDir, 'usage');

export const noUsage = (): UsageSum => ({ calls: 0, unpriced: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 });
export function addUsage(to: UsageSum, more: UsageSum): void {
  for (const k of SUMS) to[k] += more[k];
}

/** The rows summed by these keys, those that cost most first (days in their order) */
export function usageBy(rows: readonly UsageRow[], keys: readonly (keyof UsageKeys)[]): UsageGroup[] {
  const sums = new Map<string, UsageGroup>();
  for (const row of rows) {
    const id = JSON.stringify(keys.map((k) => row[k]));
    let sum = sums.get(id);
    if (!sum) sums.set(id, (sum = { ...Object.fromEntries(keys.map((k) => [k, row[k]])), ...noUsage() }));
    addUsage(sum, row);
  }
  const tokens = (g: UsageGroup) => g.input + g.cacheRead + g.cacheWrite + g.output;
  return [...sums.values()].sort((a, b) => (a.day ?? '').localeCompare(b.day ?? '') || b.usd - a.usd || tokens(b) - tokens(a));
}

const FIELDS = ['project', 'code', 'model', 'purpose'] as const;

/** A day's rows; null: there is a file, and it cannot be read */
function readDay(dir: string, day: string): UsageRow[] | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, `${day}.json`), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
  try {
    const { rows } = JSON.parse(text) as { rows?: unknown };
    if (!Array.isArray(rows)) return null;
    return rows.filter(isRecord).map((r) => {
      const sums = Object.fromEntries(SUMS.map((k) => [k, typeof r[k] === 'number' && Number.isFinite(r[k]) ? r[k] : 0]));
      return { day, ...Object.fromEntries(FIELDS.map((k) => [k, String(r[k] ?? '')])), ...sums } as unknown as UsageRow;
    });
  } catch {
    return null;
  }
}

/** Adds rows to the files of their days. False: another process is writing, try again. Throws when it cannot be written. */
export function addToDays(dir: string, rows: readonly UsageRow[]): boolean {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return locked(path.join(dir, '.lock'), () => {
    for (const day of new Set(rows.map((r) => r.day))) {
      const file = path.join(dir, `${day}.json`);
      const before = readDay(dir, day);
      // (somebody edited it by hand, say: set aside rather than lost)
      if (!before) fs.renameSync(file, path.join(dir, `${day}.unreadable-${Date.now()}`));
      const sums = usageBy([...(before ?? []), ...rows.filter((r) => r.day === day)], FIELDS);
      writeJsonAtomic(file, { rows: sums.map(({ code, ...r }) => (code ? { code, ...r } : r)) }, { mode: 0o600 });
    }
  });
}

/** One that addToDays set aside */
const ASIDE = /^(\d{4}-\d{2}-\d{2})\.unreadable-\d+$/;

function names(dir: string): string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    // (no call was ever counted)
    return [];
  }
}

/** The files of the days from `since` on that cannot be read, those set aside too: what they counted is in no sum */
export function unreadUsage(dir: string, since: string): string[] {
  return names(dir).filter((n) => {
    const day = DAY.exec(n)?.[1];
    return day ? day >= since && !readDay(dir, day) : (ASIDE.exec(n)?.[1] ?? '') >= since;
  });
}

/** The rows of the days from `since` on (2026-12-25), oldest first */
export function readUsage(dir: string, since: string): UsageRow[] {
  return names(dir)
    .flatMap((n) => DAY.exec(n)?.[1] ?? [])
    .filter((day) => day >= since)
    .flatMap((day) => readDay(dir, day) ?? []);
}
