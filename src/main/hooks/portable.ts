// Hooks in the open plugin format (agent-plugins.org, hooks.json): five events, each handler one program started
// without a shell in the plugin's folder, with an input and answers of the format's own (docs/plugins.md). They run
// through the same engine as the others; this file reads the block, makes the input and reads the answer.

import fs from 'node:fs';
import path from 'node:path';
import type { HookEvent } from '../../shared/hooks';
import { EDIT_TOOLS } from '../permissions';
import { isRecord, kind } from '../platform';
import { handlerLabel, type CommandHandler, type HookGroup, type HooksBlock } from './config';
import type { RawResult, Verdict } from './run';

/** The format's events, and this app's that make them. A new session only, never one that goes on; a failed call's result too. */
const EVENTS: Record<string, { event: HookEvent; matcher: string }[]> = {
  SessionStart: [{ event: 'SessionStart', matcher: 'startup' }],
  UserPromptSubmit: [{ event: 'UserPromptSubmit', matcher: '' }],
  PreToolUse: [{ event: 'PreToolUse', matcher: '' }],
  PostToolUse: [{ event: 'PostToolUse', matcher: '' }, { event: 'PostToolUseFailure', matcher: '' }],
  Stop: [{ event: 'Stop', matcher: '' }],
};

/** Reads a hooks.json's `hooks`: a bad handler or an unknown event is left out with a problem line, the rest stays. */
export function validatePortableHooks(raw: unknown, root: string): HooksBlock {
  const out: HooksBlock = { groups: [], problems: [], keys: [], commands: [] };
  const bad = (key: string, message: string): null => (out.problems.push({ key, message }), null);
  if (!isRecord(raw)) return bad('hooks', `expected an object of events, got ${kind(raw)}`), out;
  const handler = (h: unknown, at: string): CommandHandler | null => {
    if (!isRecord(h)) return bad(at, `expected { "command": … }, got ${kind(h)}`);
    const extra = Object.keys(h).filter((k) => !['command', 'args', 'extensions'].includes(k));
    if (extra.length) return bad(at, `${extra.map((k) => `"${k}"`).join(', ')} is not in the format`);
    if (typeof h.command !== 'string' || !programOf(h.command, root)) return bad(`${at}.command`, 'expected a program\'s name, or a file of the plugin as "./path"');
    if (h.args !== undefined && (!Array.isArray(h.args) || h.args.some((a) => typeof a !== 'string'))) return bad(`${at}.args`, 'expected a list of strings');
    return { type: 'command', command: h.command, args: (h.args as string[] | undefined) ?? [] };
  };
  for (const [name, list] of Object.entries(raw)) {
    const at = `hooks.${name}`;
    const events = Object.hasOwn(EVENTS, name) ? EVENTS[name] : null;
    if (!events) bad(at, `not an event of the format (known: ${Object.keys(EVENTS).join(', ')})`);
    else if (!Array.isArray(list) || !list.length) bad(at, 'expected a list of handlers');
    else {
      const handlers = list.map((h, i) => handler(h, `${at}[${i}]`)).filter((h): h is CommandHandler => !!h);
      if (!handlers.length) continue;
      out.groups.push(...events.map((e): HookGroup => ({ ...e, handlers })));
      out.keys.push(at);
      for (const h of handlers) if (!out.commands.includes(handlerLabel(h))) out.commands.push(handlerLabel(h));
    }
  }
  return out;
}

/** What to start for a `command`: a bare name as it is (found on the PATH), "./path" as the plugin's own file; null for anything else */
export function programOf(command: string, root: string): string | null {
  if (/^[^\s/\\]+$/.test(command)) return command.startsWith('.') ? null : command;
  if (!command.startsWith('./') || command.includes('\\') || command.split('/').includes('..')) return null;
  const at = path.resolve(root, command);
  try {
    const home = fs.realpathSync(root);
    if (!fs.realpathSync(at).startsWith(home + path.sep)) return null;
  } catch {
    /* not there: starting it says so */
  }
  return at;
}

/** ${PLUGIN_ROOT} and ${PLUGIN_DATA} in an argument, once */
export function portableArg(arg: string, plugin: { root: string; data: string }): string {
  return arg.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_all, which: string) => (which === 'ROOT' ? plugin.root : plugin.data));
}

/** The format's view of a call it has a name for */
function profile(tool: string, input: Record<string, unknown>, claude: Record<string, unknown>, mcpTool: unknown): Record<string, unknown> | undefined {
  if (typeof mcpTool === 'string') return { name: 'mcp', input: { name: mcpTool, arguments: input } };
  const file = typeof claude.file_path === 'string' ? claude.file_path : '';
  if ((tool === 'bash' || tool === 'terminal_run') && typeof input.command === 'string') return { name: 'shell', input: { command: input.command } };
  if (tool === 'read_file' && file) return { name: 'file.read', input: { path: file } };
  if (EDIT_TOOLS.has(tool) && file) return { name: 'file.modify', input: { operations: [{ kind: tool.startsWith('write') ? 'write' : 'edit', path: file }] } };
  if (tool === 'web_fetch' && typeof input.url === 'string' && /^https?:\/\//i.test(input.url)) return { name: 'web.fetch', input: { url: input.url } };
  if (tool === 'web_search' && typeof input.query === 'string') return { name: 'web.search', input: { queries: [input.query] } };
  return undefined;
}

/** The input of an event in the format: only its own fields, made from the engine's */
export function portableInput(event: HookEvent, input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { hook_event_name: event === 'PostToolUseFailure' ? 'PostToolUse' : event, session_id: input.session_id, cwd: input.cwd };
  if (event === 'UserPromptSubmit') out.prompt = String(input.prompt ?? '');
  if (event === 'Stop') out.continuation_active = input.stop_hook_active === true;
  if (event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure') {
    const own = isRecord(input.silo_tool_input) ? input.silo_tool_input : {};
    out.tool_use_id = input.tool_use_id;
    out.tool_name = input.silo_tool_name;
    out.tool_input = own;
    const p = event === 'PreToolUse' ? profile(String(input.silo_tool_name ?? ''), own, isRecord(input.tool_input) ? input.tool_input : {}, input.silo_mcp_tool) : undefined;
    if (p) out.tool_profile = p;
    if (event !== 'PreToolUse') out.tool_result = input.tool_response ?? input.error ?? '';
  }
  return out;
}

/** Reads a handler's answer: nothing for no opinion, or one object in exactly one of the event's shapes; anything else is a failure, which decides nothing. */
export function readPortable(event: HookEvent, r: RawResult): Verdict {
  const fail = (failure: string, label = 'error', exitCode?: number): Verdict => ({ failure, label, ...(exitCode !== undefined ? { exitCode } : {}), stderr: failure.split('\n')[0] });
  if (r.kind === 'stopped') return { label: 'stopped' };
  if (r.kind === 'timeout') return fail('timed out', 'timeout');
  if (r.kind === 'error') return fail(`could not run: ${r.message}`);
  if (r.code !== 0) return fail(`exit code ${r.code}${r.stderr.trim() ? `: ${r.stderr.trim().split('\n')[0]}` : ''}`, 'error', r.code);
  if (!r.stdout.trim()) return { label: '', exitCode: 0 };
  let v: unknown;
  try {
    v = JSON.parse(r.stdout);
  } catch {
    return fail('its answer is not JSON', 'error', 0);
  }
  if (!isRecord(v)) return fail('its answer is not an object', 'error', 0);
  const keys = Object.keys(v).sort().join();
  const said = (k: string) => (typeof v[k] === 'string' && (v[k] as string).trim() ? (v[k] as string).trim() : '');
  const base = { exitCode: 0 };
  const context = keys === 'additional_context' ? said('additional_context') : '';
  if (context && event !== 'PreToolUse' && event !== 'Stop') return { ...base, context, label: 'context' };
  const reason = keys === 'decision,reason' ? said('reason') : '';
  if (event === 'PreToolUse' && keys === 'decision' && v.decision === 'allow') return { ...base, permission: 'allow', label: 'allow' };
  if (event === 'PreToolUse' && reason && v.decision === 'deny') return { ...base, permission: 'deny', permissionReason: reason, label: 'deny' };
  if (event === 'UserPromptSubmit' && reason && v.decision === 'deny') return { ...base, block: reason, label: 'block' };
  if (event === 'Stop' && reason && v.decision === 'continue') return { ...base, block: reason, label: 'block' };
  return fail(`its answer is not one ${event === 'PostToolUseFailure' ? 'PostToolUse' : event} has`, 'error', 0);
}
