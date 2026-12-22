// "Keep fixing until green" on a pull request's card. While it is on, the pull request is asked for every half minute;
// when all its checks have ended and some failed, the agent is sent what they printed (failed-checks.ts), in the session
// where it was switched on and only while that session is idle. It ends by itself when the checks pass, the pull request
// is merged or closed, the tries are used up, a try pushed nothing, or the user stops a run. Nothing is kept over a
// quit: a run never starts because the app was opened. No Electron here; everything it touches is given.

import type { KeepFixing, PullRequestInfo } from '../../../shared/chat-cards';
import type { AgentEvent, SendResult, SessionStatus } from '../../../shared/types';
import { parsePullRequestUrl } from './pull-requests';

export const MAX_TRIES = 3;
export const EVERY_MS = 30_000;
/** GitHub is a little behind a push: what ends it (all green, nothing pushed) has to be seen this many times in a row */
const SURE = 2;
/** Looks in a row without an answer from gh, without any checks or without a log, before it gives up (10 minutes) */
const PATIENCE = 20;

export interface KeepFixingDeps {
  /** The pull request as it is now */
  look(url: string): Promise<PullRequestInfo>;
  /** Reads what the failed checks printed; the message for this try */
  message(url: string, sessionId: string, tries: number, max: number): Promise<string>;
  send(sessionId: string, text: string): SendResult;
  /** The session's state, or null when it is gone */
  status(sessionId: string): SessionStatus | null;
  /** What a card shows changed */
  changed(sessionId: string, info: PullRequestInfo): void;
  /** It ended by itself: a line for the conversation */
  ended(sessionId: string, text: string): void;
  /** Between two looks (default EVERY_MS) */
  everyMs?: number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

interface Watch {
  url: string;
  /** "owner/repo #128" */
  name: string;
  sessionId: string;
  state: KeepFixing;
  /** The commit the last try was about */
  head?: string;
  /** A look, or the message for a try, is on its way */
  busy: boolean;
  /** The run in the session is a try of this one */
  trying: boolean;
  green: number;
  same: number;
  quiet: number;
}

export class KeepFixingService {
  /** By the pull request's URL: one session at a time mends a branch */
  private readonly watches = new Map<string, Watch>();
  private timer: unknown = null;

  constructor(private readonly deps: KeepFixingDeps) {}

  /** What the card of `url` shows in the session, when it was ever switched on there. */
  state(sessionId: string, url: string): KeepFixing | undefined {
    const w = this.watches.get(key(url));
    return w?.sessionId === sessionId ? { ...w.state } : undefined;
  }

  /** Switches it on (its first look is at once) or off. */
  set(sessionId: string, url: string, on: boolean): void {
    const ref = parsePullRequestUrl(url);
    if (!ref) throw new Error('Not a GitHub pull request URL');
    const was = this.watches.get(key(url));
    if (!on) {
      if (was?.sessionId === sessionId) this.watches.delete(key(url));
      this.keepTime();
      return;
    }
    if (was?.state.on && was.sessionId === sessionId) return;
    const w: Watch = { url: ref.url, name: `${ref.owner}/${ref.repo} #${ref.number}`, sessionId, state: { on: true, tries: 0, max: MAX_TRIES }, busy: false, trying: false, green: 0, same: 0, quiet: 0 };
    this.watches.set(key(url), w);
    this.keepTime();
    void this.check(w);
  }

  /** Looks at every pull request that is on (the timer calls this). */
  async tick(): Promise<void> {
    await Promise.all([...this.watches.values()].filter((w) => w.state.on).map((w) => this.check(w)));
  }

  /** The end of a run: one of ours that the user stopped, or that failed, ends it. */
  onEvent(sessionId: string, ev: AgentEvent): void {
    if (ev.type !== 'run_end' || ev.continued) return;
    for (const w of this.watches.values()) {
      if (w.sessionId !== sessionId || !w.trying) continue;
      w.trying = false;
      if (ev.reason === 'aborted') this.end(w, 'you stopped the run');
      else if (ev.reason === 'error') this.end(w, 'the run ended with an error');
    }
  }

  /** The session was deleted. */
  forget(sessionId: string): void {
    for (const [k, w] of this.watches) if (w.sessionId === sessionId) this.watches.delete(k);
    this.keepTime();
  }

  dispose(): void {
    this.watches.clear();
    this.keepTime();
  }

  private current(w: Watch): boolean {
    return w.state.on && this.watches.get(key(w.url)) === w;
  }

  /** The timer runs while something is on. */
  private keepTime(): void {
    const needed = [...this.watches.values()].some((w) => w.state.on);
    if (needed && this.timer === null) {
      const every = this.deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms).unref());
      this.timer = every(() => void this.tick(), this.deps.everyMs ?? EVERY_MS);
    } else if (!needed && this.timer !== null) {
      (this.deps.clearInterval ?? ((h: unknown) => clearInterval(h as NodeJS.Timeout)))(this.timer);
      this.timer = null;
    }
  }

  /** `why` completes "Stopped fixing the checks: …"; without it the checks passed or there is nothing left to fix. */
  private end(w: Watch, why?: string, info?: PullRequestInfo, said?: string): void {
    if (!w.state.on) return;
    w.state = { ...w.state, on: false, ...(why ? { note: why } : {}) };
    this.keepTime();
    if (info) this.deps.changed(w.sessionId, info);
    else void this.deps.look(w.url).then((i) => this.deps.changed(w.sessionId, i)).catch(() => undefined);
    this.deps.ended(w.sessionId, said ?? `Stopped fixing the checks of ${w.name}: ${why}.`);
  }

  private async check(w: Watch): Promise<void> {
    if (w.busy || !this.current(w)) return;
    const status = this.deps.status(w.sessionId);
    if (!status) return this.forget(w.sessionId);
    // It works (perhaps on the last try), or waits for the user: nothing is asked of GitHub meanwhile
    if (status.running || status.attention) return;
    w.busy = true;
    try {
      const info = await this.deps.look(w.url);
      if (!this.current(w)) return;
      this.deps.changed(w.sessionId, info);
      await this.act(w, info);
    } catch (err) {
      if (this.current(w)) this.end(w, err instanceof Error ? err.message : String(err));
    } finally {
      w.busy = false;
    }
  }

  private async act(w: Watch, info: PullRequestInfo): Promise<void> {
    if (info.state === 'merged' || info.state === 'closed') return this.end(w, `the pull request is ${info.state}`, info);
    const c = info.checks;
    if (!info.found || !c) {
      if (++w.quiet >= PATIENCE) this.end(w, info.found ? 'it has no checks' : info.error || 'gh gave no answer', info);
      return;
    }
    // Before all have ended the next push would only answer some of them
    if (c.pending) {
      w.green = w.same = w.quiet = 0;
      return;
    }
    if (c.state === 'passing') {
      if (++w.green >= SURE) this.end(w, undefined, info, `All checks passed on ${w.name}.`);
      return;
    }
    w.green = 0;
    if (!c.broken) return this.end(w, 'its failed checks were cancelled or wait for someone', info);
    if (w.head && info.head === w.head) {
      if (++w.same >= SURE) this.end(w, 'the last try pushed nothing', info);
      return;
    }
    w.same = 0;
    if (w.state.tries >= w.state.max) return this.end(w, `still failing after ${w.state.max} tries`, info);
    const tries = w.state.tries + 1;
    let text: string;
    try {
      text = await this.deps.message(w.url, w.sessionId, tries, w.state.max);
    } catch (err) {
      // The connection, or a check that began again in between: the next look decides
      if (++w.quiet >= PATIENCE) this.end(w, err instanceof Error ? err.message : String(err), info);
      return;
    }
    // Reading the logs took a moment: it may be off by now, or the user has started something
    const now = this.deps.status(w.sessionId);
    if (!this.current(w) || !now || now.running || now.attention) return;
    w.trying = true;
    const sent = this.deps.send(w.sessionId, text);
    if (!sent.ok) {
      // Every run slot is taken, or the session compacts: the next look tries again
      w.trying = false;
      return;
    }
    w.head = info.head;
    w.quiet = 0;
    w.state = { ...w.state, tries };
    this.deps.changed(w.sessionId, info);
  }
}

const key = (url: string): string => (parsePullRequestUrl(url)?.url ?? url).toLowerCase();
