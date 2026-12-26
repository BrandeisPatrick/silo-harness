// What goes on in a session's run right now, kept up from its events: what a window shows that opens the session in the
// middle of it (LiveState). The run's clocks leave out the time a card waits for the user.

import type { AgentEvent, LiveState, McpCallNames, MessageOrigin, SessionModel } from '../../shared/types';

/** What the runtime keeps per session about the run in progress (see follow). */
export interface Live {
  running: boolean;
  startedAt?: number;
  /** When the turn going on now began (a message delivered during the run starts one), and whether one has begun */
  turnStartedAt?: number;
  turnSeen?: boolean;
  /** Since when a card waits for the user */
  waitingSince?: number;
  text: string;
  thinking: string;
  tools: Map<string, LiveState['tools'][number]>;
  approvals: Map<string, Extract<AgentEvent, { type: 'approval_request' }>>;
  /** ask_user cards waiting for an answer */
  questions: Map<string, Extract<AgentEvent, { type: 'question_request' }>>;
  compacting?: LiveState['compacting'];
  /** The error the run in progress has told */
  error?: string;
  /** Who wrote the last message */
  origin?: MessageOrigin;
  /** What the run in progress began on, in a session with no model of its own: its first reply makes it the session's */
  model?: SessionModel;
}

export const newLive = (): Live => ({ running: false, text: '', thinking: '', tools: new Map(), approvals: new Map(), questions: new Map() });

/** Notes what the event changes. `card`: a card came or went; `waited`: how long one had waited for the user, once none does any more */
export function follow(l: Live, ev: AgentEvent): { card: boolean; waited: number } {
  let card = false;
  switch (ev.type) {
    case 'error':
      if (ev.kind !== 'notice') l.error = ev.message;
      break;
    case 'run_start':
      Object.assign(l, { running: true, error: undefined, startedAt: Date.now(), turnStartedAt: undefined, turnSeen: false, waitingSince: undefined, text: '', thinking: '' });
      clearCalls(l);
      break;
    case 'compact_start':
      l.compacting = { reason: ev.reason, startedAt: Date.now() };
      break;
    case 'compact_end':
      l.compacting = undefined;
      break;
    case 'user_message':
      l.origin = ev.origin;
      // The run's first message is its first turn; each one after it starts a turn of its own
      if (l.running) {
        if (l.turnSeen) l.turnStartedAt = Date.now();
        l.turnSeen = true;
      }
      break;
    case 'text_delta':
      l.text += ev.text;
      break;
    case 'thinking_delta':
      l.thinking += ev.text;
      break;
    case 'reply_discarded':
    // A failed model call's text and thinking are not the answer: a window that switches here does not see them
    case 'thinking_done':
    // Emitted once the model call is complete: its text is about to become a message (assistant_message) or be
    // dropped (an empty reply), so nothing of it is in flight any more. A finished thought is not kept: the
    // transcript does not store thinking, so a window that switches here sees what a reload would.
    case 'assistant_message':
      l.text = '';
      l.thinking = '';
      break;
    case 'tool_start':
      l.tools.set(ev.id, { id: ev.id, name: ev.name, args: ev.args, ...(ev.mcp ? { mcp: ev.mcp } : {}) });
      break;
    case 'tool_output': {
      const call = l.tools.get(ev.id);
      if (call) call.output = { text: ev.text, ...(ev.background ? { background: ev.background } : {}) };
      break;
    }
    case 'tool_end':
      l.tools.delete(ev.id);
      break;
    case 'approval_request':
      l.approvals.set(ev.id, ev);
      card = true;
      break;
    case 'approval_resolved':
      card = l.approvals.delete(ev.id);
      break;
    case 'question_request':
      l.questions.set(ev.id, ev);
      card = true;
      break;
    case 'question_resolved':
      card = l.questions.delete(ev.id);
      break;
    case 'run_end':
      clearCalls(l);
      // (cut by "Send now", it goes straight on with the next run)
      if (!ev.continued) Object.assign(l, { running: false, startedAt: undefined, turnStartedAt: undefined, turnSeen: false, waitingSince: undefined, text: '', thinking: '' });
      break;
  }
  return { card, waited: waitClock(l) };
}

function clearCalls(l: Live): void {
  l.tools.clear();
  l.approvals.clear();
  l.questions.clear();
}

/** The time the user takes to answer is not the agent's: the clocks of the run begin that much later. Returns that time once it is over. */
function waitClock(l: Live): number {
  if (l.approvals.size || l.questions.size) {
    l.waitingSince ??= Date.now();
    return 0;
  }
  if (l.waitingSince === undefined) return 0;
  const waited = Date.now() - l.waitingSince;
  l.waitingSince = undefined;
  if (l.startedAt !== undefined) l.startedAt += waited;
  if (l.turnStartedAt !== undefined) l.turnStartedAt += waited;
  return waited;
}

/** All empty when the session is idle. */
export function liveState(l: Live | undefined, running: boolean, queue: LiveState['queue']): LiveState {
  const compacting = l?.compacting ? { compacting: { ...l.compacting } } : {};
  if (!l || !running) return { running: false, text: '', thinking: '', tools: [], approvals: [], questions: [], queue: [], ...compacting };
  // The clock stands still while a card waits (waitClock)
  const waiting = l.waitingSince === undefined ? 0 : Date.now() - l.waitingSince;
  const later = (at?: number) => (at === undefined ? undefined : at + waiting);
  return {
    running: true,
    ...compacting,
    startedAt: later(l.startedAt),
    turnStartedAt: later(l.turnStartedAt),
    text: l.text,
    thinking: l.thinking,
    tools: [...l.tools.values()].map((t) => ({ ...t })),
    approvals: [...l.approvals.values()].map((a) => ({ ...a })),
    questions: [...l.questions.values()].map((q) => ({ ...q })),
    queue,
  };
}
