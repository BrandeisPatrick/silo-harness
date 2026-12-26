// The runs of `silo run --flow` as the app sees them. One that waits for a person stands in the app's lists, read from its
// journal, with what the command showed and the hash of it. Whoever answers it there makes it a run of the app: under its
// lock, so that no command works on it, its sessions go into the app's store and its folder to the app's runs. A run is
// in one of the two places, and only who has it there writes its journal.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowRun, FlowRunSummary } from '../../shared/flows';
import type { App } from '../app';
import { readNotes, SessionStore } from '../sessions';
import { Journal, readJournal, runIds, runsFolder } from './journal';
import { commandRuns } from './kept';
import { FlowError, lockRun, workedOn } from './lock';
import { seenBy } from './signers';
import { type RunState, replay, summaryOf } from './state';

export class CommandRuns {
  readonly root: string;
  /** By run, as long as its journal is the same; null: it waits for nobody */
  private readonly seen = new Map<string, { key: string; state: RunState | null }>();

  /** `who`: the user account the app runs in */
  constructor(
    private readonly app: App,
    private readonly who: () => string,
  ) {
    this.root = commandRuns(app.userData);
  }

  /** As it stands when it waits for a person; null: it does not, or there is none of that name */
  asking(id: string): RunState | null {
    const st = fs.statSync(path.join(this.root, id, 'journal.jsonl'), { throwIfNoEntry: false });
    if (!st) return null;
    const key = `${st.mtimeMs}:${st.size}`;
    const had = this.seen.get(id);
    if (had?.key === key) return had.state;
    const state = replay(readJournal(path.join(this.root, id)));
    const asks = state?.ask && !state.over ? state : null;
    this.seen.set(id, { key, state: asks });
    return asks;
  }

  /** Those that wait and that no command holds, newest first */
  private waiting(): RunState[] {
    const ids = runIds(this.root);
    const there = new Set(ids);
    for (const id of this.seen.keys()) if (!there.has(id)) this.seen.delete(id);
    return ids.flatMap((id) => {
      const s = this.asking(id);
      return s && !workedOn(path.join(this.root, id)) ? [s] : [];
    });
  }

  list(): FlowRunSummary[] {
    return this.waiting().map((s) => ({ ...summaryOf(s), command: true }));
  }

  /** Changes when one of them comes, goes or asks again */
  stamp(): string {
    return this.waiting().map((s) => `${s.id} ${s.ask?.hash}`).join('\n');
  }

  /** Its folder; null: a command has no run of that name */
  folderOf(id: string): string | null {
    return runIds(this.root).includes(id) ? path.join(this.root, id) : null;
  }

  /** One as the command left it. Its sessions are not the app's yet, so none is named */
  run(id: string): FlowRun | null {
    const dir = this.folderOf(id);
    // (one that no longer waits is still shown to whoever has it open)
    const s = dir && (this.asking(id) ?? replay(readJournal(dir)));
    if (!s) return null;
    const run = seenBy(this.app, s, this.who());
    return { ...run, command: true, steps: run.steps.map((x) => ({ ...x, sessions: [] })) };
  }

  /**
   * Makes it a run of the app, in `root`: its question is answered there. Throws a FlowError when it cannot be answered
   * now. Cut off before the folder has moved, it is still the command's, and is taken as a whole the next time.
   */
  take(id: string, root: string, now: number, by: string): void {
    const dir = path.join(this.root, id);
    if (workedOn(dir)) throw new FlowError('A command works on this run at the moment. Answer it when that has come to rest.');
    const unlock = lockRun(dir);
    let ms = 0;
    try {
      const state = replay(readJournal(dir));
      if (!state?.ask || state.over) throw new FlowError('It was answered on the command line meanwhile. Look at it again.');
      ms = state.ms;
      this.takeSessions(path.join(dir, 'sessions'));
      fs.mkdirSync(root, { recursive: true });
      fs.renameSync(dir, path.join(root, id));
    } finally {
      unlock();
    }
    this.seen.delete(id);
    const journal = Journal.open(root, id);
    journal.add({ t: 'taken', ...(by ? { by } : {}) }, now, ms);
    journal.close();
    // (they are in the app's store now, and the lock says nothing in the new place)
    for (const rest of ['sessions', 'lock']) fs.rmSync(path.join(root, id, rest), { recursive: true, force: true });
  }

  private takeSessions(dir: string): void {
    if (!fs.existsSync(dir)) return;
    const { store } = this.app;
    const theirs = new SessionStore(dir);
    let problem: string | null = null;
    const off = store.onSaved((_s, why) => (problem ??= why));
    try {
      for (const s of theirs.all()) {
        readNotes(s, theirs);
        const had = store.get(s.id);
        // (from a time this was cut off: what the command did since is only in its own)
        if (had && had.updatedAt >= s.updatedAt) continue;
        if (had) store.delete(s.id);
        store.adopt(s);
        // (the copy in the run's folder goes, so this one has to be on the disk)
        if (problem) throw new Error(`its sessions could not be saved, ${problem}`);
      }
    } finally {
      off();
    }
  }
}

/** Whether a run is the app's: it was started there, or taken over */
export const inApp = (dataDir: string, id: string): boolean => fs.existsSync(path.join(runsFolder(dataDir), id, 'journal.jsonl'));
