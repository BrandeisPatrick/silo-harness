// What a run does next, worked out from how it stands. No model is asked, and nothing is done here: the runner writes
// the line, starts the sessions or asks the person that this names. Pure.

import type { FlowStep } from '../../shared/flows';
import type { AskWhy, Fact } from './journal';
import { limitReached } from './limits';
import { membersOf, openProblems, wordOf } from './material';
import { type RunState, sameEntries, type StepState, type Unit, unmade } from './state';

export interface Start {
  step: StepState;
  unit: Unit;
}

export type Move =
  /** Write this down, then look again */
  | { write: Fact }
  /** These may start, in this order, as far as there are free sessions */
  | { begin: Start[] }
  | { ask: { step: string; why: AskWhy } };

/** Entries of an `each` that are worked on at once. Where files change or something goes out, one after the other. */
const SIDE_BY_SIDE = 3;
const widthOf = (step: FlowStep): number => (!step.each || step.may === 'files' || step.may === 'outside' ? 1 : SIDE_BY_SIDE);

/** Why a step is left out, or '' */
function skipped(state: RunState, step: FlowStep): string {
  if (!step.onlyIf) return '';
  const word = wordOf(state.steps.get(step.onlyIf.step));
  if (word === step.onlyIf.is) return '';
  return typeof word === 'string' ? `"${step.onlyIf.step}" gave "${word}", not "${step.onlyIf.is}"` : `"${step.onlyIf.step}" gave no word`;
}

const reach = (state: RunState, step: FlowStep): Move => {
  const why = skipped(state, step);
  return { write: why ? { t: 'skip', step: step.name, why } : { t: 'open', step: step.name } };
};

/** Its provider did not answer, and the time to try again has not come */
const isLater = (s: StepState, now: number): boolean => (s.later?.until ?? 0) > now;

/** `now`: the time on the wall. null: nothing to do now. It waits for a session, the provider or a person, or it is over. */
export function nextMove(state: RunState, ms: number, now = Infinity): Move | null {
  if (state.over || state.paused || state.ask) return null;
  const top = state.flow.steps[state.at];
  if (!top) return { write: { t: 'end' } };
  if (state.verdict) return decided(state, state.verdict);

  const here = state.steps.get(top.name)!;
  if (here.phase === 'skipped') return { write: { t: 'go', from: top.name } };
  if (here.phase !== 'open') return reach(state, top);
  if (top.kind === 'person') return { ask: { step: top.name, why: 'sign' } };
  const members = membersOf(state, top.name);
  for (const m of members) if (m.phase !== 'open' && m.phase !== 'skipped') return reach(state, m.step);

  const units = members.filter((m) => m.phase === 'open').flatMap((step) => step.units.map((unit) => ({ step, unit })));
  const running = units.some(({ unit }) => unit.state === 'running');
  // (it would stop the others as well: what runs beside it goes on to its end, and nothing new starts)
  if (units.some(({ unit }) => unit.state === 'failed' && !unit.own)) return null;
  const todo = members.flatMap((step) => {
    if (step.phase !== 'open' || isLater(step, now)) return [];
    const free = widthOf(step.step) - step.units.filter((u) => u.state === 'running').length;
    return step.units.filter((u) => u.state === 'todo').slice(0, Math.max(0, free)).map((unit) => ({ step, unit }));
  });
  if (todo.length) {
    const limit = limitReached(state, ms);
    return limit ? { write: { t: 'pause', ...limit } } : { begin: todo };
  }
  if (running || units.some(({ unit }) => unit.state === 'todo')) return null;
  // What could not be done kept nothing else from being done. Now a person is asked, once, about all of it
  if (units.some(({ unit }) => unmade(unit))) return { ask: { step: top.name, why: 'stuck' } };
  return judged(state, top);
}

/** Every session of the step is done: on, back, or a person decides */
function judged(state: RunState, top: FlowStep): Move {
  const open = top.back ? openProblems(state, top.name) : [];
  if (!top.back || !open.length) return { write: { t: 'go', from: top.name } };
  if ((state.used.get(top.name) ?? 0) >= (top.back.max ?? 0)) return { ask: { step: top.name, why: 'loop' } };
  return { write: { t: 'go', from: top.name, back: { to: top.back.to, by: 'check', ...backWith(state, top, top.back.to) } } };
}

/** What goes back with it: when check and maker work through the same entries, only those that were not approved */
function backWith(state: RunState, check: FlowStep, to: string): { problems: string[][]; entries?: number[] } {
  const open = openProblems(state, check.name);
  if (sameEntries(state, check.name, to)) return { entries: open.map((p) => p.entry!), problems: open.map((p) => p.problems) };
  const units = state.steps.get(check.name)!.units;
  return { problems: [open.flatMap((p) => (p.entry === undefined ? p.problems : p.problems.map((x) => `${units[p.entry!].label}: ${x}`)))] };
}

/** A person has answered */
function decided(state: RunState, v: NonNullable<RunState['verdict']>): Move | null {
  const { step } = state.steps.get(v.step)!;
  const note = v.note ? { note: v.note } : {};
  if (v.approve) return { write: v.why === 'stuck' ? { t: 'accept', step: v.step } : { t: 'go', from: v.step } };
  if (v.why === 'stuck') return { write: { t: 'again', step: v.step, ...note } };
  // (sent back, and the file does not say where to: the user sees to it and signs again)
  if (!step.back) return null;
  if (v.why === 'loop') return { write: { t: 'go', from: v.step, back: { to: step.back.to, by: 'person', ...backWith(state, step, step.back.to), ...note } } };
  const some = v.entries?.length && state.steps.get(step.back.to)!.step.each ? { entries: v.entries, problems: v.entries.map((): string[] => []) } : { problems: [] };
  return { write: { t: 'go', from: v.step, back: { to: step.back.to, by: 'person', ...some, ...note } } };
}
