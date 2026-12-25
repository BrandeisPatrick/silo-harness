// Scheduled tasks: prompts and flows that run later or on a rhythm, created by the user or by the agent. Types only.

import type { FlowAsk } from './flows';

/**
 * at: once, at an ISO date-time with an offset ("2026-11-06T09:00:00-05:00").
 * every: repeatedly, every `minutes` (at least 5).
 * cron: a five-field cron expression in local time ("0 9 * * 1-5").
 */
export type ScheduleWhen = { kind: 'at'; at: string } | { kind: 'every'; minutes: number } | { kind: 'cron'; expr: string };

/** The flow a schedule starts in place of sending a prompt (docs/flows.md) */
export interface ScheduledFlow {
  name: string;
  /** To what the flow asks for before it starts; what is left out has a default in its file */
  answers?: Record<string, string>;
  /** A run of before that still waits for a person is stopped when the next one starts. Else both wait. */
  overtakes?: true;
}

/**
 * How a run went. running; ok (it ended with an answer, or the flow is done); error (it failed, gave no answer, or could
 * not start); stopped (by the user or a hook, or the app closed during it).
 * A flow's run is followed for as long as it goes on, so that a signature days later still moves it. needs_you: it waits
 * for a person to sign, or to answer a card; not_approved: a check still says no after its last round; stuck: a step
 * cannot go on; limit: it reached one of its limits; paused: for another reason; overtaken: the next run took its place.
 */
export type ScheduleRunStatus = 'running' | 'ok' | 'error' | 'stopped' | 'needs_you' | 'not_approved' | 'stuck' | 'limit' | 'paused' | 'overtaken';

/** One run of a schedule: the session it created or continued, and how it went. */
export interface ScheduleRun {
  /** Unix ms when it fired */
  at: number;
  /** A flow's steps are the sessions under it. '': it could not start, and got none. */
  sessionId: string;
  status: ScheduleRunStatus;
  /** The run of the flow it started (flows.run) */
  runId?: string;
  /** It went into a session that existed already (target 'session') instead of a new one */
  continued?: boolean;
  /** Why it could not start */
  error?: string;
  /** What its end says besides the status, in a sentence: why it is not ok, or what an ok one was not allowed to do */
  note?: string;
}

export interface Schedule {
  id: string;
  name: string;
  /** What is sent when it fires; '' with `flow` */
  prompt: string;
  /** What it starts instead */
  flow?: ScheduledFlow;
  when: ScheduleWhen;
  /** new: every run gets a session of its own. session: it is delivered into `sessionId`, as a follow-up there (a flow's steps hang under it). */
  target: 'new' | 'session';
  sessionId?: string;
  /** The folder runs work in */
  cwd: string;
  enabled: boolean;
  createdAt: number;
  createdBy: 'user' | 'agent';
  /** The session whose agent created it */
  createdInSession?: string;
  /** Unix ms of the next run (in the past while it waits for a free slot); null when it will not run again */
  nextRunAt: number | null;
  lastRunAt?: number;
  /** waiting: due, and tried again until a run can start. skipped: the previous run was still going. missed: it could not run within a day of its time. */
  lastStatus?: ScheduleRunStatus | 'waiting' | 'skipped' | 'missed';
  /** The session of the last run */
  lastSessionId?: string;
  runs: number;
  /** The runs that went to a session, oldest first (the last MAX_HISTORY); schedules from before 0.9 have none */
  history?: ScheduleRun[];
  /** "every 30 minutes", "weekdays at 09:00", "once on Nov 6 at 09:00" */
  describe: string;
}

export interface ScheduleInput {
  name: string;
  /** This or `flow` */
  prompt?: string;
  flow?: ScheduledFlow;
  when: ScheduleWhen;
  target?: 'new' | 'session';
  /** With target 'session' and no id: the session on screen */
  sessionId?: string;
  cwd?: string;
  enabled?: boolean;
}

/** A prompt takes the place of a flow, and a flow that of a prompt */
export type SchedulePatch = Partial<Pick<Schedule, 'name' | 'prompt' | 'flow' | 'when' | 'enabled' | 'target' | 'sessionId'>>;

/** A flow the New task form can offer for a folder */
export interface ScheduleFlowChoice {
  name: string;
  description: string;
  asks: FlowAsk[];
  /** Why it cannot run: it has mistakes */
  problem?: string;
  /** Nobody has agreed yet to what it runs, or it changed since: until then a schedule does not start it. How to agree. */
  agree?: string;
}

export interface SchedulesRpc {
  'schedules.list': () => Schedule[];
  /** Created from the window, so no approval card: the user is the one asking */
  'schedules.create': (input: ScheduleInput) => Schedule;
  'schedules.update': (id: string, patch: SchedulePatch) => Schedule;
  'schedules.remove': (id: string) => Schedule[];
  /** Fires it now, whatever its time */
  'schedules.runNow': (id: string) => Schedule;
  /** A rhythm checked and described, and its first run from now; nothing is stored (the New task form's preview) */
  'schedules.preview': (when: ScheduleWhen) => { when: ScheduleWhen; describe: string; nextRunAt: number | null };
  /** The flows a task in this folder can start */
  'schedules.flows': (cwd: string) => ScheduleFlowChoice[];
  /** The folder picker for a task's folder; null when cancelled. Unlike the top bar's, it leaves the working directory alone. */
  'schedules.chooseFolder': (defaultPath?: string) => string | null;
}

export interface SchedulesEvents {
  'schedules:changed': Schedule[];
}

/** Whether the Mac is being kept awake, and why. */
export interface PowerStatus {
  /** The setting: never, while a session is running, or whenever the app is open */
  mode: 'off' | 'running' | 'always';
  /** Sleep is being held off right now */
  active: boolean;
}

export interface PowerRpc {
  'power.status': () => PowerStatus;
}

export interface PowerEvents {
  'power:changed': PowerStatus;
}
