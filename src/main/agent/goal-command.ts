// The command of a goal (/goal --check "npm test" <goal>), which says whether the goal holds in place of the model's check
// (goal-check.ts): exit code 0 is met, any other sends the agent back with the end of what it printed. It runs as a bash
// call of the agent's own would: the PreToolUse hooks, the permission rules, the mode's card or check, the shell sandbox
// and the session's folder. So it may do no more than the agent may, and what the agent may not run pauses the goal
// instead: nobody has seen then whether it holds.

import { randomUUID } from 'node:crypto';
import type { RefusedAction, SessionGoal } from '../../shared/types';
import type { ToolCall } from '../providers';
import { blockedReason } from '../permissions';
import { clip } from '../sessions';
import type { Tool, ToolContext } from '../tools';
import { plainReason } from './approval-keys';
import type { GoalVerdict } from './goal-check';
import { prepareTool, type ToolRunHost } from './tool-run';

/** A test suite may take its time: the longest a bash call may run */
const TIMEOUT_MS = 600_000;
/** What of its output goes back to the agent, and what of that the goal's line and a script's error message show */
const OUTPUT_CHARS = 4000;
const REASON_CHARS = 280;

/** What the bash tool adds after the output, for the agent: where all of it is, how to raise the timeout (tools/shell.ts) */
const TOOL_NOTES = /(?:^|\n)\[(?:the whole output|it printed too much|timed out:|macOS has no timeout)[^\n]*\]$/g;

/** What the goal's command said: a verdict with the end of its output, or why it gave none (the goal pauses) */
export type CommandVerdict = (GoalVerdict & { output?: string }) | { pause: string };

export interface GoalCommandHost extends ToolRunHost {
  /** The last action refused because nobody is there to allow it (approvals.ts), and the call it was */
  refusedLast: { callId?: string; action: RefusedAction } | null;
  notifyChanges(): void;
}

/** A goal's words when only its command was given */
export const checkedBy = (check: string): string => `${check} ends without an error`;

/** `--check "npm test" the tests pass` as /goal gets it: the command and the goal. null: a quote that does not end, or no command. */
export function readGoal(text: string): { condition: string; check?: string } | null {
  if (!/^--check(?=[\s=]|$)/.test(text)) return { condition: text };
  const m = /^--check(?:\s*=\s*|\s+)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|“([^”]*)”|([^\s"'“]\S*))(?=\s|$)([\s\S]*)$/.exec(text);
  const check = (m?.[1]?.replace(/\\(["\\])/g, '$1') ?? m?.[2] ?? m?.[3] ?? m?.[4] ?? '').trim();
  return m && check ? { condition: m[5].trim() || checkedBy(check), check } : null;
}

/** The end of a text, from the start of a line where one is near */
function endOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = text.slice(-max);
  const nl = end.indexOf('\n');
  return nl >= 0 && nl < max / 2 ? end.slice(nl + 1) : end;
}

/** Why it did not run, for the user: a refusal's words are written for the model ("Not permitted: the user denied this action. Do not retry it…") */
function notRun(host: GoalCommandHost, id: string, check: string, content: string): string {
  const its = `Its check (${check})`;
  if (host.refusedLast?.callId === id) {
    const { allow, reason } = host.refusedLast.action;
    const rules = allow?.length ? ` Allow it with the rule${allow.length === 1 ? '' : 's'} ${allow.join(', ')}.` : reason ? ` It asks because ${reason}.` : '';
    return `${its} needs a yes, and nobody is here to give it.${rules}`;
  }
  const blocked = blockedReason(content);
  if (blocked) return `Auto mode blocked its check (${check}): ${blocked.replace(/[.\s]+$/, '')}.`;
  const why = plainReason(content)
    .replace(/^(?:Not permitted|Not run|Error): /, '')
    .split(/\.\s/)[0]
    .replace(/\bthe user's\b/g, 'your')
    .replace(/\bthe user\b/g, 'you');
  return `${its} did not run: ${clip(why.replace(/\s+/g, ' ').trim(), REASON_CHARS).replace(/[.\s]+$/, '')}.`;
}

/** Runs the goal's command and reads its answer. No row in the chat: the goal's line says what came of it. */
export async function runGoalCommand(host: GoalCommandHost, goal: Pick<SessionGoal, 'check'>, tools: Tool[], ctx: ToolContext): Promise<CommandVerdict> {
  const command = goal.check ?? '';
  const id = `goal_${randomUUID()}`;
  const call: ToolCall = { id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: "Check whether the user's goal holds", timeout_ms: TIMEOUT_MS }) } };
  const ready = await prepareTool(host, call, tools, ctx, undefined, { row: false });
  const { content, exit } = 'result' in ready ? ready.result : await ready.finish();
  host.notifyChanges();
  const check = clip(command.replace(/\s+/g, ' '), 80);
  // Not started, or the connection to its machine was lost: that says nothing about the goal
  if (exit === undefined || (typeof exit === 'string' && !exit.startsWith('killed'))) return { pause: notRun(host, id, check, typeof exit === 'string' ? exit : content) };
  if (exit === 0) return { decision: 'met', reason: `${check} ended without an error.` };
  const output = endOf(content.replace(/\n?\[exit code: [^\]\n]*\]\s*$/, '').trim(), OUTPUT_CHARS);
  const ended = typeof exit === 'number' ? `${check} ended with exit code ${exit}.` : exit.includes('timeout') ? `${check} took longer than ${TIMEOUT_MS / 60_000} minutes.` : `${check} was ${exit}.`;
  const last = endOf(output.replace(TOOL_NOTES, '').trim(), REASON_CHARS).replace(/^\[stderr\]$/gm, '').replace(/\s+/g, ' ').trim();
  return { decision: 'not_yet', reason: last ? `${ended} It printed last: ${last}` : `${ended} It printed nothing.`, output: `${ended}${output ? `\n\nThe end of its output:\n${fenced(output)}` : ' It printed nothing.'}` };
}

/** A block the text cannot end: a fence longer than any in it */
function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}
