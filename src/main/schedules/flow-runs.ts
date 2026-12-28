// A schedule that starts a flow (docs/flows.md). The flow runs by itself (src/main/flows, reached through its service:
// neither module may import the other), and how it stands is how the schedule's run stands, for as long as it goes on:
// a signature days later still moves it. A run at rest holds no place and keeps no later one from starting.

import type { FlowRun } from '../../shared/flows';
import type { Schedule, ScheduledFlow, ScheduleRun } from '../../shared/schedules';
import type { App, Disposer, FlowsService, SubagentsService } from '../app';
import { ScheduleError } from './errors';

/** The longest answer to one of a flow's questions */
const MAX_ANSWER = 4000;
const MAX_NOTE = 400;

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Nothing comes of these any more */
const OVER = new Set<ScheduleRun['status']>(['ok', 'stopped', 'overtaken']);
/** These wait for a person */
const AT_REST = new Set<ScheduleRun['status']>(['needs_you', 'not_approved', 'stuck', 'limit', 'paused', 'error']);

/** What a run of a flow means for the schedule that started it */
export function howItStands(run: FlowRun): Pick<ScheduleRun, 'status' | 'note'> {
  const note = (text: string | undefined) => (text ? { note: clip(oneLine(text), MAX_NOTE) } : {});
  switch (run.state) {
    case 'running':
      return { status: 'running', ...note(run.later && `It waits for the provider and tries again at ${new Date(run.later.until).toTimeString().slice(0, 5)}.`) };
    case 'waiting':
      return run.signoff ? { status: 'needs_you', ...note(`"${run.signoff.step}" waits for ${run.signoff.person === 'you' ? 'your signature' : `the signature of ${run.signoff.person}`}.`) } : { status: 'needs_you', ...note('A step waits for your answer in its session.') };
    case 'stuck': {
      if (run.signoff?.why === 'loop') return { status: 'not_approved', ...note(run.reason) };
      // The step's own words say more than the question that goes with them
      const at = run.steps.find((s) => s.step === run.signoff?.step);
      return { status: 'stuck', ...note(at?.note ? `"${at.step}": ${at.note}` : run.reason) };
    }
    case 'paused':
      return { status: run.reached ? 'limit' : 'paused', ...note(run.reason) };
    case 'failed':
      return { status: 'error', ...note(run.reason) };
    case 'stopped':
      return { status: 'stopped', ...note(run.reason) };
    case 'done':
      return { status: 'ok', ...note([...(run.through ? [`${run.through.join('. ')}.`] : []), ...(run.worktree ? [`What it made is on the branch ${run.worktree.branch}.`] : [])].join(' ')) };
  }
}

/** The flow of an input, checked for its form alone; whether there is such a flow is asked of the flows */
export function flowFrom(raw: unknown): ScheduledFlow {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (!name) throw new ScheduleError('bad_input', 'flow needs the name of a flow.');
  const said = v.answers ?? {};
  if (typeof said !== 'object' || Array.isArray(said)) throw new ScheduleError('bad_input', 'answers is an object: the name of each question and its answer.');
  const answers: Record<string, string> = {};
  for (const [k, a] of Object.entries(said as Record<string, unknown>)) {
    const text = typeof a === 'string' ? a.trim() : a === undefined || a === null ? '' : String(a);
    if (text.length > MAX_ANSWER) throw new ScheduleError('too_long', `the answer to "${k}" is ${text.length} characters; the limit is ${MAX_ANSWER}.`);
    if (text) answers[k] = text;
  }
  return { name, ...(Object.keys(answers).length ? { answers } : {}), ...(v.overtakes === true ? { overtakes: true as const } : {}) };
}

export interface FlowRunsHost {
  app: App;
  list(): Schedule[];
  /** Something about a schedule changed: saved, and told to the window */
  changed(): void;
}

export class FlowRuns {
  private off: Disposer | null = null;
  /** Schedules whose flow is being started */
  private readonly starting = new Set<string>();

  constructor(private readonly host: FlowRunsHost) {}

  private flows(): FlowsService | undefined {
    return this.host.app.service<FlowsService>('flows');
  }

  /** `sessionId`: the one its steps would hang under, whose permission mode they have */
  look(flow: ScheduledFlow, cwd: string, sessionId?: string): ReturnType<FlowsService['look']> {
    return this.flows()?.look({ ...flow, cwd, sessionId }) ?? { runs: [], error: 'There are no flows here.' };
  }

  /** The runs of before are followed from now on. Once every feature is set up, and before a flow is started. */
  follow(): void {
    const flows = this.flows();
    if (!flows || this.off) return;
    this.off = flows.onState((run) => this.set(run));
    // What became of them while nobody looked: the app may have closed between a run's end and the note of it
    let any = false;
    for (const s of this.host.list())
      for (const r of s.history ?? []) {
        if (!r.runId || OVER.has(r.status)) continue;
        const run = flows.run(r.runId);
        any = this.note(s, r, run ? howItStands(run) : { status: 'stopped', note: 'Its files are gone.' }) || any;
      }
    if (any) this.host.changed();
  }

  dispose(): void {
    this.off?.();
    this.off = null;
  }

  private set(run: FlowRun): void {
    for (const s of this.host.list()) {
      const r = s.history?.find((x) => x.runId === run.id);
      if (r && r.status !== 'overtaken' && this.note(s, r, howItStands(run))) this.host.changed();
    }
  }

  private note(s: Schedule, r: ScheduleRun, how: Pick<ScheduleRun, 'status' | 'note'>): boolean {
    if (r.status === how.status && r.note === how.note) return false;
    delete r.note;
    Object.assign(r, how);
    if (s.history?.at(-1) === r) s.lastStatus = how.status;
    return true;
  }

  /** The last run is at work still, or waits at a card and holds its place: the next one does not start beside it */
  going(s: Schedule): boolean {
    if (this.starting.has(s.id)) return true;
    const id = s.history?.at(-1)?.runId;
    const run = id ? this.flows()?.run(id) : null;
    return run?.state === 'running' || (run?.state === 'waiting' && !run.signoff);
  }

  /** Starts the flow of `s` for its newest run, `r`. How it goes is noted there. */
  start(s: Schedule, r: ScheduleRun): void {
    const { app } = this.host;
    const flow = s.flow!;
    const fail = (error: string): void => {
      Object.assign(r, { status: 'error', error: clip(oneLine(error), MAX_NOTE), sessionId: '' });
      s.lastStatus = 'error';
      delete s.lastSessionId;
      console.warn(`[schedules] "${s.name}" could not start its flow: ${error}`);
    };
    this.follow();
    const flows = this.flows();
    const seen = this.look(flow, s.cwd);
    if (!flows || seen.error || seen.agree) return fail(seen.error ?? seen.agree ?? '');
    r.sessionId = s.target === 'session' ? s.sessionId! : app.runtime.create({ cwd: s.cwd, origin: 'schedule', title: s.name, foreground: false }).id;
    s.lastSessionId = r.sessionId;
    this.starting.add(s.id);
    flows
      .start({ name: flow.name, cwd: s.cwd, sessionId: r.sessionId, answers: flow.answers, mode: app.configFor(r.sessionId).permissionMode, from: `the schedule "${s.name}"` })
      .then(
        (got) => {
          if (!got.ok) return fail(got.error);
          r.runId = got.runId;
          const said = Object.entries(flow.answers ?? {}).map(([k, v]) => `${k}: ${clip(oneLine(v), 80)}`);
          app.service<SubagentsService>('subagents')?.notice(r.sessionId, `[The schedule "${s.name}" started the flow "${flow.name}"${said.length ? ` (${said.join('; ')})` : ''}. Its steps are the sessions under this one.]`);
          if (flow.overtakes) this.overtake(s, r);
          const run = flows.run(got.runId);
          if (run) this.note(s, r, howItStands(run));
        },
        (err: unknown) => fail(err instanceof Error ? err.message : String(err)),
      )
      .finally(() => {
        this.starting.delete(s.id);
        this.host.changed();
      });
  }

  /** The runs of before that wait for somebody make way */
  private overtake(s: Schedule, by: ScheduleRun): void {
    for (const r of s.history ?? []) {
      if (r === by || !r.runId || !AT_REST.has(r.status)) continue;
      // (said before it is stopped, which is heard here as well)
      const was = r.status;
      r.status = 'overtaken';
      if (this.flows()?.stop(r.runId).ok) r.note = 'The next run took its place.';
      else r.status = was;
    }
  }
}
