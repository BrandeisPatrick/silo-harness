// What a run of a flow is called in the window: the flow's name and what the run was started with. Where two in one list
// would be called the same, each says when it began too. Pure.

import type { FlowGoOn, FlowKept, FlowRun, FlowRunState, FlowRunSummary, FlowSignoff } from '../../shared/flows';

export type NamedRun = Pick<FlowRunSummary, 'id' | 'name' | 'about' | 'startedAt'>;

/** "claim · 1042" */
export const runName = ({ name, about }: Pick<NamedRun, 'name' | 'about'>): string => (about ? `${name} · ${about}` : name);

/** A run as the lists have it, from its events */
export function lineOfRun(r: FlowRun): FlowRunSummary {
  const at = (...states: string[]) => r.steps.find((s) => states.includes(s.state))?.step;
  const through = r.steps.reduce((n, s) => n + (s.through ?? 0), 0);
  return {
    id: r.id, name: r.flow.name, about: r.about, state: r.state, sessionId: r.sessionId, cwd: r.cwd, startedAt: r.startedAt, endedAt: r.endedAt, at: at('waiting') ?? at('running') ?? at('stuck', 'failed'),
    ...(r.later ? { later: r.later } : {}), ...(through ? { through } : {}), ...(r.batch ? { batch: r.batch } : {}), ...(r.command ? { command: true as const } : {}),
  };
}

/** It stands still until the user does something */
const WANTS: FlowRunState[] = ['waiting', 'stuck', 'paused'];

/** Those that want the user, without the one on screen: how many, and the first after it in the list */
export function nextOf(runs: Pick<FlowRunSummary, 'id' | 'state'>[], id = ''): { more: number; next: string } | null {
  const at = runs.findIndex((r) => r.id === id);
  const others = [...runs.slice(at + 1), ...runs.slice(0, Math.max(at, 0))].filter((r) => WANTS.includes(r.state));
  return others.length ? { more: others.length, next: others[0].id } : null;
}

/** Runs that were started at once, as one: "claim, 60 runs", how they stand together, and in words "54 wait for you, 6 done" */
export function manyOf(runs: Pick<FlowRunSummary, 'name' | 'state'>[]): { name: string; state: FlowRunState; line: string } {
  const count = (...states: FlowRunState[]): number => runs.filter((r) => states.includes(r.state)).length;
  const wait = count(...WANTS);
  const [works, failed, done, stopped] = [count('running'), count('failed'), count('done'), count('stopped')];
  const words = [wait && `${wait} ${wait === 1 ? 'waits' : 'wait'} for you`, works && `${works} at work`, failed && `${failed} failed`, done && `${done} done`, stopped && `${stopped} stopped`];
  return { name: `${runs[0].name}, ${runs.length} runs`, state: wait ? 'waiting' : works ? 'running' : failed ? 'failed' : done ? 'done' : 'stopped', line: words.filter(Boolean).join(', ') };
}

/** What is asked once before several of them end */
export const endAllQuestion = (name: string, n: number) => ({ title: n === 1 ? `End the run of "${name}" that is not over?` : `End the ${n} runs of "${name}" that are not over?`, description: 'They cannot go on after that. What their steps gave stays, and so does what they changed in the project.', confirmLabel: n === 1 ? 'End run' : `End ${n} runs`, icon: 'flow' as const });

/** What is asked once before a run ends for good */
export const endQuestion = (name: string) => ({ title: `End "${name}"?`, description: 'It cannot go on after that. What its steps gave stays, and so does what they changed in the project.', confirmLabel: 'End run', icon: 'flow' as const });

/** "2:05 PM", or "Dec 24, 2:05 PM" when that was another day */
export function began(at: number, now: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** "List, Read (118 of 120)" */
export const keptText = (kept: readonly FlowKept[]): string => kept.map(({ step, entries: e }) => (e && e.kept < e.of ? `${step} (${e.kept} of ${e.of})` : step)).join(', ');

/** What going on with a changed flow comes to, for its start page: a name, and what goes with it */
export function goOnRows({ kept, anew, first, signed }: FlowGoOn, now: number): { name: string; text: string; why?: string }[] {
  const why = first ? `${first.step}${first.entry ? `, ${first.entry}` : ''}: ${first.why}.` : undefined;
  return [
    { name: 'Kept', text: keptText(kept) || 'Nothing', ...(anew.length || !why ? {} : { why }) },
    ...(anew.length ? [{ name: 'Done anew', text: anew.join(', '), ...(why ? { why } : {}) }] : []),
    ...(signed.length ? [{ name: 'Asked again', text: signed.map((s) => s.step).join(', '), why: `${signed.map((s) => `${signed.length > 1 ? `${s.step} was signed` : 'Signed'} ${s.by ? `by ${s.by}, ` : ''}${began(s.at, now)}.`).join(' ')} No signature is kept.` }] : []),
  ];
}

/** Above a signature that was given in the run before */
export const beforeText = ({ by, at, done }: NonNullable<FlowSignoff['before']>, now: number): string =>
  `${by ?? 'Somebody'} signed this in the run before, ${began(at, now)}. It is asked again, since the flow has changed.${done ? ` Done after that, and not done again: ${done.join(', ')}.` : ''}`;

/** The names of the runs of one list, by their ids */
export function runNames(runs: NamedRun[], now: number = Date.now()): Map<string, string> {
  const count = new Map<string, number>();
  for (const r of runs) count.set(runName(r), (count.get(runName(r)) ?? 0) + 1);
  return new Map(runs.map((r) => [r.id, count.get(runName(r))! > 1 ? `${runName(r)} · ${began(r.startedAt, now)}` : runName(r)]));
}
