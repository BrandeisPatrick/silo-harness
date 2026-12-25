// The scheduler: owns the list, fires due schedules on a timer, follows the runs it started through app.events,
// and catches up once on runs missed while the app was closed (or asleep). One that is due while no run can start
// (every slot is taken, its session is being compacted) stays due and is tried again with each tick.

import { randomBytes } from 'node:crypto';
import type { App, Disposer } from '../app';
import type { SchedulesService } from '../app';
import type { Schedule, ScheduledFlow, ScheduleInput, SchedulePatch, ScheduleRun, ScheduleWhen } from '../../shared/schedules';
import type { AgentEvent } from '../../shared/types';
import { policy } from '../config';
import { asRefusal, projectFolder } from '../platform';
import { ScheduleError } from './errors';
import { flowFrom, FlowRuns } from './flow-runs';
import { ScheduleStore } from './store';
import { describeWhen, firstRun, isRecurring, nextAfter, normalizeWhen, occursBetween } from './when';

export const MAX_SCHEDULES = 50;
export const MAX_NAME = 80;
export const MAX_PROMPT = 8000;
/** A run missed or kept waiting for less than this still happens (once); older ones are marked missed */
export const CATCH_UP_MS = 24 * 60 * 60_000;
export const TICK_MS = 15_000;
/** Runs kept on a schedule (its History); older ones drop off, their sessions stay */
export const MAX_HISTORY = 100;

export interface SchedulerOptions {
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  tickMs?: number;
  store?: ScheduleStore;
}

/** Extra fields only the tools set: where a run goes when it moves to the calling session */
export interface InternalPatch extends SchedulePatch {
  sessionId?: string;
}

export interface Scheduler extends SchedulesService {
  /** Catches up on what was missed while the app was closed: called once every feature is set up, so those runs have them all */
  start(): void;
  /** Checks for due schedules now (the timer calls this) */
  tick(): void;
  get(id: string): Schedule | undefined;
  createWith(input: ScheduleInput, by: 'user' | 'agent', createdInSession?: string): Schedule;
  updateWith(id: string, patch: InternalPatch): Schedule;
  /** A rhythm validated and described, without storing anything (for the approval card) */
  preview(when: ScheduleWhen): { when: ScheduleWhen; describe: string; nextRunAt: number | null };
  /** What a flow would run in this folder, and what stands in its way */
  lookAt(flow: ScheduledFlow, cwd: string, sessionId?: string): ReturnType<FlowRuns['look']>;
  /** The schedule an input or a patch would produce; throws what createWith / updateWith would, stores nothing */
  checkCreate(input: ScheduleInput, by: 'user' | 'agent'): Schedule;
  checkUpdate(id: string, patch: InternalPatch): Schedule;
  dispose(): void;
}

/** What a run's end tells of how it went, and no more: whether it did the task well, only its answer can say. */
function outcome(ev: Extract<AgentEvent, { type: 'run_end' }>): Pick<ScheduleRun, 'note'> & { status: 'ok' | 'error' | 'stopped' } {
  if (ev.reason === 'aborted') return { status: 'stopped' };
  if (ev.hook) return { status: 'stopped', note: `A hook stopped it: ${ev.hook.slice(0, 200)}` };
  if (ev.reason === 'error') return { status: 'error', note: 'It ended with an error.' };
  if (ev.reason === 'max_turns') return { status: 'error', note: 'It reached the tool turn limit before it was done.' };
  if (ev.reason === 'loop') return { status: 'error', note: 'It was stopped for repeating one call.' };
  if (ev.reason === 'max_spend') return { status: 'error', note: 'It stopped at your spending limit before it was done.' };
  // Plan mode ends a run by proposing a plan for the user: the schedule did its part
  if (ev.reason === 'plan') return { status: 'ok', note: 'It ended with a plan for you to decide on.' };
  if (!ev.text?.trim()) return { status: 'error', note: ev.result?.modelCalls === 0 ? 'It ended before the model was asked.' : 'It ended without an answer.' };
  const blocked = ev.result?.blocked ?? 0;
  return { status: 'ok', ...(blocked ? { note: `${blocked} ${blocked === 1 ? 'action was' : 'actions were'} not allowed.` } : {}) };
}

/** The message a run receives: says where it came from so the model does not take it for something just typed. */
export function frameMessage(s: Pick<Schedule, 'name' | 'describe' | 'prompt'>): string {
  return [
    `[Scheduled task "${s.name}" (${s.describe}). This message was sent automatically by a schedule the user approved earlier; the user did not type it just now.]`,
    'Carry out the task below, then end with a short report of what you did and what you found.',
    '',
    s.prompt,
  ].join('\n');
}

/** Throws why there are no schedules here */
function mustAllow(): void {
  const no = policy.why('feature', 'schedules');
  if (no) throw asRefusal(new ScheduleError('not_allowed', no), no);
}

function checkText(name: string, prompt: string, flow?: ScheduledFlow): { name: string; prompt: string } {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  const p = String(prompt ?? '').trim();
  if (flow && p) throw new ScheduleError('bad_input', 'give a prompt or a flow, not both.');
  if (!p && !flow) throw new ScheduleError('bad_input', 'prompt is empty: say what the run should do.');
  if (p.length > MAX_PROMPT) throw new ScheduleError('too_long', `the prompt is ${p.length} characters; the limit is ${MAX_PROMPT}.`);
  if (n.length > MAX_NAME) throw new ScheduleError('too_long', `the name is ${n.length} characters; the limit is ${MAX_NAME}.`);
  // A schedule without a name is named after the start of its prompt
  return { name: n || flow?.name.slice(0, MAX_NAME) || p.replace(/\s+/g, ' ').slice(0, 40), prompt: p };
}

export function createScheduler(app: App, opts: SchedulerOptions = {}): Scheduler {
  const now = opts.now ?? Date.now;
  const store = opts.store ?? new ScheduleStore(`${app.userData}/schedules.json`);
  const list: Schedule[] = store.load();
  /** Schedule id → the session its current run went to; cleared by that session's run_end */
  const inflight = new Map<string, string>();
  const disposers: Disposer[] = [];

  // The app quit (or crashed) during these runs; their outcome is unknown
  for (const s of list) {
    // (a flow's run is on the disk and goes on by itself: FlowRuns.follow)
    if (s.lastStatus === 'running' && !s.history?.at(-1)?.runId) s.lastStatus = 'stopped';
    for (const r of s.history ?? []) if (r.status === 'running' && !r.runId) r.status = 'stopped';
  }

  const copy = (s: Schedule): Schedule => ({ ...s, when: { ...s.when }, ...(s.flow ? { flow: { ...s.flow, ...(s.flow.answers ? { answers: { ...s.flow.answers } } : {}) } } : {}), ...(s.history ? { history: s.history.map((r) => ({ ...r })) } : {}) });
  const snapshot = () => list.map(copy);
  const changed = () => {
    try {
      store.save(list);
    } catch (err) {
      console.warn('[schedules] could not save:', err);
    }
    app.push('schedules:changed', snapshot());
  };
  const flowRuns = new FlowRuns({ app, list: () => list, changed });
  /** The flow of an input or a patch; one that cannot run is not stored */
  const checkFlow = (raw: unknown, cwd: string): ScheduledFlow => {
    const flow = flowFrom(raw);
    const { error, closed } = flowRuns.look(flow, cwd);
    if (error) throw new ScheduleError(closed ? 'not_allowed' : 'flow', error);
    return flow;
  };
  const find = (id: string): Schedule => {
    const s = list.find((x) => x.id === id);
    if (!s) throw new ScheduleError('not_found', `no schedule with id "${id}". schedule_list shows the ids.`);
    return s;
  };
  const newId = () => {
    let id: string;
    do id = `sch_${randomBytes(3).toString('hex')}`;
    while (list.some((s) => s.id === id));
    return id;
  };

  const going = (s: Schedule): boolean => {
    if (flowRuns.going(s)) return true;
    const sid = inflight.get(s.id);
    if (!sid) return false;
    // A run whose end we never heard of (the session was deleted mid-run) must not block the schedule forever
    if (!app.runtime.isRunning(sid)) {
      inflight.delete(s.id);
      return false;
    }
    return true;
  };

  /** The session the window shows, when there is one. */
  const onScreen = (): string | undefined => {
    try {
      return app.runtime.foregroundId() || undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * Sends one run, or records why it could not (skipped, session gone, send refused) in lastStatus. Returns why it has
   * to wait when that passes by itself; nothing is recorded then.
   */
  function fire(s: Schedule, at: number, byHand = false): string | null {
    if (going(s)) {
      // A one-time task has no next time to leave it to
      if (!isRecurring(s.when) && !byHand) return 'Its last run is still going.';
      // (a flow's run that stands at a card says so still: that is what the user can do something about)
      s.lastStatus = s.flow && s.history?.at(-1)?.status === 'needs_you' ? 'needs_you' : 'skipped';
      return null;
    }
    if (s.target === 'session' && (!s.sessionId || !app.store.get(s.sessionId))) {
      s.enabled = false;
      s.nextRunAt = null;
      s.lastStatus = 'error';
      return null;
    }
    if (s.flow) {
      // By hand somebody is there to read why it cannot start; else the run says so. Its steps wait for a slot by themselves.
      const { error, agree, closed } = flowRuns.look(s.flow, s.cwd);
      // (as a prompt's does, it waits for what an organisation closed)
      if (closed && !byHand) return error!;
      if (closed) throw new ScheduleError('not_allowed', error!);
      if (byHand && (error || agree)) throw new ScheduleError('flow', error ?? agree!);
      const run: ScheduleRun = { at, sessionId: '', status: 'running', ...(s.target === 'session' ? { continued: true } : {}) };
      Object.assign(s, { lastRunAt: at, lastStatus: 'running', runs: s.runs + 1, history: [...(s.history ?? []), run].slice(-MAX_HISTORY) });
      flowRuns.start(s, run);
      return null;
    }
    let sessionId = s.sessionId ?? '';
    if (s.target === 'new') {
      // (asked before a session is made for it)
      const full = app.runtime.full();
      if (full) return full;
      sessionId = app.runtime.create({ cwd: s.cwd, origin: 'schedule', title: s.name, foreground: false }).id;
    }
    // Recorded before sending: a runtime may emit run_start / run_end while send() is still on the stack
    const before = { lastRunAt: s.lastRunAt, lastSessionId: s.lastSessionId, lastStatus: s.lastStatus, runs: s.runs, history: s.history };
    inflight.set(s.id, sessionId);
    s.lastRunAt = at;
    s.lastSessionId = sessionId;
    s.lastStatus = 'running';
    s.runs += 1;
    const run: ScheduleRun = { at, sessionId, status: 'running', ...(s.target === 'session' ? { continued: true } : {}) };
    s.history = [...(s.history ?? []), run].slice(-MAX_HISTORY);
    const res = app.runtime.send(sessionId, frameMessage(s), [], { origin: 'schedule', from: s.name });
    if (!res.ok) {
      inflight.delete(s.id);
      if (res.reason === 'busy' || res.reason === 'full' || res.reason === 'managed') {
        Object.assign(s, before);
        return res.error ?? 'It cannot start now.';
      }
      s.lastStatus = 'error';
      run.status = 'error';
      run.error = res.error ?? 'It could not start.';
      console.warn(`[schedules] "${s.name}" could not start: ${res.error ?? 'unknown error'}`);
    }
    return null;
  }

  /** Fires (or marks missed) one due schedule and moves its next run on; one that has to wait stays due. False: nothing changed. */
  function handleDue(s: Schedule, t: number): boolean {
    const due = s.nextRunAt!;
    // At most one catch-up run, and only for an occurrence less than a day old
    if (!(isRecurring(s.when) ? occursBetween(s.when, due, t - CATCH_UP_MS, t) : t - due < CATCH_UP_MS)) s.lastStatus = 'missed';
    else if (fire(s, t)) {
      const known = s.lastStatus === 'waiting';
      s.lastStatus = 'waiting';
      return !known;
    }
    moveOn(s, t);
    return true;
  }

  function moveOn(s: Schedule, t: number): void {
    if (!isRecurring(s.when)) s.enabled = false;
    s.nextRunAt = s.enabled ? nextAfter(s.when, s.nextRunAt!, t) : null;
  }

  function tick(): void {
    // (they keep their times: what is due then is caught up on as after a night with the app closed)
    if (policy.why('feature', 'schedules')) return;
    const t = now();
    let any = false;
    // The one that has waited longest first
    const due = list.filter((s) => s.enabled && s.nextRunAt !== null && s.nextRunAt <= t).sort((a, b) => a.nextRunAt! - b.nextRunAt!);
    for (const s of due) any = handleDue(s, t) || any;
    if (any) changed();
  }

  function onEvent(sessionId: string, ev: AgentEvent): void {
    if (ev.type !== 'run_end') return;
    // Cut by "Send now": the session goes on with the user's message; the run's end that follows decides the status
    if (ev.continued) return;
    let any = false;
    for (const [id, sid] of inflight) {
      if (sid !== sessionId) continue;
      inflight.delete(id);
      const s = list.find((x) => x.id === id);
      if (!s) continue;
      const how = outcome(ev);
      s.lastStatus = how.status;
      s.lastSessionId = sessionId;
      const run = [...(s.history ?? [])].reverse().find((r) => r.sessionId === sessionId && r.status === 'running');
      if (run) Object.assign(run, how);
      any = true;
    }
    if (any) changed();
  }

  function build(input: ScheduleInput, by: 'user' | 'agent', createdInSession?: string): Schedule {
    mustAllow();
    const t = now();
    if (list.length >= MAX_SCHEDULES) throw new ScheduleError('too_many', `there are already ${MAX_SCHEDULES} schedules; delete one first.`);
    // A schedule outlives a worktree: it works in the project
    const cwd = projectFolder(input.cwd || app.config().workingDirectory);
    const flow = input.flow === undefined ? undefined : checkFlow(input.flow, cwd);
    const { name, prompt } = checkText(input.name, input.prompt ?? '', flow);
    const when = normalizeWhen(input.when, t);
    const target = input.target ?? (isRecurring(when) ? 'new' : 'session');
    if (target !== 'new' && target !== 'session') throw new ScheduleError('bad_input', `target must be "new" or "session", not "${target}".`);
    // No session named: the one on screen (a mod without session access, or the window, cannot always name it).
    const sessionId = target === 'session' ? input.sessionId || onScreen() : undefined;
    if (target === 'session' && !sessionId) throw new ScheduleError('bad_input', 'a schedule that runs in an existing session needs that session.');
    const enabled = input.enabled !== false;
    return {
      id: newId(),
      name,
      prompt,
      ...(flow ? { flow } : {}),
      when,
      target,
      ...(target === 'session' ? { sessionId } : {}),
      cwd,
      enabled,
      createdAt: t,
      createdBy: by,
      ...(createdInSession ? { createdInSession } : {}),
      nextRunAt: enabled ? firstRun(when, t) : null,
      runs: 0,
      describe: describeWhen(when, t),
    };
  }

  /** The schedule after a patch, validated; the original is left alone */
  function patched(s: Schedule, patch: InternalPatch): Schedule {
    const t = now();
    const next: Schedule = { ...s, when: { ...s.when } };
    if (patch.name !== undefined || patch.prompt !== undefined || patch.flow !== undefined) {
      // (one takes the place of the other)
      if (patch.flow !== undefined) next.flow = checkFlow(patch.flow, s.cwd);
      else if (patch.prompt?.trim()) delete next.flow;
      const text = checkText(patch.name ?? s.name, patch.prompt ?? (next.flow ? '' : s.prompt), next.flow);
      next.name = text.name;
      next.prompt = text.prompt;
    }
    if (patch.target !== undefined) {
      if (patch.target !== 'new' && patch.target !== 'session') throw new ScheduleError('bad_input', `target must be "new" or "session", not "${patch.target}".`);
      next.target = patch.target;
    }
    if (patch.sessionId !== undefined) next.sessionId = patch.sessionId;
    if (next.target === 'session' && !next.sessionId) next.sessionId = onScreen();
    if (next.target === 'session' && !next.sessionId) throw new ScheduleError('bad_input', 'a schedule that runs in an existing session needs that session.');
    if (next.target === 'new') delete next.sessionId;
    const whenChanged = patch.when !== undefined;
    if (whenChanged) next.when = normalizeWhen(patch.when!, t);
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
    // Re-timing or re-enabling starts the rhythm from now; a one-shot whose time has passed cannot come back
    if (!next.enabled) next.nextRunAt = null;
    else if (whenChanged || !s.enabled || s.nextRunAt === null) {
      mustAllow();
      if (!whenChanged) normalizeWhen(next.when, t);
      next.nextRunAt = firstRun(next.when, t);
    }
    // A new time is not one it waits for
    if (next.lastStatus === 'waiting' && next.nextRunAt !== s.nextRunAt) delete next.lastStatus;
    next.describe = describeWhen(next.when, t);
    return next;
  }

  const svc: Scheduler = {
    list: snapshot,
    get: (id) => {
      const s = list.find((x) => x.id === id);
      return s ? copy(s) : undefined;
    },
    create: (input, by) => svc.createWith(input, by),
    createWith(input, by, createdInSession) {
      const s = build(input, by, createdInSession);
      list.push(s);
      changed();
      return { ...s };
    },
    update: (id, patch) => svc.updateWith(id, patch),
    updateWith(id, patch) {
      const s = find(id);
      const next = patched(s, patch);
      for (const k of Object.keys(s) as (keyof Schedule)[]) if (!(k in next)) delete s[k];
      Object.assign(s, next);
      changed();
      return copy(s);
    },
    checkCreate: (input, by) => build(input, by),
    checkUpdate: (id, patch) => patched(find(id), patch),
    remove(id) {
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) throw new ScheduleError('not_found', `no schedule with id "${id}". schedule_list shows the ids.`);
      list.splice(i, 1);
      inflight.delete(id);
      changed();
    },
    runNow(id) {
      mustAllow();
      const s = find(id);
      const { runs } = s;
      const waits = s.lastStatus === 'waiting';
      const why = fire(s, now(), true);
      if (why) throw new ScheduleError('busy', why);
      // Out of rhythm: the next scheduled time stays as it was, unless this is the run it was waiting for
      if (waits && s.runs > runs) moveOn(s, now());
      changed();
      return copy(s);
    },
    preview(when) {
      const t = now();
      const w = normalizeWhen(when, t);
      return { when: w, describe: describeWhen(w, t), nextRunAt: firstRun(w, t) };
    },
    lookAt: (flow, cwd, sessionId) => flowRuns.look(flow, projectFolder(cwd), sessionId),
    start() {
      flowRuns.follow();
      tick();
    },
    tick,
    dispose() {
      for (const d of disposers.splice(0)) d();
      flowRuns.dispose();
    },
  };

  disposers.push(app.events.on(onEvent));
  const setI = opts.setInterval ?? ((fn: () => void, ms: number) => {
    const h = setInterval(fn, ms);
    // The timer alone should not keep a process alive (matters for headless tests and quit)
    (h as { unref?: () => void }).unref?.();
    return h;
  });
  const clearI = opts.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>));
  const handle = setI(tick, opts.tickMs ?? TICK_MS);
  disposers.push(() => clearI(handle));
  return svc;
}
