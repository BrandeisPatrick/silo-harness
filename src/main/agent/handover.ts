// What a session is told by something other than its user: a message or report from another session
// (subagents/messages.ts), the end of a command it left running (command-ends.ts). An idle session starts a run on it, a
// running one gets it at its next step, and what cannot go now is held with the session (Session.held), so nothing is
// lost while it compacts, while every run slot is busy, or when the app is closed. One per app: the kinds share one line,
// in order. Whether a message may start a run is for the kind that sends it to say (HandoverRules).

import type { App } from '../app';
import type { AgentEvent, MessageOrigin, SendResult } from '../../shared/types';
import type { HeldMessage, Session } from '../sessions';

/** A message to hand over. `origin` as in SendOptions; without one it is from another session */
export type Delivery = Pick<HeldMessage, 'text' | 'from' | 'origin'>;

/** What became of it: a run there, queued behind the step in progress, or held */
export interface HandoverResult extends SendResult {
  held?: boolean;
}

/** What one kind of message (its origin) may do */
export interface HandoverRules {
  /** False: it starts no run now, and goes along with the session's next one. Default: it may */
  mayStart?(to: string): boolean;
  /**
   * It was in the queue of a run that ended before its next step. 'run': it goes along with the next one, so a stop or a
   * plan stays the end of it; 'room': it starts one, as if it came now. Default 'run'
   */
  leftOver?(to: string): 'run' | 'room';
}

const originOf = (m: Delivery): MessageOrigin => m.origin ?? 'session';

export class Handover {
  private readonly rules = new Map<MessageOrigin, HandoverRules>();
  /** In a running session's queue, by queue id: held again if the run ends first */
  private readonly inQueue = new Map<string, { to: string; m: Delivery }>();
  /** Sessions whose held messages are about to be handed over (on the next tick) */
  private readonly flushing = new Set<string>();

  constructor(private readonly app: App) {
    // What was held when the app closed joins the receiver's next run: opening the app starts none by itself
    for (const s of app.store.all()) for (const h of s.held ?? []) h.until = 'run';
    app.events.on((id, ev) => this.onEvent(id, ev));
    // A plan was decided, or the session runs again
    app.runtime.onStatus((id) => this.look(id));
    app.store.onMutation((s, op) => {
      if (op.kind === 'delete') this.forget(s);
    });
    // The user allows more sessions at once
    app.onConfig((next, prev) => {
      if (next.subagents?.maxTotal !== prev.subagents?.maxTotal) this.roomAgain();
    });
  }

  setRules(origin: MessageOrigin, rules: HandoverRules): void {
    this.rules.set(origin, rules);
  }

  // ---------- Handing over ----------

  /**
   * A run there, queued behind the one in progress, or held while it may start none (its plan waits for the user, the
   * kind's own rule). Not ok, and not held, when the session compacts or every run slot is busy: see deliver.
   */
  send(to: string, m: Delivery): HandoverResult {
    const wait = this.waitsFor(to, m);
    if (wait) {
      this.hold(to, m, wait);
      return { ok: true, held: true };
    }
    const r = this.app.runtime.send(to, m.text, [], { origin: originOf(m), from: m.from });
    if (r.ok && r.queued && r.id) this.inQueue.set(r.id, { to, m });
    return r;
  }

  /** The same, for what must arrive: refused, it is held until there is room. What waits for room already goes first. */
  deliver(to: string, m: Delivery): void {
    if (!this.wantsRoom(to) && this.send(to, m).ok) return;
    this.hold(to, m, 'room');
    this.look(to);
  }

  /** Held until something lets it go. On disk at once: the app may be closing. */
  hold(to: string, { text, from, origin }: Delivery, until: HeldMessage['until']): void {
    // A deleted session's stopped run drops its queue after the session is gone: nothing to hold it for
    const s = this.app.store.get(to);
    if (s) this.setHeld(s, [...(s.held ?? []), { text, from, ...(origin && origin !== 'session' ? { origin } : {}), until }]);
  }

  held(id: string): HeldMessage[] {
    return this.app.store.get(id)?.held ?? [];
  }

  /** Something reaches the session with no word from its user: in its queue, or held until there is room or its plan is decided. */
  coming(id: string): boolean {
    const goes = (h: HeldMessage) => (h.until === 'room' || h.until === 'plan') && this.rules.get(originOf(h))?.mayStart?.(id) !== false;
    return this.held(id).some(goes) || [...this.inQueue.values()].some((q) => q.to === id);
  }

  /** What is held for the session goes now, if it may. */
  look(id: string): void {
    if (this.mayGo(id)) this.soon(id);
  }

  // ---------- When ----------

  /** What a message must wait for before it may start a run in the session; null: it may, or a run is going. */
  private waitsFor(id: string, m: Delivery): 'plan' | 'run' | null {
    const { runtime } = this.app;
    if (runtime.isRunning(id)) return null;
    if (this.rules.get(originOf(m))?.mayStart?.(id) === false) return 'run';
    return runtime.status(id).attention === 'plan' ? 'plan' : null;
  }

  /** Something waits only until the session is free or a run slot is */
  private wantsRoom(id: string): boolean {
    return this.held(id).some((h) => h.until === 'room');
  }

  /**
   * Into a run in progress everything goes; into a run of its own once one of them may start it: its plan is decided, or
   * there is room. What waits for the user ('user') stays until its sender lets it go.
   */
  private mayGo(id: string): boolean {
    const list = this.held(id).filter((h) => h.until !== 'user');
    if (!list.length) return false;
    return this.app.runtime.isRunning(id) || list.some((h) => h.until !== 'run' && !this.waitsFor(id, h));
  }

  /** A run slot is free: what waited for room is tried again. */
  private roomAgain(): void {
    for (const s of this.app.store.all()) if (this.wantsRoom(s.id)) this.soon(s.id);
  }

  /**
   * On the next tick: the status changes inside respondPlan, whose build run (and mode switch) must come first, and an
   * ending run or compaction says so before it is quite over.
   */
  private soon(id: string): void {
    if (this.flushing.has(id)) return;
    this.flushing.add(id);
    const t = setTimeout(() => {
      this.flushing.delete(id);
      this.flush(id);
    }, 0);
    t.unref?.();
  }

  /** Hands over what is held, in order: the first starts a run when none is going, the others queue behind it. */
  private flush(id: string): void {
    const s = this.app.store.get(id);
    if (!s || !this.mayGo(id)) return;
    const sent = new Set<HeldMessage>();
    for (const h of this.held(id)) {
      if (h.until === 'user') continue;
      const wait = this.waitsFor(id, h);
      if (wait) {
        h.until = wait;
        continue;
      }
      if (!this.send(id, h).ok) {
        h.until = 'room';
        break;
      }
      sent.add(h);
    }
    if (sent.size) this.setHeld(s, this.held(id).filter((h) => !sent.has(h)));
  }

  private setHeld(s: Session, list: HeldMessage[]): void {
    if (list.length) s.held = list;
    else delete s.held;
    this.app.store.save(s, false);
  }

  // ---------- Events ----------

  private onEvent(id: string, ev: AgentEvent): void {
    if (ev.type === 'run_end') {
      if (!ev.continued) this.roomAgain();
    } else if (ev.type === 'session_changed') {
      // The end of a compaction says so (and little else does while messages wait)
      if (this.wantsRoom(id)) this.soon(id);
    } else if (ev.type === 'queue_delivered') this.inQueue.delete(ev.id);
    else if (ev.type === 'queue_dropped') {
      const q = this.inQueue.get(ev.id);
      this.inQueue.delete(ev.id);
      // Refused by a UserPromptSubmit hook during the run: gone, as the hook wanted. Left over when the run ended (a
      // plan, a stop, an error, the turn limit): held, so the sender's "delivered" stays true
      if (!q || this.app.runtime.isRunning(id)) return;
      this.hold(id, q.m, this.waitsFor(id, q.m) ?? this.rules.get(originOf(q.m))?.leftOver?.(id) ?? 'run');
      this.look(id);
    }
  }

  /** The session was deleted: what was held for it goes. */
  private forget(s: Session): void {
    delete s.held;
    for (const [qid, q] of this.inQueue) if (q.to === s.id) this.inQueue.delete(qid);
  }
}

const made = new WeakMap<App, Handover>();

/** The app's one hand-over, made by the first feature that needs it. */
export function handoverOf(app: App): Handover {
  let h = made.get(app);
  if (!h) made.set(app, (h = new Handover(app)));
  return h;
}
