// How long the runs of flows are kept (docs/records.md, retention). A run that waits for somebody, is paused or was cut
// off is not over, and only one that is over goes.

import fs from 'node:fs';
import path from 'node:path';
import { readJournal, runIds } from './journal';
import { replay } from './state';

/** Where `silo run --flow` keeps its runs */
export const commandRuns = (dataDir: string): string => path.join(dataDir, 'runs', 'flows');

export interface OpenRun {
  id: string;
  /** The session it was started from */
  sessionId?: string;
}

/** The runs in a folder that are not over */
export function openRuns(root: string): OpenRun[] {
  return runIds(root).flatMap((id) => {
    const s = replay(readJournal(path.join(root, id)));
    return s && s.over === undefined ? [{ id, ...(s.sessionId ? { sessionId: s.sessionId } : {}) }] : [];
  });
}

/** Removes the runs that were over before `time`; returns their names */
export function removeOver(root: string, time: number): string[] {
  return runIds(root).filter((id) => {
    const dir = path.join(root, id);
    const s = replay(readJournal(dir));
    if (s && s.over === undefined) return false;
    // (one whose journal says nothing goes by its folder)
    const ended = s ? (s.endedAt ?? s.startedAt) : (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? time);
    if (ended >= time) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  });
}
