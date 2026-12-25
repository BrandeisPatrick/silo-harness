// A command terminal_run left running (a build, a long test run, a deploy): when it ends, its session is told, with the
// exit code and the last of what it printed. An idle session starts a turn with that; a running one gets it at its next
// step. So the agent can end its turn, or do other work, in place of looking at the tab over and over.
//
// It starts nothing the user stopped: after Stop, or while a plan waits for an answer, the news is kept and goes along
// with the next run. Nor does it go on for ever: after MAX_WAKES in a row it waits for a message from the user. What
// keeps it, and hands it over when there is room, is handover.ts, as for messages from other sessions.

import type { AgentEvent } from '../../shared/types';
import type { App } from '../app';
import type { CommandEnd } from '../tools';
import { truncateMiddle } from '../tools';
import { type Handover, handoverOf } from './handover';

/** Turns a session may start this way with no message from the user in between */
export const MAX_WAKES = 25;
const OUTPUT_CHARS = 4000;

const took = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

/** What the model reads; the transcript shows its first line alone (renderer/transcript/origin.ts appNotice) */
export function commandEndText(tab: string, end: CommandEnd): string {
  const command = end.command.replace(/\s+/g, ' ').trim();
  const line = `[Terminal ${tab}: "${command.length > 200 ? `${command.slice(0, 200)}…` : command}" ended with exit code ${end.exitCode ?? 'unknown'} after ${took(end.elapsedMs)}]`;
  return `${line}\n${truncateMiddle(end.output, OUTPUT_CHARS, 0.2) || '(it printed nothing)'}`;
}

export class CommandEnds {
  /** Sessions whose last run the user stopped */
  private readonly stopped = new Set<string>();
  /** Runs in a row that such news started */
  private readonly wakes = new Map<string, number>();
  /** Sessions whose run has begun and has no message yet: the first one says what started it */
  private readonly fresh = new Set<string>();
  private readonly handover: Handover;

  constructor(private readonly app: App) {
    this.handover = handoverOf(app);
    this.handover.setRules('terminal', {
      mayStart: (id) => !this.stopped.has(id) && app.runtime.status(id).attention !== 'plan' && (this.wakes.get(id) ?? 0) < MAX_WAKES,
      // The run ended before its next step: the news is as good as new
      leftOver: () => 'room',
    });
  }

  /** Follows a command a session left running. `ended` gives null when nobody needs to be told: it was interrupted, or its tab closed. */
  follow(sessionId: string, tab: string, ended: Promise<CommandEnd | null>): void {
    void ended.then((end) => end && this.app.store.get(sessionId) && this.handover.deliver(sessionId, { text: commandEndText(tab, end), from: tab, origin: 'terminal' }));
  }

  onEvent(sessionId: string, ev: AgentEvent): void {
    if (ev.type === 'run_start') this.fresh.add(sessionId);
    else if (ev.type === 'user_message') {
      const first = this.fresh.delete(sessionId);
      if (ev.origin === 'user' || ev.origin === 'queue' || ev.origin === 'remote') {
        this.stopped.delete(sessionId);
        this.wakes.delete(sessionId);
      } else if (first && ev.origin === 'terminal') this.wakes.set(sessionId, (this.wakes.get(sessionId) ?? 0) + 1);
    } else if (ev.type === 'run_end') {
      this.fresh.delete(sessionId);
      if (ev.reason === 'aborted' && !ev.continued) this.stopped.add(sessionId);
    }
  }

  forget(sessionId: string): void {
    this.stopped.delete(sessionId);
    this.wakes.delete(sessionId);
    this.fresh.delete(sessionId);
  }
}

/** app.service<CommandEnds>('command-ends') */
export function setupCommandEnds(app: App): CommandEnds {
  const ends = new CommandEnds(app);
  app.events.on((id, ev) => ends.onEvent(id, ev));
  app.store.onMutation((s, op) => {
    if (op.kind === 'delete') ends.forget(s.id);
  });
  app.provide('command-ends', ends);
  return ends;
}
