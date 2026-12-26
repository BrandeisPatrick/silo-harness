// Every run of a flow there is in a data folder, the app's and those of `silo run --flow`: for `silo flow list`, for the
// records of all of them (`silo flow record --all`), and for what a space holds before it is removed (docs/spaces.md).

import fs from 'node:fs';
import path from 'node:path';
import type { FlowRunSummary } from '../../shared/flows';
import { STATE } from './describe';
import { readJournal, runIds, runsFolder } from './journal';
import { commandRuns } from './kept';
import { readRecord, recordAs } from './record-file';
import { type RunState, replay, summaryOf } from './state';
import { workedOn } from './unattended';

interface Kept {
  dir: string;
  state: RunState;
}

/** Newest first. One whose journal says nothing is left out: there is nothing to tell of it */
const keptIn = (dataDir: string): Kept[] =>
  [commandRuns(dataDir), runsFolder(dataDir)]
    .flatMap((root) => runIds(root).map((id) => path.join(root, id)))
    .sort((a, b) => (path.basename(a) < path.basename(b) ? 1 : -1))
    .flatMap((dir) => {
      const state = replay(readJournal(dir));
      return state ? [{ dir, state }] : [];
    });

/** Every run, as it stands. One of a command that was cut off stands still, whatever its journal says last. */
export const runsIn = (dataDir: string): FlowRunSummary[] =>
  keptIn(dataDir).map(({ dir, state }) => {
    const run = summaryOf(state);
    return run.state === 'running' && path.dirname(dir) === commandRuns(dataDir) && !workedOn(dir) ? { ...run, state: 'paused' } : run;
  });

/** 'waits for you, at "Sign"' */
export const stateLine = (r: FlowRunSummary): string => `${STATE[r.state]}${r.at && r.state !== 'done' ? `, at "${r.at}"` : ''}`;

/** How many runs there are, how many of them wait for a signature, and how many somebody has signed */
export interface FlowRunsKept {
  runs: number;
  waiting: number;
  signed: number;
}

export function countRuns(dataDir: string): FlowRunsKept {
  const all = keptIn(dataDir);
  const signed = ({ dir }: Kept): boolean => readJournal(dir).some((e) => e.t === 'signed' && e.approve);
  return { runs: all.length, waiting: all.filter((r) => summaryOf(r.state).state === 'waiting').length, signed: all.filter(signed).length };
}

export interface RecordsWritten {
  written: { run: string; flow: string; file: string }[];
  /** Those that could not be, each with why */
  failed: { run: string; flow: string; error: string }[];
}

/** Writes the record of every run into a folder, a file for each: "20261225-195746-1a2b3c-claim.md". One that is there is replaced. */
export function writeRecords(dataDir: string, folder: string, made: { now: number; by: string }): RecordsWritten {
  const out: RecordsWritten = { written: [], failed: [] };
  for (const { dir, state } of keptIn(dataDir)) {
    const run = path.basename(dir);
    const flow = state.flow.name;
    const file = path.join(folder, `${run}-${flow.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 60)}.md`);
    try {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(file, recordAs(readRecord(dir, made), 'markdown'));
      out.written.push({ run, flow, file });
    } catch (err) {
      out.failed.push({ run, flow, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
