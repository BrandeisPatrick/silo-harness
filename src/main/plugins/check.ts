// What is wrong with a plugin's folder, for the one who makes it (silo plugin check): it is looked at as an install
// would look at it, and each thing found is given with its file and line. `wrong`: it would not install, or that part of
// it would not work as written. The rest is worth a look: what no one reads, and what each user will be asked about.

import fs from 'node:fs';
import path from 'node:path';
import type { PluginFacts } from '../../shared/plugins';
import { settableFields } from '../config';
import { didYouMean, parseFlow } from '../flows';
import { compileRules, ruleVerdict } from '../permissions';
import { isRecord, plain } from '../platform';
import { INSTRUCTIONS_BUDGET, installedPlugins, type InstalledPlugin, PluginError, PROMPT_PARTS, readPackage } from '../workspace';
import { checkModels } from './check-models';
import { checkNames } from './check-names';
import { checkPaths } from './check-paths';
import { SIGNATURE } from './fetch';
import { type JsonLines, jsonLines } from './json-lines';
import { needText } from './needs';
import type { Plugins } from './service';

export interface Finding {
  /** By its path in the folder; '' for the plugin as a whole */
  file: string;
  line?: number;
  text: string;
  wrong: boolean;
}

export interface PluginCheck {
  name: string;
  version: string;
  findings: Finding[];
  /** What it holds; absent when it would not install */
  facts?: PluginFacts;
}

const MANIFESTS = ['.claude-plugin/plugin.json', 'plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json'];
/** The manifest's fields: those this app reads, and Claude Code's others (what of them is not used is in the plugin's notes) */
const FIELDS = ['$schema', 'name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'commands', 'agents', 'skills', 'hooks', 'mcpServers', 'userConfig', 'dependencies', 'lspServers', 'outputStyles', 'monitors', 'themes', 'workflows', 'channels', 'category', 'tags', 'strict'];
const OPTION_FIELDS = ['type', 'title', 'description', 'required', 'default', 'options', 'multiple', 'sensitive', 'min', 'max'];
const NEED_FIELDS = ['name', 'version', 'marketplace', 'source'];
/** What this app reads at the top of a plugin, and what is there for people */
const NAMES = ['.claude-plugin', '.codex-plugin', '.cursor-plugin', 'plugin.json', 'skills', 'commands', 'agents', 'flows', 'cases', 'hooks', '.mcp.json', 'mcp.json', 'hooks.json', 'mods', 'SKILL.md', 'INSTRUCTIONS.md', 'settings.json', 'prompts', SIGNATURE];
const OTHER_NAMES = ['.lsp.json', 'output-styles', 'monitors', 'themes', 'workflows', 'bin', 'docs', 'tests', 'test', 'examples', 'assets', 'package.json', 'package-lock.json', 'node_modules'];
const FOR_PEOPLE = /^(?:readme|license|licence|notice|changelog|contributing|security|code_of_conduct|authors)(?:\.\w+)?$/i;

/** A file's text; '' when there is none */
function textOf(dir: string, file: string): string {
  try {
    return fs.readFileSync(path.join(dir, file), 'utf8');
  } catch {
    return '';
  }
}

export async function checkPlugin(svc: Plugins, dir: string): Promise<PluginCheck> {
  const findings: Finding[] = [];
  const add = (wrong: boolean, file: string, line: number | undefined, text: string) => {
    if (!findings.some((f) => f.file === file && f.line === line && f.text === text)) findings.push({ file, ...(line ? { line } : {}), text, wrong });
  };
  const json = new Map<string, JsonLines>();
  const linesOf = (file: string): JsonLines => {
    const known = json.get(file) ?? jsonLines(textOf(dir, file));
    json.set(file, known);
    return known;
  };
  const manifest = MANIFESTS.find((f) => fs.existsSync(path.join(dir, f))) ?? '';

  // Files that are no JSON: where, before anybody says that they cannot be read
  for (const file of [manifest, 'settings.json', 'hooks/hooks.json', '.mcp.json', 'mcp.json', SIGNATURE]) {
    if (!file || !fs.existsSync(path.join(dir, file))) continue;
    const { error, twice } = linesOf(file);
    if (error) add(true, file, error.line, `not valid JSON: ${error.text}`);
    for (const t of twice) add(false, file, t.line, `"${plain(t.key)}" is there twice: only the last one counts`);
  }

  let facts: PluginFacts | undefined;
  try {
    const got = await svc.fetch(dir);
    if ('catalog' in got) {
      svc.cancel(got.catalog.token);
      throw new PluginError(`This is a marketplace of ${got.catalog.plugins.length} plugins. Check the folder of one of them.`);
    }
    svc.cancel(got.review.token);
    facts = got.review;
  } catch (err) {
    if (!findings.some((f) => f.wrong && f.file === manifest)) add(true, manifest, manifest ? 1 : undefined, err instanceof Error ? err.message : String(err));
    return { name: '', version: '', findings };
  }

  for (const text of facts.problems) {
    const [file, line, what] = placeOf(text, manifest, linesOf, dir);
    // (said above, with its line)
    if (/not valid JSON/.test(what)) continue;
    const key = file === 'settings.json' && /^(\S+): not a setting/.exec(what)?.[1];
    add(true, file, line, key ? `${what}.${didYouMean(key, [...settableFields(), 'env', 'providers', 'permissions'])}` : what);
  }
  if (manifest) unknownFields(textOf(dir, manifest), linesOf(manifest), (line, text) => add(false, manifest, line, text));
  if (!facts.version) add(false, manifest, 1, 'It has no "version": nobody who needs it can ask for one, and a user cannot tell two apart.');
  for (const name of flowFiles(dir)) {
    for (const p of parseFlow(textOf(dir, name), { file: path.join(dir, name), source: 'plugin' }).problems) if (p.warning) add(false, name, p.line, p.text);
  }
  for (const name of filesIn(dir).filter((f) => /^prompts\/[^/]+$/.test(f) && !FOR_PEOPLE.test(path.basename(f)))) {
    const id = path.basename(name, '.md');
    const parts = Object.keys(PROMPT_PARTS);
    if (id === 'append') add(false, name, undefined, 'Nothing reads it: what every session is told goes in INSTRUCTIONS.md.');
    else if (!name.endsWith('.md') || !parts.includes(id)) add(false, name, undefined, `Nothing reads it: a file here is named after a part of the prompt (${parts.filter((p) => !PROMPT_PARTS[p].fixed).join(', ')}) and ends in .md.${didYouMean(id, parts)}`);
  }
  unknownFiles(dir, (file, text) => add(false, file, undefined, text));
  if (/agent-plugins\.org/.test(textOf(dir, 'plugin.json')) && manifest === 'plugin.json') {
    for (const f of ['settings.json', 'INSTRUCTIONS.md', 'flows', 'cases', 'prompts']) if (fs.existsSync(path.join(dir, f))) add(false, f, undefined, 'Not read: a plugin.json in the open format has no place for it. Use .claude-plugin/plugin.json.');
  }

  // What each user is asked about, and what goes against the plugins it builds on
  const there = installedPlugins(svc.dir);
  const bases = facts.needs.flatMap((n) => there.filter((p) => p.name === n.name));
  for (const n of facts.needs) if (!bases.some((b) => b.name === n.name)) add(false, manifest, linesOf(manifest).lineOf('dependencies'), `It needs ${needText(n)}, which is not installed here, so its rules and settings are not held against that one.`);
  const settings = linesOf('settings.json');
  for (const s of facts.sets) {
    const words = /^prompt\.replace\.(\w+)$/.exec(s.key)?.[1];
    const line = settings.lineOf(s.key);
    const base = bases.find((b) => setsKey(b, s.key));
    const file = words && fs.existsSync(path.join(dir, 'prompts', `${words}.md`)) ? `prompts/${words}.md` : 'settings.json';
    if (s.asks) add(false, file, file === 'settings.json' ? line : undefined, `${s.key}: ${s.asks}, so everyone who installs it is asked for a yes to it first${base && s.key !== 'permissions.allow' ? `. The plugin ${base.name} it builds on sets this too, and this loosens it` : ''}.`);
  }
  const has = (name: string) => ['ollama', 'portkey'].includes(name) || facts.sets.some((s) => s.key === `providers.${name}`) || bases.some((b) => setsKey(b, `providers.${name}`));
  const pkg = readPackage(dir, { fallback: facts.name });
  checkNames({ dir, pkg, bases, all: bases.length === facts.needs.length, brings: has, say: add });
  checkPaths({ dir, pkg, say: add });
  checkModels({ dir, pkg, bases, lineOf: (key) => settings.lineOf(key), say: add });
  for (const s of facts.sets) {
    const provider = s.key === 'provider' ? s.after : /^(?:models|agentModels)\./.test(s.key) || s.key === 'autoMode.model' ? /^([^:/]+):/.exec(s.after)?.[1] : undefined;
    if (provider && !has(provider)) add(false, 'settings.json', settings.lineOf(s.key), `${s.key}: neither this plugin nor one it builds on brings the provider "${provider}", so it works only for those who have one of that name.`);
  }
  for (const [i, rule] of allowRules(dir).entries()) {
    const against = heldBack(rule, bases);
    if (against) add(false, 'settings.json', settings.lineOf(`permissions.allow[${i}]`), `permissions.allow: ${plain(rule)} goes against the ${against.list} rule ${against.rule} of the plugin ${against.name} it builds on. That one wins.`);
  }
  for (const n of facts.notes) add(false, '', undefined, `Not used by this app: ${n}`);
  findings.sort((a, b) => Number(b.wrong) - Number(a.wrong) || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
  return { name: facts.name, version: facts.version, findings, facts };
}

/** Where a problem of the review is: its file, its line, and the rest of what it says */
function placeOf(text: string, manifest: string, linesOf: (file: string) => JsonLines, dir: string): [file: string, line: number | undefined, text: string] {
  const own = /^((?:flows|cases)\/.*?), line (\d+): (.*)$/s.exec(text);
  if (own) return [own[1], Number(own[2]), own[3]];
  if (text.startsWith('INSTRUCTIONS.md is ')) return ['INSTRUCTIONS.md', textOf(dir, 'INSTRUCTIONS.md').slice(0, INSTRUCTIONS_BUDGET).split('\n').length, text];
  if (text.startsWith(`${SIGNATURE}: `)) return [SIGNATURE, undefined, text.slice(SIGNATURE.length + 2)];
  const setting = /^settings\.json: (\S+): /.exec(text);
  if (setting) return ['settings.json', linesOf('settings.json').lineOf(setting[1]), text.slice('settings.json: '.length)];
  const words = /^(prompts\/\w+\.md): (.*)$/s.exec(text);
  if (words) return [words[1], 1, words[2]];
  const hook = /^(hooks\S*): (.*) \(([\w./-]+\.json)\)$/s.exec(text);
  if (hook) return [hook[3], linesOf(hook[3]).lineOf(fs.existsSync(path.join(dir, hook[3])) && linesOf(hook[3]).lineOf('hooks') > 1 ? hook[1] : hook[1].replace(/^hooks\.?/, '')), `${hook[1]}: ${hook[2]}`];
  const server = /^The server ([^\s:]+): /.exec(text);
  if (server) {
    const file = ['.mcp.json', 'mcp.json'].find((f) => fs.existsSync(path.join(dir, f))) ?? manifest;
    return [file, Math.max(linesOf(file).lineOf(`mcpServers.${server[1]}`), linesOf(file).lineOf(server[1])), text];
  }
  const mod = /^The mod ([^\s:]+): /.exec(text);
  if (mod) return [`mods/${mod[1]}/mod.json`, undefined, text];
  const option = /^userConfig: (?:the default of )?"?(\w+)/.exec(text);
  if (option) return [manifest, linesOf(manifest).lineOf(`userConfig.${option[1]}`), text];
  const field = /^(skills|commands|agents|hooks|mcpServers|dependencies|userConfig): /.exec(text);
  return field && manifest ? [manifest, linesOf(manifest).lineOf(field[1]), text] : ['', undefined, text];
}

/** Fields of the manifest that nobody reads: a name misspelled, most often */
function unknownFields(text: string, lines: JsonLines, say: (line: number, text: string) => void): void {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return;
  }
  if (!isRecord(raw) || typeof raw.$schema === 'string') return; // (the open format names its own)
  const known = (o: unknown, names: string[], at: string) => {
    if (isRecord(o)) for (const k of Object.keys(o)) if (!names.includes(k)) say(lines.lineOf(at + k), `"${plain(at + k)}" is no field of a plugin's manifest, so nothing reads it.${didYouMean(k, names)}`);
  };
  known(raw, FIELDS, '');
  if (isRecord(raw.userConfig)) for (const [k, o] of Object.entries(raw.userConfig)) known(o, OPTION_FIELDS, `userConfig.${k}.`);
  for (const [i, n] of (Array.isArray(raw.dependencies) ? raw.dependencies : []).entries()) known(n, NEED_FIELDS, `dependencies[${i}].`);
}

const MAX_FILES = 2000;

/** Every file below a folder, by its path in it */
function filesIn(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const e of fs.readdirSync(path.join(dir, at), { withFileTypes: true })) {
      const rel = at ? `${at}/${e.name}` : e.name;
      if (e.name === 'node_modules' || e.name === '.git' || out.length >= MAX_FILES) continue;
      if (e.isDirectory()) walk(rel);
      else out.push(rel);
    }
  };
  walk('');
  return out;
}

const flowFiles = (dir: string): string[] => filesIn(dir).filter((f) => /^flows\/.*\.md$/i.test(f) && !/readme\.md$/i.test(f));

/** What is at the top of the folder that this app does not read and no file of the plugin names: a script nobody runs, a name misspelled */
function unknownFiles(dir: string, say: (file: string, text: string) => void): void {
  const files = filesIn(dir);
  const texts = files.filter((f) => /\.(?:md|json|js|mjs|cjs|ts|sh|py|rb|ya?ml|toml|html)$/i.test(f) && (fs.statSync(path.join(dir, f), { throwIfNoEntry: false })?.size ?? 0) < 512 * 1024).map((f) => ({ f, text: textOf(dir, f) }));
  for (const name of new Set(files.map((f) => f.split('/')[0]))) {
    if (NAMES.includes(name) || OTHER_NAMES.includes(name) || FOR_PEOPLE.test(name) || name.startsWith('.git') || name === '.DS_Store' || name === '.editorconfig') continue;
    if (texts.some((t) => t.f.split('/')[0] !== name && t.text.includes(name))) continue;
    say(name, `Nothing reads it: it is no part of a plugin, and no other file here names it.${didYouMean(name, NAMES)}`);
  }
}

/** Whether a plugin's own settings.json sets a key */
function setsKey(p: InstalledPlugin, key: string): boolean {
  let at: unknown;
  try {
    at = p.pkg.settings && JSON.parse(fs.readFileSync(p.pkg.settings, 'utf8'));
  } catch {
    return false;
  }
  for (const k of key.split('.')) at = isRecord(at) ? at[k] : undefined;
  return at !== undefined;
}

function rulesOf(file: string | null, list: 'allow' | 'ask' | 'deny'): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file ?? '', 'utf8')) as { permissions?: Record<string, unknown> };
    const rules = raw.permissions?.[list];
    return Array.isArray(rules) ? rules.map(String) : [];
  } catch {
    return [];
  }
}

const allowRules = (dir: string): string[] => rulesOf(path.join(dir, 'settings.json'), 'allow');

/** The deny or ask rule of a base that a call this rule allows would run into: the rule itself, or for a command one it stands for */
function heldBack(rule: string, bases: readonly InstalledPlugin[]): { list: string; rule: string; name: string } | null {
  const command = /^Bash\((.*)\)$/s.exec(rule)?.[1].replace(/:?\*/g, ' x').trim();
  for (const b of bases) {
    const [deny, ask] = [rulesOf(b.pkg.settings, 'deny'), rulesOf(b.pkg.settings, 'ask')];
    const same = deny.includes(rule) ? 'deny' : ask.includes(rule) ? 'ask' : null;
    if (same) return { list: same, rule, name: b.name };
    const hit = command && ruleVerdict(compileRules(undefined, { allow: [], ask, deny }), 'bash', { command }, path.sep);
    if (hit) return { list: hit.list, rule: hit.rule, name: b.name };
  }
  return null;
}

/** A finding as a line of a terminal: "settings.json:4: …" */
export const findingText = (f: Finding): string => `${[f.file, f.line].filter(Boolean).join(':')}${f.file ? ': ' : ''}${f.text}`;
