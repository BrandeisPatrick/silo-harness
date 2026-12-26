// Counts the model calls of an app into the day's sums (usage-file.ts): each call a session is charged for tells its tokens
// and price on the session's stream (providers/cost.ts), whatever it was for.

import type { CallRecord } from '../../shared/history';
import type { UsageKeys, UsageRow, UsageSum, UsageTotals } from '../../shared/records';
import type { App } from '../app';
import { currentSpace, projectFolder } from '../platform';
import { BUSY_MS, untilWritten } from './lock';
import { addToDays, addUsage, noUsage, readUsage, unreadUsage, usageBy, usageDir } from './usage-file';
import { localDay } from './when';

/** The calls of a moment are one write */
const SOON_MS = 1000;
/** It could not be written: a full disk is not empty at once */
const AGAIN_MS = 30_000;

function sumOf(c: CallRecord): UsageSum {
  const cacheRead = Math.min(c.cacheReadTokens ?? 0, c.promptTokens);
  const cacheWrite = Math.min(c.cacheWriteTokens ?? 0, c.promptTokens - cacheRead);
  return { calls: 1, unpriced: c.usd === undefined ? 1 : 0, input: c.promptTokens - cacheRead - cacheWrite, cacheRead, cacheWrite, output: c.completionTokens, usd: c.usd ?? 0 };
}

export class UsageCounter {
  private waiting: UsageRow[] = [];
  private timer: NodeJS.Timeout | null = null;
  private told = false;

  constructor(
    private readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  count(call: CallRecord, where: { project: string; code?: string }): void {
    const keys: UsageKeys = { day: localDay(this.now()), project: where.project, code: where.code ?? '', model: call.model, purpose: call.for };
    const same = this.waiting.find((r) => r.day === keys.day && r.project === keys.project && r.code === keys.code && r.model === keys.model && r.purpose === keys.purpose);
    if (same) addUsage(same, sumOf(call));
    else this.waiting.push({ ...keys, ...sumOf(call) });
    this.timer ??= this.later(SOON_MS);
  }

  /** Writes what waits; false: another process is writing */
  private write(): boolean {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.waiting.length) return true;
    try {
      if (!addToDays(this.dir, this.waiting)) {
        this.timer = this.later(BUSY_MS);
        return false;
      }
      this.waiting = [];
    } catch (err) {
      if (!this.told) console.warn('[usage] could not be written:', err);
      this.told = true;
      this.timer = this.later(AGAIN_MS);
    }
    return true;
  }

  private later(ms: number): NodeJS.Timeout {
    const t = setTimeout(() => this.write(), ms);
    t.unref?.();
    return t;
  }

  /** The files as they are with every call so far in them */
  flush(): void {
    untilWritten(() => this.write());
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The day that begins the last `days` days, today being one of them */
export function firstDay(days: number, now = new Date()): string {
  return localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(1, Math.min(Math.floor(days) || 1, 3660)) + 1));
}

export function usageTotals(dir: string, days: number): UsageTotals {
  const since = firstDay(days);
  const rows = readUsage(dir, since);
  const all = noUsage();
  for (const r of rows) addUsage(all, r);
  const unread = unreadUsage(dir, since);
  const space = currentSpace()?.name;
  return { ...(unread.length ? { unread } : {}), ...(space ? { space } : {}), since, all, byProject: usageBy(rows, ['project', 'code']), byModel: usageBy(rows, ['model']) };
}

/** `project`: whose the calls are, when the app works in a copy of it. Returns what writes the calls of the last moment at once */
export function countUsage(app: App, project?: string): () => void {
  const dir = usageDir(app.userData);
  const counter = new UsageCounter(dir);
  const off = app.events.on((id, ev) => {
    if (ev.type !== 'cost' || !ev.call) return;
    const cfg = app.configFor(id);
    counter.count(ev.call, { project: projectFolder(project ?? app.store.get(id)?.cwd ?? cfg.workingDirectory), code: cfg.costCode });
  });
  app.rpc.handle('usage.totals', (days) => {
    counter.flush();
    return usageTotals(dir, Number(days));
  });
  app.onQuit(() => {
    off();
    counter.flush();
  });
  return () => counter.flush();
}
