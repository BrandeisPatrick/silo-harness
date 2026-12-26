// What the spaces came to in a month (`silo space cost`), for a person who bills each customer: the dollars and tokens of
// the usage totals and the runs of the audit log, read from each space's own data folder. Nothing is counted for it.

import fs from 'node:fs';
import path from 'node:path';
import type { AuditLine, UsageSum } from '../../shared/records';
import { auditDir, dayFiles } from './audit-file';
import { addUsage, noUsage, readUsage, unreadUsage, usageDir } from './usage-file';
import { localDay } from './when';

export interface MonthCost extends UsageSum {
  /** Runs somebody or something started, sub-sessions left out; null when no audit log of that month is there to say */
  runs: number | null;
  /** Usage files that cannot be read: what they counted is missing here */
  unread: string[];
}

/** 2026-12, or the month it is now without a text; null: not a month */
export function monthOf(text: string | undefined, now = new Date()): string | null {
  if (text === undefined) return localDay(now).slice(0, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(text.trim()) ? text.trim() : null;
}

/** `month` as monthOf gives it; its days are those where the computer is, as in the usage totals */
export function monthCost(dataDir: string, month: string): MonthCost {
  const [first, last] = [`${month}-01`, `${month}-31`];
  const usage = usageDir(dataDir);
  const sum = noUsage();
  for (const row of readUsage(usage, first)) if (row.day <= last) addUsage(sum, row);
  const unread = unreadUsage(usage, first).filter((n) => n.slice(0, 10) <= last);

  const [y, m] = month.split('-').map(Number);
  // (the log's days are in UTC: one more on each side, and each line is asked for its own)
  const near = [new Date(Date.UTC(y, m - 1, 0)), new Date(Date.UTC(y, m, 1))].map((d) => d.toISOString().slice(0, 10));
  const log = auditDir(dataDir);
  let lines = 0;
  let runs = 0;
  for (const file of dayFiles(log).filter((f) => f.slice(0, 10) >= near[0] && f.slice(0, 10) <= near[1])) {
    for (const text of fs.readFileSync(path.join(log, file), 'utf8').split('\n')) {
      let line: Partial<AuditLine> | null = null;
      try {
        line = JSON.parse(text) as Partial<AuditLine> | null;
      } catch {
        // (`silo audit` says so)
      }
      if (!line?.time || localDay(new Date(line.time)).slice(0, 7) !== month) continue;
      lines++;
      if (line.event === 'run.start' && !line.parent) runs++;
    }
  }
  return { ...sum, runs: lines ? runs : null, unread: unread.map((n) => path.join(usage, n)) };
}
