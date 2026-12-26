// Who else works on the files of a folder, in another process: for the app the runs of `silo run --flow`, for such a run
// the other ones and the app. Each keeps its sessions in the data folder, with the log of what they wrote, and that is
// all the proof there is (meanwhile.ts). A session in another space has another data folder, and is not known here.

import fs from 'node:fs';
import path from 'node:path';
import { type Writer, writersIn } from '../sessions';
import { aboutOf } from './about';
import { readJournal, runIds, runsFolder } from './journal';
import { commandRuns } from './kept';
import { replay } from './state';

/** A run as far as others have to know it. `agent`: the session of an agent whose command started it */
export interface ElsewhereRun {
  name: string;
  about?: string;
  startedAt: number;
  agent?: string;
}

export interface Elsewhere {
  writers: Writer[];
  run(id: string): ElsewhereRun | undefined;
  /** There is, or was, such a session */
  has(session: string): boolean;
}

const NOBODY: Elsewhere = { writers: [], run: () => undefined, has: () => false };

const AGENTS = ' (a command of an agent, ';
/** Who started a run, for its record: a command an agent typed says so. `session`: what SILO_AGENT_SESSION holds */
export const startedBy = (user: string, session?: string): string => `${user}${session ? `${AGENTS}${session.startsWith('mcp:') ? '' : 'session '}${session})` : ''}`;
/** The session in it */
export const agentIn = (by = ''): string | undefined => (by.includes(AGENTS) ? by.slice(by.lastIndexOf(AGENTS) + AGENTS.length, -1).replace(/^session /, '') : undefined);

function readRun(dir: string): ElsewhereRun | undefined {
  const entries = readJournal(dir);
  const state = replay(entries);
  if (!state || entries[0].t !== 'start') return undefined;
  const about = aboutOf(state.flow, state.words);
  const agent = agentIn(entries[0].by);
  return { name: state.flow.name, ...(about ? { about } : {}), startedAt: state.startedAt, ...(agent ? { agent } : {}) };
}

/** `root`: where the run `id` is kept; `since`: when it looked at the folder first */
export async function elsewhere(userData: string, root: string, id: string, since: number): Promise<Elsewhere> {
  const commands = commandRuns(userData);
  // (a run of a case works in a folder of its own, and is kept apart)
  if (root !== commands && root !== runsFolder(userData)) return NOBODY;
  const app = path.join(userData, 'sessions');
  const places = [...(root === commands ? [{ dir: app, run: undefined }] : []), ...runIds(commands).flatMap((run) => (root === commands && run === id ? [] : [{ dir: path.join(commands, run, 'sessions'), run }]))];
  const writers: Writer[] = [];
  for (const { dir, run } of places) {
    for (const w of await writersIn(dir, since)) {
      // (one that is not saved yet has no title: of a run's step the folder says whose it is)
      if (w.flow || !run) writers.push(...(w.flow || w.title ? [w] : []));
      else writers.push({ ...w, flow: { run, step: '', name: '', may: 'look' } });
    }
  }
  const runs = new Map<string, ElsewhereRun | undefined>();
  return {
    writers,
    run: (of) => {
      if (!runs.has(of)) runs.set(of, readRun(path.join(commands, of)) ?? readRun(path.join(runsFolder(userData), of)));
      return runs.get(of);
    },
    has: (session) => places.some(({ dir }) => fs.existsSync(path.join(dir, `${session}.json`))),
  };
}
