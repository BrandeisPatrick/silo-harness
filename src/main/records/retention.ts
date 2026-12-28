// How long things are kept (`retention` in your own settings.json, docs/records.md). Nothing set, nothing goes, as ever.
// What is old goes shortly after the app opens and once a day; `silo run` and `silo acp` do it as they begin, for the
// runs and the log: the sessions and their trash are the app's. Each part is removed by the module it belongs to; here is
// when, and the one line about it in the audit log.

import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../../shared/types';
import type { App, AuditService, FlowsService, GoneRun, HistoryService } from '../app';
import { auditDir, dayFiles, endOf, readLog } from './audit-file';
import { keptLogs } from './kept-logs';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The window, the flows and the MCP servers come first */
const FIRST_MS = 15_000;

/** What is kept, in days. Every reader asks here. (How long the trash is kept is `historyTrashDays`, which `trashDays` sets too: config/settings-file.ts) */
export const retentionOf = (cfg: Pick<AppConfig, 'retention'>): NonNullable<AppConfig['retention']> => cfg.retention ?? {};

/** How many runs are kept: the usual number, or with `runsDays` all of those days */
export const mostRuns = (cfg: Pick<AppConfig, 'retention'>, usual: number): number => (retentionOf(cfg).runsDays ? Infinity : usual);

const RUN = /^\d{8}-\d{6}-[0-9a-f]{4,7}$/;
const EDITOR_SESSION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** When something in the folder last changed (a run that goes on writes in it) */
function lastChange(dir: string): number {
  let last = 0;
  for (const p of [dir, ...fs.readdirSync(dir).map((n) => path.join(dir, n))]) last = Math.max(last, fs.statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  return last;
}

function removeFolders(root: string, name: RegExp, before: number): number {
  let gone = 0;
  let names: string[] = [];
  try {
    names = fs.readdirSync(root).filter((n) => name.test(n));
  } catch {
    /* there is none */
  }
  for (const n of names) {
    try {
      if (lastChange(path.join(root, n)) >= before) continue;
      fs.rmSync(path.join(root, n), { recursive: true, force: true });
      gone++;
    } catch {
      /* another process is at it */
    }
  }
  return gone;
}

/**
 * The log's days older than that. The newest stays whatever its age: the next line carries the hash of its last one. Where
 * the log is cut is written into it first: without that line it would look as if somebody had taken them. So are the gaps
 * that a check still finds in them (or a line of an earlier cut tells of): afterwards none would.
 */
function removeDays(app: App, before: number): number {
  const dir = auditDir(app.userData);
  const first = new Date(before).toISOString().slice(0, 10);
  const old = dayFiles(dir).slice(0, -1).filter((f) => f.slice(0, 10) < first);
  if (!old.length) return 0;
  const gaps = readLog(dir, () => {}).filter((b) => old.includes(b.file)).length;
  if (!app.service<AuditService>('audit')?.noteNow({ event: 'retention', by: 'settings', count: { days: old.length, ...(gaps ? { gaps } : {}) }, cut: endOf(dir, old) })) return 0;
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return old.length;
}

/** The logs of removed spaces (kept-logs.ts) whose last day is older than that, each whole */
function removeKept(app: App, before: number): number {
  const first = new Date(before).toISOString().slice(0, 10);
  let gone = 0;
  for (const { space, folder, days } of keptLogs(app.userData)) {
    if ((dayFiles(folder).at(-1) ?? '') >= first) continue;
    const gaps = readLog(folder, () => {}).length;
    if (!app.service<AuditService>('audit')?.noteNow({ event: 'retention', by: 'settings', target: space, folder: path.basename(folder), count: { days, ...(gaps ? { gaps } : {}) } })) continue;
    fs.rmSync(folder, { recursive: true, force: true });
    gone += days;
  }
  return gone;
}

/** The sessions it deletes have one line together, not one each */
let atWork = false;
export const retentionAtWork = (): boolean => atWork;

/** The audit log names each run of a flow that goes, and whether somebody signed in it: a number alone answers no question later. `why`: "older than 30 days" */
export const sayGone = (app: App, why: string) => (run: GoneRun): void =>
  app.service<AuditService>('audit')?.note({ event: 'retention', by: 'settings', run: run.id, folder: run.folder, target: run.flow, plugin: run.plugin, change: run.signed, reason: why });

/** Removes what is older than the settings keep, and says how much went */
export function applyRetention(app: App, now = Date.now()): Record<string, number> {
  const { sessionsDays, auditDays, runsDays } = retentionOf(app.config());
  const ago = (days: number): number => now - days * DAY_MS;
  const count: Record<string, number> = {};
  const add = (what: string, n = 0): void => {
    if (n) count[what] = (count[what] ?? 0) + n;
  };
  const step = (what: string, remove: () => void): void => {
    try {
      remove();
    } catch (err) {
      console.warn(`[retention] ${what}:`, err);
    }
  };
  step('sessions', () => {
    atWork = true;
    try {
      const gone = app.service<HistoryService>('history')?.expire(sessionsDays ? ago(sessionsDays) : undefined);
      add('sessions', gone?.sessions);
      add('trash', gone?.trash);
    } finally {
      atWork = false;
    }
  });
  if (runsDays) {
    step('runs', () => add('runs', removeFolders(path.join(app.userData, 'runs'), RUN, ago(runsDays))));
    step('results of cases', () => add('runs', removeFolders(path.join(app.userData, 'runs', 'cases'), RUN, ago(runsDays))));
    step('editor sessions', () => add('runs', removeFolders(path.join(app.userData, 'editor'), EDITOR_SESSION, ago(runsDays))));
    step('runs of flows', () => add('runs', app.service<FlowsService>('flows')?.expire(ago(runsDays), sayGone(app, `older than ${runsDays} ${runsDays === 1 ? 'day' : 'days'}`))));
  }
  if (Object.keys(count).length) app.service<AuditService>('audit')?.note({ event: 'retention', by: 'settings', count: { ...count } });
  // (this has a line of its own: removeDays)
  if (auditDays) step('the audit log', () => add('days', removeDays(app, ago(auditDays)) + removeKept(app, ago(auditDays))));
  return count;
}

/** The app: shortly after it opens, and once a day */
export function keepWithin(app: App, firstMs = FIRST_MS): void {
  const first = setTimeout(() => applyRetention(app), firstMs);
  const daily = setInterval(() => applyRetention(app), DAY_MS);
  first.unref?.();
  daily.unref?.();
  app.onQuit(() => {
    clearTimeout(first);
    clearInterval(daily);
  });
}
