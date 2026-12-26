// What a run of a flow is called in the window: the flow's name and what the run was started with. Where two in one list
// would be called the same, each says when it began too. Pure.

import type { FlowRunSummary } from '../../shared/flows';

export type NamedRun = Pick<FlowRunSummary, 'id' | 'name' | 'about' | 'startedAt'>;

/** "claim · 1042" */
export const runName = ({ name, about }: Pick<NamedRun, 'name' | 'about'>): string => (about ? `${name} · ${about}` : name);

/** What is asked once before a run ends for good */
export const endQuestion = (name: string) => ({ title: `End "${name}"?`, description: 'It cannot go on after that. What its steps gave stays, and so does what they changed in the project.', confirmLabel: 'End run', icon: 'flow' as const });

/** "2:05 PM", or "Dec 24, 2:05 PM" when that was another day */
function began(at: number, now: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The names of the runs of one list, by their ids */
export function runNames(runs: NamedRun[], now: number = Date.now()): Map<string, string> {
  const count = new Map<string, number>();
  for (const r of runs) count.set(runName(r), (count.get(runName(r)) ?? 0) + 1);
  return new Map(runs.map((r) => [r.id, count.get(runName(r))! > 1 ? `${runName(r)} · ${began(r.startedAt, now)}` : runName(r)]));
}
