// What a step of a flow may do (docs/flows.md, `may`): read from the session (Session.flow), never from a prompt. It
// only takes away. The tools a step may not use are not offered to it (tool-pool.ts), and a command or an edit past it
// is refused before anything else is asked (permissions.ts): Bypass, a saved rule or a hook's allow does not open it.
// What it lets through still meets every rule and card.
//
// How strong it is: a wall for tools (files, MCP, the browser). For shell commands it is one under `look` alone, where
// only commands that read run. With `commands` and up a command may do what the rules, the cards and the sandbox let it.

import { randomUUID } from 'node:crypto';
import type { FlowAccess } from '../../shared/flows';
import { READ_ONLY_BROWSER_TOOLS } from '../browser';
import type { McpToolRef } from '../mcp';
import { BASH_TOOLS, EDIT_TOOLS, isReadOnlyCall } from '../permissions';
import type { Reply } from '../providers';
import type { Session } from '../sessions';
import type { ApproveOptions, Tool } from '../tools';

/** The key "Allow edits for this session" is kept under in a step: elsewhere that answer changes the mode, which every session has */
export const EDITS_HERE = 'flow:edits';

const LEVEL: Record<FlowAccess, number> = { look: 0, commands: 1, files: 2, outside: 3 };
const can = (may: FlowAccess, need: FlowAccess): boolean => LEVEL[may] >= LEVEL[need];

/** What the session's step may do; undefined: it is no step of a flow */
export function accessOf(s: Pick<Session, 'flow' | 'origin'>): FlowAccess | undefined {
  // (one brought back from the history log without it may only look)
  return s.flow?.may ?? (s.origin === 'flow' ? 'look' : undefined);
}

/** Tools that reach other sessions or the time after the step: the flow decides what runs when, not a step */
const NOT_IN_A_STEP = new Set(['next_step', 'submit_plan']);
const GROUPS_NOT_IN_A_STEP = new Set(['sessions', 'schedules', 'flows', 'mods']);

/** The tool is offered to a step that may do this. `registered`: it is not one of the app's built-in tools */
export function offeredIn(may: FlowAccess, t: Tool, registered: boolean): boolean {
  if (NOT_IN_A_STEP.has(t.name) || (t.group && GROUPS_NOT_IN_A_STEP.has(t.group))) return false;
  if (t.mcp) return can(may, 'outside') || (t.mcp.readOnly && !t.mcp.destructive);
  if (EDIT_TOOLS.has(t.name)) return can(may, 'files');
  if (t.name.startsWith('browser_')) return can(may, 'outside') || READ_ONLY_BROWSER_TOOLS.has(t.name);
  if (t.name.startsWith('terminal_')) return can(may, 'commands');
  return !registered || can(may, 'commands') || t.readOnly === true;
}

const SAY = 'Do what you can without it, and say in your result what is missing.';

/** Why the step may not do this, in words for its agent; null when it may (and the rules decide) */
export function flowRefuses(may: FlowAccess, name: string, detail: string, opts: ApproveOptions, mcp: () => McpToolRef | undefined): string | null {
  if (opts.browser) return can(may, 'outside') || READ_ONLY_BROWSER_TOOLS.has(name) ? null : `Not permitted: this step of the flow may only read web pages, not act on them. ${SAY}`;
  if (EDIT_TOOLS.has(name)) return can(may, 'files') ? null : `Not permitted: this step of the flow changes no files. ${SAY}`;
  if (BASH_TOOLS.has(name)) return can(may, 'commands') || isReadOnlyCall(name, detail) ? null : `Not permitted: this step of the flow only looks, so only commands that read run (ls, cat, grep, git log, git diff …). ${SAY}`;
  const ref = mcp();
  if (ref && !can(may, 'outside') && (!ref.readOnly || ref.destructive)) return `Not permitted: this step of the flow does not act outside, and this MCP tool is not marked read-only. ${SAY}`;
  return null;
}

/**
 * The call reaches past this computer, for the record of a run: an MCP tool that is not only for reading, an act on a
 * web page, or a command of a step that may act outside (what a command reaches cannot be told from it).
 */
export function actsOutside(may: FlowAccess, name: string, args: unknown, mcp: McpToolRef | undefined): boolean {
  if (name.startsWith('browser_')) return !READ_ONLY_BROWSER_TOOLS.has(name);
  if (mcp) return !mcp.readOnly || mcp.destructive;
  const command = (args as { command?: unknown } | null)?.command;
  return may === 'outside' && BASH_TOOLS.has(name) && typeof command === 'string' && !isReadOnlyCall(name, command);
}

/** The reply a model would have given to make this one call: a flow's `run:` step has no model (SendOptions.call) */
export function madeCall(call: { name: string; args: Record<string, unknown> }): Reply {
  return { text: '', toolCalls: [{ id: `call_${randomUUID().slice(0, 8)}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] };
}
