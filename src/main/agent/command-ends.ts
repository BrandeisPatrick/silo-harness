// A command terminal_run left running (a build, a long test run, a deploy): when it ends, its session is told, with the
// exit code and the last of what it printed. An idle session starts a turn with that; a running one gets it at its next
// step. So the agent can end its turn, or do other work, in place of looking at the tab over and over.
//
// It starts nothing the user stopped: after Stop, or while a plan waits for an answer, the news is kept and goes along
// with the next run. Nor does it go on for ever: after MAX_WAKES in a row it waits for a message from the user.

import type { AgentEvent } from '../../shared/types';
import type { App } from '../app';
import type { CommandEnd } from '../tools';
import { truncateMiddle } from '../tools';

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
  /** News kept for a session's next run */
  private readonly held = new Map<string, { text: string; tab: string }[]>();
  /** In a running session's queue, by the queued message's id */
  private readonly queued = new Map<string, { to: string; text: string; tab: string }>();
  /** Sessions whose last run the user stopped */
  private readonly stopped = new Set<string>();
  private readonly wakes = new Map<string, number>();

  constructor(
    private readonly app: App,
    private readonly retryMs = 15_000,
  ) {}

  /** Follows a command a session left running. `ended` gives null when nobody needs to be told: it was interrupted, or its tab closed. */
  follow(sessionId: string, tab: string, ended: Promise<CommandEnd | null>): void {
    void ended.then((end) => end && this.deliver(sessionId, tab, commandEndText(tab, end)));
  }

  private hold(to: string, tab: string, text: string): void {
    if (this.app.store.get(to)) this.held.set(to, [...(this.held.get(to) ?? []), { text, tab }]);
  }

  private deliver(to: string, tab: string, text: string, attempt = 0): void {
    const { runtime, store } = this.app;
    if (!store.get(to)) return;
    const running = runtime.isRunning(to);
    if (!running) {
      const wakes = this.wakes.get(to) ?? 0;
      if (this.stopped.has(to) || runtime.status(to).attention === 'plan' || wakes >= MAX_WAKES) return this.hold(to, tab, text);
      this.wakes.set(to, wakes + 1);
    }
    const r = runtime.send(to, text, [], { origin: 'terminal', from: tab });
    if (r.ok) {
      if (r.queued && r.id) this.queued.set(r.id, { to, text, tab });
      return;
    }
    // Every run slot is busy, or the context is being compacted: again in a moment
    if (!running) this.wakes.set(to, (this.wakes.get(to) ?? 1) - 1);
    if (attempt >= 20) return this.hold(to, tab, text);
    setTimeout(() => this.deliver(to, tab, text, attempt + 1), this.retryMs).unref?.();
  }

  onEvent(sessionId: string, ev: AgentEvent): void {
    if (ev.type === 'run_start') {
      const kept = this.held.get(sessionId) ?? [];
      this.held.delete(sessionId);
      // (the run has begun: these wait in its queue)
      for (const k of kept) this.deliver(sessionId, k.tab, k.text);
    } else if (ev.type === 'user_message') {
      if (ev.origin === 'user' || ev.origin === 'queue' || ev.origin === 'remote') {
        this.stopped.delete(sessionId);
        this.wakes.delete(sessionId);
      }
    } else if (ev.type === 'run_end') {
      if (ev.reason === 'aborted' && !ev.continued) this.stopped.add(sessionId);
    } else if (ev.type === 'queue_delivered') this.queued.delete(ev.id);
    else if (ev.type === 'queue_dropped') {
      const m = this.queued.get(ev.id);
      this.queued.delete(ev.id);
      // The run ended before its next step
      if (m) setImmediate(() => this.deliver(m.to, m.tab, m.text));
    }
  }

  forget(sessionId: string): void {
    this.held.delete(sessionId);
    this.stopped.delete(sessionId);
    this.wakes.delete(sessionId);
  }
}

/** app.service<CommandEnds>('command-ends') */
export function setupCommandEnds(app: App, retryMs?: number): CommandEnds {
  const ends = new CommandEnds(app, retryMs);
  app.events.on((id, ev) => ends.onEvent(id, ev));
  app.store.onMutation((s, op) => {
    if (op.kind === 'delete') ends.forget(s.id);
  });
  app.provide('command-ends', ends);
  return ends;
}
