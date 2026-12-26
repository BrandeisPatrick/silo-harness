// What the files of a plugin name that is not there, for the one who makes it (check.ts): a script of a hook, a file of
// a server, a setting it never asks for, a tool nobody knows, an agent of a flow, the provider of a model, a step that a
// case expects something of. Installed,
// each of these fails without a word, or only at the moment it is needed.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowInfo } from '../../shared/flows';
import { builtInToolNames } from '../agent';
import { fitsFlow, parseCase, sameName } from '../cases';
import { hooksOfPlugin, settingsLayer } from '../config';
import { allSteps, didYouMean, parseFlow } from '../flows';
import { matcherMatches, TOOL_EVENTS, toolMatchNames } from '../hooks';
import { pluginServerConfig } from '../mcp';
import { isRecord, OPTION_REF, optionVar, parseFrontmatter } from '../platform';
import { agentsOfPlugin, allowsTool, builtinAgents, filesNamed, type InstalledPlugin, type PluginPackage, readTools, skillsOfPlugin } from '../workspace';
import { plain } from './plain';

/** The tools other parts of the app bring (app.tools.register) beside those of agent/tool-set.ts. test/plugin-make.js holds the two against the source. */
export const BROUGHT_TOOLS = ['session_spawn', 'session_send', 'session_list', 'session_read', 'session_merge', 'session_rename', 'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'flow_write', 'flow_start', 'history_search', 'history_read', 'propose_memory', 'propose_skill', 'propose_mod', 'withdraw_proposal', 'show_image', 'mod_check'];
/** Tools of Claude Code that this app does not have: a plugin made for both names them on purpose */
const CLAUDE_ONLY = /^(?:Notebook\w+|SlashCommand|LSP|EnterPlanMode|(?:Enter|Exit)Worktree|Cron\w+|Team\w+|\w*McpResources?(?:Tool)?|PowerShell|TaskOutput|TaskStop|PushNotification|Workflow|Config|REPL)$/;
/** … and those whose work a tool of another name does here, which a hook's matcher does not find by theirs */
const ELSEWHERE = /^(?:MultiEdit|Task\w*|Agent|WebFetch|WebSearch|BashOutput|KillShell|Monitor|SendMessage|Artifact)$/;
/** What a program that runs a file is given as one */
const SCRIPT = /\.(?:[cm]?[jt]s|py|rb|sh|bash|pl|php)$/i;
const FAMILIES = ['haiku', 'sonnet', 'opus', 'fable', 'inherit'];
const MAX_TEXT = 512 * 1024;

export interface Names {
  dir: string;
  pkg: PluginPackage;
  /** The plugins it builds on; `all`: each of them is here to be looked at */
  bases: readonly InstalledPlugin[];
  all: boolean;
  /** Whether a provider comes with the plugin or with one it builds on */
  brings: (provider: string) => boolean;
  say: (wrong: boolean, file: string, line: number | undefined, text: string) => void;
}

function read(file: string): string {
  try {
    return fs.statSync(file).size > MAX_TEXT ? '' : fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function json(file: string | null): Record<string, unknown> {
  try {
    const v: unknown = file ? JSON.parse(read(file)) : null;
    return isRecord(v) ? v : {};
  } catch {
    return {};
  }
}

/** The first line with this text, from line `from` on */
function lineOf(text: string, what: string, from = 1): number | undefined {
  const i = text.split('\n').findIndex((l, n) => n + 1 >= from && l.includes(what));
  return i < 0 ? undefined : i + 1;
}

/** Every text in a JSON value */
const texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : isRecord(v) || Array.isArray(v) ? Object.values(v).flatMap(texts) : []);
const listed = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()) : []);
const last = (name: string): string => name.split(':').pop()!;

export function checkNames(o: Names): void {
  const p = { name: o.pkg.name, root: o.dir, data: path.join(o.dir, '.data'), pkg: o.pkg };
  const hooks = hooksOfPlugin(p).map((b, i) => ({ ...b, from: o.pkg.hooks[i].from }));
  hookFiles(o, hooks);
  serverFiles(o);
  for (const w of texts(json(o.pkg.settings))) for (const rel of filesNamed(w)) missing(o, 'settings.json', rel);
  settingsNamed(o);
  toolsNamed(o, p);
  for (const b of hooks) matchersOf(o, b);
  casesHeld(o, agentsNamed(o, p));
}

type Hooks = ReturnType<typeof hooksOfPlugin>[number] & { from: string };

// ---------- Files ----------

/** What lies where a path leads, as such paths: the one that was meant is most often among them */
function beside(dir: string, rel: string): string[] {
  try {
    return fs.readdirSync(path.join(dir, path.dirname(rel))).map((n) => path.join(path.dirname(rel), n));
  } catch {
    return [];
  }
}

function missing(o: Names, file: string, rel: string, wrong = true): void {
  if (!fs.existsSync(path.join(o.dir, rel))) o.say(wrong, file, lineOf(read(path.join(o.dir, file)), rel), `there is no ${plain(rel)} in the plugin.${didYouMean(rel, beside(o.dir, rel))}`);
}

/** A file that is started by its own name: without the right to run, it does not start */
function starts(o: Names, file: string, rel: string | undefined): void {
  const st = rel ? fs.statSync(path.join(o.dir, rel), { throwIfNoEntry: false }) : undefined;
  if (rel && st?.isFile() && !(st.mode & 0o111)) o.say(true, file, lineOf(read(path.join(o.dir, file)), rel), `${plain(rel)} may not be run as a program: chmod +x it, or start it with one, such as sh.`);
}

/** A word that is a script, by its path from the folder the program starts in */
function script(o: Names, file: string, word: string, cwd: string): void {
  const rel = path.relative(o.dir, path.resolve(cwd, word));
  if (SCRIPT.test(word) && !path.isAbsolute(word) && !rel.startsWith('..') && !/[$*<>:]/.test(word)) missing(o, file, rel);
}

function hookFiles(o: Names, blocks: Hooks[]): void {
  for (const b of blocks) {
    for (const h of b.groups.flatMap((g) => g.handlers)) {
      if (h.type !== 'command') continue;
      const words = h.args ? [h.command, ...h.args] : null;
      for (const rel of words ? words.flatMap((w) => filesNamed(w, true)) : filesNamed(h.command)) missing(o, b.from, rel);
      const own = b.portable && h.command.startsWith('./');
      if (b.portable) for (const w of h.args ?? []) script(o, b.from, w, o.dir);
      if (own) missing(o, b.from, h.command.slice(2));
      starts(o, b.from, own ? h.command.slice(2) : words || /^\s*["']?\$/.test(h.command) ? filesNamed(h.command, !!words)[0] : undefined);
    }
  }
}

function serverFiles(o: Names): void {
  const at = ['.mcp.json', 'mcp.json', '.claude-plugin/plugin.json', 'plugin.json', ...fs.readdirSync(o.dir).filter((f) => f.endsWith('.json'))].filter((f) => fs.existsSync(path.join(o.dir, f)));
  for (const s of o.pkg.servers) {
    const file = at.find((f) => read(path.join(o.dir, f)).includes(`${JSON.stringify(s.name)}:`)) ?? at[0] ?? '';
    const raw = isRecord(s.raw) ? s.raw : {};
    const [command, args] = [String(raw.command ?? ''), texts(raw.args)];
    for (const rel of [command, ...args, String(raw.cwd ?? '')].flatMap((w) => filesNamed(w, true))) missing(o, file, rel);
    // (what a variable names may be a file that the server makes)
    for (const rel of texts(raw.env).flatMap((w) => filesNamed(w, true))) missing(o, file, rel, false);
    let cwd: string | undefined;
    try {
      const c = pluginServerConfig({ plugin: o.pkg.name, server: s.name, raw: s.raw, portable: s.portable, root: o.dir, data: path.join(o.dir, '.data'), options: o.pkg.options, rev: '' });
      if ('command' in c) cwd = c.cwd?.replace(/^\$\{(?:CLAUDE_)?PLUGIN_ROOT\}/, () => o.dir);
    } catch {
      continue; // (said where the server is)
    }
    const own = s.portable && command.startsWith('./') ? command.slice(2) : undefined;
    if (own) missing(o, file, own);
    if (cwd && fs.existsSync(cwd)) for (const w of args) script(o, file, w, cwd);
    starts(o, file, own ?? filesNamed(command, true)[0]);
  }
}

// ---------- Settings ----------

function settingsNamed(o: Names): void {
  const keys = o.pkg.options.map((x) => x.key);
  const vars = keys.map(optionVar);
  const secret = o.pkg.options.filter((x) => x.secret).map((x) => x.key);
  const undeclared = (file: string, line: string, n: number) => {
    for (const [whole, key] of line.matchAll(OPTION_REF)) if (!keys.includes(key)) o.say(true, file, n, `${plain(whole)}: the plugin asks for no such setting ("userConfig" in its manifest), so nothing is filled in.${didYouMean(key, keys)}`);
  };
  // What a model reads, and the hooks. (What settings.json and a server name is said where they are.)
  const { skills, commands, agents, flows, instructions, prompts } = o.pkg;
  for (const file of [...skills.map((s) => path.join(s.dir, 'SKILL.md')), ...[...commands, ...agents, ...flows].map((f) => f.file), ...(instructions ? [instructions] : []), ...Object.values(prompts)]) {
    read(file).split('\n').forEach((l, i) => {
      const rel = path.relative(o.dir, file);
      undeclared(rel, l, i + 1);
      for (const [whole, key] of l.matchAll(OPTION_REF)) if (secret.includes(key)) o.say(false, rel, i + 1, `${whole} is a secret: the model reads its title there, never what it is.`);
    });
  }
  const hookFiles = new Set(o.pkg.hooks.map((h) => h.from));
  for (const h of o.pkg.hooks) for (const t of texts(h.raw)) for (const [whole] of t.matchAll(OPTION_REF)) undeclared(h.from, whole, lineOf(read(path.join(o.dir, h.from)), whole) ?? 1);
  // A script reads them by another name
  const scripts = fs.readdirSync(o.dir, { recursive: true, encoding: 'utf8' }).filter((f) => SCRIPT.test(f) && !/(?:^|\/)(?:node_modules|\.git)\//.test(f));
  for (const file of [...hookFiles, ...scripts]) {
    read(path.join(o.dir, file)).split('\n').forEach((l, i) => {
      for (const [name] of l.matchAll(/\bCLAUDE_PLUGIN_OPTION_[A-Z0-9_]+/g)) if (!vars.includes(name)) o.say(false, file, i + 1, `${name}: the plugin asks for no such setting, so it is empty.${didYouMean(name, vars)}`);
    });
  }
}

// ---------- Tools ----------

const TOOLS = [...builtInToolNames(), ...BROUGHT_TOOLS];
const MATCHED = [...new Set(TOOLS.flatMap(toolMatchNames))];
/** (submit_plan is there whatever a pattern says) */
const isTool = (name: string): boolean => name.startsWith('mcp__') || TOOLS.includes(name) || TOOLS.some((t) => t !== 'submit_plan' && allowsTool({ tools: [name] }, t));
const noTool = (field: string, name: string): string => `${field}: there is no tool "${plain(name)}".${didYouMean(name, MATCHED)}`;

function toolsNamed(o: Names, p: Parameters<typeof agentsOfPlugin>[0]): void {
  const inTop = (file: string, field: string) => {
    const text = read(file);
    const problems: string[] = [];
    const known = readTools('disallowedTools', parseFrontmatter(text).data[field], problems) ?? [];
    const others = problems.flatMap((x) => /no such tool here: (.*)$/s.exec(x)?.[1].split(', ') ?? []);
    const from = lineOf(text, `${field}:`) ?? 1;
    for (const name of [...others.map((n) => n.replace(/\(.*$/s, '')), ...known.filter((n) => !isTool(n))]) {
      const claude = CLAUDE_ONLY.test(name);
      o.say(!claude, path.relative(o.dir, file), lineOf(text, name, from) ?? from, claude ? `${field}: ${name} is a tool of Claude Code that this app does not have.` : noTool(field, name));
    }
  };
  for (const { file } of o.pkg.agents) for (const field of ['tools', 'disallowedTools']) inTop(file, field);
  for (const file of [...o.pkg.skills.map((s) => path.join(s.dir, 'SKILL.md')), ...o.pkg.commands.map((c) => c.file)]) inTop(file, 'allowed-tools');

  // What else is wrong with the file of an agent or a skill, as Settings says it to whoever has it installed
  const agents = agentsOfPlugin(p);
  for (const x of [...agents, ...skillsOfPlugin(p)]) {
    for (const said of x.problems) {
      if (/no such tool here:|none of its tools exist/.test(said)) continue;
      const [field, line] = [/^([\w-]+): /.exec(said)?.[1], /\(line (\d+)\)/.exec(said)?.[1]];
      const small = /^no description|longer than|does not match folder|not used|do not run here|gives all of/.test(said);
      o.say(!small, path.relative(o.dir, x.path), Number(line) || (field && lineOf(read(x.path), `${field}:`)) || 1, `${said}.`);
    }
  }
  for (const { file } of o.pkg.agents) if (!agents.some((a) => a.path === file)) o.say(false, path.relative(o.dir, file), 1, 'Not read as an agent: such a file starts with a name and a description between two lines of ---.');

  // (a rule for a name with a capital that is no tool does not parse, and is said as that)
  const { permissions, tools } = json(o.pkg.settings);
  const named = [
    ...['allow', 'ask', 'deny'].flatMap((l) => listed(isRecord(permissions) ? permissions[l] : []).map((name) => ({ field: `permissions.${l}`, name }))),
    ...listed(isRecord(tools) ? tools.off : []).map((name) => ({ field: 'tools.off', name })),
  ];
  for (const { field, name } of named) if (/^[a-z][a-z0-9_*]*$/.test(name) && !readTools('disallowedTools', name, [])?.some(isTool)) o.say(true, 'settings.json', lineOf(read(o.pkg.settings!), JSON.stringify(name)), noTool(field, name));
}

/** The tools a hook waits for: with a name that is none, it never runs, and a guard that never runs looks like one that found nothing */
function matchersOf(o: Names, b: Hooks): void {
  for (const g of b.portable ? [] : b.groups) {
    if (!TOOL_EVENTS.has(g.event) || !g.matcher) continue;
    const names = /^[\w\- ,|]+$/.test(g.matcher) ? g.matcher.split(/[|,]/).map((x) => x.trim()).filter(Boolean) : [g.matcher];
    for (const m of names) {
      if (matcherMatches(m, MATCHED) || /mcp/.test(m)) continue;
      const claude = CLAUDE_ONLY.test(m) || ELSEWHERE.test(m);
      if (claude && names.length > 1) continue;
      o.say(!claude, b.from, lineOf(read(path.join(o.dir, b.from)), JSON.stringify(g.matcher)), claude ? `${g.event}: no tool of this app goes by the name ${m}, which is Claude Code's, so nothing sets this hook off.` : `${g.event}: the matcher ${JSON.stringify(plain(m))} fits no tool, so nothing sets this hook off.${didYouMean(m, MATCHED)}`);
    }
  }
}

// ---------- Agents and models ----------

/** … and the names an agent can be called by here */
function agentsNamed(o: Names, p: Parameters<typeof agentsOfPlugin>[0]): string[] {
  const mine = settingsLayer.yours('providers');
  const who = [o.pkg.name, ...o.bases.map((b) => b.name)].join(' or ');
  const provider = (file: string, model: string) => {
    const name = /^([^:/]+):\S/.exec(model)?.[1];
    if (!name || o.brings(name)) return;
    const yours = isRecord(mine) && Object.hasOwn(mine, name);
    o.say(o.all && !yours, file, lineOf(read(path.join(o.dir, file)), model), `model: neither this plugin nor one it builds on brings the provider "${plain(name)}", so it works only for those who have one of that name${yours ? ', as you do' : ''}.`);
  };
  const agents = agentsOfPlugin(p);
  const skills = new Set([...skillsOfPlugin(p), ...o.bases.flatMap(skillsOfPlugin)].flatMap((s) => [s.name, last(s.name)]));
  for (const a of agents) {
    const file = path.relative(o.dir, a.path);
    provider(file, a.model);
    // (which models there are is the provider's to say; a word close to the name of a family is meant as one)
    const meant = /^[a-z]+\d*$/i.test(a.model) && !FAMILIES.includes(a.model.toLowerCase()) ? didYouMean(a.model, FAMILIES) : '';
    if (meant) o.say(true, file, lineOf(read(a.path), 'model:'), `model: "${plain(a.model)}" is no model.${meant}`);
    for (const s of a.skills) if (!skills.has(s)) o.say(false, file, lineOf(read(a.path), s), `skills: "${plain(s)}" is no skill of ${who}, so it goes along only for those who have one of that name.`);
  }

  const names = [...[...agents, ...o.bases.flatMap(agentsOfPlugin)].flatMap((a) => [a.name, last(a.name)]), ...builtinAgents().map((a) => a.name)];
  for (const { file } of o.pkg.flows) {
    const rel = path.relative(o.dir, file);
    const flow = parseFlow(read(file), { file, source: 'plugin', agents: names });
    for (const x of flow.problems) {
      const name = /^agent: there is no agent "([^"]*)"/.exec(x.text)?.[1];
      if (name !== undefined) o.say(o.all, rel, x.line, `agent: "${plain(name)}" is no agent of ${who}, so the flow starts only for those who have one of that name.${didYouMean(name, names)}`);
    }
    for (const m of new Set([flow.model, ...allSteps(flow.steps).map((s) => s.model)])) if (m) provider(rel, m);
  }
  const { agentModels } = json(o.pkg.settings);
  for (const name of Object.keys(isRecord(agentModels) ? agentModels : {})) {
    if (!names.some((n) => n.toLowerCase() === name.toLowerCase())) o.say(false, 'settings.json', lineOf(read(o.pkg.settings!), JSON.stringify(name)), `agentModels: "${plain(name)}" is no agent of ${who}, so it counts only for those who have one of that name.${didYouMean(name, names)}`);
  }  return names;
}

// ---------- Cases ----------

/** Its cases against its flows, as `silo cases` looks at them where it is installed (docs/cases.md) */
function casesHeld(o: Names, agents: readonly string[]): void {
  const who = [o.pkg.name, ...o.bases.map((b) => b.name)].join(' or ');
  const flowsOf = (plugin: string, files: InstalledPlugin['pkg']['flows']): { plugin: string; info: FlowInfo }[] => files.map(({ file }) => ({ plugin, info: parseFlow(read(file), { file, source: 'plugin' }) }));
  const flows = [...flowsOf(o.pkg.name, o.pkg.flows), ...o.bases.flatMap((b) => flowsOf(b.name, b.pkg.flows))];
  const gone = (rel: string, text: string, key: 'flow' | 'agent', name: string, there: readonly string[]): void => o.say(o.all, rel, lineOf(text, name, lineOf(text, `${key}:`)), `${key}: "${plain(name)}" is no ${key} of ${who}, so the case runs only for those who have one of that name.${didYouMean(name, there)}`);
  for (const { file } of o.pkg.cases) {
    const text = read(file);
    const rel = path.relative(o.dir, file);
    const c = parseCase(text, { file, source: 'plugin' });
    // (said above)
    if (c.problems.length) continue;
    if (c.agent && !agents.some((a) => a.toLowerCase() === c.agent!.toLowerCase())) gone(rel, text, 'agent', c.agent, agents);
    if (!c.flow) continue;
    const flow = flows.find((f) => sameName(f.info.name, c.flow!) || c.flow!.toLowerCase() === `${f.plugin}:${f.info.name}`.toLowerCase())?.info;
    if (!flow) gone(rel, text, 'flow', c.flow, flows.map((f) => f.info.name));
    // (a flow that cannot start is said where it is)
    else if (flow.problems.every((x) => x.warning)) for (const x of fitsFlow(flow, c).wrong) o.say(true, rel, x.line, x.text);
  }
}
