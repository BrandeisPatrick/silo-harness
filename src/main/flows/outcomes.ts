// What the steps of a run came to, for those who hold it against what was expected (cases/). From the run's journal alone.

import path from 'node:path';
import { type Out, readJournal } from './journal';
import { membersOf, resultOf } from './material';
import { replay, type StepState } from './state';

export interface StepOutcome {
  step: string;
  /** Skipped, or never reached: it gave nothing */
  text: string;
  /** What `gives` says it gives: one, or one for each entry of its `each` */
  values: unknown[];
  /** A check's verdict, or a command's. Of steps side by side: that of all of them, as the flow takes it */
  approved?: boolean;
  /** The sessions it was done in, the last one last */
  sessions: string[];
}

/** Where the run waits for a person to sign, and the steps after it; null: it does not */
export function waitsAt(root: string, run: string): { step: string; after: string[] } | null {
  const state = replay(readJournal(path.join(root, run)));
  return state?.ask?.why === 'sign' ? { step: state.ask.step, after: state.flow.steps.slice(state.at + 1).map((s) => s.name) } : null;
}

export function outcomesOf(root: string, run: string): StepOutcome[] {
  const state = replay(readJournal(path.join(root, run)));
  const outsOf = (s: StepState): Out[] => (s.phase === 'skipped' ? [] : s.units.flatMap((u) => (u.out ? [u.out] : [])));
  // (a command that nobody waits for a verdict of has its exit code)
  const verdict = (s: StepState, o: Out): boolean | undefined => o.approved ?? (s.step.kind === 'command' && o.exit !== undefined ? o.exit === 0 : undefined);
  const textOf = (s: StepState): string => (s.phase === 'todo' || s.phase === 'skipped' ? '' : resultOf(s));
  return [...(state?.steps.values() ?? [])].map((s) => {
    const members = membersOf(state!, s.step.name);
    const said = members.flatMap((m) => outsOf(m).map((o) => verdict(m, o))).filter((v) => v !== undefined);
    return {
      step: s.step.name,
      text: s.step.steps ? members.map(textOf).filter(Boolean).join('\n\n') : textOf(s),
      values: outsOf(s).flatMap((o) => (o.value === undefined ? [] : [o.value])),
      ...(said.length ? { approved: said.every(Boolean) } : {}),
      sessions: s.sessions.map((x) => x.id),
    };
  });
}
