// Whose a file is that changed while a run was at work. A signature is for what the run changed, so what another run or
// another session wrote stands apart, by name. That has to be proved, from the log each session has of the writes of its
// own file tools (workspace/snapshots.ts): from what the file held when the run began to what it holds now, every write
// must be one of another session's, of the app or of a command (elsewhere.ts), each on top of the one before. What a program wrote is in no log, so it breaks the
// chain, and the file is signed for. So is every file for which any of this cannot be said. (A step has no tool that
// reaches another session or starts one that outlives it, agent/flow-wall.ts: none writes there in its name.)

import type { Writer } from '../sessions';
import { type Changed, GONE, type Held, heldAt, type Listing, type Mark, type ProjectMark, realFile } from '../workspace';
import type { RunState } from './state';

/** The sessions of the app and of commands, and what a run of a flow is called */
export interface Others {
  get(id: string): Writer | undefined;
  all(): Writer[];
  titleOf(run: string): string;
  /** The session of an agent whose command started this run (elsewhere.ts); `known`: there is such a session */
  startedIn(run: string): { session: string; known: boolean } | undefined;
}

/**
 * The sessions that are this run's: its steps, what they started, and forks of them. What a step's command started, a run
 * of `silo run`, is this run's work as well, and so is one of an agent nobody knows. null: one is gone, and what it wrote with it
 */
function family(state: RunState, { get, all, startedIn }: Others): Set<string> | null {
  const steps = [...state.steps.values()].flatMap((s) => s.sessions.map((x) => x.id));
  if (steps.some((id) => !get(id))) return null;
  const out = new Set(steps);
  const ours = (run: string | undefined): boolean => {
    const from = run === undefined || run === state.id ? undefined : startedIn(run);
    return run === state.id || (!!from && (out.has(from.session) || !from.known));
  };
  const rest = new Set(all().filter((s) => !out.has(s.id)));
  for (let n = -1; n !== out.size; ) {
    n = out.size;
    for (const s of rest) {
      if (!ours(s.flow?.run) && !(s.parentId && out.has(s.parentId)) && !(s.forkedFrom && out.has(s.forkedFrom))) continue;
      out.add(s.id);
      rest.delete(s);
    }
  }
  return out;
}

/** What it holds now, as a mark says it, and its mode; undefined: a link, or too large to be told by what it holds */
function heldNow(hash: string): { sha: string; mode: number } | undefined {
  if (hash === GONE) return { sha: GONE, mode: 0 };
  const [, sha, mode] = /^([0-9a-f]{64}) ([0-7]+)$/.exec(hash) ?? [];
  return sha ? { sha, mode: parseInt(mode, 8) } : undefined;
}

const shaOf = (m: Mark): string => (m === null ? GONE : m.slice(m.indexOf(':') + 1));

interface Write {
  at: number;
  over: string;
  wrote: string;
  session: string;
}

/** The sessions whose writes lead from `then` to `now`, in the order they wrote; undefined: they do not */
function chain(writes: Write[], then: Held, now: string): string[] | undefined {
  const by: string[] = [];
  let want = now;
  for (const w of writes.sort((a, b) => b.at - a.at)) {
    if (w.wrote !== want) return undefined;
    by.unshift(w.session);
    want = w.over;
    if (want === then.sha) return [...new Set(by)];
  }
  return undefined;
}

/** "claim · 1042", or the title of the session (of the one that started it, for a sub-session) */
function nameOf(id: string, o: Others): string {
  let s = o.get(id)!;
  for (let n = 0; n < 50 && !s.flow && s.parentId && o.get(s.parentId); n++) s = o.get(s.parentId)!;
  return s.flow ? o.titleOf(s.flow.run) || s.flow.name || 'a flow' : s.title.replace(/\s+/g, ' ').trim();
}

const and = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

/** The changed files that are another's, by their path, and whose: "claim · 1042", "Tidy up and claim · 1043" */
export async function othersOf(state: RunState, files: Changed[], base: ProjectMark, listing: Listing | undefined, others: () => Promise<Others>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!files.length) return out;
  const o = await others();
  const mine = family(state, o);
  if (!mine) return out;
  const own = new Set<string>();
  const writes = new Map<string, Write[]>();
  for (const s of o.all()) {
    for (const [file, snap] of Object.entries(s.changes ?? {})) {
      const since = mine.has(s.id) ? [] : (snap.log ?? []).filter(([at]) => at > state.baseAt);
      if (mine.has(s.id)) own.add(realFile(file));
      if (since.length) writes.set(file, [...(writes.get(file) ?? []), ...since.map(([at, over, wrote]) => ({ at, over: shaOf(over), wrote: shaOf(wrote), session: s.id }))]);
    }
  }
  if (!writes.size) return out;
  for (const f of files) {
    const file = realFile(f.path);
    const some = writes.get(file);
    const now = heldNow(f.hash);
    if (!some || !now || own.has(file)) continue;
    const then = await heldAt(state.cwd, base, listing, f);
    if (!then || (now.sha !== GONE && !then.mode(now.mode))) continue;
    const by = chain(some, then, now.sha);
    if (by) out.set(f.path, and([...new Set(by.map((id) => nameOf(id, o)))]));
  }
  return out;
}
