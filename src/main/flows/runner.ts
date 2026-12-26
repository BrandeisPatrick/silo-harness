// One run of a flow. It writes down what happens, asks next.ts what comes then, and does that: a session starts, a
// person is asked, the run goes back. The line is on the disk before anything is done with it, so a run that is cut off
// anywhere goes on from its journal. Nothing here asks a model what to do.

import path from 'node:path';
import type { FlowFileChange, FlowLeftOut, FlowLimits, FlowMaySign, FlowOthers, FlowRun, FlowSignoff } from '../../shared/flows';
import type { AgentEvent, SessionStatus } from '../../shared/types';
import { limitIsTheirs } from '../agent';
import { type App, type AuditService, makeWorktree } from '../app';
import { policy, WHO } from '../config';
import { markProject } from '../workspace';
import { beganAt, titleIn, titleOf } from './about';
import { WorkClock } from './clock';
import { elsewhere } from './elsewhere';
import { type AskWhy, type Fact, flowText, Journal, readJournal, type UnitId } from './journal';
import { badLimits, limitReached } from './limits';
import type { Others } from './meanwhile';
import { outText } from './material';
import { type Move, nextMove, type Start } from './next';
import { patience, triesAgainAt } from './patience';
import { flowNow, otherInstalled } from './release';
import { changedOf, dropListing, keepBase, keepChanged, type Listed, mayLeave, named, onlyFlow, type Shown, toldOf, whatChanged, whatElseChanged, whatIsShown } from './signature';
import { mayIn, noteAnswer, refusal, seenBy } from './signers';
import { apply, replay, runOf, type RunState, standing, type StepState, type Unit } from './state';
import { doneBy, type Ending, handsOver, type Made, prepareStep, sessionFor, StepAtWork } from './step';

export type Answer = { ok: boolean; error?: string };
export interface Signature {
  step: string;
  hash: string;
  approve: boolean;
  note?: string;
  /** Sent back: only these entries of the step it goes back to (from 0) */
  entries?: number[];
  /** Not at this computer; or a case signs it, in its copy of the project (docs/cases.md) */
  via?: 'phone' | 'case';
}

/** All the files that are left out of what is signed (FlowsRpc['flows.leaveOut']) */
export type LeaveOut = Pick<Signature, 'step' | 'hash'> & { files: string[]; via?: 'phone' };

/** What a run is called, and when it began */
export interface RunNamed {
  name: string;
  about?: string;
  /** "contracts-kit 0.1.2" */
  plugin?: string;
  startedAt: number;
}

export interface RunnerHost {
  app: App;
  root: string;
  now(): number;
  /** The user account the app runs in */
  who(): string;
  /** What another run is called */
  named(run: string): RunNamed | null;
  /** Whether one more session may start */
  mayStart(): boolean;
  /** It waits for a provider that does not answer, however long that takes */
  patient: boolean;
  changed(run: Runner): void;
}

const no = (error: string): Answer => ({ ok: false, error });
/** What waits is looked at again this often at most */
const LOOK_MS = 3000;
const MEANWHILE = 'Something changed while you answered. Look at it again.';
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The journal could not be written: what was to be done is not done */
class NotWritten extends Error {}

export class Runner {
  private journal: Journal | null = null;
  private clock: WorkClock;
  /** What runs now, by its session */
  private readonly live = new Map<string, StepAtWork>();
  private pumping = false;
  private again = false;
  /** Counts what makes work begun before it void: a pause, a stop, the end of the app */
  private epoch = 0;
  private closed = false;
  /** Until a step tries its provider again */
  private later: NodeJS.Timeout | null = null;
  /** Something could start and has no place, or its session is busy */
  private waiting = false;
  /** Why the journal cannot be written; nothing goes on until it can */
  private broken = '';
  /** A limit was reached in the middle of a step, which may still hand over what it has */
  private atLimit = false;
  /** What others changed by now, for what waits with this hash (look) */
  private beside: { hash: string; others?: FlowOthers[] } | null = null;
  private lookedAt = 0;

  constructor(
    private readonly host: RunnerHost,
    private state: RunState,
  ) {
    this.clock = this.clockOf(state);
  }

  private clockOf(state: RunState): WorkClock {
    const left = (): number | null => (state.limits.minutes === undefined ? null : state.limits.minutes * 60_000 - this.clock.ms());
    return new WorkClock(state.ms, this.host.now, left, () => {
      if (limitReached(this.state, this.clock.ms())) this.pauseAtLimit();
      else this.host.changed(this);
    });
  }

  get id(): string {
    return this.state.id;
  }

  get over(): boolean {
    return this.state.over !== undefined;
  }

  /** The run as it stands, for those who ask from outside */
  get now(): RunState {
    return this.state;
  }

  run(): FlowRun {
    const run = seenBy(this.host.app, this.state, this.host.who());
    const minutes = Math.round(this.clock.ms() / 600) / 100;
    if (run.signoff && this.beside?.hash === run.signoff.hash) run.signoff.others = this.beside.others;
    return { ...run, spent: { ...run.spent, minutes }, ...(this.broken && !this.over ? { state: 'paused' as const, reason: this.broken } : {}) };
  }

  /** The sessions at work now */
  sessions(): string[] {
    return [...this.live.keys()];
  }

  // ---------- The journal ----------

  private write(fact: Fact): void {
    try {
      this.journal ??= Journal.open(this.host.root, this.id);
      const entry = this.journal.add(fact, this.host.now(), this.clock.ms());
      apply(this.state, entry);
    } catch (err) {
      this.cannotWrite(err);
      throw new NotWritten();
    }
    this.host.changed(this);
  }

  private cannotWrite(err: unknown): void {
    console.error('[flows] could not write a journal:', err);
    this.broken = `The run stands still: its journal could not be written (${message(err)}). Make room on the disk, then go on.`;
    this.letGo(true);
    this.shut();
    this.host.changed(this);
  }

  private shut(): void {
    try {
      this.journal?.close();
    } catch {
      /* closed is closed */
    }
    this.journal = null;
    if (this.over) dropListing(this.dir);
  }

  /** Forgets what runs; `stop`: ends it too */
  private letGo(stop: boolean): void {
    this.epoch++;
    const all = [...this.live.values()];
    this.live.clear();
    this.atLimit = false;
    this.clock.run(false);
    for (const s of all) s.drop(stop);
  }

  // ---------- What is next ----------

  /** Does what can be done now. Called whenever something changed; it never runs twice at once. */
  pump(): void {
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    void (async () => {
      do {
        this.again = false;
        try {
          while (!this.closed && !this.broken && (await this.one()));
        } catch (err) {
          if (!(err instanceof NotWritten)) this.trouble(err);
        }
      } while (this.again);
      this.pumping = false;
      if (this.over) this.shut();
      this.waitForProvider();
    })();
  }

  /** Looks again when a step that waits for its provider is due */
  private waitForProvider(): void {
    if (this.later) clearTimeout(this.later);
    this.later = null;
    if (this.closed || this.over || this.broken || this.state.paused || this.state.ask) return;
    const due = [...this.state.steps.values()].flatMap((s) => (s.phase === 'open' && s.later?.until !== undefined ? [s.later.until] : []));
    if (!due.length) return;
    const left = Math.min(...due) - this.host.now();
    // (due, and it did not start: something else has the place)
    this.later = setTimeout(() => this.pump(), left > 0 ? Math.max(20, Math.min(patience.lookMs, left)) : 1000);
  }

  /** A mistake of ours must not leave a run that looks as if it worked */
  private trouble(err: unknown): void {
    console.error('[flows] a run failed:', err);
    if (this.closed || this.over || this.state.paused) return;
    this.pause(`Something went wrong in the app: ${message(err)}`);
  }

  /** One move; false: nothing more to do now */
  private async one(): Promise<boolean> {
    const { state } = this;
    this.waiting = false;
    // A step that handed over is over when its session is: what it still does must not run beside the next one
    if ([...this.live.values()].some((s) => s.handed)) return false;
    if (state.flow.copy && !state.worktree && !state.over && !state.paused) return this.makeCopy();
    const move: Move | null = nextMove(state, this.clock.ms(), this.host.now());
    if (!move) return false;
    if ('write' in move) {
      if (move.write.t === 'pause') this.pause(move.write.reason, { reached: move.write.reached });
      else this.write(move.write);
      return true;
    }
    if ('ask' in move) {
      const { epoch } = this;
      const { step, why } = move.ask;
      const now = await this.shown(step, why);
      if (epoch === this.epoch && !state.over) this.ask(step, why, now);
      return true;
    }
    // (one, then a new look: what this one brought may have changed what comes next)
    return this.begin(move.begin[0]);
  }

  private async makeCopy(): Promise<boolean> {
    const { epoch, state } = this;
    try {
      const w = await makeWorktree(this.host.app, state.cwd, state.flow.name);
      const base = keepBase(this.dir, await markProject(w.dir, [this.host.app.userData]));
      if (epoch === this.epoch) this.write({ t: 'copy', path: w.root, branch: w.branch, cwd: w.dir, base });
    } catch (err) {
      if (err instanceof NotWritten) throw err;
      if (epoch === this.epoch) this.pause(`The copy of the project could not be made: ${message(err)}`);
    }
    return true;
  }

  /** Starts one session's part of a step. false: not now, look again when a session ends. */
  private async begin({ step, unit }: Start): Promise<boolean> {
    const { app } = this.host;
    const { epoch, state } = this;
    const waits = (): boolean => {
      const old = sessionFor(app, unit);
      return !this.host.mayStart() || (old !== undefined && (app.runtime.isRunning(old) || app.runtime.agentFor(old).compacting));
    };
    const id = { step: step.step.name, ...(unit.entry === undefined ? {} : { entry: unit.entry }) };
    if (waits()) {
      this.waiting = true;
      return false;
    }
    // (turned off while the run was at work, or while the app was closed)
    const off = policy.why('feature', 'flows');
    if (off) {
      this.pause(`${off} This run stands still.`);
      return true;
    }
    // (a run from before it had a mode of its own has that of its session)
    const mode = policy.mode(state.mode ?? app.configFor(state.sessionId ?? '').permissionMode);
    const old = sessionFor(app, unit);
    if ((old ? app.configFor(old).permissionMode : mode) === 'plan') {
      this.pause(`${old ? `The session of "${step.step.name}" is in Plan mode` : 'This run is in Plan mode'}, and nothing is done in it. Switch to another mode, then go on.`);
      return true;
    }
    let made: Made = {};
    if (!old && step.step.kind === 'agent') {
      try {
        made = await prepareStep(app, step.step, { sessionId: state.sessionId, cwd: state.cwd, model: state.flow.model });
      } catch (err) {
        if (epoch === this.epoch) this.write({ t: 'fail', ...id, why: message(err) });
        return true;
      }
      if (epoch !== this.epoch) return true;
      if (waits()) {
        this.waiting = true;
        return false;
      }
    }
    // From here to the first message nothing waits: the line, the session and its message belong together
    const session = old ?? StepAtWork.newSession(app, state, step, unit, made, mode);
    const by = doneBy(app, session, step.step.kind === 'command');
    const other = otherInstalled(state.flow);
    this.write({ t: 'begin', ...id, session, ...(by || other ? { with: { mode, ...by, ...(other ? { installed: other } : {}) } } : {}) });
    const at = this.at(step, unit, session, old !== undefined);
    this.live.set(session, at);
    this.clock.run(true);
    for (const r of made.files ?? []) at.noteRead(r);
    const bad = at.start();
    if (!bad) return true;
    this.live.delete(session);
    at.drop(false);
    this.clock.run(this.works());
    this.write({ t: 'fail', ...id, why: bad });
    return true;
  }

  private at(step: StepState, unit: Unit, session: string, goesOn: boolean): StepAtWork {
    const id = { step: step.step.name, ...(unit.entry === undefined ? {} : { entry: unit.entry }) };
    const number = [...this.state.steps.keys()].indexOf(step.step.name) + 1;
    const at: StepAtWork = new StepAtWork(this.host.app, this.state, step, unit, session, goesOn, {
      hand: (out) => {
        this.write({ t: 'done', ...id, out });
        this.journal?.result(step.step.name, number, step.round, unit.entry, outText(out));
      },
      did: (fact) => void (this.broken || this.tryWrite({ ...fact, session, ...id })),
      over: (end) => {
        this.live.delete(session);
        this.clock.run(this.works());
        this.atLimit = false;
        if (end.why !== undefined) this.tryWrite(this.ended(step, id, end.why, end));
        this.pump();
      },
      dear: (over) => {
        const theirs = over && limitIsTheirs(over.key, over.of);
        const spent = over?.text.replace(/^Stopped at the spending limit/, '') ?? '.';
        this.pause(`"${step.step.name}" stopped at your ${theirs ? "organisation's " : ''}spending limit${spent} Go on, and it may use that much again; ${theirs ? `if that is too little, ask ${WHO} to raise it` : 'raise "limits" in settings.json first if that is too little'}; or end the run.`);
      },
      stopped: () => this.pause(`You stopped "${step.step.name}". Go on, and it takes up where it was; or end the run.`, { hand: true }),
      mayGoOn: () => {
        if (!limitReached(this.state, this.clock.ms())) return true;
        this.pauseAtLimit();
        return false;
      },
    });
    return at;
  }

  /** What comes of a step that ended in an error: it tries again later, the others go on without it, or everything stops */
  private ended(step: StepState, id: UnitId, why: string, { at, wait }: Ending): Fact {
    if (at === 'passing') {
      const now = this.host.now();
      const { later } = step;
      // (what ran beside the first one fails of the same thing)
      if (later?.until !== undefined && later.until > now) return { t: 'later', ...id, why, until: later.until, nth: later.nth };
      const nth = (later?.nth ?? 0) + 1;
      const until = this.host.patient ? triesAgainAt(nth, now, wait) : null;
      if (until !== null) return { t: 'later', ...id, why, until, nth };
      return { t: 'fail', ...id, why: nth > 1 ? `${why} It was tried again ${nth - 1} times.` : why };
    }
    const beside = step.step.each !== undefined || this.state.flow.steps[step.top].name !== step.step.name;
    return { t: 'fail', ...id, why, ...(at === 'own' && beside ? { own: true } : {}) };
  }

  private by(): { by?: string } {
    const by = this.host.who();
    return by ? { by } : {};
  }

  private tryWrite(fact: Fact): boolean {
    try {
      this.write(fact);
      return true;
    } catch (err) {
      if (err instanceof NotWritten) return false;
      throw err;
    }
  }

  private get dir(): string {
    return path.join(this.host.root, this.id);
  }

  private shown(step: string, why: AskWhy, out = this.state.steps.get(step)?.leftOut): Promise<{ shown: Shown; all: Listed[] }> {
    return whatIsShown(this.state, step, why, { dir: this.dir, edited: this.edited(), skip: [this.host.app.userData], out, others: () => this.others(), flowNow: flowNow(this.state.flow, flowText(this.dir)) });
  }

  /** Who else works in the project */
  private async others(): Promise<Others> {
    const { store, userData } = this.host.app;
    const beside = await elsewhere(userData, this.host.root, this.id, this.state.baseAt);
    const mine = titleIn(this.state);
    const titled = (run: string): string => {
      const r = this.host.named(run) ?? beside.run(run);
      const title = r ? titleOf(r) : '';
      return r && (!r.about || title === mine) ? `${title} · ${beganAt(r.startedAt)}` : title;
    };
    const theirs = new Map(beside.writers.filter((w) => !store.get(w.id)).map((w) => [w.id, w]));
    return {
      get: (id) => store.get(id) ?? theirs.get(id),
      all: () => [...store.all(), ...theirs.values()],
      titleOf: titled,
      startedIn: (run) => {
        const r = beside.run(run);
        // (a run of another process whose journal cannot be read: who started it is not known)
        const session = r ? r.agent : [...theirs.values()].some((w) => w.flow?.run === run) ? '' : undefined;
        return session === undefined ? undefined : { session, known: !!store.get(session) || beside.has(session) };
      },
    };
  }

  private ask(step: string, why: AskWhy, { shown, all }: { shown: Shown; all: Listed[] }, since?: string): void {
    keepChanged(this.dir, shown, all);
    this.write({ t: 'ask', step, why, ...(since ? { since } : {}), ...shown });
  }

  /** What its flow is from, for the line that says it changed */
  private get from(): string {
    return this.state.flow.plugin ?? 'Its flow file';
  }

  /** Every file that changed, of what a person is asked to sign now */
  changed(): FlowFileChange[] | null {
    const { ask } = this.state;
    return (ask && toldOf(this.dir, ask.hash)) ?? null;
  }

  /**
   * Somebody has what waits for a signature before them: what others changed since they were asked is named beside it.
   * What there is to sign stays as it was shown; whether that is still so is looked at when they sign.
   */
  async look(): Promise<void> {
    const { epoch } = this;
    const { ask } = this.state;
    if (!ask || this.broken || this.host.now() - this.lookedAt < LOOK_MS) return;
    this.lookedAt = this.host.now();
    const now = await this.shown(ask.step, ask.why);
    if (epoch !== this.epoch || this.state.ask !== ask) return;
    const was = changedOf(this.dir, ask.hash);
    // (nothing they signed for is another: whoever looks at it now is told of the version at once, not after their answer)
    if (now.shown.hash !== ask.hash) return onlyFlow(ask, was, now.shown, now.all) ? void this.wrote(() => this.ask(ask.step, ask.why, now, whatChanged(ask, was, now.shown, now.all, this.from))) : undefined;
    const before = this.beside?.hash === ask.hash ? this.beside.others : ask.others;
    if (JSON.stringify(before) === JSON.stringify(now.shown.others)) return;
    this.beside = { hash: ask.hash, others: now.shown.others };
    keepChanged(this.dir, now.shown, now.all);
    this.host.changed(this);
  }

  /** Files the steps' own tools changed, whether git knows them or not */
  private edited(): string[] {
    return [...this.state.steps.values()].flatMap((s) => s.sessions).flatMap((x) => Object.keys(this.host.app.store.get(x.id)?.changes ?? {}));
  }

  /** Something of it works, and not only waits for the user */
  private works(): boolean {
    return [...this.live.values()].some((s) => !s.unit.waits);
  }

  // ---------- What happens in its sessions ----------

  onEvent(session: string, ev: AgentEvent): void {
    // A session that ended may have left a place, or was the one a step waits for
    if (this.waiting && ((ev.type === 'run_end' && !ev.continued) || ev.type === 'compact_end')) setImmediate(() => this.pump());
    const at = this.live.get(session);
    if (!at || this.closed) return;
    if (ev.type === 'cost') {
      this.tryWrite({ t: 'spent', session, ...at.spent() });
      if (limitReached(this.state, this.clock.ms())) this.atLimit = true;
    } else if (this.atLimit && ev.type === 'tool_start' && !handsOver(ev)) this.pauseAtLimit();
    if (this.live.get(session) === at) at.onEvent(ev);
  }

  onStatus(session: string, status: SessionStatus): void {
    const at = this.live.get(session);
    if (!at || this.closed || at.handed) return;
    const on = status.attention === 'approval' || status.attention === 'question' ? status.attention : null;
    if (on === (at.unit.waits ?? null)) return;
    this.tryWrite({ t: 'wait', step: at.step.step.name, ...(at.unit.entry === undefined ? {} : { entry: at.unit.entry }), on });
    this.clock.run(this.works());
  }

  // ---------- What a person does ----------

  private pauseAtLimit(): void {
    const limit = limitReached(this.state, this.clock.ms());
    if (limit) this.pause(limit.reason, { reached: limit.reached });
  }

  /** `hand`: the user did it, so nobody has to tell them */
  private pause(reason: string, { reached, hand }: { reached?: keyof FlowLimits; hand?: true } = {}): void {
    if (this.over || this.state.paused || this.closed) return;
    // Written before the sessions end: what they did up to now is cut off, not failed
    this.tryWrite({ t: 'pause', reason, ...(reached ? { reached } : {}), ...(hand ? { hand, ...this.by() } : {}) });
    this.letGo(true);
    this.host.changed(this);
  }

  /** The user holds what is at work, to go on with it later */
  hold(): Answer {
    if (this.over) return no('This run is over already.');
    if (this.broken) return no(this.broken);
    if (this.state.paused) return { ok: true };
    const now = standing(this.state).state;
    if (now !== 'running') return no(now === 'waiting' ? 'Nothing is at work: it waits for you.' : 'Nothing is at work in this run.');
    const steps = [...new Set([...this.live.values()].map((s) => s.step.step))];
    const of = (kind: 'agent' | 'command'): string => steps.filter((s) => (s.kind === 'command') === (kind === 'command')).map((s) => `"${s.name}"`).join(' and ');
    const [agents, commands] = [of('agent'), of('command')];
    const next = [...(agents ? [agents.includes(' and ') ? `${agents} take up where they were` : `${agents} takes up where it was`] : []), ...(commands ? [`the command of ${commands} runs again`] : [])].join(', and ');
    this.pause(`You paused it. ${next ? `Go on, and ${next}.` : 'Go on when you like.'}`, { hand: true });
    return this.broken ? no(this.broken) : { ok: true };
  }

  stop(): Answer {
    if (this.over) return no('This run is over already.');
    if (this.broken && !this.reread()) return no(this.broken);
    if (!this.tryWrite({ t: 'stop' })) return no(this.broken);
    this.letGo(true);
    this.shut();
    this.host.changed(this);
    return { ok: true };
  }

  resume(limits?: FlowLimits): Answer {
    if (this.over) return no('This run is over. Start the flow again.');
    const bad = badLimits(limits);
    if (bad) return no(bad);
    if (this.broken) {
      if (this.reread()) this.wake();
      return this.broken ? no(this.broken) : { ok: true };
    }
    const { state } = this;
    const raised = limits && Object.keys(limits).length ? { limits } : {};
    const next = { ...state, limits: { ...state.limits, ...limits } };
    const still = limitReached(next, this.clock.ms());
    if (still && (state.paused || limits)) return no(state.paused?.reached && !limits ? still.reason : `That is not enough. ${still.reason}`);
    const failed = [...state.steps.values()].filter((s) => s.units.some((u) => u.state === 'failed' && !u.own));
    const later = [...state.steps.values()].some((s) => s.later?.until !== undefined);
    const nowhere = state.verdict && !state.verdict.approve ? state.verdict.step : undefined;
    try {
      if (state.paused || limits || later) this.write({ t: 'resume', ...raised, ...this.by() });
      else if (state.ask) return no(`"${state.ask.step}" waits for an answer: approve it, or send it back with a note.`);
      else if (!failed.length && !nowhere) return no('This run is not paused.');
      else if (this.live.size) return no('Its other sessions are still at work. Go on when they are done.');
      if (!this.live.size) for (const step of [...failed.map((s) => s.step.name), ...(nowhere ? [nowhere] : [])]) this.write({ t: 'again', step, halted: true });
    } catch (err) {
      if (err instanceof NotWritten) return no(this.broken);
      throw err;
    }
    this.pump();
    return { ok: true };
  }

  /** The disk had no room: what is on it counts, as after a restart */
  private reread(): boolean {
    const state = replay(readJournal(this.dir));
    if (!state) return false;
    this.broken = '';
    this.state = state;
    this.clock = this.clockOf(state);
    return true;
  }

  /** Why this is no answer to what waits now, or null */
  private notAsked({ step, hash }: Pick<Signature, 'step' | 'hash'>): string | null {
    const { ask } = this.state;
    if (!ask || ask.step !== step) return this.over ? 'This run is over.' : ask ? `"${ask.step}" is what waits now, not "${step}".` : 'Nothing waits for a signature here.';
    if (this.broken) return this.broken;
    return hash === ask.hash ? null : 'This is not what waits for a signature now. Look at it again.';
  }

  /** The disk may have no room for the answer: then it was none */
  private wrote(write: () => void): Answer | null {
    try {
      write();
      return null;
    } catch (err) {
      if (err instanceof NotWritten) return no(this.broken);
      throw err;
    }
  }

  async sign(answer: Signature): Promise<Answer> {
    const wrong = this.notAsked(answer);
    if (wrong) return no(wrong);
    const { state } = this;
    const ask = state.ask!;
    const note = (answer.note ?? '').trim();
    const mayNot = refusal(this.host.app, state, this.host.who(), answer);
    if (mayNot) return no(mayNot);
    const { epoch } = this;
    const now = await this.shown(ask.step, ask.why);
    // (somebody else was quicker, or the run was stopped meanwhile)
    if (epoch !== this.epoch || state.ask !== ask) return no(MEANWHILE);
    // Who sends it back has seen that it is wrong; who approves must have seen exactly this
    if (answer.approve && now.shown.hash !== ask.hash) {
      const was = changedOf(this.dir, ask.hash);
      const may = mayLeave(was, now.all);
      return this.askAgain(ask, { ...now, shown: { ...now.shown, ...(may.length ? { mayLeave: may } : {}) } }, whatChanged(ask, was, now.shown, now.all, this.from));
    }
    // (what stood apart may be more by now: nobody signs for it, and the record is to say so)
    const others = JSON.stringify(now.shown.others) === JSON.stringify(ask.others) ? undefined : (now.shown.others ?? []);
    const failed = this.wrote(() => this.write({ t: 'signed', step: ask.step, hash: ask.hash, approve: answer.approve, ...(note ? { note } : {}), ...(!answer.approve && answer.entries?.length ? { entries: answer.entries } : {}), ...this.by(), ...(answer.via ? { via: answer.via } : {}), ...(others ? { others } : {}), ...(ask.why === 'sign' ? { may: mayIn(this.host.app, state, ask.step) ?? 'any' } : {}) }));
    if (failed) return failed;
    noteAnswer(this.host.app, state, ask, answer.approve ? 'approved' : 'sent back', answer.via);
    this.pump();
    return { ok: true };
  }

  /** What they were shown is no longer all of it: they are asked for what there is now, and hear what changed */
  private askAgain(ask: NonNullable<RunState['ask']>, now: { shown: Shown; all: Listed[] }, changed: string): Answer {
    return this.wrote(() => this.ask(ask.step, ask.why, now, changed)) ?? no(`${changed} since this was shown. Look at it again, then sign.`);
  }

  /** Other files are left out of what is signed than before. It is a new thing to sign then, and shown as that. */
  async leaveOut(answer: LeaveOut): Promise<Answer> {
    const wrong = this.notAsked(answer);
    if (wrong) return no(wrong);
    const { state, epoch } = this;
    const ask = state.ask!;
    const mayNot = refusal(this.host.app, state, this.host.who(), answer);
    if (mayNot) return no(mayNot);
    const names = [...new Set(answer.files.map((f) => named(state.cwd, path.resolve(state.cwd, f))))];
    const before = ask.out ?? [];
    const out = names.map((name): FlowLeftOut => before.find((x) => x.name === name) ?? { name, at: this.host.now(), ...this.by(), ...(answer.via ? { via: answer.via } : {}) });
    const now = await this.shown(ask.step, ask.why, out);
    if (epoch !== this.epoch || state.ask !== ask) return no(MEANWHILE);
    for (const name of names) {
      if (!now.shown.out?.some((x) => x.name === name)) return no(`Git does not ignore ${name}, so it can't be left out. Sign with it, or send it back.`);
      if (!now.all.some((x) => x.name === name) && !before.some((x) => x.name === name)) return no(`${name} is not among the changed files.`);
    }
    if (now.shown.hash === ask.hash) return { ok: true };
    const changed = whatElseChanged(ask, changedOf(this.dir, ask.hash), now.shown, now.all);
    if (changed) return this.askAgain(ask, now, changed);
    return this.wrote(() => this.ask(ask.step, ask.why, now)) ?? { ok: true };
  }

  /**
   * Why nothing goes on by itself any more, or null: it is over, paused, failed, or a person has to decide. Two rests
   * are the same when their text is.
   */
  rest(): string | null {
    const { state } = this;
    if (this.broken) return `broken ${this.broken}`;
    if (state.over) return state.over;
    if (state.paused) return `paused ${state.paused.reason}`;
    if (state.ask) return `ask ${state.ask.step} ${state.ask.hash}`;
    const now = standing(state).state;
    return now === 'failed' || now === 'stuck' ? now : null;
  }

  /** Another run goes on from it, with the changed flow: this one ends with that, if it is not over */
  wentOn(run: string): void {
    if (!this.over && !this.stop().ok) return;
    this.tryWrite({ t: 'next', run, ...this.by() });
    this.shut();
  }

  /** The agent that started it was told how it stands */
  told(): void {
    this.tryWrite({ t: 'told' });
    if (this.over) this.shut();
  }

  // ---------- The app opens and closes ----------

  /**
   * Goes on where the journal says it was. What was cut off starts again in its session. A step that acts outside, or a
   * command, asks first: what it had done by then nobody knows, and doing it twice may do harm.
   */
  wake(): void {
    if (this.over) return;
    const cut = [...this.state.steps.values()].flatMap((step) => step.units.filter((u) => u.state === 'running').map((unit) => ({ step, unit })));
    const risky = cut.filter(({ step: { step } }) => step.kind === 'command' || step.may === 'outside').sort((a, b) => Number(!!a.unit.waits) - Number(!!b.unit.waits))[0];
    try {
      if (risky) {
        const { step } = risky.step;
        const command = step.kind === 'command';
        // (the line that says the card is answered is on the disk before anything runs: Journal.add)
        const waited = risky.unit.waits && `waited for your ${risky.unit.waits === 'approval' ? 'yes' : 'answer'}`;
        const how = !waited
          ? `in the middle of "${step.name}", which ${command ? 'runs a command' : 'acts outside'}. Look at what it did already.`
          : command
            ? `while "${step.name}" ${waited}. Its command has not run.`
            : `while "${step.name}", which acts outside, ${waited}. ${risky.unit.waits === 'approval' ? 'What it asked for was not done. ' : ''}What it did before that is in its session.`;
        this.write({ t: 'pause', reason: `The app was closed ${how} Go on, and ${command ? (waited ? 'it asks again' : 'the command runs again') : 'it takes up where it was'}; or end the run.` });
        return;
      }
      for (const { step, unit } of cut) this.write({ t: 'cut', step: step.step.name, ...(unit.entry === undefined ? {} : { entry: unit.entry }) });
    } catch (err) {
      if (!(err instanceof NotWritten)) throw err;
      return;
    }
    this.pump();
  }

  /** The app ends, and its sessions with it. Nothing is written: the journal says what was going on. */
  close(): void {
    this.closed = true;
    if (this.later) clearTimeout(this.later);
    this.letGo(false);
    this.shut();
  }
}
