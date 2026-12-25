// What the steps of a run came to, for those who hold it against what was expected (cases/). From the run's journal alone.

import path from 'node:path';
import { readJournal } from './journal';
import { resultOf } from './material';
import { replay } from './state';

export interface StepOutcome {
  step: string;
  /** Skipped, or never reached: it gave nothing */
  text: string;
  /** What `gives` says it gives: one, or one for each entry of its `each` */
  values: unknown[];
  /** A check's verdict, or a command's */
  approved?: boolean;
  /** The sessions it was done in, the last one last */
  sessions: string[];
}

export function outcomesOf(root: string, run: string): StepOutcome[] {
  const state = replay(readJournal(path.join(root, run)));
  return [...(state?.steps.values() ?? [])].map((s) => {
    const outs = s.phase === 'skipped' ? [] : s.units.flatMap((u) => (u.out ? [u.out] : []));
    const said = outs.filter((o) => o.approved !== undefined);
    return {
      step: s.step.name,
      text: s.phase === 'todo' || s.phase === 'skipped' ? '' : resultOf(s),
      values: outs.flatMap((o) => (o.value === undefined ? [] : [o.value])),
      ...(said.length ? { approved: said.every((o) => o.approved) } : {}),
      sessions: s.sessions.map((x) => x.id),
    };
  });
}
