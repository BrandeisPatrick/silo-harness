// How long the runs of flows are kept (docs/records.md, retention). A run that waits for somebody, is paused or was cut
// off is not over, and only one that is over goes. One that a person signed goes for its age alone, never because there
// are many: somebody may have to answer for it.

import fs from 'node:fs';
import path from 'node:path';
import type { GoneRun } from '../app';
import { titleIn } from './about';
import { type Entry, readJournal, runIds } from './journal';
import { pluginOf } from './release';
import { replay, type RunState } from './state';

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

/** What a person had to say in it. To go on without what gave nothing is no signature, and somebody may have to answer for it too */
function signedIn(journal: readonly Entry[]): GoneRun['signed'] {
  const said = new Set<GoneRun['signed']>();
  let why = 'sign';
  for (const e of journal) {
    if (e.t === 'ask') ({ why } = e);
    if (e.t === 'signed') said.add(!e.approve ? 'sent back' : why === 'sign' ? 'signed' : 'let through');
  }
  return (['signed', 'let through', 'sent back'] as const).find((s) => said.has(s)) ?? 'not signed';
}

/** Removes a run, which `say` hears of first */
function remove(dir: string, state: RunState | null, signed: GoneRun['signed'], say: (run: GoneRun) => void): void {
  say({ id: path.basename(dir), ...(state ? { flow: titleIn(state), folder: state.cwd, ...(state.flow.plugin ? { plugin: pluginOf(state.flow) } : {}) } : {}), signed });
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Removes the runs that were over before `time`; returns their names */
export function removeOver(root: string, time: number, say: (run: GoneRun) => void = () => {}): string[] {
  return runIds(root).filter((id) => {
    const dir = path.join(root, id);
    const journal = readJournal(dir);
    const s = replay(journal);
    if (s && s.over === undefined) return false;
    // (one whose journal says nothing goes by its folder)
    const ended = s ? (s.endedAt ?? s.startedAt) : (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? time);
    if (ended >= time) return false;
    remove(dir, s, signedIn(journal), say);
    return true;
  });
}

/** Removes the runs past the newest `most` that are over and that nobody signed */
export function removePast(root: string, most: number, say: (run: GoneRun) => void): void {
  for (const id of runIds(root).slice(most)) {
    const dir = path.join(root, id);
    const journal = readJournal(dir);
    if (signedIn(journal) !== 'not signed') continue;
    const s = replay(journal);
    if (!s || s.over !== undefined) remove(dir, s, 'not signed', say);
  }
}
