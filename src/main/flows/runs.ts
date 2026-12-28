// All runs: those that go on now, each with a runner, and those that are over, read from their journals. A run is
// started here after everything that would stop it at its first step was looked at.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowAsk, FlowBatch, FlowConsent, FlowFileChange, FlowInfo, FlowLimits, FlowRun, FlowRunSummary } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import type { App, GoneRun } from '../app';
import { policy, subagentLimits } from '../config';
import { narrower } from '../permissions';
import { onMachine, shellWord, siloCommand } from '../platform';
import { providerNames, resolveProvider, withModel } from '../providers';
import { readNotes, type Session, SessionStore } from '../sessions';
import { markProject, whyNoWorktree } from '../workspace';
import { aboutOf } from './about';
import { type Entry, Journal, newRunId, readJournal, runIds, runsFolder } from './journal';
import { removeOver } from './kept';
import { limitsFor } from './limits';
import { FlowError, lockRun, workedOn } from './lock';
import { outText } from './material';
import { allSteps, mayStart } from './parse';
import { pluginOf } from './release';
import { type Answer, type LeaveOut, Runner, type RunnerHost, type RunNamed, type Signature } from './runner';
import { type Before, type GoOnWith, type Plan, planOf } from './reuse';
import { keepBase, localUser, sameBase, toldOf } from './signature';
import { refusal, seenBy } from './signers';
import { replay, runOf, type RunState, summaryOf } from './state';
import { CommandRuns } from './taken';
import { noModelFor, specOf } from './models';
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
  /** It is one of several, each in a process or an app of its own (`silo run --each`) */
  batch?: FlowBatch;
  /** It goes on from this run, and keeps what is as it was. `hash`: what they were shown of that (FlowGoOn), when they were */
  keep?: { run: string; hash?: string };
}

/** `unheld`: its limit in dollars cannot hold, and why */
export type Started = { ok: true; runId: string; notes: string[]; unheld?: string } | NotStarted;
/** Several at once; `missed`: how many could not be written down, and why */
export type StartedEach = { ok: true; runs: string[]; batch?: string; notes: string[]; unheld?: string; missed?: string } | NotStarted;
type NotStarted = { ok: false; error: string; asks?: FlowAsk[]; consent?: FlowConsent };

/** One of several that were started at once. `rest`: it does not go on by itself */
export interface Together {
  state: RunState;
  run: FlowRun;
  rest: boolean;
  told(): void;
}

/** So many runs are started at once at most: more is a list that somebody did not mean */
export const MOST_AT_ONCE = 200;

export interface RunsOptions {
  now?: () => number;
  /** The user account the app runs in */
  who?: () => string;
  /** Where the runs are kept; default: <userData>/flows */
  root?: string;
  /** How many sessions may run at once, the user's included */
  places?: number;
  /** false: a provider that does not answer ends the run (a case is to say so, not to wait a night) */
  patient?: boolean;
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

/** The same for several runs at once: what is wrong says with which of them */
export function answersForEach(flow: FlowInfo, each: Record<string, unknown>[]): { each: Record<string, string>[] } | { error: string; missing?: FlowAsk[] } {
  if (!each.length || each.length > MOST_AT_ONCE) return { error: each.length ? `That is ${each.length} runs, and ${MOST_AT_ONCE} at once is the most.` : 'There is nothing to start.' };
  const all: Record<string, string>[] = [];
  const seen = new Map<string, number>();
  for (const [i, given] of each.entries()) {
    const said = answersFor(flow, given);
    if ('error' in said) return each.length === 1 ? said : { error: `Number ${i + 1} of ${each.length}: ${said.error}` };
    // (the same claim twice is a slip of whoever wrote the list, and would be paid twice)
    const key = JSON.stringify(said.answers);
    const twin = seen.get(key);
    if (twin !== undefined) return { error: `Number ${twin} and number ${i + 1} are the same: ${Object.values(said.answers).join(', ') || 'neither has an answer'}. Leave one of them out.` };
    seen.set(key, i + 1);
    all.push(said.answers);
  }
  return { each: all };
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
  /** Those of commands, which the app lists while they wait and takes over when they are answered; null: this is not the app's own folder */
  private readonly commands: CommandRuns | null;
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
    this.commands = this.root === runsFolder(app.userData) ? new CommandRuns(app, this.who) : null;
    const places = () => opts.places ?? Math.max(1, subagentLimits(app.config()).maxTotal - FREE);
    this.host = {
      app,
      root: this.root,
      now: opts.now ?? Date.now,
      who: opts.who ?? localUser,
      named: (id) => this.named(id),
      patient: opts.patient ?? true,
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

  /** The same for one that may still be a command's */
  whereIs(id: string): string {
    return (runIds(this.root).includes(id) ? null : this.commands?.folderOf(id)) ?? this.folderOf(id);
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
    // (closed between the first lines of a run and the last of the one it goes on from)
    for (const { now: { id, after } } of [...this.going.values()]) if (after && !workedOn(this.whereIs(after.run)) && replay(readJournal(this.whereIs(after.run)))?.next === undefined) this.wentOn(after.run, id);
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
    if (sessionId === undefined) return [...(this.commands?.list() ?? []), ...out].sort((a, b) => (a.id < b.id ? 1 : -1));
    const worksIn = this.app.store.get(sessionId)?.flow?.run;
    return out.filter((r) => r.sessionId === sessionId || r.id === worksIn);
  }

  /** Removes the runs that were over before `time` (retention) */
  expire(time: number, say?: (run: GoneRun) => void): number {
    const gone = removeOver(this.root, time, say);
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
    const plugin = state && pluginOf(state.flow);
    return state && { name: state.flow.name, ...(about ? { about } : {}), ...(plugin ? { plugin } : {}), startedAt: state.startedAt };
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
    if (!runIds(this.root).includes(id)) return this.commands?.run(id) ?? null;
    const state = replay(readJournal(this.folderOf(id)));
    return state && seenBy(this.app, state, this.who());
  }

  /** Changes when a run of a command begins to wait for somebody, or no longer does */
  commandStamp(): string {
    return this.commands?.stamp() ?? '';
  }

  /** The runs that were started at once with this one, in their order */
  together(batch: string): Together[] {
    return runIds(this.root).reverse().flatMap((id) => {
      const going = this.going.get(id);
      const state = going?.now ?? (this.past.get(id)?.batch?.id === batch ? replay(readJournal(this.folderOf(id))) : null);
      if (state?.batch?.id !== batch) return [];
      return [{ state, run: going?.run() ?? seenBy(this.app, state, this.who()), rest: !going || going.rest() !== null, told: () => going?.told() }];
    });
  }

  /** The flow of a run as it was, and the answers it began with */
  begunWith(id: string): { flow: FlowInfo; answers: Record<string, string> } | null {
    const first = readJournal(this.whereIs(id)).find((f) => f.t === 'start');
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
      const spec = specOf(flow, s);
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
    const no = this.notAllowed(flow, cwd, sessionId) ?? (await noModelFor(cfg, flow));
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
  async whyNotNow(flow: FlowInfo, cwd: string, sessionId: string | undefined, each: Record<string, unknown>[]): Promise<string | null> {
    const looked = await this.whyNot(flow, cwd, this.modeFor(sessionId, cwd), sessionId);
    if ('error' in looked) return looked.error;
    const said = answersForEach(flow, each);
    return 'error' in said ? said.error : null;
  }

  async start(input: StartInput): Promise<Started> {
    const r = await this.startEach(input, [input.answers ?? {}]);
    return r.ok ? { ok: true, runId: r.runs[0], notes: r.notes } : r;
  }

  // ---------- Going on with a changed flow ----------

  /** What is known of a run, wherever it is kept; null: nothing, or it is at work. `ours`: the lock on it is this process's */
  before(id: string, ours = false): Before | null {
    const going = this.going.get(id);
    const dir = this.whereIs(id);
    const entries = readJournal(dir);
    const state = going?.now ?? replay(entries);
    if (!state || (going?.run() ?? runOf(state)).state === 'running' || (!going && !ours && workedOn(dir))) return null;
    if (this.left(id, state)) return null;
    // (a command's run has its sessions in its own folder)
    let own: SessionStore | undefined;
    const theirs = (id: string): Session | undefined => {
      if (!fs.existsSync(path.join(dir, 'sessions'))) return undefined;
      own ??= new SessionStore(path.join(dir, 'sessions'));
      const s = own.get(id);
      if (s) readNotes(s, own);
      return s;
    };
    return { entries, state, session: (s) => this.app.store.get(s) ?? theirs(s) };
  }

  /** It is a command's, which has more to do on it: the app takes over only what waits for a person */
  private left(id: string, state: RunState): boolean {
    return !!this.commands && this.whereIs(id) === this.commands.folderOf(id) && !state.over && !state.ask;
  }

  /** Why `before` has nothing */
  whyNotFrom(id: string): string {
    const state = replay(readJournal(this.whereIs(id)));
    if (!state) return `There is no run ${id} to go on from.`;
    return this.left(id, state) ? `The run ${id} is one of the command line: ${siloCommand(`run --flow ${shellWord(state.flow.name)} --keep ${id}`)}` : 'That run is at work. Pause it or wait for it, then go on from it.';
  }

  /** The new run is of the session the one before is of, unless who goes on with it is to hear of it (`tell`) */
  async plan(before: Before, to: Pick<GoOnWith, 'flow' | 'answers'>, who: Pick<StartInput, 'sessionId' | 'tell'>): Promise<Plan & { sessionId?: string }> {
    const first = before.entries[0] as Entry & { t: 'start' };
    const sessionId = !who.tell && first.sessionId && this.app.store.get(first.sessionId) ? first.sessionId : who.sessionId;
    const of = sessionId ? { sessionId } : {};
    return { ...(await planOf(this.app, before, { ...to, ...of, cwd: first.cwd, now: this.host.now() })), ...of };
  }

  /** The start of a run that goes on from another */
  private async startFrom(input: StartInput, keep: { run: string; hash?: string }, mode: PermissionMode, answers: Record<string, string>): Promise<Started> {
    const { flow, cwd } = input;
    let unlock = (): void => {};
    try {
      // (one of the app has no lock: this process alone works on those)
      const locked = !this.commands && !this.going.has(keep.run) && runIds(this.root).includes(keep.run);
      if (locked) unlock = lockRun(this.folderOf(keep.run));
      const before = this.before(keep.run, locked);
      if (!before) return no(this.whyNotFrom(keep.run));
      const { state: old } = before;
      const first = before.entries[0] as Entry & { t: 'start' };
      if (first.cwd !== cwd) return no(`The run ${keep.run} works in ${first.cwd}. Go on with it there.`);
      if (old.flow.name !== flow.name) return no(`The run ${keep.run} is one of "${old.flow.name}", not of "${flow.name}".`);
      const plan = await this.plan(before, { flow, answers }, input);
      if (keep.hash !== undefined && keep.hash !== plan.hash) return no('What is kept is something else by now. Look at it again, then go on.');
      // Its files are the ones to begin from: what it wrote there is to be signed for in this run
      const wrote = [...old.steps.values()].some((s) => s.sessions.length && s.step.may !== 'look');
      const marked = flow.copy || (wrote && old.base) ? undefined : await markProject(cwd, [this.app.userData]);
      if (this.closed) return no('The app is closing.');
      // (whoever answered it meanwhile, here or on the command line, made another run of it)
      if (readJournal(this.whereIs(keep.run)).length !== before.entries.length) return no('That run went on meanwhile. Look at it again.');
      // One of a command that waits is the app's from here on, as with any answer to it
      const taken = old.over ? null : this.take(keep.run);
      if (taken) return no(taken.error ?? '');
      const id = input.id ?? newRunId(this.host.now());
      try {
        this.begin(id, { ...input, sessionId: plan.sessionId, ...(old.tell ? { tell: true } : {}) }, mode, answers, marked, input.batch, { before, plan });
      } catch (err) {
        return no(`The run could not be written down, so it did not start: ${message(err)}`);
      }
      return { ok: true, runId: id, notes: [] };
    } catch (err) {
      if (err instanceof FlowError) return no(err.message);
      throw err;
    } finally {
      unlock();
    }
  }

  /** The run before ends, when it is not over, and says where it went on */
  private wentOn(id: string, next: string): void {
    const going = this.going.get(id);
    if (going) return going.wentOn(next);
    const dir = this.whereIs(id);
    const state = replay(readJournal(dir));
    if (!state) return;
    const by = this.host.who();
    const journal = Journal.open(path.dirname(dir), id);
    if (!state.over) journal.add({ t: 'stop' }, this.host.now(), state.ms);
    journal.add({ t: 'next', run: next, ...(by ? { by } : {}) }, this.host.now(), state.ms);
    journal.close();
    this.past.delete(id);
  }

  /** A run for each of these answers, all of them looked at before the first one starts. They work as places are free, the first ones first. */
  async startEach(input: StartInput, each: Record<string, unknown>[]): Promise<StartedEach> {
    this.awake();
    const { flow, cwd, sessionId } = input;
    // (as it is when they start it: what they switch to while it is looked at is for the next one)
    const mode = policy.mode(input.mode ?? this.modeFor(sessionId, cwd));
    const looked = await this.whyNot(flow, cwd, mode, sessionId);
    if ('error' in looked) return no(looked.error);
    const said = answersForEach(flow, each);
    if ('error' in said) return { ...no(said.error), ...(said.missing ? { asks: said.missing } : {}) };
    if (input.keep) {
      const r = await this.startFrom(input, input.keep, mode, said.each[0]);
      return r.ok ? { ok: true, runs: [r.runId], notes: looked.notes } : r;
    }
    // (what the project's files are now, for all of them: they begin at once)
    const marked = flow.copy ? undefined : await markProject(cwd, [this.app.userData]);
    if (this.closed) return no('The app is closing.');
    const now = this.host.now();
    const batch = newRunId(now);
    const runs: string[] = [];
    for (const [i, answers] of said.each.entries()) {
      // (names sort by age, and these by their order)
      const id = input.id ?? newRunId(now + i);
      const of = each.length > 1 ? { id: batch, nr: i + 1, of: each.length } : input.batch;
      try {
        this.begin(id, input, mode, answers, marked, of);
        runs.push(id);
      } catch (err) {
        if (!i) return no(`The run could not be written down, so it did not start: ${message(err)}`);
        return { ok: true, runs, batch, notes: looked.notes, missed: `Only ${i} of ${each.length} runs could be written down, so the others did not start: ${message(err)}` };
      }
    }
    return { ok: true, runs, ...(runs.length > 1 ? { batch } : {}), notes: looked.notes };
  }

  private begin(id: string, { flow, raw, cwd, sessionId, limits, from, tell }: StartInput, mode: PermissionMode, answers: Record<string, string>, marked: Awaited<ReturnType<typeof markProject>> | undefined, batch?: FlowBatch, from1?: { before: Before; plan: Plan }): void {
    const by = this.host.who();
    const old = from1?.before.state;
    // (they are the run's own from here on, wherever that one is kept)
    for (const u of from1?.plan.facts.flatMap((f) => f.units) ?? []) if (!this.app.store.get(u.session)) this.app.store.adopt(from1!.before.session(u.session)!);
    const journal = Journal.create(this.root, id, raw);
    const base = marked ? keepBase(this.folderOf(id), marked) : old && !flow.copy ? sameBase(this.whereIs(old.id), this.folderOf(id), old.base) : undefined;
    const entries = [journal.add(
      { t: 'start', id, flow, cwd, ...(sessionId ? { sessionId } : {}), answers, limits: limitsFor(flow.limits, limits), ...(by ? { by } : {}), ...(from ? { from } : {}), mode, ...(base ? { base } : {}), ...(tell ? { tell: true } : {}), reads: true, ...(batch ? { batch } : {}), ...(old ? { after: { run: old.id, startedAt: old.startedAt, signed: from1!.plan.signed, parts: from1!.plan.facts.length, ...(from1!.plan.other && old.flow.plugin ? { plugin: { name: old.flow.plugin, ...old.flow.release } } : {}) }, ...(marked ? {} : { baseAt: old.baseAt }) } : {}) },
      this.host.now(),
      0,
    )];
    // (it goes on in the copy of the project that one worked in)
    if (flow.copy && old?.worktree && old.base && fs.existsSync(old.cwd)) entries.push(journal.add({ t: 'copy', ...old.worktree, cwd: old.cwd, base: sameBase(this.whereIs(old.id), this.folderOf(id), old.base)! }, this.host.now(), 0));
    for (const fact of from1?.plan.facts ?? []) {
      entries.push(journal.add(fact, this.host.now(), 0));
      const number = allSteps(flow.steps).findIndex((s) => s.name === fact.step) + 1;
      for (const u of fact.units) journal.result(fact.step, number, 1, u.entry, outText(u.out));
    }
    journal.close();
    const run = new Runner(this.host, replay(entries)!);
    this.going.set(id, run);
    if (old) this.wentOn(old.id, id);
    this.host.changed(run);
    run.pump();
  }

  // ---------- What a person does ----------

  private find(id: string): Runner | null {
    this.awake();
    return this.going.get(id) ?? null;
  }

  private gone = (id: string): { ok: false; error: string } => no(runIds(this.root).includes(id) ? 'This run is over.' : 'There is no such run.');

  /** Whoever answers a run of a command makes it one of the app. null: it is, or there is none of that name; else why it cannot be */
  private take(id: string, asked?: Pick<Signature, 'step' | 'hash' | 'via'> & { approve?: boolean }): Answer | null {
    this.awake();
    if (this.closed || this.going.has(id) || !this.commands || this.commands.folderOf(id) === null) return null;
    // (an answer to something else leaves it where it is, and so does one of an account that may not sign)
    const theirs = this.commands.asking(id);
    if (asked && theirs?.ask) {
      if (theirs.ask.step !== asked.step || theirs.ask.hash !== asked.hash) return no('This is not what waits for a signature now. Look at it again.');
      const mayNot = refusal(this.app, theirs, this.who(), asked);
      if (mayNot) return no(mayNot);
    }
    try {
      this.commands.take(id, this.root, this.host.now(), this.host.who());
    } catch (err) {
      return no(err instanceof FlowError ? err.message : `The run could not be taken over from the command line: ${message(err)}`);
    }
    const run = new Runner(this.host, replay(readJournal(this.folderOf(id)))!);
    this.going.set(id, run);
    // (it came to rest on the command line, and was told there)
    const rest = run.rest();
    if (rest !== null) this.rests.set(id, rest);
    this.host.changed(run);
    this.app.push('sessions:changed', this.app.runtime.list(true));
    return null;
  }

  pause(id: string): Answer {
    return this.find(id)?.hold() ?? this.gone(id);
  }

  stop(id: string): Answer {
    return this.take(id) ?? this.find(id)?.stop() ?? this.gone(id);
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
      for (const { id: session, kept } of sessions) {
        if (kept) continue;
        const own = this.app.store.get(session)?.mode;
        if (own) this.app.runtime.setMode(session, own === state.mode && !step.agent ? mode : narrower(own, mode));
        this.app.runtime.tightenBelow(session, mode);
      }
    }
  }

  /** Every changed file of what waits for a signature in this run (FlowsRpc['flows.changed']) */
  changed(id: string): FlowFileChange[] | null {
    const dir = this.going.has(id) ? null : (this.commands?.folderOf(id) ?? null);
    const asked = dir && this.commands!.run(id)?.signoff;
    return dir && asked ? (toldOf(dir, asked.hash) ?? null) : (this.find(id)?.changed() ?? null);
  }

  async sign(id: string, answer: Signature): Promise<Answer> {
    const closed = notNow();
    return closed ? no(closed) : (this.take(id, answer) ?? (await this.find(id)?.sign(answer)) ?? this.gone(id));
  }

  /** Files git ignores that are left out of what is signed (FlowsRpc['flows.leaveOut']) */
  async leaveOut(id: string, answer: LeaveOut): Promise<Answer> {
    const closed = notNow();
    return closed ? no(closed) : (this.take(id, answer) ?? (await this.find(id)?.leaveOut(answer)) ?? this.gone(id));
  }
}
