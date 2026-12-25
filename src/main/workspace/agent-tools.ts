// Which tools an agent file allows (docs/agents.md): its `tools` and `disallowedTools`, which may use Claude Code's tool
// names or this app's, turned into this app's names once, when the file is read. A session that runs as the agent is
// offered no other tool (agent/tool-pool.ts); what it is offered asks for approval exactly as everywhere else.

import type { FmValue } from '../platform';
import { entriesOf } from './skill-rules';

/** This app's tool names, or patterns with *: `tools` alone (unset: every tool), without `disallowedTools` */
export interface ToolLimits {
  tools?: string[];
  disallowedTools?: string[];
}

const SHELL = ['bash', 'terminal_*'];
/** Claude Code's tool names, in lower case → this app's tools that do the same */
const CLAUDE_TOOLS: Record<string, string[]> = {
  read: ['read_file'],
  write: ['write_file', 'write_document'],
  edit: ['edit_file', 'edit_document'],
  multiedit: ['edit_file', 'edit_document'],
  glob: ['glob', 'list_directory'],
  ls: ['list_directory'],
  grep: ['grep'],
  bash: SHELL,
  bashoutput: ['terminal_*'],
  killshell: ['terminal_*'],
  monitor: ['terminal_*'],
  webfetch: ['web_fetch'],
  websearch: ['web_search'],
  skill: ['skill'],
  todowrite: ['update_tasks'],
  taskcreate: ['update_tasks'],
  taskupdate: ['update_tasks'],
  tasklist: ['update_tasks'],
  taskget: ['update_tasks'],
  askuserquestion: ['ask_user'],
  exitplanmode: ['submit_plan'],
  artifact: ['create_artifact'],
  agent: ['session_spawn', 'session_send', 'session_list', 'session_read', 'session_merge'],
  task: ['session_spawn', 'session_send', 'session_list', 'session_read', 'session_merge'],
  sendmessage: ['session_send', 'session_list'],
};
/** Claude Code's tools that this app needs no name for (load_tools comes by itself) */
const SILENT = new Set(['toolsearch']);

/**
 * One of the two fields as this app's names; undefined when it is not set (or `tools` is "*"). A name that is no tool
 * here is a problem and gives nothing, so an agent never gets more than its file says.
 */
export function readTools(field: 'tools' | 'disallowedTools', v: FmValue | undefined, problems: string[]): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  const entries = entriesOf(v, /[\s,]/);
  if (!entries) {
    problems.push(`${field} must be text or a list`);
    // What the file meant to limit is not known: no tool, rather than all of them
    return field === 'tools' ? [] : undefined;
  }
  if (field === 'tools' && entries.includes('*')) return undefined;
  const out = new Set<string>();
  const unknown: string[] = [];
  for (const e of entries) {
    const m = /^([\w.*-]+)(\(.*\))?$/s.exec(e);
    const name = m?.[1] ?? '';
    const known = CLAUDE_TOOLS[name.toLowerCase()];
    if (known) known.forEach((t) => out.add(t));
    else if (/^mcp__/.test(name)) out.add(/^mcp__[^*]*__/.test(name) || name.includes('*') ? name : `${name}__*`);
    else if (/^[a-z][a-z0-9_*]*$/.test(name)) out.add(name);
    else if (!SILENT.has(name.toLowerCase())) unknown.push(e);
    // Agent(a, b) and Skill(x) narrow nothing in Claude Code either; a command or file pattern reads as if it did
    if (field === 'tools' && m?.[2] && /^(bash|read|write|edit)$/i.test(name)) problems.push(`tools: ${e} gives all of ${name}; what needs your approval still asks`);
  }
  if (unknown.length) problems.push(`${field}: no such tool here: ${unknown.join(', ')}`);
  return [...out];
}

const matches = (pattern: string, name: string): boolean =>
  pattern === name || (pattern.includes('*') && new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(name));

/** Whether an agent with these limits is offered the tool. submit_plan ends Plan mode, so it always is. */
export function allowsTool(limits: ToolLimits | undefined, name: string): boolean {
  if (!limits || name === 'submit_plan') return true;
  if (limits.disallowedTools?.some((p) => matches(p, name))) return false;
  return !limits.tools || limits.tools.some((p) => matches(p, name));
}
