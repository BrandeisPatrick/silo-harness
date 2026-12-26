// Where the Flow tab gets its runs from: the main process (flows.*), or a stand-in in memory for the live checks and
// for working on the tab (__oc_debug.flow.mock), as the Diff and Terminal tabs have one.

import type { FlowConsent, FlowFileChange, FlowInfo, FlowLimits, FlowRun, FlowRunSummary, FlowsRpc } from '../../shared/flows';
import { onPush, rpc } from '../rpc.js';

export type RecordFormat = Parameters<FlowsRpc['flows.record']>[1];
type Answer<K extends keyof FlowsRpc> = Promise<ReturnType<FlowsRpc[K]>>;

export interface FlowSource {
  list(sessionId: string): Answer<'flows.list'>;
  runs(sessionId: string): Answer<'flows.runs'>;
  /** Runs of the project's other sessions that wait for the user */
  waiting(sessionId: string): Answer<'flows.waiting'>;
  /** Where the flow would stop when it starts now */
  limits(sessionId: string, name: string): Answer<'flows.limits'>;
  run(runId: string): Answer<'flows.run'>;
  start(sessionId: string, name: string, answers: Record<string, string>, agreed?: string): Answer<'flows.start'>;
  pause(runId: string): Answer<'flows.pause'>;
  stop(runId: string): Answer<'flows.stop'>;
  /** What the run was started with */
  answers(runId: string): Answer<'flows.answers'>;
  resume(runId: string, limits?: FlowLimits): Answer<'flows.resume'>;
  sign(runId: string, answer: Parameters<FlowsRpc['flows.sign']>[1]): Answer<'flows.sign'>;
  leaveOut(runId: string, answer: Parameters<FlowsRpc['flows.leaveOut']>[1]): Answer<'flows.leaveOut'>;
  changed(runId: string): Answer<'flows.changed'>;
  open(sessionId: string, name?: string): Answer<'flows.open'>;
  /** The record of a run as a file, where the save dialog says; no file in the answer: it was closed */
  record(runId: string, as: RecordFormat): Answer<'flows.record'>;
  /** Follows the runs and the files; returns the function that stops it */
  follow(onRun: (run: FlowRun) => void, onChanged: () => void): () => void;
}

export const appFlows: FlowSource = {
  list: (id) => rpc('flows.list', id),
  runs: (id) => rpc('flows.runs', id),
  waiting: (id) => rpc('flows.waiting', id),
  limits: (id, name) => rpc('flows.limits', id, name),
  run: (id) => rpc('flows.run', id),
  start: (id, name, answers, agreed) => rpc('flows.start', id, name, answers, agreed),
  pause: (id) => rpc('flows.pause', id),
  stop: (id) => rpc('flows.stop', id),
  answers: (id) => rpc('flows.answers', id),
  resume: (id, limits) => rpc('flows.resume', id, limits),
  sign: (id, answer) => rpc('flows.sign', id, answer),
  leaveOut: (id, answer) => rpc('flows.leaveOut', id, answer),
  changed: (id) => rpc('flows.changed', id),
  open: (id, name) => rpc('flows.open', id, name),
  record: (id, as) => rpc('flows.record', id, as),
  follow: (onRun, onChanged) => {
    const off = [onPush('flows:run', onRun), onPush('flows:changed', onChanged)];
    return () => off.forEach((f) => f());
  },
};

const summary = (r: FlowRun): FlowRunSummary => ({ id: r.id, name: r.flow.name, about: r.about, state: r.state, sessionId: r.sessionId, cwd: r.cwd, startedAt: r.startedAt, endedAt: r.endedAt, at: r.steps.find((s) => s.state === 'waiting' || s.state === 'running')?.step });

/** The stand-in: flows and runs in memory. It runs nothing; the check pushes each state of a run itself. */
export function mockFlows(flows: FlowInfo[], runs: FlowRun[]) {
  const copy = <T>(v: T): T => structuredClone(v);
  runs = [...runs].sort((a, b) => b.startedAt - a.startedAt);
  let onRun: (run: FlowRun) => void = () => {};
  let onChanged: () => void = () => {};
  const calls: [string, ...unknown[]][] = [];
  /** What each run was started with */
  const given = new Map<string, Record<string, string>>();
  /** The next answer that is not a yes (refuse) */
  let refusal: string | null = null;
  /** Every changed file of what waits for a signature */
  let whole: FlowFileChange[] | null = null;
  /** What has to be agreed to before the next start */
  let wanted: FlowConsent | null = null;
  /** The limits that hold, when they are not those of the file */
  let held: ReturnType<FlowsRpc['flows.limits']> = null;
  const no = (): { ok: false; error: string } | null => {
    const error = refusal;
    refusal = null;
    return error === null ? null : { ok: false, error };
  };
  const find = (id: string): FlowRun | undefined => runs.find((r) => r.id === id);
  /** `quiet`: the state changes, and the window is not told */
  function push(run: FlowRun, quiet = false): void {
    runs = [copy(run), ...runs.filter((r) => r.id !== run.id)].sort((a, b) => b.startedAt - a.startedAt);
    if (!quiet) onRun(copy(run));
  }
  function change(id: string, patch: Partial<FlowRun>): { ok: boolean; error?: string } {
    const run = find(id);
    const refused = no();
    if (refused) return refused;
    if (!run) return { ok: false, error: 'This run is gone.' };
    push({ ...run, ...patch });
    return { ok: true };
  }
  const isOf = (r: FlowRun, session: string): boolean => r.sessionId === session || r.steps.some((s) => s.sessions.some((x) => x.id === session));
  const source: FlowSource = {
    list: async () => copy(flows),
    runs: async (session) => runs.filter((r) => isOf(r, session)).map(summary),
    waiting: async (session) => runs.filter((r) => !isOf(r, session) && ['waiting', 'stuck', 'paused'].includes(r.state)).map(summary),
    limits: async (_session, name) => held ?? { limits: flows.find((f) => f.name === name)?.limits ?? {} },
    run: async (id) => copy(find(id) ?? null),
    start: async (sessionId, name, answers, agreed) => {
      calls.push(['start', name, answers, ...(agreed ? [agreed] : [])]);
      const flow = flows.find((f) => f.name === name)!;
      const refused = no();
      if (refused) return refused;
      if (wanted && agreed !== wanted.hash) return { ok: false, error: 'See what it runs first.', consent: copy(wanted) };
      const run: FlowRun = {
        id: `run-${calls.length}`, flow, state: 'running', sessionId, cwd: '/tmp', startedAt: Date.now(), limits: flow.limits, spent: { usd: 0, tokens: 0, minutes: 0 }, loops: [],
        steps: flow.steps.flatMap((s) => [s, ...(s.steps ?? [])]).map((s, i) => ({ step: s.name, state: i ? 'todo' : 'running', round: i ? 0 : 1, startedAt: i ? undefined : Date.now(), sessions: [] })),
      };
      given.set(run.id, answers);
      push(run);
      return { ok: true, runId: run.id };
    },
    pause: async (id) => {
      calls.push(['pause', id]);
      const at = find(id)?.steps.find((s) => s.state === 'running')?.step;
      return change(id, { state: 'paused', reason: `You paused it. ${at ? `Go on, and "${at}" takes up where it was.` : 'Go on when you like.'}` });
    },
    answers: async (id) => copy(given.get(id) ?? {}),
    stop: async (id) => (calls.push(['stop', id]), change(id, { state: 'stopped', endedAt: Date.now() })),
    resume: async (id, limits) => (calls.push(['resume', id, limits]), change(id, { state: 'running', reached: undefined, raise: undefined, reason: undefined, limits: { ...find(id)?.limits, ...limits } })),
    sign: async (id, answer) => {
      calls.push(['sign', id, answer]);
      if (find(id)?.signoff?.hash !== answer.hash) return { ok: false, error: 'What you were shown has changed.' };
      return change(id, { state: 'running', signoff: undefined, steps: find(id)!.steps.map((s) => (s.step === answer.step ? { ...s, state: answer.approve ? 'done' : 'refused', note: answer.approve ? 'signed by you' : answer.note, waits: undefined } : s)) });
    },
    leaveOut: async (id, answer) => {
      calls.push(['leaveOut', id, answer]);
      const old = find(id)?.signoff;
      if (!old || old.hash !== answer.hash) return { ok: false, error: 'What you were shown has changed.' };
      const { since: _since, mayLeave: _may, out: _out, ...rest } = old;
      const out = answer.files.map((name) => ({ name, at: Date.now() }));
      return change(id, { signoff: { ...rest, files: [...(old.files ?? []), ...(old.out ?? []).map((x) => x.name)].filter((f) => !answer.files.includes(f)), ...(out.length ? { out } : {}), hash: `${old.hash}+${answer.files.join()}` } });
    },
    changed: async () => copy(whole),
    open: async (_session, name) => {
      calls.push(['open', name]);
      if (name) return { ok: true };
      flows = [...flows, { name: 'first-flow', description: 'Writes, checks, and asks you.', file: '/tmp/.silo-harness/flows/first-flow.md', source: 'project', background: '', steps: [], limits: {}, copy: false, asks: [], problems: [] }];
      return { ok: true, made: { name: 'first-flow', file: '.silo-harness/flows/first-flow.md' } };
    },
    record: async (id, as) => (calls.push(['record', id, as]), no() ?? { ok: true, file: `/tmp/${find(id)?.flow.name} ${id}.${as === 'json' ? 'json' : 'md'}` }),
    follow: (run, changed) => {
      onRun = run;
      onChanged = changed;
      return () => {
        onRun = () => {};
        onChanged = () => {};
      };
    },
  };
  return {
    source,
    push,
    refuse: (error: string) => {
      refusal = error;
    },
    consent: (c: FlowConsent) => {
      wanted = c;
    },
    held: (next: typeof held) => {
      held = next;
      onChanged();
    },
    files: (next: FlowInfo[]) => {
      flows = next;
      onChanged();
    },
    changed: (all: FlowFileChange[] | null) => {
      whole = all;
    },
    calls: () => copy(calls),
  };
}

export type FlowMock = ReturnType<typeof mockFlows>;
