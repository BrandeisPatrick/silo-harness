// Custom agents: Markdown files with a name, a description and instructions, and optionally the tools and the model to
// work with. A sub-session can run as one (subagents/agents.ts). docs/agents.md defines the format, which is Claude
// Code's; this file finds the files, reads and checks them.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentInfo, PermissionMode, PromptChanges, SessionAgent } from '../../shared/types';
import { configDirOverride, outerConfigDir, parseFrontmatter, type FmValue, readOnlyHere, userFolders } from '../platform';
import { modeNamed } from '../permissions';
import { readTools, type ToolLimits } from './agent-tools';
import { BUILTIN_AGENTS } from './builtin-agents';
import { projectFolders } from './instructions';
import { namesFile, partProblem } from './prompt-names';
import { fillPluginText, type PluginParts, pluginsOn, pluginText } from './plugins';
import { onlyPluginOne, readOwn } from './skills';

export interface AgentFile extends AgentInfo, ToolLimits, Pick<SessionAgent, 'promptReplaced' | 'promptChanges'> {
  /** The instructions after the frontmatter, trimmed */
  body: string;
  /** Skills whose text goes with the instructions */
  skills: string[];
  effort: string;
  /** Works in a git worktree of its own */
  worktree: boolean;
  /** The project's and the user's instructions files are left out */
  omitInstructions: boolean;
  /** Model calls one request may make (never more than the app's own limit) */
  maxTurns?: number;
}

const PROJECT_DIRS = ['.silo-harness', '.claude'];
const MAX_NAME = 256;
const MAX_DESCRIPTION = 1024;
const MAX_SKILLS = 32;

/** Every folder agents are read from, in order (first wins by name). `home`: tests pass a temp one. */
export function agentSources(cwd: string, home?: string): { dir: string; source: AgentInfo['source'] }[] {
  const at = path.resolve(home ?? os.homedir());
  const nearest = [...projectFolders(cwd, at).dirs].reverse();
  const project = nearest.flatMap((d) => PROJECT_DIRS.map((p) => path.join(d, p, 'agents')));
  // A config-folder override (an isolated run, the tests) stands in for all the user-level folders
  const override = home ? null : configDirOverride();
  const user = userFolders('agents', override ? [override] : [outerConfigDir(at), path.join(at, '.claude')]);
  return [...project.map((dir) => ({ dir, source: 'project' as const })), ...[...new Set(user)].map((d) => ({ dir: path.join(d, 'agents'), source: 'user' as const }))];
}

/** The app's own */
export const builtinAgents = (): AgentFile[] => BUILTIN_AGENTS.flatMap((raw) => parseAgent(raw, '', 'builtin') ?? []);

/** The agents for a session in `cwd`: the project's, nearest folder first, the user's, the plugins', then the app's own. The first of a name wins. */
export function loadAgents(cwd: string, home?: string): AgentFile[] {
  const byName = new Map<string, AgentFile>();
  const add = (a: AgentFile | null) => {
    if (a && !byName.has(a.name.toLowerCase())) byName.set(a.name.toLowerCase(), a);
  };
  for (const { dir, source } of agentSources(cwd, home)) {
    for (const file of markdownIn(dir)) {
      const raw = readOwn(file);
      if (raw !== null) add(parseAgent(raw, file, source));
    }
  }
  if (!home) for (const p of pluginsOn()) agentsOfPlugin(p).forEach(add);
  builtinAgents().forEach(add);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A plugin's agents, named plugin:name (in a folder: plugin:folder:name). A file without a name goes by its own. */
export function agentsOfPlugin(p: PluginParts): AgentFile[] {
  return p.pkg.agents.flatMap(({ file, parts }) => {
    const raw = readOwn(file);
    const a = raw === null ? null : parseAgent(raw, file, 'plugin', parts[parts.length - 1]);
    return a ? [{ ...a, name: [p.name, ...parts.slice(0, -1), a.name].join(':'), body: fillPluginText(a.body, pluginText(p)) }] : [];
  });
}

/** The .md files in a folder and its subfolders, in name order */
function markdownIn(dir: string, depth = 0): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return depth < 4 ? markdownIn(p, depth + 1) : [];
      return e.name.toLowerCase().endsWith('.md') ? [p] : [];
    });
}

const text = (v: FmValue | undefined): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/** What Claude Code reads and this app does not, where leaving it out makes the agent less safe than its file means */
const NOT_USED: { key: string; when?: (v: FmValue) => boolean; what: string }[] = [
  { key: 'hooks', what: 'hooks in an agent file do not run here; put them in settings.json' },
  { key: 'mcpServers', when: (v) => !Array.isArray(v) || !v.every((x) => typeof x === 'string' && !/:\s*$/.test(x)), what: 'mcpServers is not used: add the server in Settings → MCP servers' },
  { key: 'memory', what: 'memory is not used' },
];

/** The permission mode a file asks for: `mode`, or `permissionMode` as Claude Code calls it, in this app's words or its own */
function readMode(d: Record<string, FmValue>, problems: string[]): PermissionMode | undefined {
  const key = text(d.mode) ? 'mode' : 'permissionMode';
  const asked = text(d[key]);
  const mode = modeNamed(asked);
  if (asked && !mode) problems.push(`${key}: no such mode here: ${asked.slice(0, 40)}. It is plan, ask, acceptEdits, auto or bypass`);
  return mode;
}

/**
 * What a file changes of the system prompt: `prompt: replace` puts its instructions in place of what the prompt says of
 * who the agent is and how it works; else parts by name, as in the `prompt` setting. A project's agent only adds to it.
 */
function readPrompt(v: FmValue | undefined, source: AgentInfo['source'], problems: string[]): Pick<AgentFile, 'promptReplaced' | 'promptChanges'> {
  if (v === undefined || v === null) return {};
  const parts = typeof v === 'object' && !Array.isArray(v) ? v : null;
  if (!parts && v !== 'replace') {
    problems.push('prompt: expected replace, or parts by name (see docs/agents.md)');
    return {};
  }
  if (source === 'project' && (!parts || Object.keys(parts).some((k) => k !== 'append'))) problems.push("prompt: a project's agent only adds to the prompt (append); an agent of your own may replace parts of it");
  if (!parts) return source === 'project' ? {} : { promptReplaced: true };
  const replace: Record<string, string> = {};
  const off: string[] = [];
  const append = text(parts.append);
  for (const [id, value] of source === 'project' ? [] : Object.entries(parts)) {
    // (`replace:` with the parts under it reads as the parts themselves)
    if (id === 'append' || (id === 'replace' && value === null)) continue;
    const names = id === 'off' ? (Array.isArray(value) ? value.map(text) : text(value).split(',').map((x) => x.trim())).filter(Boolean) : [id];
    for (const name of names) {
      const why = partProblem(name);
      if (why) problems.push(`prompt: ${why}`);
      else if (id === 'off') off.push(name);
      else if (!text(value)) problems.push(`prompt: ${name} has no text; to leave it out, name it in off`);
      else if (source === 'plugin' && namesFile(text(value))) problems.push(`prompt: ${name}: a plugin's agent has the text itself, not a file`);
      else replace[name] = text(value);
    }
  }
  const promptChanges: PromptChanges = { ...(Object.keys(replace).length ? { replace } : {}), ...(off.length ? { off } : {}), ...(append ? { append } : {}) };
  return Object.keys(promptChanges).length ? { promptChanges } : {};
}

/** Reads one agent file; null when it names no agent (a README beside them). Never throws; what is wrong goes into `problems`. */
export function parseAgent(raw: string, file: string, source: AgentInfo['source'], fallback = ''): AgentFile | null {
  const fm = parseFrontmatter(raw);
  const d = fm.data;
  const name = text(d.name) || (fm.present ? fallback : '');
  if (!name || name.length > MAX_NAME || name.startsWith('-') || /[:\n]/.test(name)) return null;
  const problems: string[] = [];
  if (fm.error) problems.push(`frontmatter could not be read (line ${fm.error.line})`);
  const description = text(d.description);
  if (!description) problems.push('no description: only you can start it, with /agent');
  else if (description.length > MAX_DESCRIPTION) problems.push('description is longer than 1,024 characters');
  const tools = readTools('tools', d.tools, problems);
  const disallowedTools = readTools('disallowedTools', d.disallowedTools, problems);
  if (tools && !tools.length) problems.push('none of its tools exist here, so it cannot start');
  const body = fm.body.trim();
  if (!body) problems.push('no instructions after the frontmatter');
  for (const n of NOT_USED) if (d[n.key] !== undefined && d[n.key] !== null && (!n.when || n.when(d[n.key]))) problems.push(n.what);
  const mode = readMode(d, problems);
  const turns = Number(d.maxTurns);
  const skills = (Array.isArray(d.skills) ? d.skills.map(text) : text(d.skills).split(',').map((x) => x.trim())).filter(Boolean);
  return {
    name,
    description,
    path: file,
    source,
    body,
    model: text(d.model),
    effort: text(d.effort).toLowerCase(),
    skills: [...new Set(skills)].slice(0, MAX_SKILLS),
    worktree: d.isolation === 'worktree',
    omitInstructions: d.omitClaudeMd === true,
    ...(mode ? { mode } : {}),
    ...(tools ? { tools } : {}),
    ...(disallowedTools?.length ? { disallowedTools } : {}),
    ...(Number.isInteger(turns) && turns > 0 ? { maxTurns: turns } : {}),
    ...readPrompt(d.prompt, source, problems),
    problems,
  };
}

const isOff = (name: string, off: unknown): boolean => Array.isArray(off) && off.some((o) => typeof o === 'string' && o.toLowerCase() === name.toLowerCase());

/** The agents without those the user turned off (AppConfig.agentsOff), names compared without case */
export function agentsOn(agents: AgentFile[], off: unknown): AgentFile[] {
  return agents.filter((a) => !isOff(a.name, off));
}

/** An agent by name: case, a leading @ or "agent-" (Claude Code's @agent-name) do not matter. A plugin's also by its own name, when only one has it. */
export function findAgent(agents: AgentFile[], name: string): AgentFile | undefined {
  const key = name.trim().replace(/^@/, '').toLowerCase();
  const by = (k: string) => agents.find((a) => a.name.toLowerCase() === k);
  const bare = key.replace(/^agent-/, '');
  return by(key) ?? by(bare) ?? onlyPluginOne(agents, bare);
}

/** Whose this one is, where plugins have an agent of that name too: "yours, instead of the one of claims-kit"; '' where none has */
export function insteadOf(agents: AgentFile[], { name, source }: AgentFile): string {
  if (source !== 'user' && source !== 'project') return '';
  const from = agents.filter((a) => a.source === 'plugin' && a.name.slice(a.name.indexOf(':') + 1).toLowerCase() === name.toLowerCase()).map((a) => a.name.slice(0, a.name.indexOf(':')));
  return from.length ? `${source === 'user' ? 'yours' : "this project's"}, instead of the one of ${from.join(' and of ')}` : '';
}

/** What the window gets of an agent */
export function agentInfo(a: AgentFile): AgentInfo {
  const { name, description, path: file, source, model, mode, tools, disallowedTools, problems } = a;
  return { name, description, path: file, source, model, ...(mode ? { mode } : {}), ...(tools ? { tools } : {}), ...(disallowedTools ? { disallowedTools } : {}), ...(source === 'user' && readOnlyHere(file) ? { shared: true } : {}), problems };
}

/** All the agents' lines in the system prompt take at most about this many characters */
const LIST_CHARS = 8000;

/** The agents the model may start, for the system prompt ('' for none): one "name: description" line each */
export function agentsPrompt(agents: AgentFile[]): string {
  const offered = agents.filter((a) => a.description && a.body && !(a.tools && !a.tools.length));
  if (!offered.length) return '';
  const names = offered.reduce((n, a) => n + a.name.length + 3, 0);
  const each = Math.max(0, Math.min(MAX_DESCRIPTION, Math.floor((LIST_CHARS - names) / offered.length)));
  const lines = offered.map((a) => {
    const what = a.description.replace(/\s+/g, ' ');
    const cut = what.length > each ? (each > 20 ? `${what.slice(0, each - 1).trimEnd()}…` : '') : what;
    return cut ? `${a.name}: ${cut}` : a.name;
  });
  return `Available agents: a sub-session can run as one of these, with its instructions, tools and model (session_spawn with \`agent\`). Use one when the task matches its description or the user names it (@agent-<name> too).\n<available_agents>\n${lines.join('\n')}\n</available_agents>`;
}
