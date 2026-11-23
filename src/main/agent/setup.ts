// The actions Auto mode's safety check blocked in this app session, for the quiet line's Allow in the chat, the phone
// and Settings → Permissions → Recently blocked. Kept in memory: a block from before the app started cannot be allowed.
// Also what Auto mode learned from the user's answers (agent/learned.ts), kept in <userData>/auto-learned.json, for
// the agents (the 'auto-learned' service) and Settings → Permissions → Auto mode (auto.learned, auto.forget).

import path from 'node:path';
import type { AutoBlock, CheckModelInfo, CheckTestReport, RecentBlock } from '../../shared/auto-mode';
import type { AppConfig } from '../../shared/types';
import { CHECK_TEST_IDS, runCheckTest } from './check-test';
import { classifierTarget } from './classifier';
import { resolveProvider } from '../providers';
import { LearnedStore } from './learned';
import { probeSandbox } from '../permissions';
import type { App } from '../app';
import type { AutoBlocksService } from '../services';
import type { ContextService } from '../services';
import { formatRun } from './perf';

/** How many blocks "Recently blocked" lists. */
export const RECENT_BLOCKS = 20;

/** Keeps the blocks from the agents' events and offers them through the 'auto-blocks' service and the auto.* RPCs. */
export function setupAutoBlocks(app: App): AutoBlocksService {
  const bySession = new Map<string, AutoBlock[]>();
  app.runtime.onEvent((sessionId, ev) => {
    if (ev.type === 'auto_blocked') {
      const list = bySession.get(sessionId) ?? [];
      list.unshift({ ...ev.block });
      bySession.set(sessionId, list);
    } else if (ev.type === 'auto_allowed') {
      const b = bySession.get(sessionId)?.find((x) => x.id === ev.id);
      if (b) b.allowed = true;
    }
  });
  const titled = (b: AutoBlock): RecentBlock => ({ ...b, sessionTitle: app.store.get(b.sessionId)?.title ?? '' });
  const service: AutoBlocksService = {
    list(sessionId) {
      if (sessionId) return (bySession.get(sessionId) ?? []).filter(() => app.store.get(sessionId)).map(titled);
      return [...bySession.entries()]
        .filter(([id]) => app.store.get(id))
        .flatMap(([, list]) => list)
        .sort((a, b) => b.at - a.at)
        .slice(0, RECENT_BLOCKS)
        .map(titled);
    },
    allow(sessionId, id) {
      return app.runtime.allowBlocked(String(sessionId ?? ''), String(id ?? ''));
    },
  };
  app.provide('auto-blocks', service);
  app.rpc.handle('auto.blocked', (sessionId?: string) => service.list(typeof sessionId === 'string' && sessionId ? sessionId : undefined));
  app.rpc.handle('auto.allow', (sessionId, id) => service.allow(sessionId, id));
  const learned = new LearnedStore(path.join(app.userData, 'auto-learned.json'));
  app.provide('auto-learned', learned);
  app.rpc.handle('auto.learned', () => learned.all());
  app.rpc.handle('auto.sandbox', async () => ({ available: (await probeSandbox()) !== null }));
  setupCheckModel(app);
  app.rpc.handle('auto.forget', (id?: unknown) => {
    if (typeof id === 'string' && id) learned.remove(id);
    else learned.clear();
    return learned.all();
  });
  return service;
}

/** What the safety check runs on now (classifierTarget, nothing changed), for Settings → Models. */
export function checkModelInfo(cfg: AppConfig): CheckModelInfo {
  const spec = String(cfg.autoMode?.model ?? '').trim();
  const t = classifierTarget(cfg);
  if (!t) return { spec, none: true, automatic: false, testCount: CHECK_TEST_IDS.length };
  const r = resolveProvider(t.cfg);
  return { spec, none: false, automatic: Boolean(t.candidate), provider: r.name, providerLabel: r.label, model: r.model, testCount: CHECK_TEST_IDS.length };
}

/** auto.checkModel, and "Test as safety check": one run at a time, on a click, with its progress pushed. */
function setupCheckModel(app: App): void {
  let running: AbortController | null = null;
  app.rpc.handle('auto.checkModel', () => checkModelInfo(app.config()));
  app.rpc.handle('auto.checkTest', async (): Promise<CheckTestReport> => {
    if (running) throw new Error('A test is already running.');
    const target = classifierTarget(app.config());
    if (!target) throw new Error("No model can run the check: set the session's model first.");
    const ctl = new AbortController();
    running = ctl;
    const total = CHECK_TEST_IDS.length;
    app.push('auto:check-test', { running: true, done: 0, total });
    try {
      return await runCheckTest(target, { signal: ctl.signal, onProgress: (done) => app.push('auto:check-test', { running: true, done, total }) });
    } finally {
      running = null;
      app.push('auto:check-test', { running: false, done: 0, total });
    }
  });
  app.rpc.handle('auto.checkTestCancel', () => {
    running?.abort();
  });
  app.onQuit(() => running?.abort());
}

// The context breakdown service (what fills the context window), for the Context panel and the context meter.
/** Provides the 'context' service and the context.breakdown RPC. */
export function setupContext(app: App): void {
  const breakdown = (sessionId: string) => {
    if (!app.runtime.get(sessionId)) throw new Error(`No session ${sessionId}`);
    return app.runtime.agentFor(sessionId).contextBreakdown();
  };
  const service: ContextService = { breakdown };
  app.provide('context', service);
  app.rpc.handle('context.breakdown', (sessionId?: string) => breakdown(typeof sessionId === 'string' && sessionId ? sessionId : app.runtime.foregroundId()));
  // The meter's mark and the breakdown's reserve follow the threshold setting (the core only re-sends the estimate for other changes).
  app.onConfig((next, prev) => {
    if (next.compactThreshold === prev.compactThreshold && next.pruneToolResults === prev.pruneToolResults) return;
    const id = app.runtime.foregroundId();
    if (id && app.runtime.get(id)) app.runtime.agentFor(id).emitContext();
  });
}

// /timing: where the last run of the session on screen spent its time (agent/perf.ts), as a note in the window. It
// answers locally and is never sent to the model.
export const NO_TIMING = 'No finished run in this session yet.';

export function setupTiming(app: App): void {
  app.commands.register({
    name: 'timing',
    description: 'Where the last run spent its time',
    source: 'app',
    run: (_args, { sessionId }) => {
      if (!sessionId || !app.runtime.get(sessionId)) return { notice: NO_TIMING };
      const record = app.runtime.agentFor(sessionId).lastTiming();
      return { notice: record ? formatRun(record) : NO_TIMING };
    },
  });
}
