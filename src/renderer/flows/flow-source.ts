// Where the Flow tab gets its runs from: the main process (flows.*), or a stand-in in memory for the live checks and
// for working on the tab (__oc_debug.flow.mock), as the Diff and Terminal tabs have one.

import type { FlowConsent, FlowFileChange, FlowInfo, FlowLimits, FlowRun, FlowRunSummary, FlowsRpc } from '../../shared/flows';
import { onPush, rpc } from '../rpc.js';
import { lineOfRun } from './run-names.js';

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
  /** The runs that were started at once, in their order */
  together(batch: string): Promise<FlowRunSummary[]>;
  start(sessionId: string, name: string, answers: Record<string, string>, agreed?: string, keep?: { run: string; hash: string }): Answer<'flows.start'>;
  /** What it comes to when a run goes on with its flow as the file is now */
  goOn(sessionId: string, runId: string, answers?: Record<string, string>): Answer<'flows.goOn'>;
  startEach(sessionId: string, name: string, each: Record<string, string>[], agreed?: string): Answer<'flows.startEach'>;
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

const ofBatch = (all: FlowRunSummary[], batch: string): FlowRunSummary[] => all.filter((r) => r.batch?.id === batch).sort((a, b) => a.batch!.nr - b.batch!.nr);

export const appFlows: FlowSource = {
  list: (id) => rpc('flows.list', id),
  runs: (id) => rpc('flows.runs', id),
  waiting: (id) => rpc('flows.waiting', id),
  limits: (id, name) => rpc('flows.limits', id, name),
  run: (id) => rpc('flows.run', id),
  together: (batch) => rpc('flows.runs').then((all) => ofBatch(all, batch)),
  start: (id, name, answers, agreed, keep) => rpc('flows.start', id, name, answers, agreed, keep),
  goOn: (id, run, answers) => rpc('flows.goOn', id, run, answers),
  startEach: (id, name, each, agreed) => rpc('flows.startEach', id, name, each, agreed),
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
  /** What the run named in it would keep */
  let goesOn: ReturnType<FlowsRpc['flows.goOn']> = null;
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
  function begin(sessionId: string, name: string, each: Record<string, string>[], agreed?: string): ReturnType<FlowsRpc['flows.startEach']> {
    const flow = flows.find((f) => f.name === name)!;
    const refused = no();
    if (refused) return refused;
    if (wanted && agreed !== wanted.hash) return { ok: false, error: 'See what it runs first.', consent: copy(wanted) };
    const batch = `batch-${calls.length}`;
    const made = each.map((answers, i): FlowRun => {
      const id = each.length > 1 ? `run-${calls.length}-${i + 1}` : `run-${calls.length}`;
      const about = Object.values(answers)[0];
      given.set(id, answers);
      return {
        id, flow, ...(about ? { about } : {}), state: 'running', sessionId, cwd: '/tmp', startedAt: Date.now(), limits: flow.limits, spent: { usd: 0, tokens: 0, minutes: 0 }, loops: [],
        ...(each.length > 1 ? { batch: { id: batch, nr: i + 1, of: each.length } } : {}),
        steps: flow.steps.flatMap((x) => [x, ...(x.steps ?? [])]).map((x, at) => ({ step: x.name, state: at ? 'todo' : 'running', round: at ? 0 : 1, startedAt: at ? undefined : Date.now(), sessions: [] })),
      };
    });
    for (const r of made) push(r);
    return { ok: true, runs: made.map((r) => r.id), ...(made.length > 1 ? { batch } : {}) };
  }
  const source: FlowSource = {
    list: async () => copy(flows),
    runs: async (session) => runs.filter((r) => isOf(r, session)).map(lineOfRun),
    waiting: async (session) => runs.filter((r) => !isOf(r, session) && ['waiting', 'stuck', 'paused'].includes(r.state)).map(lineOfRun),
    together: async (batch) => ofBatch(runs.map(lineOfRun), batch),
    limits: async (_session, name) => held ?? { limits: flows.find((f) => f.name === name)?.limits ?? {} },
    run: async (id) => copy(find(id) ?? null),
    start: async (sessionId, name, answers, agreed, keep) => {
      calls.push(['start', name, answers, ...(agreed ? [agreed] : []), ...(keep ? [keep] : [])]);
      if (keep && keep.hash !== goesOn?.hash) return { ok: false, error: 'What is kept is something else by now. Look at it again, then go on.' };
      const r = begin(sessionId, name, [answers], agreed);
      return r.ok ? { ok: true, runId: r.runs[0] } : r;
    },
    goOn: async (_session, run, answers) => (calls.push(['goOn', run, ...(answers ? [answers] : [])]), goesOn?.run === run ? copy(goesOn) : null),
    startEach: async (sessionId, name, each, agreed) => {
      calls.push(['startEach', name, each, ...(agreed ? [agreed] : [])]);
      return begin(sessionId, name, each, agreed);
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
    goOn: (next: typeof goesOn) => {
      goesOn = next;
      onChanged();
    },
    changed: (all: FlowFileChange[] | null) => {
      whole = all;
    },
    calls: () => copy(calls),
  };
}

export type FlowMock = ReturnType<typeof mockFlows>;
