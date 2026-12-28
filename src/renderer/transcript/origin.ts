// Messages that were not typed here (a sub-session's report, a message from another session, a merged summary, a
// scheduled task, a pull request's failed checks, the check of the session's goal, how a flow stands) reach the conversation inside a frame written for the model: who sent it, its id, what to do next.
// The transcript shows what was said; the frame's news about the sender goes into the label above the bubble.
// The frames are written in src/main/subagents/messages.ts, src/main/schedules/service.ts, src/main/dreaming/digest.ts and
// src/main/outputs/chat-cards/failed-checks.ts, src/main/agent/goal.ts, src/main/flows/tell.ts; test/origin.js runs
// their real output through this, so a change of wording there shows up as a failing test rather than as a raw frame
// in the chat. A text that does not match is shown as it is.
import type { MessageOrigin } from '../../shared/types.js';

export interface Unframed {
  /** What the bubble (or the row, opened) shows */
  text: string;
  /** What the frame said about the sender, for the label ("finished a turn", "it was stopped") */
  note?: string;
  /** The sending session's title as the frame gave it (a message or a report), for a sender that is gone since */
  sender?: string;
  /** The run of a flow it is news of: "claim · 1042" (sender) "waits for you: Sign" (note) */
  run?: string;
}

const REPORT = /^\[Sub-session "([\s\S]*?)" \([\w-]+\) finished a turn: ([^\]\n]+)\]\n([\s\S]*?)\n\nNext: [^\n]*$/;
/** The head line (src/main/subagents/messages.ts messageHead): the sender, then a one-line note without "]" */
const MESSAGE = /^\[Message from (?:another session|session "([\s\S]*?)" \([\w-]+\))[^\]\n]*\]\n([\s\S]*)$/;
const MERGED = /^\[Merged from "[\s\S]*?"\]\n\n([\s\S]*)$/;
const SCHEDULED = /^\[Scheduled task "[\s\S]*?" \([^\n]*\)\. This message was sent automatically[^\n]*\]\n[^\n]*\n\n([\s\S]*)$/;
/** A dream's digest (src/main/dreaming/digest.ts): the frame line and the line that asks for the review */
const DREAM = /^\[Dream\] [^\n]*\n[^\n]*\n([\s\S]*)$/;
/** "Keep fixing until green" on a pull request's card (src/main/outputs/chat-cards/failed-checks.ts keepFixingMessage) */
const CHECKS = /^\[Keep fixing until green, (try \d+ of \d+)\.[^\]\n]*\]\n([\s\S]*)$/;
/** The goal's messages (src/main/agent/goal.ts goalMessage, resumeMessage): what the check said, without what follows for the agent */
const GOAL = /^\[Goal (?:(check \d+)|resumed)\.[^\]\n]*\]\n([\s\S]*?)\n\nKeep working until the goal holds\.[\s\S]*$/;

/** What the agent that started a flow hears of the run (src/main/flows/tell.ts). A step's own message says "step", not "run". */
const FLOW = /^\[Flow "([^\n]*?)", run ([\w-]+)(?: and \d+ more)?\] ([\s\S]*)$/;
/** How it stands (src/main/flows/describe.ts standingText): its name and what it was started with, then this */
const STANDS = /^"([^\n]*?)" (?:waits for a signature on "([^\n]*?)" \(|(is done|waits for you|paused|stuck|ended in an error|stopped)\b)/;
/** … of several that were started at once: "6 runs wait for a signature" */
const MANY = /^(\d+ runs[^\n]*)\.\n/;
const STANDS_WORDS: Record<string, string> = { paused: 'is paused', stuck: 'is stuck', stopped: 'was stopped' };

/** The first line of a command's end: the tab, the command, its exit code and how long it took */
const COMMAND_END = /^\[(Terminal [\w-]+: "[^\n]*" ended with exit code [^\n]*)\]\n/;

/**
 * A line the app itself added to the conversation about other sessions (src/main/subagents/messages.ts notice(): reports
 * paused, an exchange paused), "[…]" with origin 'command' from 'sessions': the line without its brackets, shown as a
 * quiet notice. So is a command of this session's that ended (src/main/agent/command-ends.ts), by its first line. null for
 * anything else.
 */
export function appNotice(origin: MessageOrigin | undefined, from: string | undefined, text: string): string | null {
  if (origin === 'terminal') return COMMAND_END.exec(String(text ?? ''))?.[1] ?? 'A command ended';
  if (origin !== 'command' || from !== 'sessions') return null;
  const m = /^\[([^\n]*)\]$/.exec(String(text ?? '').trim());
  return m ? m[1] : null;
}

export function unframe(origin: MessageOrigin | undefined, text: string): Unframed {
  const raw = String(text ?? '');
  if (origin === 'session') {
    const report = REPORT.exec(raw);
    if (report) return { text: report[3].trim(), note: report[2] === 'done' ? 'finished a turn' : report[2], sender: report[1] };
    const message = MESSAGE.exec(raw);
    if (message) return message[1] === undefined ? { text: message[2].trim() } : { text: message[2].trim(), sender: message[1] };
  } else if (origin === 'command') {
    const merged = MERGED.exec(raw);
    if (merged) return { text: merged[1].trim() };
  } else if (origin === 'schedule') {
    const scheduled = SCHEDULED.exec(raw);
    if (scheduled) return { text: scheduled[1].trim() };
  } else if (origin === 'dream') {
    const dream = DREAM.exec(raw);
    if (dream) return { text: dream[1].trim() };
  } else if (origin === 'checks') {
    const checks = CHECKS.exec(raw);
    if (checks) return { text: checks[2].trim(), note: checks[1] };
  } else if (origin === 'goal') {
    const goal = GOAL.exec(raw);
    if (goal) return { text: goal[2].trim(), note: goal[1] };
  } else if (origin === 'flow') {
    const flow = FLOW.exec(raw);
    const stands = flow && STANDS.exec(flow[3]);
    if (flow) return { text: flow[3].trim(), note: stands ? (stands[2] ? `waits for you: ${stands[2]}` : (STANDS_WORDS[stands[3]] ?? stands[3])) : MANY.exec(flow[3])?.[1], sender: stands?.[1] ?? flow[1], run: flow[2] };
  }
  return { text: raw };
}
