// The runs of flows as the sidebar follows them: the list from the main process, each run's changes, and which of them
// came to rest unseen (kept over a restart, so a run marks unread once).

import type { FlowRun, FlowRunSummary } from '../../shared/flows';
import { onPush, rpc } from '../rpc.js';
import { followRuns, type SeenRuns, showsRun } from './run-rows.js';

const KEY = 'sidebar.runs';

export interface RunsDeps {
  currentId(): string;
  /** A run began, or its state or the step it is at changed */
  changed(): void;
}

export function createRuns({ currentId, changed }: RunsDeps) {
  let runs: FlowRunSummary[] = [];
  /** The live checks' runs, in place of the app's */
  let fake: FlowRunSummary[] | null = null;
  /** The sessions of each run's steps, for whether it is in sight */
  let stepsOf: (runId: string) => string[] = () => [];
  let seen: SeenRuns = read();

  function read(): SeenRuns {
    const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<SeenRuns>;
      return { going: ids(raw?.going), unseen: ids(raw?.unseen) };
    } catch {
      return { going: [], unseen: [] };
    }
  }

  const list = (): FlowRunSummary[] => fake ?? runs;
  const onScreen = (id: string): boolean => showsRun({ starter: list().find((r) => r.id === id)?.sessionId, steps: stepsOf(id) }, currentId());

  /** Which runs are unseen, after a change of the runs or of the session on screen; true when that changed */
  function look(): boolean {
    const next = followRuns(seen, list(), onScreen);
    const [before, after] = [JSON.stringify(seen), JSON.stringify(next)];
    if (before === after) return false;
    seen = next;
    try {
      localStorage.setItem(KEY, after);
    } catch {
      /* storage full or blocked: known until the window closes */
    }
    return true;
  }

  async function load(): Promise<void> {
    // (a build without flows, or an answer that never comes: no runs)
    const found = await rpc('flows.runs').catch(() => null);
    if (!Array.isArray(found)) return;
    const was = JSON.stringify(runs);
    runs = found;
    if (look() || JSON.stringify(runs) !== was) changed();
  }

  onPush('flows:changed', () => void load());
  // Up to four a second for each run: only what the row says is looked at
  onPush('flows:run', (run: FlowRun) => {
    const at = runs.find((r) => r.id === run.id);
    const step = (run.steps.find((s) => s.state === 'waiting' || s.state === 'running') ?? run.steps.find((s) => s.state === 'stuck' || s.state === 'failed'))?.step ?? at?.at;
    if (at && at.state === run.state && at.at === step && at.endedAt === run.endedAt && at.later?.until === run.later?.until) return;
    const through = run.steps.reduce((n, s) => n + (s.through ?? 0), 0);
    const next: FlowRunSummary = { id: run.id, name: run.flow.name, about: run.about, state: run.state, sessionId: run.sessionId, cwd: run.cwd, startedAt: run.startedAt, endedAt: run.endedAt, at: step, ...(run.later ? { later: run.later } : {}), ...(through ? { through } : {}) };
    runs = at ? runs.map((r) => (r === at ? next : r)) : [next, ...runs];
    look();
    changed();
  });
  void load();

  return {
    list,
    unseen: (id: string): boolean => seen.unseen.includes(id),
    /** The sidebar draws: the session on screen, or the sessions of the steps, may have changed */
    sync(steps: (runId: string) => string[]): void {
      stepsOf = steps;
      look();
    },
    fake(next: FlowRunSummary[] | null): void {
      fake = next;
      look();
      changed();
    },
  };
}
