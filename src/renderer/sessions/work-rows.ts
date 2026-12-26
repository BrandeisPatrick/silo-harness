// What a sub-session's row says of its work, without the DOM: what it does now, or what it waits for, or the first line
// of what came of it, with its time and what it cost. The main process gives what was (sessions.work); from then on the
// session's events change it here, so nothing is asked for while it works.

import type { AgentEvent } from '../../shared/types';
import type { SessionWork } from '../../shared/subagents';
import { formatCount } from '../dom.js';

export interface Work extends SessionWork {
  /** What it does now, in words */
  doing?: string;
  /** Since when a card of it waits: its clock stands still meanwhile */
  held?: number;
}

/** A tool call in a few words: "Read src/app.ts" */
export type CallWords = (name: string, args: unknown) => string;

export interface WorkLine {
  state: 'running' | 'waiting' | 'failed' | 'done';
  text: string;
  /** "1m 20s · $0.12" */
  facts: string;
}

const THINKS = 'Thinking';
const WRITES = 'Writing';
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

export const workFrom = (w: SessionWork, now: number, words: CallWords): Work => ({ ...w, ...(w.tool ? { doing: words(w.tool.name, w.tool.args) } : {}), ...(w.asks === undefined ? {} : { held: now }) });

const worked = (w: Work, now: number): number => w.ms + (w.since ? (w.held ?? now) - w.since : 0);

/** The work after an event; the same object when a row would say the same. How a run ended is asked for (sessions.work). */
export function takeEvent(w: Work, ev: AgentEvent, now: number, words: CallWords): Work {
  switch (ev.type) {
    case 'run_start':
      return { ...w, since: w.since ?? now, doing: undefined, asks: undefined, held: undefined, failed: undefined };
    case 'thinking_delta':
      return w.doing === THINKS ? w : { ...w, doing: THINKS };
    case 'text_delta':
      return w.doing === WRITES ? w : { ...w, doing: WRITES };
    case 'tool_start':
      return { ...w, doing: words(ev.name, ev.args) };
    case 'approval_request':
      return { ...w, asks: '', held: w.held ?? now, doing: w.doing ?? words(ev.name, {}) };
    case 'question_request':
      return { ...w, asks: ev.questions[0]?.question ?? '', held: w.held ?? now };
    case 'approval_resolved':
    case 'question_resolved':
      return w.asks === undefined ? w : { ...w, asks: undefined, held: undefined, since: w.since && w.held ? w.since + now - w.held : w.since };
    case 'usage':
      return { ...w, tokens: w.tokens + ev.promptTokens + ev.completionTokens };
    case 'cost':
      return ev.label === w.cost ? w : { ...w, cost: ev.label };
    case 'run_end':
      if (ev.continued) return w;
      return { ...w, ms: worked(w, now), since: undefined, doing: undefined, asks: undefined, held: undefined, endedAt: now };
    default:
      return w;
  }
}

/** "8s", "1m 20s", "1h 05m" */
export function workTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
}

/** The second line of a sub-session's row; null: it has done nothing yet */
export function workLine(w: Work, now: number): WorkLine | null {
  const facts = [workTime(worked(w, now)), w.cost ?? (w.tokens ? `${formatCount(w.tokens)} tok` : '')].filter(Boolean).join(' · ');
  if (w.asks !== undefined) return { state: 'waiting', text: `Asks: ${oneLine(w.asks) || (w.doing ?? 'to go on').replace(/^Runs /, '')}`, facts };
  if (w.since) return { state: 'running', text: w.doing || 'Working', facts };
  if (w.failed !== undefined) return { state: 'failed', text: oneLine(w.failed) || 'Stopped on an error', facts };
  if (w.endedAt) return { state: 'done', text: w.result || 'Done', facts };
  return null;
}

/**
 * What several sub-sessions do together, for the row of the session they belong to: "3 sub-sessions, 1 waits for you,
 * 2 working". What wants the user comes before what does not: a narrow sidebar cuts the end.
 */
export function familyLine(states: WorkLine['state'][]): string {
  const n = (state: WorkLine['state']): number => states.filter((s) => s === state).length;
  const [working, waiting, failed] = [n('running'), n('waiting'), n('failed')];
  const all = `${states.length} sub-session${states.length === 1 ? '' : 's'}`;
  if (!working && !waiting && !failed) return `${all}, all done`;
  return [all, waiting ? `${waiting} wait${waiting === 1 ? 's' : ''} for you` : '', working ? `${working} working` : '', failed ? `${failed} stopped on an error` : ''].filter(Boolean).join(', ');
}
