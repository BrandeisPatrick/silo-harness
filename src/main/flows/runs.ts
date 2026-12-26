// All runs: those that go on now, each with a runner, and those that are over, read from their journals. A run is
// started here after everything that would stop it at its first step was looked at.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowAsk, FlowConsent, FlowFileChange, FlowInfo, FlowLimits, FlowRun, FlowRunSummary } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import type { App } from '../app';
import { policy, subagentLimits } from '../config';
import { narrower } from '../permissions';
import { onMachine } from '../platform';
import { providerNames, resolveProvider, withModel } from '../providers';
import { markProject, whyNoWorktree } from '../workspace';
import { aboutOf } from './about';
import { Journal, newRunId, readJournal, runIds, runsFolder } from './journal';
import { removeOver } from './kept';
import { limitsFor } from './limits';
import { allSteps, mayStart } from './parse';
import { type Answer, type LeaveOut, Runner, type RunnerHost, type RunNamed, type Signature } from './runner';
import { keepBase, localUser } from './signature';
import { replay, runOf, summaryOf } from './state';
import { modelOfSpec, prepareStep } from './step';

/** Places that stay free for what the user does beside the flows */
const FREE = 1;
/** Older runs keep their files and leave the lists */
const LISTED = 300;

export interface StartInput {
  flow: FlowInfo;
  /** The file's text: the run keeps a copy */
  raw: string;
  cwd: string;
  sessionId?: string;
  /** The permission mode its steps work in; default: that of the session, or without one what new sessions start in */
  mode?: PermissionMode;
  /** Where it is started from, for the record: "silo run", "the session …" */
  from?: string;
  answers?: Record<string, unknown>;
  /** What the settings say where the file says nothing */
  limits?: FlowLimits;
  /** The agent of that session hears how it went, once */
  tell?: boolean;
  /** The run's name, for who made its folder already */
  id?: string;
}

export type Started = { ok: true; runId: string; notes: string[] } | { ok: false; error: string; asks?: FlowAsk[]; consent?: FlowConsent };

export interface RunsOptions {
  now?: () => number;
  /** The user account the app runs in */
  who?: () => string;
  /** Where the runs are kept; default: <userData>/flows */
  root?: string;
  /** How many sessions may run at once, the user's included */
  places?: number;
}

const no = (error: string) => ({ ok: false as const, error });
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** Why no flow starts or goes on now, where an organisation says so */
const notNow = (): string | null => policy.why('run') ?? policy.why('feature', 'flows');

/** The answers a run starts with, defaults filled in; or what is missing */
export function answersFor(flow: FlowInfo, given: Record<string, unknown> = {}): { answers: Record<string, string> } | { error: string; missing?: FlowAsk[] } {
  const known = flow.asks.map((a) => a.name);
  const strange = Object.keys(given).filter((k) => !known.includes(k));
  if (strange.length) return { error: `"${flow.name}" does not ask for ${strange.map((s) => `"${s}"`).join(' or ')}. ${known.length ? `It asks for: ${known.join(', ')}.` : 'It asks for nothing.'}` };
  const answers: Record<string, string> = {};
  const missing: FlowAsk[] = [];
  for (const a of flow.asks) {
    const said = given[a.name];
    const text = (typeof said === 'string' ? said : said === undefined || said === null ? '' : String(said)).trim() || a.default || '';
    if (text) answers[a.name] = text;
    else missing.push(a);
  }
  return missing.length ? { error: `"${flow.name}" needs an answer to: ${missing.map((a) => `${a.question} (${a.name}${a.example ? `: ${a.example}` : ''})`).join('; ')}.`, missing } : { answers };
}

/** What is wrong with the file itself, its first mistake; '': it can start */
export function mistakesOf(flow: FlowInfo): string {
  if (mayStart(flow)) return '';
  const p = flow.problems.filter((x) => !x.warning);
  return `"${flow.name}" cannot start. Line ${p[0].line}: ${p[0].text}${p.length > 1 ? ` (${p.length - 1} more)` : ''}`;
}

export class Runs {
  readonly root: string;
  private readonly going = new Map<string, Runner>();
  /** Runs that are over do not change: their lines for the lists are kept */
  private readonly past = new Map<string, FlowRunSummary | null>();
  private readonly listeners = new Set<(run: Runner) => void>();
  private readonly restListeners = new Set<(run: Runner) => void>();
  /** How each run last came to rest, so that each rest is told once */
  private readonly rests = new Map<string, string>();
  private readonly host: RunnerHost;
  /** Not opened yet, or the app ends */
  private closed = true;
  private ended = false;
  /** The window there was when it ended (a Mac app may be left without one, and get another) */
  private lastWindow: unknown = null;

  constructor(
    private readonly app: App,
    opts: RunsOptions = {},
  ) {
    this.root = opts.root ?? runsFolder(app.userData);
    const places = () => opts.places ?? Math.max(1, subagentLimits(app.config()).maxTotal - FREE);
    this.host = {
      app,
      root: this.root,
      now: opts.now ?? Date.now,
      who: opts.who ?? localUser,
      named: (id) => this.named(id),
      mayStart: () => app.runtime.running().length < places(),
      changed: (run) => {
        for (const cb of [...this.listeners]) cb(run);
        const rest = run.rest();
        if (rest === (this.rests.get(run.id) ?? null)) return;
        if (rest === null) this.rests.delete(run.id);
        else {
          this.rests.set(run.id, rest);
          // (after what brought it there is finished)
          setImmediate(() => {
            if (run.rest() === rest) for (const cb of [...this.restListeners]) cb(run);
          });
        }
      },
    };
    app.events.on((id, ev) => {
      for (const r of [...this.going.values()]) r.onEvent(id, ev);
    });
    app.runtime.onStatus((id, status) => {
      for (const r of [...this.going.values()]) r.onStatus(id, status);
    });
    app.runtime.onStopAll(() => this.close());
  }

  /** A run changed: it stands otherwise, or time or money was used */
  onChange(cb: (run: Runner) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** A run no longer goes on by itself: it is over, paused, failed, or a person has to decide */
  onRest(cb: (run: Runner) => void): () => void {
    this.restListeners.add(cb);
    return () => this.restListeners.delete(cb);
  }

  now = (): number => this.host.now();

  /** The user account the app runs in */
  who = (): string => this.host.who();

  folderOf(id: string): string {
    return path.join(this.root, id);
  }

  // ---------- The app opens and closes ----------

  /** The runs that were not over when the app closed go on. `only`: that one alone, or none (a command that is there for one run) */
  open(only?: string | null): void {
    this.closed = false;
    for (const id of only === null ? [] : runIds(this.root)) {
      if ((only !== undefined && id !== only) || this.going.has(id)) continue;
      const state = replay(readJournal(this.folderOf(id)));
      if (!state || state.over) {
        this.past.set(id, state && summaryOf(state));
        continue;
      }
      const run = new Runner(this.host, state);
      this.going.set(id, run);
      const rest = run.rest();
      if (rest !== null) this.rests.set(id, rest);
      run.wake();
    }
  }

  private close(): void {
    this.closed = true;
    this.ended = true;
    this.lastWindow = this.app.window();
    for (const r of this.going.values()) r.close();
    this.going.clear();
  }

  /** A while after the app started */
  wakeUp(): void {
    this.awake();
  }

  /** Whoever asks for something finds the runs open. Not when the app ends: nothing may start then. */
  private awake(): void {
    if (!this.closed) return;
    const w = this.app.window();
    if (!this.ended || (w !== null && w !== this.lastWindow)) {
      this.ended = false;
      this.open();
    }
  }

  // ---------- What there is ----------

  list(sessionId?: string): FlowRunSummary[] {
    this.awake();
    const out: FlowRunSummary[] = [];
    for (const id of runIds(this.root).slice(0, LISTED)) {
      const going = this.going.get(id);
      if (going && !going.over) out.push({ ...summaryOf(going.now), state: going.run().state });
      else {
        if (!this.past.has(id)) {
          const state = replay(readJournal(this.folderOf(id)));
          this.past.set(id, state && summaryOf(state));
        }
        const one = this.past.get(id);
        if (one) out.push(one);
      }
    }
    if (sessionId === undefined) return out;
    const worksIn = this.app.store.get(sessionId)?.flow?.run;
    return out.filter((r) => r.sessionId === sessionId || r.id === worksIn);
  }

  /** Removes the runs that were over before `time` (retention) */
  expire(time: number): number {
    const gone = removeOver(this.root, time);
    for (const id of gone) {
      this.past.delete(id);
      this.going.delete(id);
    }
    return gone.length;
  }

  /** The flow a run is of and what the run is about (FlowRun), without opening anything */
  named(id: string): RunNamed | null {
    const state = this.going.get(id)?.now ?? replay(readJournal(this.folderOf(id)));
    const about = state && aboutOf(state.flow, state.words);
    return state && { name: state.flow.name, ...(about ? { about } : {}), startedAt: state.startedAt };
  }

  run(id: string): FlowRun | null {
    this.awake();
    return this.peek(id);
  }

  /** Somebody looks at it now (Runner.look) */
  async look(id: string): Promise<void> {
    await this.find(id)?.look().catch((err: unknown) => console.warn('[flows] could not look at what waits:', err));
  }

  /** The same without opening the runs: what the journal says of one that sleeps still */
  peek(id: string): FlowRun | null {
    const going = this.going.get(id);
    if (going) return going.run();
    if (!runIds(this.root).includes(id)) return null;
    const state = replay(readJournal(this.folderOf(id)));
    return state && runOf(state);
  }

  /** The flow of a run as it was, and the answers it began with */
  begunWith(id: string): { flow: FlowInfo; answers: Record<string, string> } | null {
    if (!runIds(this.root).includes(id)) return null;
    const first = readJournal(this.folderOf(id)).find((f) => f.t === 'start');
    return first?.t === 'start' ? { flow: first.flow, answers: first.answers } : null;
  }

  // ---------- Start ----------

  /**
   * What an organisation does not allow of this flow here, as a sentence; null: nothing. Asked when it starts, and when a
   * schedule is given it.
   */
  notAllowed(flow: FlowInfo, cwd: string, sessionId?: string): string | null {
    const closed = notNow();
    if (closed) return closed;
    const session = sessionId !== undefined && this.app.store.get(sessionId) ? this.app.configFor(sessionId) : undefined;
    const cfg = this.app.configIn(cwd);
    const providers = providerNames(cfg);
    for (const s of allSteps(flow.steps)) {
      // (an agent with a model of its own is looked up when it starts, and gets another where that is not allowed)
      const spec = s.kind === 'agent' ? (s.model ?? flow.model) : undefined;
      if (s.kind !== 'agent' || (!spec && s.agent)) continue;
      const own = spec && modelOfSpec(spec);
      if (own && !providers.includes(own.provider)) continue;
      const { refused } = own ? resolveProvider(withModel(cfg, own.provider, own.model), own.provider) : resolveProvider(session ?? cfg);
      if (refused) return `"${s.name}" cannot start. ${refused}`;
    }
    return null;
  }

  /** The permission mode of a run that starts now */
  modeFor(sessionId: string | undefined, cwd: string): PermissionMode {
    return (sessionId && this.app.store.get(sessionId) ? this.app.configFor(sessionId) : this.app.configIn(cwd)).permissionMode;
  }

  /** Why the flow cannot start here; with the notes of its agents (one that gets another model than its file asks for) */
  private async whyNot(flow: FlowInfo, cwd: string, mode: PermissionMode, sessionId?: string): Promise<{ error: string } | { notes: string[] }> {
    const wrong = notNow() ?? mistakesOf(flow);
    if (wrong) return { error: wrong };
    if (!onMachine(cwd) && !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return { error: `The folder ${cwd} is not there.` };
    const cfg = this.app.configIn(cwd);
    if (mode === 'plan') return { error: 'Plan mode is on, and nothing is done in it. Switch to another mode, then start the flow.' };
    const steps = allSteps(flow.steps);
    const providers = providerNames(cfg);
    for (const s of steps) {
      const spec = s.kind === 'agent' ? (s.model ?? flow.model) : undefined;
      if (!spec) continue;
      const { provider } = modelOfSpec(spec);
      if (!providers.includes(provider)) return { error: `"${s.name}" is to run on ${spec}, and there is no provider "${provider}" here. They are: ${providers.join(', ')}.` };
    }
    const no = this.notAllowed(flow, cwd, sessionId);
    if (no) return { error: no };
    if (flow.copy) {
      const why = await whyNoWorktree(cwd);
      if (why) return { error: `"${flow.name}" works in a copy of the project (copy: yes). ${why}` };
    }
    const notes = new Set<string>();
    for (const s of steps) {
      if (!s.agent) continue;
      try {
        const { notes: said = [] } = await prepareStep(this.app, s, { sessionId, cwd, model: flow.model });
        for (const n of said) notes.add(`${s.agent}: ${n}`);
      } catch (err) {
        return { error: `"${s.name}" cannot start. ${message(err)}` };
      }
    }
    return { notes: [...notes] };
  }

  /** The same for those who ask the user only about what can start: the answers looked at too */
  async whyNotNow(flow: FlowInfo, cwd: string, sessionId: string | undefined, answers: Record<string, unknown>): Promise<string | null> {
    const looked = await this.whyNot(flow, cwd, this.modeFor(sessionId, cwd), sessionId);
    if ('error' in looked) return looked.error;
    const said = answersFor(flow, answers);
    return 'error' in said ? said.error : null;
  }

  async start(input: StartInput): Promise<Started> {
    this.awake();
    const { flow, cwd, sessionId } = input;
    // (as it is when they start it: what they switch to while it is looked at is for the next one)
    const mode = policy.mode(input.mode ?? this.modeFor(sessionId, cwd));
    const looked = await this.whyNot(flow, cwd, mode, sessionId);
    if ('error' in looked) return no(looked.error);
    const said = answersFor(flow, input.answers);
    if ('error' in said) return { ...no(said.error), ...(said.missing ? { asks: said.missing } : {}) };
    const marked = flow.copy ? undefined : await markProject(cwd, [this.app.userData]);
    if (this.closed) return no('The app is closing.');
    const id = input.id ?? newRunId(this.host.now());
    const by = this.host.who();
    try {
      const journal = Journal.create(this.root, id, input.raw);
      const base = marked && keepBase(this.folderOf(id), marked);
      const entry = journal.add(
        { t: 'start', id, flow, cwd, ...(sessionId ? { sessionId } : {}), answers: said.answers, limits: limitsFor(flow.limits, input.limits), ...(by ? { by } : {}), ...(input.from ? { from: input.from } : {}), mode, ...(base ? { base } : {}), ...(input.tell ? { tell: true } : {}) },
        this.host.now(),
        0,
      );
      journal.close();
      const run = new Runner(this.host, replay([entry])!);
      this.going.set(id, run);
      this.host.changed(run);
      run.pump();
    } catch (err) {
      return no(`The run could not be written down, so it did not start: ${message(err)}`);
    }
    return { ok: true, runId: id, notes: looked.notes };
  }

  // ---------- What a person does ----------

  private find(id: string): Runner | null {
    this.awake();
    return this.going.get(id) ?? null;
  }

  private gone = (id: string): { ok: false; error: string } => no(runIds(this.root).includes(id) ? 'This run is over.' : 'There is no such run.');

  stop(id: string): Answer {
    return this.find(id)?.stop() ?? this.gone(id);
  }

  resume(id: string, limits?: FlowLimits): Answer {
    const closed = notNow();
    return closed ? no(closed) : (this.find(id)?.resume(limits) ?? this.gone(id));
  }

  /**
   * Before a run is opened (`silo run --resume`): it goes on in another permission mode, and its sessions with it. One
   * of an agent, whose file may have asked for its mode, or one that is in a mode of its own, only gets tighter.
   */
  changeMode(id: string, mode: PermissionMode): void {
    const state = replay(readJournal(this.folderOf(id)));
    if (!state || state.over || this.going.has(id) || state.mode === mode) return;
    const journal = Journal.open(this.root, id);
    journal.add({ t: 'mode', mode }, this.host.now(), state.ms);
    journal.close();
    for (const { step, sessions } of state.steps.values()) {
      for (const { id: session } of sessions) {
        const own = this.app.store.get(session)?.mode;
        if (own) this.app.runtime.setMode(session, own === state.mode && !step.agent ? mode : narrower(own, mode));
        this.app.runtime.tightenBelow(session, mode);
      }
    }
  }

  /** Every changed file of what waits for a signature in this run (FlowsRpc['flows.changed']) */
  changed(id: string): FlowFileChange[] | null {
    return this.find(id)?.changed() ?? null;
  }

  async sign(id: string, answer: Signature): Promise<Answer> {
    const closed = notNow();
    return closed ? no(closed) : ((await this.find(id)?.sign(answer)) ?? this.gone(id));
  }

  /** Files git ignores that are left out of what is signed (FlowsRpc['flows.leaveOut']) */
  async leaveOut(id: string, answer: LeaveOut): Promise<Answer> {
    const closed = notNow();
    return closed ? no(closed) : ((await this.find(id)?.leaveOut(answer)) ?? this.gone(id));
  }
}
