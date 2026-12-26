// How a run stands, worked out from its journal and nothing else: replay() for the runner, runOf() for the window.
// Pure, and the only place that knows what a line of the journal means.

import type { FlowBatch, FlowInfo, FlowKept, FlowLater, FlowLeftOut, FlowLimits, FlowRun, FlowRunState, FlowRunSummary, FlowSession, FlowSigned, FlowSignoff, FlowStep, FlowStepRun, FlowStepState } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import { aboutOf } from './about';
import type { AskWhy, Entry, GoBack, KeptUnit, Out } from './journal';
import { raised, spentOf } from './limits';
import { clip, entriesOf, fill, inputOf, shownFor, throughLines, toldFiles } from './material';
import { allSteps } from './parse';
import { pluginOf } from './release';
import type { Base, Shown } from './signature';

/** Why a unit is done again, for the message it gets */
export interface Again {
  why: 'back' | 'changed' | 'stuck' | 'failed';
  from?: string;
  by?: GoBack['by'];
  problems?: string[];
  note?: string;
}

/** One session's part of a step: the step itself, or one entry of its `each` */
export interface Unit {
  entry?: number;
  label?: string;
  /** The entry, as text */
  given?: string;
  state: 'todo' | 'running' | 'done' | 'stuck' | 'failed';
  waits?: 'approval' | 'question';
  session?: string;
  out?: Out;
  /** Why it failed */
  why?: string;
  /** … and that is its own trouble: the others go on */
  own?: true;
  /** It is over because a person said so: it gave nothing (stuck), or a check did not approve it (loop) */
  through?: { why: 'stuck' | 'loop'; by?: string };
  again?: Again;
  /** It was cut off in the middle: its session goes on where it was */
  cut?: true;
  /** `out` is from a run before this one */
  kept?: Pick<KeptUnit, 'run' | 'session' | 'with' | 'began' | 'at' | 'read'>;
}

export interface StepState {
  step: FlowStep;
  /** What the run before gave it, until it is opened */
  before?: KeptUnit[];
  /** Which ## heading it is, or is under */
  top: number;
  /** refused: it is a check that sent the run back */
  phase: 'todo' | 'open' | 'over' | 'skipped' | 'refused';
  units: Unit[];
  /** Entries over `at most` */
  left: number;
  /** The step that was to give its list, and was let through without one */
  none?: string;
  round: number;
  /** Why it was skipped */
  why?: string;
  /** A person's step: what was signed, with the note */
  signed?: string;
  /** …and by whom */
  signedBy?: string;
  /** Its provider did not answer, `nth` times in a row. `until`: when it tries again; none: it does now */
  later?: { nth: number; why: string; until?: number };
  /** What was left out when it was asked for last: it stays so when it is asked for again */
  leftOut?: FlowLeftOut[];
  startedAt?: number;
  endedAt?: number;
  sessions: FlowSession[];
}

export interface RunState {
  id: string;
  flow: FlowInfo;
  cwd: string;
  sessionId?: string;
  words: Record<string, string>;
  limits: FlowLimits;
  mode?: PermissionMode;
  base?: Base;
  /** When `base` had been looked at */
  baseAt: number;
  worktree?: { path: string; branch: string };
  startedAt: number;
  endedAt?: number;
  /** The ## step it is at */
  at: number;
  steps: Map<string, StepState>;
  /** How often each check sent the run back */
  used: Map<string, number>;
  spent: Map<string, { tokens: number; usd?: number }>;
  /** Working time so far */
  ms: number;
  /** `hand`: the user did it themselves */
  paused?: { reason: string; reached?: keyof FlowLimits; hand?: true };
  ask?: { step: string; why: AskWhy; since?: string } & Shown;
  /** A person's answer that the run has not acted on yet */
  verdict?: { step: string; why: AskWhy; approve: boolean; by?: string; note?: string; entries?: number[] };
  /** The agent of the session it was started from is still to hear how it went */
  tell?: boolean;
  batch?: FlowBatch;
  /** The run it goes on from, what it has of it, and what was signed there */
  after?: { run: string; startedAt: number; signed: FlowSigned[]; kept: FlowKept[] };
  /** The run that went on from this one */
  next?: string;
  over?: 'done' | 'stopped';
}

/** The date in the {today} of a run: the day it began, here */
function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** What the {words} of a run that began then stand for */
export const wordsOf = (at: number, answers: Record<string, string>): Record<string, string> => ({ today: dayOf(at), ...answers });

/** The entries of a check are those of the step it sends back to, one for one: then only the refused ones go back */
export function sameEntries(state: RunState, from: string, to: string): Set<string> | null {
  const chain = new Set<string>();
  for (let s = state.steps.get(from)?.step; s?.each; s = state.steps.get(s.each.in)?.step) {
    chain.add(s.name);
    if (s.name === to) return chain;
  }
  return null;
}

/** The journal, line by line. null: it does not say how the run began. */
export function replay(entries: readonly Entry[]): RunState | null {
  const first = entries[0];
  if (first?.t !== 'start') return null;
  const state = firstOf(first);
  for (const e of entries.slice(1)) apply(state, e);
  // (cut off while it was written: it would do again what it was to keep. The run before is as it was)
  return first.after && state.after!.kept.length < first.after.parts ? null : state;
}

/** After the first line alone */
export function firstOf(first: Entry & { t: 'start' }): RunState {
  const steps = new Map<string, StepState>();
  first.flow.steps.forEach((s, top) => {
    for (const step of allSteps([s])) steps.set(step.name, { step, top, phase: 'todo', units: [], left: 0, round: 0, sessions: [] });
  });
  const state: RunState = {
    id: first.id,
    flow: first.flow,
    cwd: first.cwd,
    ...(first.sessionId ? { sessionId: first.sessionId } : {}),
    words: wordsOf(first.at, first.answers),
    limits: first.limits,
    ...(first.mode ? { mode: first.mode } : {}),
    ...(first.base ? { base: first.base } : {}),
    baseAt: first.baseAt ?? first.at,
    ...(first.tell ? { tell: true } : {}),
    ...(first.batch ? { batch: first.batch } : {}),
    ...(first.after ? { after: { run: first.after.run, startedAt: first.after.startedAt, signed: first.after.signed, kept: [] } } : {}),
    startedAt: first.at,
    at: 0,
    steps,
    used: new Map(),
    spent: new Map(),
    ms: 0,
  };
  return state;
}

/** Adds one line of the journal to the state */
export function apply(state: RunState, e: Entry): void {
  state.ms = Math.max(state.ms, e.ms);
  const step = 'step' in e ? state.steps.get(e.step) : undefined;
  if ('step' in e && !step) return;
  const unit = step?.units.find((u) => u.entry === ('entry' in e ? e.entry : undefined));
  const mark = (u: Unit, to: FlowStepState): void => {
    const s = step!.sessions.find((x) => x.id === u.session);
    if (s) s.state = to;
  };
  switch (e.t) {
    case 'kept':
      step!.before = e.units;
      state.after?.kept.push({ step: e.step, ...(step!.step.each ? { entries: { kept: e.units.length, of: e.of } } : {}) });
      break;
    case 'copy':
      state.cwd = e.cwd;
      state.worktree = { path: e.path, branch: e.branch };
      state.base = e.base;
      state.baseAt = e.at;
      break;
    case 'open':
      open(state, step!, e.at);
      break;
    case 'skip':
      for (const s of family(state, step!)) Object.assign(s, { phase: 'skipped', why: e.why, units: [], signed: undefined });
      break;
    case 'begin':
      if (!unit) break;
      Object.assign(unit, { state: 'running', session: e.session, waits: undefined });
      if (step!.later) step!.later = { nth: step!.later.nth, why: step!.later.why };
      {
        const known = step!.sessions.find((s) => s.id === e.session);
        if (known) Object.assign(known, { round: step!.round, state: 'running' });
        else step!.sessions.push({ id: e.session, round: step!.round, ...(unit.entry === undefined ? {} : { entry: unit.entry, label: unit.label }), state: 'running' });
      }
      break;
    case 'wait':
      if (unit?.state !== 'running') break;
      unit.waits = e.on ?? undefined;
      mark(unit, e.on ? 'waiting' : 'running');
      break;
    case 'spent':
      // (it answers again, so the next time it does not is a first one)
      if (e.tokens > (state.spent.get(e.session)?.tokens ?? 0)) for (const s of state.steps.values()) if (s.later && s.later.until === undefined && s.sessions.some((x) => x.id === e.session)) s.later = undefined;
      state.spent.set(e.session, { tokens: e.tokens, ...(e.usd === undefined ? {} : { usd: e.usd }) });
      break;
    case 'done':
      if (!unit) break;
      Object.assign(unit, { state: e.out.stuck ? 'stuck' : 'done', out: e.out, waits: undefined, again: undefined, cut: undefined, why: undefined, own: undefined, through: undefined, kept: undefined });
      step!.endedAt = e.at;
      mark(unit, e.out.stuck ? 'stuck' : e.out.approved === false ? 'refused' : 'done');
      break;
    case 'fail':
      if (!unit) break;
      Object.assign(unit, { state: 'failed', why: e.why, own: e.own, waits: undefined });
      step!.endedAt = e.at;
      if (!e.own) step!.later = undefined;
      mark(unit, 'failed');
      break;
    case 'later':
      if (!unit) break;
      cut(step!, unit);
      // (its session has the error in it: it is not told that it was interrupted)
      Object.assign(unit, { cut: undefined, again: unit.again ?? { why: 'failed' } });
      step!.later = { nth: e.nth, why: e.why, until: e.until };
      break;
    case 'cut':
      if (unit?.state === 'running') cut(step!, unit);
      break;
    case 'again':
      for (const s of family(state, step!))
        for (const u of s.units)
          if (e.halted ? u.state === 'failed' && !u.own : unmade(u)) Object.assign(u, { state: 'todo', own: undefined, again: { ...(u.again ?? {}), why: u.again?.why === 'back' ? 'back' : u.state === 'stuck' ? 'stuck' : 'failed', ...(e.note ? { note: e.note } : {}) } });
      state.verdict = undefined;
      break;
    case 'accept':
      for (const s of family(state, step!))
        for (const u of s.units) {
          if (!unmade(u)) continue;
          if (u.state === 'failed') u.out = { text: `It ended in an error: ${u.why}`, stuck: true };
          Object.assign(u, { state: 'done', why: undefined, own: undefined, through: letThrough(state, 'stuck') });
          if (u.out?.approved === false) u.out = { ...u.out, approved: true };
        }
      state.verdict = undefined;
      break;
    case 'go':
      if (e.back) goBack(state, e.from, e.back, e.at);
      else goOn(state, e.from, e.at);
      break;
    case 'ask':
      state.ask = askOf(e);
      step!.leftOut = e.out;
      break;
    case 'signed':
      if (!state.ask) break;
      state.verdict = { step: e.step, why: state.ask.why, approve: e.approve, ...(e.by ? { by: e.by } : {}), ...(e.note ? { note: e.note } : {}), ...(e.entries ? { entries: e.entries } : {}) };
      if (state.ask.why === 'sign' && e.approve) {
        const shows = shownFor(state, e.step, 'sign').shows;
        step!.signed = [...shows.map((s) => (shows.length > 1 ? `### ${s.title}\n${s.markdown}` : s.markdown)), ...(e.note ? [`The person who signed adds: ${e.note}`] : [])].join('\n\n') || 'Signed.';
        step!.signedBy = e.by;
      }
      state.ask = undefined;
      break;
    case 'pause':
      state.paused = { reason: e.reason, ...(e.reached ? { reached: e.reached } : {}), ...(e.hand ? { hand: true } : {}) };
      // Nothing runs while it is paused
      for (const s of state.steps.values()) for (const u of s.units) if (u.state === 'running') cut(s, u);
      break;
    case 'resume':
      state.paused = undefined;
      // (whoever says so does not want to wait any longer)
      for (const s of state.steps.values()) s.later = undefined;
      if (e.limits) state.limits = { ...state.limits, ...e.limits };
      break;
    case 'mode':
      state.mode = e.mode;
      break;
    case 'told':
      state.tell = undefined;
      break;
    case 'next':
      // (whoever is to hear how it went hears it of that one)
      state.next = e.run;
      state.tell = undefined;
      break;
    case 'stop':
    case 'end':
      state.over = e.t === 'stop' ? 'stopped' : 'done';
      state.endedAt = e.at;
      if (e.t === 'stop') for (const s of state.steps.values()) for (const x of s.sessions) if (x.state === 'running' || x.state === 'waiting') x.state = 'stopped';
      break;
  }
}

/** It ran and gave nothing: a person decides whether the run goes on without it */
export const unmade = (u: Unit): boolean => u.state === 'stuck' || u.state === 'failed';

/** By whom: the answer the run acts on */
const letThrough = (state: RunState, why: 'stuck' | 'loop'): Unit['through'] => ({ why, ...(state.verdict?.by ? { by: state.verdict.by } : {}) });

/** A step and the steps under it */
const family = (state: RunState, s: StepState): StepState[] => [s, ...(s.step.steps ?? []).map((k) => state.steps.get(k.name)!)];

function cut(s: StepState, u: Unit): void {
  Object.assign(u, { state: 'todo', cut: true, waits: undefined });
  const x = s.sessions.find((y) => y.id === u.session);
  if (x) x.state = 'todo';
}

function open(state: RunState, s: StepState, at: number): void {
  Object.assign(s, { phase: 'open', round: s.round + 1, startedAt: at, endedAt: undefined, why: undefined, signed: undefined, later: undefined });
  if (s.step.kind === 'group' || s.step.kind === 'person') return;
  if (!s.step.each) {
    s.units = [has(state, s, s.units[0] ?? { state: 'todo' })];
    return used(state, s);
  }
  const { entries, left, none } = entriesOf(state, s.step);
  Object.assign(s, { left, none });
  s.units = entries.map((e, i) => has(state, s, { ...(s.units[i] ?? { state: 'todo' as const }), entry: i, label: e.label, given: e.text }));
  used(state, s);
}

/** What it had from the run before is in its parts now. Is some of it not, then what it works from is another, and nothing after it is kept either */
function used(state: RunState, s: StepState): void {
  const lost = s.before?.some((k) => !s.units.find((u) => u.entry === k.entry)?.kept);
  for (const x of lost ? state.steps.values() : [s]) if (x === s || x.top > s.top) x.before = undefined;
}

/** The part with its result, when the run before gave it one and all it works from is still the same */
function has(state: RunState, s: StepState, unit: Unit): Unit {
  const k = unit.state === 'todo' && !unit.out ? s.before?.find((x) => x.entry === unit.entry) : undefined;
  if (!k || k.input !== inputOf(state, s.step, unit.given)) return unit;
  const { out, run, session, began, at } = k;
  s.sessions.push({ id: session, round: s.round, ...(unit.entry === undefined ? {} : { entry: unit.entry, label: unit.label }), state: out.approved === false ? 'refused' : 'done', kept: true });
  return { ...unit, state: 'done', out, kept: { run, session, ...(k.with ? { with: k.with } : {}), began, at, ...(k.read ? { read: k.read } : {}) } };
}

/** The step is over, whatever a check may have said: a person approved it, or it approved */
function goOn(state: RunState, from: string, at: number): void {
  const s = state.steps.get(from);
  if (!s) return;
  for (const x of family(state, s)) if (x.phase !== 'skipped') Object.assign(x, { phase: 'over', endedAt: x.endedAt ?? at });
  // A check that said no to the end, and a person who said that the run goes on
  if (state.verdict?.why === 'loop') for (const x of family(state, s)) for (const u of x.units) if (u.out?.approved === false) u.through = letThrough(state, 'loop');
  state.at = s.top + 1;
  state.verdict = undefined;
}

/** The steps from `to` up to the one that did not approve are done again; those before keep what they gave */
function goBack(state: RunState, from: string, back: GoBack, at: number): void {
  const check = state.steps.get(from);
  const to = state.steps.get(back.to);
  if (!check || !to) return;
  const chain = back.entries ? sameEntries(state, from, back.to) : null;
  if (back.by === 'person') {
    // They have seen where it stands: the checks before them may send it back as often as at the start
    for (const s of state.steps.values()) if (s.top < check.top) state.used.delete(s.step.name);
    if (check.step.kind !== 'person') state.used.delete(from);
  }
  if (back.by === 'check' || check.step.kind === 'person') state.used.set(from, (state.used.get(from) ?? 0) + 1);
  // What the run before gave to later steps came of the files as they were: it holds only where nothing is done again but some entries that change none
  const looks = back.entries && [...state.steps.values()].every((s) => s.top < to.top || s.top > check.top || s.step.may === 'look');
  if (!looks) for (const s of state.steps.values()) s.before = undefined;
  for (const s of state.steps.values()) {
    if (s.top < to.top || s.top > check.top || (s.top === to.top && s !== to)) continue;
    const isTarget = s === to;
    const top = state.flow.steps[s.top];
    const partly = back.entries && (isTarget || chain?.has(s.step.name)) ? back.entries : null;
    // A step made from another's list, whose list is made again: its entries are others then
    if (!isTarget && s.step.each && !chain?.has(s.step.name)) s.units = [];
    for (const u of s.units) {
      if (partly && !partly.includes(u.entry!)) continue;
      const nth = partly ? partly.indexOf(u.entry!) : 0;
      const again: Again = isTarget ? { why: 'back', from, by: back.by, problems: back.problems[partly ? nth : 0] ?? back.problems.flat(), ...(back.note ? { note: back.note } : {}) } : { why: 'changed' };
      Object.assign(u, { state: 'todo', again, cut: undefined, why: undefined, through: undefined });
      // A checker is new each round: it does not defend what it said before. A maker remembers what it tried.
      if (!isTarget && (top.back || s.step.kind === 'command')) Object.assign(u, { session: undefined, again: undefined });
    }
    s.phase = s === check || (top === check.step && s.units.some((u) => u.out?.approved === false)) ? 'refused' : 'todo';
    if (s === check) s.endedAt = at;
  }
  state.at = to.top;
  state.verdict = undefined;
}

// ---------- For the window ----------

function unitsState(state: RunState, units: Unit[]): FlowStepState {
  const running = units.filter((u) => u.state === 'running');
  if (state.over === 'stopped') return 'stopped';
  if (running.length) return running.every((u) => u.waits) ? 'waiting' : 'running';
  if (units.some((u) => u.state === 'failed' && !u.own)) return 'failed';
  // (the others go on first; then a person is asked about all of them at once)
  if (units.some((u) => u.state === 'stuck') && !units.some((u) => u.state === 'todo')) return 'stuck';
  if (units.some(unmade) && !units.some((u) => u.state === 'todo')) return 'failed';
  if (units.every((u) => u.state === 'done')) return units.some((u) => u.out?.approved === false) ? 'refused' : 'done';
  // Cut off, and it goes on when the user says so
  if (state.paused && units.some((u) => u.cut)) return 'waiting';
  return units.some((u) => u.state === 'done' || unmade(u)) ? 'running' : 'todo';
}

function stepState(state: RunState, s: StepState): FlowStepState {
  if (s.phase === 'over') return 'done';
  if (s.phase !== 'open') return s.phase;
  if (state.ask?.step === s.step.name) return state.ask.why === 'sign' ? 'waiting' : 'stuck';
  if (s.step.kind === 'person') return state.over === 'stopped' ? 'stopped' : state.verdict && !state.verdict.approve ? (s.step.back ? 'refused' : 'stuck') : 'todo';
  if (s.step.kind === 'group') return unitsState(state, s.step.steps!.map((k) => state.steps.get(k.name)!).flatMap((k) => (k.units.length || k.phase === 'over' || k.phase === 'skipped' ? k.units : [{ state: 'todo' as const }])));
  const now = unitsState(state, s.units);
  return now === 'todo' && s.later?.until !== undefined ? 'running' : now;
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function noteOf(state: RunState, s: StepState, shown: FlowStepState): string | undefined {
  if (shown === 'skipped') return s.why;
  if (s.step.kind === 'person') return shown === 'done' ? `signed${s.signedBy ? ` by ${s.signedBy}` : ''}` : undefined;
  const units = family(state, s).flatMap((x) => x.units);
  const open = units.filter(unmade).length;
  if (open > 1 && (shown === 'failed' || shown === 'stuck')) return `${open} of ${units.length} could not be done`;
  const through = units.filter((u) => u.through);
  if (through.length && shown === 'done') return units.length > 1 ? `${units.length - through.length} of ${units.length}, ${through.length} let through` : `let through${through[0].through!.by ? ` by ${through[0].through!.by}` : ''}`;
  const kept = units.filter((u) => u.kept && u.state === 'done').length;
  if (kept && shown === 'done') return kept < units.length ? `${kept} of ${units.length} kept` : 'kept';
  const failed = units.find((u) => u.state === 'failed' && (shown === 'failed' || shown === 'stuck'));
  if (failed) return clip(failed.why ?? '', 200);
  const out = s.step.kind === 'command' ? s.units[0]?.out : undefined;
  if (out?.exit !== undefined && shown !== 'running') return out.exit === 0 ? lastLine(out.text) : `ended with exit code ${out.exit}`;
  const stuck = units.find((u) => u.state === 'stuck');
  if (stuck && shown === 'stuck') return clip(stuck.out?.text ?? '', 200);
  const judged = units.filter((u) => u.out?.approved !== undefined && (u.state === 'done' || shown === 'refused'));
  const problems = judged.reduce((n, u) => n + (u.out!.approved === false ? Math.max(1, u.out!.problems?.length ?? 0) : 0), 0);
  if (problems) return count(problems, 'problem');
  if (s.left) return `${s.left} left out: at most ${s.step.each!.max}`;
  if (judged.length && shown === 'done') return 'approved';
  return undefined;
}

/** "48 passed": what a command said last, before the line with its exit code */
const lastLine = (text: string): string => clip(text.split('\n').filter((l) => l.trim() && !/^\[exit code: /.test(l)).pop() ?? 'ended with exit code 0', 80);

function stepRun(state: RunState, s: StepState): FlowStepRun {
  const shown = stepState(state, s);
  const spent = s.sessions.map((x) => state.spent.get(x.id)).filter((x) => x !== undefined);
  const waits = shown !== 'waiting' ? undefined : s.step.kind === 'person' ? ('signature' as const) : s.units.find((u) => u.waits)?.waits;
  const note = noteOf(state, s, shown);
  const through = s.units.filter((u) => u.through).length;
  const kept = s.units.filter((u) => u.kept && u.state === 'done').length;
  return {
    step: s.step.name,
    state: shown,
    round: s.round,
    ...(note ? { note } : {}),
    ...(through ? { through } : {}),
    ...(kept ? { kept } : {}),
    ...(s.startedAt === undefined ? {} : { startedAt: s.startedAt }),
    ...(s.endedAt === undefined || shown === 'running' || shown === 'waiting' ? {} : { endedAt: s.endedAt }),
    ...(spent.length ? { tokens: spent.reduce((n, x) => n + x.tokens, 0) } : {}),
    ...(spent.length && spent.every((x) => x.usd !== undefined) ? { usd: spent.reduce((n, x) => n + x.usd!, 0) } : {}),
    ...(s.step.each && s.phase !== 'todo' && s.phase !== 'skipped' ? { progress: progressOf(s) } : {}),
    ...(s.later?.until === undefined || shown !== 'running' ? {} : { later: s.later.until }),
    sessions: s.sessions.map((x) => ({ ...x })),
    ...(waits ? { waits } : {}),
  };
}

function progressOf(s: StepState): NonNullable<FlowStepRun['progress']> {
  const open = s.units.filter(unmade).length;
  return { done: s.units.filter((u) => u.state === 'done' && !u.through).length, of: s.units.length, ...(open ? { open } : {}) };
}

/** Nothing is at work, and what comes next waits for the provider: the first of its steps that tries again */
function laterOf(state: RunState): FlowLater | undefined {
  if (state.over || state.paused || state.ask) return undefined;
  const steps = [...state.steps.values()].filter((s) => s.phase === 'open');
  if (steps.some((s) => s.units.some((u) => u.state === 'running' || (u.state === 'failed' && !u.own)))) return undefined;
  const next = steps.flatMap((s) => (s.later?.until === undefined ? [] : [{ until: s.later.until, why: s.later.why }])).sort((a, b) => a.until - b.until);
  return next[0];
}

/** The run's own state and why it is so */
export function standing(state: RunState): { state: FlowRunState; reason?: string } {
  if (state.over) return state.over === 'stopped' && state.at < state.flow.steps.length ? { state: 'stopped', reason: `Stopped at "${state.flow.steps[state.at].name}".` } : { state: state.over };
  if (state.paused) return { state: 'paused', reason: state.paused.reason };
  if (state.ask) {
    if (state.ask.why === 'sign') return { state: 'waiting' };
    return { state: 'stuck', reason: shownFor(state, state.ask.step, state.ask.why).text };
  }
  const v = state.verdict;
  if (v && !v.approve && v.why === 'sign' && !state.steps.get(v.step)?.step.back) return { state: 'stuck', reason: `"${v.step}" was sent back${v.note ? `: ${v.note.trim().replace(/\.$/, '')}` : ''}. The flow does not say which step does it again. Change what is needed yourself and go on to sign again, or end the run.` };
  const units = [...state.steps.values()].filter((s) => s.top === state.at).flatMap((s) => s.units.map((u) => ({ s, u })));
  const running = units.filter(({ u }) => u.state === 'running');
  if (running.length) return { state: running.every(({ u }) => u.waits) ? 'waiting' : 'running' };
  const failed = units.find(({ u }) => u.state === 'failed' && !u.own);
  if (failed) return { state: 'failed', reason: `"${failed.s.step.name}" ended in an error: ${failed.u.why}` };
  return { state: 'running' };
}

type Ask = NonNullable<RunState['ask']>;

const askOf = (e: Ask): Ask => ({ step: e.step, why: e.why, hash: e.hash, ...toldFiles(e), ...(e.uncovered ? { uncovered: e.uncovered } : {}), ...(e.flowNow ? { flowNow: e.flowNow } : {}), ...(e.since ? { since: e.since } : {}) });

function signoffOf(state: RunState, ask: Ask): FlowSignoff {
  const { why, ...told } = askOf(ask);
  const through = throughLines(state);
  const before = why === 'sign' ? signedBefore(state, ask.step) : undefined;
  return { ...told, ...shownFor(state, ask.step, why), ...(through.length ? { through } : {}), ...(before ? { before } : {}) };
}

/** What a person is told who said yes to this in the run before: that they did, and what was done after it and is not done again */
export function signedBefore(state: RunState, step: string): FlowSignoff['before'] {
  const was = state.after?.signed.find((s) => s.step === step);
  if (!was) return undefined;
  const { top } = state.steps.get(step)!;
  const done = [...state.steps.values()].filter((s) => s.top > top && s.before?.length).map((s) => s.step.name);
  return { ...(was.by ? { by: was.by } : {}), at: was.at, ...(done.length ? { done } : {}) };
}

/** The run as the window draws it */
export function runOf(state: RunState): FlowRun {
  const { usd, tokens } = spentOf(state);
  const raise = raised(state);
  const about = aboutOf(state.flow, state.words);
  const later = laterOf(state);
  const through = throughLines(state);
  const loops = [...state.steps.values()].flatMap(({ step }) => (step.back ? [{ from: step.name, to: step.back.to, used: state.used.get(step.name) ?? 0, ...(step.back.max === undefined ? {} : { max: step.back.max }) }] : []));
  return {
    id: state.id,
    flow: state.flow,
    ...(about ? { about } : {}),
    ...standing(state),
    ...(later ? { later } : {}),
    ...(through.length ? { through } : {}),
    ...(state.sessionId ? { sessionId: state.sessionId } : {}),
    ...(state.batch ? { batch: state.batch } : {}),
    cwd: state.cwd,
    ...(state.mode ? { mode: state.mode } : {}),
    ...(state.worktree ? { worktree: state.worktree } : {}),
    startedAt: state.startedAt,
    ...(state.endedAt === undefined ? {} : { endedAt: state.endedAt }),
    steps: [...state.steps.values()].map((s) => stepRun(state, s)),
    loops,
    spent: { ...(usd === undefined ? {} : { usd }), tokens, minutes: Math.round(state.ms / 600) / 100 },
    limits: state.limits,
    ...(state.ask ? { signoff: signoffOf(state, state.ask) } : {}),
    ...(state.paused?.reached ? { reached: state.paused.reached } : {}),
    ...(raise ? { raise } : {}),
    ...(state.after ? { after: { run: state.after.run, startedAt: state.after.startedAt, kept: state.after.kept } } : {}),
    ...(state.next ? { next: state.next } : {}),
  };
}

export function summaryOf(state: RunState): FlowRunSummary {
  const at = state.over === 'done' ? undefined : state.flow.steps[state.at]?.name;
  const about = aboutOf(state.flow, state.words);
  const later = laterOf(state);
  const through = [...state.steps.values()].flatMap((s) => s.units.filter((u) => u.through)).length;
  const plugin = pluginOf(state.flow);
  return {
    id: state.id,
    name: state.flow.name,
    ...(about ? { about } : {}),
    ...(plugin ? { plugin } : {}),
    state: standing(state).state,
    ...(state.sessionId ? { sessionId: state.sessionId } : {}),
    cwd: state.cwd,
    startedAt: state.startedAt,
    ...(state.endedAt === undefined ? {} : { endedAt: state.endedAt }),
    ...(at ? { at } : {}),
    ...(later ? { later } : {}),
    ...(through ? { through } : {}),
    ...(state.batch ? { batch: state.batch } : {}),
  };
}

/** The text of a step with the answers in it */
export const briefOf = (state: RunState, step: FlowStep): string => fill(step.brief, state.words);
