// The tools a session in a folder has, for Settings → Tools and the Customize page: each with where it comes from, what
// took it away and what the permission rules say of it. Reads the same as a run does (tool-pool.ts, tools-off.ts).

import type { PartSource } from '../../shared/parts';
import type { ToolInfo } from '../../shared/tools-list';
import type { App } from '../app';
import { pluginLayer, policy, settingsLayer, toolsTaken } from '../config';
import type { McpTools } from '../mcp';
import { compileRules, refusesWhole, rulesOfTool } from '../permissions';
import { isRecord, projectFolder } from '../platform';
import { setIn } from '../providers';
import type { Tool } from '../tools';
import { allowsTool, readTools } from '../workspace';
import { allTools } from './tool-set';

/** The headings, by tool group; a tool without a group is one of the first two */
const HEADINGS: Record<string, string> = { browser: 'Browser', terminal: 'Terminal', web: 'Web', documents: 'Files and commands', sessions: 'Sub-sessions', schedules: 'Schedules', flows: 'Flows', mods: 'Mods' };
const FILES = new Set(['read_file', 'write_file', 'edit_file', 'list_directory', 'glob', 'grep', 'bash']);
/** Tools that never ask: they read, or do nothing but talk to the user */
const FREE = new Set(['read_file', 'list_directory', 'glob', 'grep', 'skill', 'create_artifact', 'update_tasks', 'ask_user', 'next_step', 'terminal_read', 'terminal_list', 'browser_get_text', 'browser_read_page', 'browser_find', 'browser_wait_for', 'browser_scroll']);

/** What `tools.off` of one list takes away */
const takes = (list: unknown, name: string): boolean => Array.isArray(list) && list.length > 0 && !allowsTool({ disallowedTools: readTools('disallowedTools', list as string[], []) ?? [] }, name);

/** The text is written for the model: what a person needs of it is its start */
function firstSentence(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const end = /(?<!\be\.g|\bi\.e|\betc)[.:;](?= |$)/.exec(t);
  return end ? t.slice(0, end.index) : t;
}

/** Every tool there is in a folder: the app's (submit_plan ends Plan mode and cannot be turned off), and those of servers and mods */
function every(app: App): Tool[] {
  const own = app.tools.list().filter((t) => !t.scoped);
  const taken = new Set(own.map((t) => t.name));
  return [...allTools('ask').filter((t) => !taken.has(t.name)), ...own, ...(app.service<Pick<McpTools, 'tools'>>('mcp')?.tools() ?? [])];
}

export function listTools(app: App, cwd: string): ToolInfo[] {
  const cfg = app.configIn(cwd);
  const mine = settingsLayer.yours('tools.off');
  const theirs = toolsTaken().map((t) => t.tool);
  const plugins = (pluginLayer()?.values ?? []).filter((v) => v.path === 'tools.off');
  const rules = compileRules(cfg.allowRules?.[projectFolder(cwd)], cfg.permissions);
  return every(app).map((t): ToolInfo => {
    const server = t.mcp?.server;
    const from: PartSource = t.mcp ? (t.mcp.mod ? 'plugin' : t.mcp.scope) : 'builtin';
    const denied = refusesWhole(rules, t.name, server);
    const plugin = plugins.find((v) => takes(v.value, t.name))?.plugin;
    const off = takes(theirs, t.name) || policy.owns(denied?.file) ? ({ by: 'managed', ...(takes(theirs, t.name) ? {} : denied) } as const) : takes(mine, t.name) ? ({ by: 'you' } as const) : plugin ? ({ by: 'plugin', plugin } as const) : takes(cfg.tools?.off, t.name) ? ({ by: 'project' } as const) : denied ? ({ by: 'rule', ...denied } as const) : undefined;
    const { whole, count } = rulesOfTool(rules, t.name, server);
    const goes = whole && whole.list !== 'deny' ? whole.list : FREE.has(t.name) || (t.mcp ? t.mcp.readOnly : t.readOnly && t.group !== 'web' && t.group !== 'browser') ? 'free' : 'mode';
    return {
      name: t.name,
      what: firstSentence(t.description),
      group: server ?? (t.group ? (HEADINGS[t.group] ?? t.group) : FILES.has(t.name) ? 'Files and commands' : 'In the chat'),
      from,
      ...(off ? { off } : {}),
      goes,
      ...(whole && whole.list !== 'deny' ? { rule: whole.rule } : {}),
      ...(count > (whole ? 1 : 0) ? { rules: count - (whole ? 1 : 0) } : {}),
    };
  });
}

/** Names and patterns that take no tool away here. One of a server may not be connected yet, so it is never among them. */
export function unknownTools(app: App, cwd: string, names: string[]): string[] {
  const all = listTools(app, cwd).map((t) => t.name);
  return names.filter((n) => !n.startsWith('mcp__') && !all.some((t) => takes([n], t)));
}

/**
 * The change of your own settings.json that turns tools off or on. One that a pattern there takes away ("browser_*")
 * comes back alone: the pattern becomes the names of the others it took. Two names mean more than one tool, as Claude
 * Code's do: "glob" is list_directory too, written "glob*" when it is meant alone; "bash" the terminals too, and that
 * is what turning it off is for: they run commands as well.
 */
export function toolsOffChange(app: App, names: string[], off: boolean): (data: Record<string, unknown>) => void {
  const known = every(app).map((t) => t.name);
  const strange = names.filter((n) => !known.includes(n));
  if (!names.length || strange.length) throw new Error(`There is no such tool: ${strange.join(', ') || 'none was named'}.`);
  const alone = (n: string): string => (known.some((k) => k !== n && takes([n], k)) ? `${n}*` : n);
  return (data) => {
    const was: unknown[] = isRecord(data.tools) && Array.isArray(data.tools.off) ? data.tools.off : [];
    const next = off
      ? [...was, ...names.filter((n) => !takes(was, n)).map((n) => (n === 'bash' ? n : alone(n)))]
      : was.flatMap((entry) => (names.includes(String(entry)) ? [] : names.some((n) => takes([entry], n)) ? known.filter((k) => !names.includes(k) && takes([entry], k)).map(alone) : [entry]));
    setIn(data, ['tools', 'off'], next.length ? [...new Set(next)] : undefined);
    if (isRecord(data.tools) && !Object.keys(data.tools).length) delete data.tools;
  };
}

/** "31 tools, 2 off", and everyone who has a hand in it */
export function toolsLine(tools: ToolInfo[]): { text: string; from: PartSource[] } {
  const off = tools.filter((t) => t.off);
  const hands = new Set<PartSource>([...tools.map((t) => t.from), ...off.map((t): PartSource => (t.off!.plugin ? 'plugin' : t.off!.by === 'managed' ? 'managed' : t.off!.by === 'project' || t.off!.file ? 'project' : 'user'))]);
  return { text: `${tools.length - off.length} tools${off.length ? `, ${off.length} off` : ''}`, from: (['project', 'user', 'plugin', 'managed', 'builtin'] as const).filter((s) => hands.has(s)) };
}
