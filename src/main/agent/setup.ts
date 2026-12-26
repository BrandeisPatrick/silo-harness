// The actions Auto mode's safety check blocked in this app session, for the quiet line's Allow in the chat, the phone
// and Settings → Permissions → Recently blocked. Kept in memory: a block from before the app started cannot be allowed.
// Also what Auto mode learned from the user's answers (agent/learned.ts), kept in <userData>/auto-learned.json, for
// the agents (the 'auto-learned' service) and Settings → Permissions → Auto mode (auto.learned, auto.forget).

import path from 'node:path';
import type { AutoBlock, CheckModelInfo, CheckTestReport, RecentBlock } from '../../shared/auto-mode';
import type { AppConfig, SessionGoal } from '../../shared/types';
import { CHECK_TEST_IDS, runCheckTest } from './check-test';
import { classifierTarget } from './classifier';
import { resolveProvider } from '../providers';
import { count, projectSays } from '../parts';
import { LearnedStore } from './learned';
import { listTools, toolsLine, toolsOffChange, unknownTools } from './tools-list';
import { probeSandbox } from '../permissions';
import type { App } from '../app';
import type { AutoBlocksService } from '../app';
import type { ContextService, SettingsFilesService } from '../app';
import { formatRun } from './perf';
import { goalChanged, goalOver, goalPrompt, MAX_GOAL_CHARS, newGoal, resumeMessage } from './goal';
import { readGoal } from './goal-command';
import { settingsLayer } from '../config';
import { cleanSavedOutput, savedOutputDir, saveOutput } from '../tools';
import { changesText, promptProblems } from './prompt-changes';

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
    if (next.compactThreshold === prev.compactThreshold && next.compactBeforePriceStep === prev.compactBeforePriceStep && next.pruneToolResults === prev.pruneToolResults) return;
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

// /prompt: the system prompt as the model gets it, in a file, with what is changed of its parts (agent/prompt-changes.ts).
export function setupPrompt(app: App): () => void {
  const forget = settingsLayer.addCheck(promptProblems);
  const dir = savedOutputDir('prompt');
  void cleanSavedOutput(dir).catch(() => undefined);
  app.commands.register({
    name: 'prompt',
    description: 'The system prompt as the model gets it, and what you changed of it',
    source: 'app',
    run: (_args, { sessionId }) => {
      if (!sessionId || !app.runtime.get(sessionId)) return { error: 'There is no session here yet.' };
      const { prompt } = app.runtime.agentFor(sessionId);
      const cfg = app.configFor(sessionId);
      const text = prompt.text(cfg);
      const file = saveOutput(text, { dir, sessionId, name: 'prompt' });
      return { notice: [`The system prompt of this session, ${text.length.toLocaleString('en-US')} characters: ${file}`, changesText(prompt.resolved(cfg))].filter(Boolean).join('\n') };
    },
  });
  return forget;
}

// /goal: what a session works toward (agent/goal.ts), set, shown and cleared by the user; the strip over the chat bar
// clears and resumes it too.

const CLEARS = new Set(['clear', 'stop', 'off', 'reset', 'none', 'cancel']);

const minutes = (ms: number): string => {
  const min = Math.max(0, Math.round(ms / 60_000));
  return min < 1 ? 'under a minute' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

/** /goal by itself: the goal and where it stands. */
export function goalStatus(goal: SessionGoal, now = Date.now()): string {
  const state = {
    active: goal.waiting === 'sessions' ? 'Waiting for its sub-sessions.' : goal.waiting === 'plan' ? 'Waiting for the plan.' : 'Working on it.',
    paused: ['Paused.', goal.paused, 'It goes on with your next message.'].filter(Boolean).join(' '),
    met: 'Met.',
    impossible: 'It cannot be met.',
    limit: 'It reached its limit.',
  }[goal.state];
  const checks = goal.checks ? `Checked ${goal.checks} time${goal.checks === 1 ? '' : 's'} in ${minutes((goal.endedAt ?? now) - goal.setAt)}.` : 'Not checked yet.';
  return [`Goal: ${goal.condition}`, ...(goal.check ? [`Checked with: ${goal.check}`] : []), `${state} ${checks}`, ...(goal.reason ? [`Last check: ${goal.reason}`] : [])].join('\n');
}

export function setupGoal(app: App): void {
  // What was being worked on when the app closed does not go on by itself
  for (const s of app.store.all()) if (s.goal?.state === 'active') Object.assign(s.goal, { state: 'paused', paused: 'Silo was closed.', waiting: undefined });

  const changed = (id: string) => goalChanged(app.store, app.store.get(id)!, (ev) => app.runtime.emit(id, ev));
  const clear = (id: string): boolean => {
    const s = app.store.get(id);
    if (!s?.goal) return false;
    delete s.goal;
    changed(id);
    return true;
  };
  const resume = (id: string): { ok: boolean; error?: string } => {
    const goal = app.store.get(id)?.goal;
    if (!goal || goalOver(goal)) return { ok: false, error: 'There is no goal to go on with.' };
    if (goal.state === 'active' && app.runtime.isRunning(id)) return { ok: true };
    const sent = app.runtime.send(id, resumeMessage(goal), [], { origin: 'goal' });
    return { ok: sent.ok, ...(sent.error ? { error: sent.error } : {}) };
  };
  app.rpc.handle('goal.clear', (id) => clear(String(id)));
  app.rpc.handle('goal.resume', (id) => resume(String(id)));
  app.prompt.add('goal', ({ sessionId }) => goalPrompt(app.store.get(sessionId)?.goal), { perSession: true });

  app.commands.register({
    name: 'goal',
    description: 'Keep working until a condition holds; alone it shows the goal, "clear" ends it',
    source: 'app',
    argsHint: '[--check "<command>"] <what must hold> | clear | resume',
    run: (args, { sessionId }) => {
      const text = args.trim();
      const s = sessionId ? app.store.get(sessionId) : undefined;
      if (!s) return { error: 'There is no session to give a goal.' };
      const word = text.toLowerCase();
      if (!text) return { notice: s.goal ? goalStatus(s.goal) : 'No goal. Give one with /goal and what must hold, e.g. "/goal npm test passes and the linter is clean".' };
      if (CLEARS.has(word)) return { notice: clear(s.id) ? 'Goal cleared.' : 'There is no goal to clear.' };
      if (word === 'resume') {
        const r = resume(s.id);
        return r.ok ? {} : { error: r.error };
      }
      if (text.length > MAX_GOAL_CHARS) return { error: `A goal can be ${MAX_GOAL_CHARS} characters long; this one has ${text.length}.` };
      const given = readGoal(text);
      if (!given) return { error: 'Give the command after --check in quotes, then what must hold: /goal --check "npm test" the tests pass' };
      s.goal = newGoal(given.condition, Date.now(), given.check);
      changed(s.id);
      // The goal is the message too: the run it starts works toward it
      return { send: given.condition, replace: true };
    },
  });
}

/** The agent's tools, for Settings → Tools and the Customize page (tools-list.ts) */
export function setupTools(app: App): void {
  const here = () => listTools(app, app.config().workingDirectory);
  app.rpc.handle('tools.list', here);
  app.rpc.handle('tools.unknown', (names) => unknownTools(app, app.config().workingDirectory, Array.isArray(names) ? names.map(String) : []));
  app.rpc.handle('tools.setOff', (names, off) => {
    const change = toolsOffChange(app, Array.isArray(names) ? names.map(String) : [], Boolean(off));
    app.service<SettingsFilesService>('settings-files')?.edit('user', change);
    return here();
  });
  app.parts.register({
    id: 'tools',
    name: 'Tools',
    what: 'What the agent can do: edit, run, browse.',
    group: 'The agent',
    order: 3,
    opens: { settings: 'tools' },
    held: { keys: ['policy.features.browser', 'policy.features.schedules', 'policy.use.web', 'tools.off'] },
    now: (cwd) => toolsLine(listTools(app, cwd)),
    project(cwd) {
      const n = listTools(app, cwd).filter((t) => t.off && !t.off.plugin && (t.off.by === 'project' || (t.off.by === 'rule' && t.off.file))).length;
      return { text: n ? `Turns off ${count(n, 'tool')}` : projectSays('Turns tools off', 'tools'), opens: { form: 'tools' } };
    },
  });
}
