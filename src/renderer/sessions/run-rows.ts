// A run of a flow in the sidebar, without the DOM: one row with the flow's name and its state, the sessions of its
// steps folded under it, and the whole under the session that started it when that one is in the list. The rows are
// made as sessions (a meta of their own), so the tree, the groups and the search for a place treat them like any other.
// Imports types only: test/sidebar.js loads it under plain Node.

import type { FlowRunState, FlowRunSummary } from '../../shared/flows';
import type { SessionMeta, SessionStatus } from '../../shared/types';

/** What a run's row knows of its run */
export interface RunRow {
  id: string;
  /** Of its flow; the row's title says too what the run was started with */
  name: string;
  about?: string;
  /** null: its record is gone, only the sessions are left */
  state: FlowRunState | null;
  /** The step it is at */
  at?: string;
  /** Nothing of it runs: it waits for the provider, and tries again then */
  later?: number;
  /** So much of it was let through, and is not done */
  through?: number;
  /** The session it was started from, listed or not */
  starter?: string;
  /** … when it is in the list */
  under?: string;
  /** The sessions of its steps that are in the list, oldest first */
  steps: string[];
  /** This row stands for several runs that were started at once: those that are not over, and how all stand in words */
  many?: { runs: string[]; line: string };
}

export type SideMeta = SessionMeta & { run?: RunRow };

const PREFIX = 'run:';
/** The id of a run's row, which is no session's */
export const rowOfRun = (runId: string): string => PREFIX + runId;
export const isRunRow = (id: string): boolean => id.startsWith(PREFIX);

/** Whether a session does a step of a flow (a fork of one is the user's own) */
export const doesStep = (m: Pick<SessionMeta, 'origin' | 'flow' | 'forkedFrom'>): boolean => m.origin === 'flow' && !!m.flow?.run && !m.forkedFrom;

/** At work, or it waits for the user's signature */
export const isGoing = (state: FlowRunState): boolean => state === 'running' || state === 'waiting';

/** It stands still until the user does something: signs, answers what it is stuck on, or says that it goes on */
export const wantsYou = (state: FlowRunState): boolean => state === 'waiting' || state === 'stuck' || state === 'paused';

/** A run's state in words: of one that is over, at the right end of its row */
export function runWord(state: FlowRunState): string {
  return { running: 'Working', waiting: 'Waits for you', paused: 'Paused', done: 'Done', stuck: 'Stuck', failed: 'Failed', stopped: 'Stopped' }[state];
}

/** The second line of a run that goes or wants the user: its state, and the step it is at. "Waits for you: Send", "Tries again at 02:10: Read" */
export const runLine = (run: Pick<RunRow, 'state' | 'at' | 'later' | 'through' | 'many'>): string | null => (run.many ? (run.state === 'done' || run.state === 'stopped' ? null : run.many.line) : run.state === 'done' && run.through ? `Done, ${run.through} let through` : run.state && (run.state === 'running' || wantsYou(run.state)) ? `${run.later && run.state === 'running' ? `Tries again at ${new Date(run.later).toTimeString().slice(0, 5)}` : runWord(run.state)}${run.at ? `: ${run.at}` : ''}` : null);

/** A step's title without the name of its run, which the row above it says: "claim · 1042: Check (round 3)" */
function stepTitle(m: SessionMeta, flow: string): string {
  const at = m.title.startsWith(flow) ? m.title.indexOf(`: ${m.flow!.step}`, flow.length) : -1;
  return at < 0 ? m.title : m.title.slice(at + 2);
}

export interface RunOptions {
  /** The run came to rest, and the user has not seen it */
  unseen?: (runId: string) => boolean;
  status?: (sessionId: string) => SessionStatus | undefined;
  /** What the runs of one list are called, by id; default: as their flows */
  names?: (runs: Pick<FlowRunSummary, 'id' | 'name' | 'about' | 'startedAt'>[]) => Map<string, string>;
  /** What runs that were started at once are called together, and how they stand; without it each has its row beside the others */
  many?: (runs: FlowRunSummary[]) => { name: string; state: FlowRunState; line: string };
}

/**
 * The session list with its runs: a row for each run that a listed session does a step of, that still goes or wants
 * something, or that is `unseen`. A run the list of runs does not know (its record was removed) is named by its steps.
 */
export function withRuns(metas: SessionMeta[], runs: FlowRunSummary[], { unseen = () => false, status = () => undefined, names = () => new Map(), many }: RunOptions = {}): SideMeta[] {
  const steps = new Map<string, SessionMeta[]>();
  const listed = new Map<string, SessionMeta>();
  for (const m of metas) {
    if (!m || typeof m.id !== 'string') continue;
    listed.set(m.id, m);
    if (doesStep(m)) steps.set(m.flow!.run, [...(steps.get(m.flow!.run) ?? []), m]);
  }
  if (!runs.length && !steps.size) return metas;
  const known = new Map(runs.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
  const rows = new Map<string, SideMeta>();
  for (const id of new Set([...known.keys(), ...steps.keys()])) {
    const r = known.get(id);
    const own = (steps.get(id) ?? []).sort((a, b) => a.createdAt - b.createdAt);
    const wants = r && r.state !== 'done' && r.state !== 'stopped' && r.state !== 'failed';
    if (!own.length && !wants && !unseen(id)) continue;
    const first = own[0];
    const name = r?.name ?? (/^(.+?): /.exec(first?.title ?? '')?.[1] || 'Flow');
    const state = r?.state ?? null;
    const starter = r?.sessionId ?? first?.parentId;
    const at = r?.startedAt ?? first?.createdAt ?? 0;
    // The session that started it has the run's message, and so a mark of its own: one is enough
    const told = starter && listed.has(starter) && (status(starter) ?? listed.get(starter)!.status)?.unread;
    const waits = !!state && wantsYou(state);
    const unread = unseen(id) && !waits && !told;
    rows.set(id, {
      id: rowOfRun(id),
      title: name,
      createdAt: at,
      updatedAt: Math.max(at, r?.endedAt ?? 0),
      messageCount: 0,
      origin: 'flow',
      ...(starter && listed.has(starter) ? { parentId: starter } : {}),
      status: { running: state === 'running' && !r?.later, ...(waits ? { attention: 'approval' as const } : {}), ...(unread ? { unread: true } : {}) },
      run: { id, name, ...(r?.about ? { about: r.about } : {}), state, ...(r?.at ? { at: r.at } : {}), ...(r?.later ? { later: r.later.until } : {}), ...(r?.through ? { through: r.through } : {}), ...(starter ? { starter, ...(listed.has(starter) ? { under: starter } : {}) } : {}), steps: own.map((m) => m.id) },
    });
  }
  const called = names([...rows.values()].map(({ run, createdAt }) => ({ id: run!.id, name: run!.name, about: run!.about, startedAt: createdAt })));
  for (const row of rows.values()) row.title = called.get(row.run!.id) ?? row.title;
  if (many) for (const row of together(rows, runs, many)) rows.set(row.run!.id, row);
  const out: SideMeta[] = metas.map((m) => {
    const row = m && doesStep(m) ? rows.get(m.flow!.run) : undefined;
    return row ? { ...m, title: stepTitle(m, row.run!.name), parentId: row.id } : m;
  });
  return [...out, ...rows.values()];
}

/** A row for the runs that were started at once, which go under it: sixty claims are one line in the list */
function together(rows: Map<string, SideMeta>, runs: FlowRunSummary[], many: NonNullable<RunOptions['many']>): SideMeta[] {
  const batches = new Map<string, FlowRunSummary[]>();
  for (const r of runs) if (r?.batch) batches.set(r.batch.id, [...(batches.get(r.batch.id) ?? []), r]);
  return [...batches].flatMap(([batch, all]) => {
    const own = all.map((r) => rows.get(r.id)).filter((m): m is SideMeta => !!m);
    if (own.length < 2) return [];
    const { name, state, line } = many(all);
    const { run: first, parentId } = own[0];
    const says = (what: (s: SessionStatus) => unknown): boolean => own.some((m) => what(m.status!));
    for (const m of own) {
      m.parentId = rowOfRun(batch);
      // (the row above says which flow it is)
      const { name: flow, about } = m.run!;
      if (about && m.title.startsWith(`${flow} · `)) m.title = m.title.slice(flow.length + 3);
    }
    return [{
      id: rowOfRun(batch),
      title: name,
      createdAt: Math.min(...own.map((m) => m.createdAt)),
      updatedAt: Math.max(...own.map((m) => m.updatedAt)),
      messageCount: 0,
      origin: 'flow' as const,
      ...(parentId ? { parentId } : {}),
      status: { running: says((s) => s.running), ...(says((s) => s.attention) ? { attention: 'approval' as const } : {}), ...(says((s) => s.unread) ? { unread: true } : {}) },
      run: { id: batch, name: first!.name, state, ...(first!.starter ? { starter: first!.starter } : {}), ...(first!.under ? { under: first!.under } : {}), steps: own.flatMap((m) => m.run!.steps), many: { runs: all.filter((r) => r.state !== 'done' && r.state !== 'stopped').map((r) => r.id), line } },
    }];
  });
}

/** What was found, where a run was found by its name: a step of it that has only that name in its title says nothing more */
export function withoutSteps<T extends { id: string; snippet: unknown }>(found: T[], metas: SessionMeta[]): T[] {
  const runs = new Set(found.filter((r) => isRunRow(r.id)).map((r) => r.id));
  if (!runs.size) return found;
  const steps = new Set(metas.filter((m) => doesStep(m) && runs.has(rowOfRun(m.flow!.run))).map((m) => m.id));
  return found.filter((r) => r.snippet || !steps.has(r.id));
}

/** The session a click on a run's row brings up: the one that started it, else the step at work, else the last one */
export function sessionOfRun(row: SideMeta, running: (id: string) => boolean): string | undefined {
  const { steps, starter, under, many } = row.run!;
  if (under || many) return under;
  return steps.find(running) ?? steps[steps.length - 1] ?? starter;
}

/** Whether the run is in front of the user with this session: it started the run, or does a step of it */
export const showsRun = (run: Pick<RunRow, 'starter' | 'steps'>, sessionId: string): boolean => !!sessionId && (run.starter === sessionId || run.steps.includes(sessionId));

/** What this window remembers of the runs, so that one marks unread once: when it comes to rest */
export interface SeenRuns {
  /** Seen at work, and not at rest since */
  going: string[];
  /** Came to rest out of sight */
  unseen: string[];
}

/** The runs as they are now, against what was remembered. A run that was over before this window ever saw it is no news. */
export function followRuns(before: SeenRuns, runs: Pick<FlowRunSummary, 'id' | 'state'>[], onScreen: (runId: string) => boolean): SeenRuns {
  const going = new Set(before.going);
  const unseen = new Set(before.unseen);
  const here = new Set(runs.map((r) => r.id));
  for (const { id, state } of runs) {
    if (isGoing(state)) {
      going.add(id);
      unseen.delete(id);
    } else if (going.delete(id) && !onScreen(id)) unseen.add(id);
  }
  const kept = (ids: Set<string>): string[] => [...ids].filter((id) => here.has(id));
  return { going: kept(going), unseen: kept(unseen).filter((id) => !onScreen(id)) };
}
