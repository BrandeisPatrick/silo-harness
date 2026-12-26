// Installed plugins (docs/plugins.md): the record of what is installed, on or off, and what a plugin's folder holds.
// Two formats are read: Claude Code's (.claude-plugin/plugin.json, or none) and the open one (a plugin.json whose
// $schema is agent-plugins.org's). skills.ts and agents.ts read the files found here; the hooks and the MCP servers
// are handed on as written. Installing them is main/plugins. Nothing here writes into a plugin or runs any of it.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PluginNeed, PluginOption } from '../../shared/plugins';
import { configDir, fillForModel, isRecord, keptFor, type KeptOptions, keychainName, type OptionValues, readJson, readOptions, remember, secretValue, writeJsonAtomic } from '../platform';
import { asSigned, layLocal } from './plugin-local';
import { PROMPT_PARTS } from './prompt-names';

/** What the app keeps of an installed plugin (<config folder>/plugins/.installed.json) */
export interface PluginRecord {
  /** The Git URL or the folder it came from */
  source: string;
  /** Git: the branch, tag or commit asked for, and the folder of the repository it is in */
  ref?: string;
  path?: string;
  /** The plugin's name in the marketplace at `source`, when it was picked from one */
  pick?: string;
  /** The marketplace's entry for it: part of its manifest */
  entry?: Record<string, unknown>;
  commit?: string;
  /** The files' hash as installed */
  hash: string;
  /** The public key they were signed with (plugins/signature.ts), and the name its marketplace gives that key */
  signed?: { key: string; by?: string; /** Its marketplace called the key back: since when ("2026-12-01"; '' when it does not say) */ withdrawn?: string };
  installedAt: number;
  updatedAt: number;
  enabled: boolean;
  /** The values given for its settings, by key; a secret one as "keychain:<name>" where there is a Keychain (this file is the user's alone to read) */
  options?: OptionValues;
  /** Which of them are secrets: the setting they were typed for said so, whatever a later version of it says */
  secrets?: string[];
  /** When they were last changed: a new secret has the old one's name */
  setAt?: number;
  /** What the user said yes to of its settings.json: by field, each value as text (config/plugin-settings.ts) */
  agreed?: Record<string, string[]>;
  /** What the version before it had in force of what may cost more: this one goes above that only with a yes (limitsOf in config/plugin-settings.ts) */
  held?: Record<string, unknown>;
  /** The version before this one, to go back to: its files are in .versions (plugin-local.ts) */
  before?: PluginVersion;
}

/** What a record says of one version of a plugin */
export type PluginVersion = Pick<PluginRecord, 'source' | 'ref' | 'path' | 'pick' | 'entry' | 'commit' | 'hash' | 'signed' | 'agreed' | 'held' | 'updatedAt' | 'options' | 'secrets'> & { version: string };

export type PluginRecords = Record<string, PluginRecord>;

/** A command or an agent file; `parts` are the names of the folders it is in and its own */
export interface PluginFile {
  file: string;
  parts: string[];
}

/** What a plugin's folder holds */
export interface PluginPackage {
  name: string;
  title: string;
  version: string;
  description: string;
  author: string;
  homepage: string;
  /** Folders with a SKILL.md, and the name to use when the file gives none */
  skills: { dir: string; name: string }[];
  commands: PluginFile[];
  agents: PluginFile[];
  /** The files of its flows/ folder (docs/flows.md) */
  flows: PluginFile[];
  /** The files of its cases/ folder (docs/cases.md), not those in folders below it */
  cases: PluginFile[];
  /** `hooks` blocks as written, and the file each is in; `portable`: in the open format */
  hooks: { raw: unknown; from: string; portable: boolean }[];
  /** MCP server entries as written, by name */
  servers: { name: string; raw: unknown; portable: boolean }[];
  /** The folder of its mods, when it has any */
  mods: string | null;
  /** Its settings.json, a layer under the user's own (config/plugin-settings.ts), and its INSTRUCTIONS.md */
  settings: string | null;
  instructions: string | null;
  /** Its prompts/<part>.md, by part: words for the system prompt in place of Silo's own */
  prompts: Record<string, string>;
  /** The settings it asks for */
  options: PluginOption[];
  /** The other plugins it needs */
  needs: PluginNeed[];
  notes: string[];
  problems: string[];
}

export interface InstalledPlugin {
  name: string;
  root: string;
  /** A folder of its own that outlives an update */
  data: string;
  record: PluginRecord;
  pkg: PluginPackage;
  /** Why the organisation does not allow it: nothing of it is used, on or not */
  refused?: string;
  /** Files of yours over it or in it that do not count, as it is allowed only for who signed it: `root` is then the copy as it came */
  unused?: string[];
  /** The organisation requires it and allows it only as it was signed: its flows, and the agents they name, go before yours of the same name */
  first?: true;
}

/** What its skills and agents are read from; the record is there once it is installed */
export type PluginParts = Pick<InstalledPlugin, 'name' | 'root' | 'data' | 'pkg'> & { record?: Pick<PluginRecord, 'options'> };

export class PluginError extends Error {}

/** Letters, digits and . _ - (Claude Code's rule), at most 64 */
export function isPluginName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 64 && /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(name) && !name.includes('..');
}

const SCHEMA_RE = /^https:\/\/agent-plugins\.org\/schemas\/([^/]+)\/(plugin|mcp|hooks)\.schema\.json$/;
const PORTABLE_VERSIONS = ['1.0.0', '1.1.0'];
const PORTABLE_NAME_RE = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const PORTABLE_TEXT = ['displayName', 'version', 'description', 'homepage', 'repository', 'license', 'privacyPolicyUrl', 'termsOfServiceUrl'];

// ---------- The record ----------

export function pluginsDir(): string {
  return path.join(configDir(), 'plugins');
}

/** A plugin's own folder for what it keeps ($CLAUDE_PLUGIN_DATA) */
export function pluginData(name: string, dir = pluginsDir()): string {
  return path.join(dir, '.data', name);
}

export const recordsFile = (dir = pluginsDir()): string => path.join(dir, '.installed.json');

/** What of the record cannot be read: null for nothing, or why all of it, or whose entries */
export function recordsProblem(dir = pluginsDir()): { why: string } | { entries: string[] } | null {
  let raw: unknown;
  try {
    raw = readJson(recordsFile(dir));
  } catch (err) {
    return { why: err instanceof Error ? err.message : String(err) };
  }
  if (raw === undefined) return null;
  if (!isRecord(raw) || !isRecord(raw.plugins)) return { why: 'It is JSON, but has no "plugins"' };
  const entries = Object.entries(raw.plugins).filter(([name, r]) => !isEntry(name, r)).map(([name]) => name);
  return entries.length ? { entries } : null;
}

const isEntry = (name: string, r: unknown): r is Record<string, unknown> => isPluginName(name) && isRecord(r) && typeof r.source === 'string';

/** The plugins that are installed, by name; what cannot be read counts for nothing (recordsProblem says what) */
export function readRecords(dir = pluginsDir()): PluginRecords {
  let raw: unknown;
  try {
    raw = readJson(recordsFile(dir));
  } catch {
    return {};
  }
  const out: PluginRecords = {};
  if (!isRecord(raw) || !isRecord(raw.plugins)) return out;
  for (const [name, r] of Object.entries(raw.plugins)) {
    if (!isEntry(name, r)) continue;
    out[name] = {
      ...versionIn(r),
      installedAt: Number(r.installedAt) || 0,
      enabled: r.enabled === true,
      ...optionsIn(r),
      ...(Number(r.setAt) ? { setAt: Number(r.setAt) } : {}),
      ...(isRecord(r.before) && typeof r.before.source === 'string' ? { before: { ...versionIn(r.before), ...optionsIn(r.before), version: String(r.before.version ?? '') } } : {}),
    };
  }
  return out;
}

/** Which of a record's values are secrets. One from before the app wrote that down: those the copy they were typed for says. */
export const secretsIn = (options: readonly PluginOption[], r: KeptOptions): string[] => r.secrets ?? options.filter((o) => o.secret && r.options?.[o.key] !== undefined).map((o) => o.key);

/** The values a record has for a plugin's settings */
const optionsIn = (r: Record<string, unknown>): KeptOptions => ({
  ...(isRecord(r.options) ? { options: r.options as OptionValues } : {}),
  ...(Array.isArray(r.secrets) ? { secrets: r.secrets.map(String) } : {}),
});

/** What a record says of one version */
function versionIn(r: Record<string, unknown>): Omit<PluginVersion, 'version'> {
  const str = (k: string) => (typeof r[k] === 'string' && r[k] ? { [k]: r[k] as string } : {});
  return {
    source: String(r.source),
    ...str('ref'),
    ...str('path'),
    ...str('pick'),
    ...str('commit'),
    ...(isRecord(r.entry) ? { entry: r.entry } : {}),
    hash: String(r.hash ?? ''),
    ...(isRecord(r.signed) && typeof r.signed.key === 'string' ? { signed: { key: r.signed.key, ...(typeof r.signed.by === 'string' ? { by: r.signed.by } : {}), ...(typeof r.signed.withdrawn === 'string' ? { withdrawn: r.signed.withdrawn } : {}) } } : {}),
    updatedAt: Number(r.updatedAt) || 0,
    ...(isRecord(r.agreed) ? { agreed: Object.fromEntries(Object.entries(r.agreed).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((v) => typeof v === 'string'))) } : {}),
    ...(isRecord(r.held) ? { held: r.held } : {}),
  };
}

/** Writes the record. One that could not be read is kept beside it, as somebody may put it right: gives where, or null. */
export function writeRecords(records: PluginRecords, dir = pluginsDir()): string | null {
  const file = recordsFile(dir);
  let aside: string | null = null;
  if (recordsProblem(dir)) {
    aside = freeName(`${file}.broken-${dayOf(Date.now())}`);
    fs.renameSync(file, aside);
    fs.chmodSync(aside, 0o600);
  }
  writeJsonAtomic(file, { version: 1, plugins: records }, { mode: 0o600, space: 2 });
  return aside;
}

/** "2026-12-26" */
export const dayOf = (at: number): string => {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

/** The path, or with "-2", "-3" where something is there */
export function freeName(at: string): string {
  for (let n = 1; ; n++) if (!fs.existsSync(n > 1 ? `${at}-${n}` : at)) return n > 1 ? `${at}-${n}` : at;
}

/** A path with its links followed, as a plugin's own processes would see it */
function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

const packages = new Map<string, { key: string; pkg: PluginPackage }>();

/**
 * Every installed plugin whose folder can be read, by name. A package is read once for each copy that was installed. In
 * its record are the values its settings get (keptFor), not all that the file may hold.
 */
export function installedPlugins(dir = pluginsDir()): InstalledPlugin[] {
  const out: InstalledPlugin[] = [];
  const asItCame = new Set<string>();
  for (const [name, record] of Object.entries(readRecords(dir)).sort(([a], [b]) => a.localeCompare(b))) {
    const signed = onlySigned(record) ? asSigned(dir, name, record.hash) : null;
    const root = real(signed?.root ?? path.join(dir, name));
    const rev = `${record.hash}:${record.updatedAt}`;
    const key = `${rev}\n${signed ? '' : layLocal(dir, name, rev)}`;
    const refused = pluginRefused(record) ?? (signed && !signed.root ? NOT_AS_SIGNED : null);
    let known = packages.get(root);
    if (!known || known.key !== key || !fs.existsSync(root)) {
      try {
        known = { key, pkg: { ...readPackage(root, { entry: record.entry, fallback: name }), name } };
      } catch (err) {
        known = { key, pkg: { ...emptyPackage(name), problems: [err instanceof Error ? err.message : String(err)] } };
      }
      packages.set(root, known);
    }
    const { options } = known.pkg;
    const secrets = secretsIn(options, record);
    for (const of of [{ options: record.options, secrets }, record.before]) for (const key of of?.secrets ?? []) if (!keychainName(of?.options?.[key])) remember(of?.options?.[key]);
    if (signed) asItCame.add(name);
    out.push({ name, root, data: pluginData(name, dir), record: { ...record, options: keptFor(options, { options: record.options, secrets }), secrets }, pkg: known.pkg, ...(refused ? { refused } : {}), ...(signed?.unused.length ? { unused: signed.unused } : {}) });
  }
  // (with what they need, as the organisation requires those too)
  const first = (p: InstalledPlugin): void => {
    if (p.first || !asItCame.has(p.name)) return;
    p.first = true;
    for (const n of p.pkg.needs) for (const base of out) if (base.name === n.name) first(base);
  };
  for (const p of out) if (requires(p.name, p.record)) first(p);
  return out;
}

/** What an organisation is asked about a plugin */
export interface PluginAsked extends Partial<Pick<PluginRecord, 'ref' | 'path' | 'pick'>> {
  /** The link or the folder it is from */
  source: string;
  /** Once it was fetched: who signed it. Until then only where it is from can be judged */
  got?: Pick<PluginRecord, 'signed'>;
  /** The plugin that its marketplace has from this place */
  of?: Partial<Pick<PluginRecord, 'ref' | 'path' | 'pick'>> & { source: string };
}

/** Why it may not be used, or null (config/gates.ts says it) */
let refuses: (what: PluginAsked) => string | null = () => null;
export const gatePlugins = (gate: typeof refuses): void => void (refuses = gate);

/** Whether the organisation requires what is installed under this name (plugins/required.ts says it) */
let requires: (name: string, record: PluginRecord) => boolean = () => false;
export const gateFirst = (says: typeof requires): void => void (requires = says);

/** Why the organisation does not allow it: its marketplace and the repository that one points to both count. `hash`: it was fetched. */
export function pluginRefused(r: Pick<PluginRecord, 'source' | 'entry'> & Partial<Pick<PluginRecord, 'ref' | 'path' | 'pick' | 'hash' | 'signed'>>): string | null {
  const got = r.hash === undefined ? {} : { got: { signed: r.signed } };
  const at = isRecord(r.entry?.source) ? [r.entry.source.repo, r.entry.source.url] : [];
  const it = { source: r.source, ref: r.ref, path: r.path, pick: r.pick };
  for (const what of [it, ...at.map((source) => ({ source, of: it }))]) {
    const no = typeof what.source === 'string' && what.source ? refuses({ ...what, source: what.source, ...got }) : null;
    if (no) return no;
  }
  return null;
}

const NOT_AS_SIGNED = 'Your organisation allows it only as it was signed. Its files here are not those, and there is no copy of them: remove it and install it again.';

/** Whether it is allowed for who signed it alone: then only the signed files are */
export const onlySigned = (r: Parameters<typeof pluginRefused>[0]): boolean => r.signed !== undefined && !pluginRefused(r) && pluginRefused({ ...r, signed: undefined }) !== null;

/** The plugins that are on */
export function pluginsOn(dir = pluginsDir()): InstalledPlugin[] {
  return installedPlugins(dir).filter((p) => p.record.enabled && !p.refused);
}

/** Plugins in the order they build on each other: one that others need comes before them, and the rest by name */
export function byNeeds<T extends { name: string; pkg: Pick<PluginPackage, 'needs'> }>(plugins: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  const add = (p: T): void => {
    if (seen.has(p.name)) return;
    seen.add(p.name); // (two that need each other: the first by name is the lower one)
    for (const n of [...p.pkg.needs].sort((a, b) => a.name.localeCompare(b.name))) {
      const base = plugins.find((x) => x.name === n.name);
      if (base) add(base);
    }
    out.push(p);
  };
  for (const p of [...plugins].sort((a, b) => a.name.localeCompare(b.name))) add(p);
  return out;
}

/** The values given for a plugin's settings, a secret one out of the Keychain where it is kept: for its hooks and servers, and nothing that shows them */
export function pluginValues(p: Pick<InstalledPlugin, 'record' | 'pkg'>): OptionValues {
  const values = { ...p.record.options };
  for (const o of p.pkg.options) {
    if (!o.secret || values[o.key] === undefined) continue;
    const v = secretValue(String(values[o.key]));
    remember(v);
    if (v) values[o.key] = v;
    else delete values[o.key];
  }
  return values;
}

/** An MCP server of a plugin that is on, for the MCP manager */
export interface PluginServer {
  plugin: string;
  server: string;
  /** Its entry as written, and whether that is the open format */
  raw: unknown;
  portable: boolean;
  root: string;
  data: string;
  /** The settings the plugin declares, and the values given for them (none before it is installed) */
  options: PluginOption[];
  values?: OptionValues;
  /** Changes when another copy is installed, or a setting is changed */
  rev: string;
}

const revOf = (p: InstalledPlugin): string => [p.record.hash, p.record.installedAt, p.record.setAt ?? '', createHash('sha256').update(JSON.stringify(p.record.options ?? {})).digest('hex').slice(0, 12)].join(':');

export function pluginServers(dir = pluginsDir()): PluginServer[] {
  return pluginsOn(dir).flatMap((p) => p.pkg.servers.map((s) => ({ plugin: p.name, server: s.name, raw: s.raw, portable: s.portable, root: p.root, data: p.data, options: p.pkg.options, values: pluginValues(p), rev: revOf(p) })));
}

/** A text of a plugin's as the model reads it: its folders and its settings filled in */
export function fillPluginText(text: string, p: PluginText): string {
  return fillForModel(text.replace(/\$\{(?:CLAUDE_)?PLUGIN_(ROOT|DATA)\}/g, (_all, which: string) => (which === 'ROOT' ? p.root : p.data)), p.options, p.values);
}

/** What `fillPluginText` fills in */
export interface PluginText {
  root: string;
  data: string;
  options: PluginOption[];
  values?: OptionValues;
}

/** A plugin's, installed (with its values) or only being looked at */
export const pluginText = (p: { root: string; data: string; pkg: Pick<PluginPackage, 'options'>; record?: Pick<PluginRecord, 'options'> }): PluginText => ({ root: p.root, data: p.data, options: p.pkg.options, values: p.record?.options });

// ---------- What a folder holds ----------

const emptyPackage = (name: string): PluginPackage => ({ name, title: name, version: '', description: '', author: '', homepage: '', skills: [], commands: [], agents: [], flows: [], cases: [], hooks: [], servers: [], mods: null, settings: null, instructions: null, prompts: {}, options: [], needs: [], notes: [], problems: [] });

const isDir = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const line = (v: unknown, max = 200): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A path the plugin gives, inside its folder; null when it leads out of it */
export function pathInside(root: string, rel: string): string | null {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.includes('\\') || rel.split('/').includes('..')) return null;
  const at = path.resolve(root, rel);
  try {
    const real = fs.realpathSync(at);
    const home = fs.realpathSync(root);
    return real === home || real.startsWith(home + path.sep) ? at : null;
  } catch {
    return at; // not there: whoever reads it says so
  }
}

function readObject(file: string, what: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = readJson(file);
  } catch (err) {
    throw new PluginError(`${what} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(raw)) throw new PluginError(`${what} must hold an object`);
  return raw;
}

/** The manifest of a plugin's folder, and the file it is in ('' for none) */
function findManifest(root: string): { data: Record<string, unknown>; file: string } {
  for (const f of ['.claude-plugin/plugin.json', 'plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json']) if (isFile(path.join(root, f))) return { data: readObject(path.join(root, f), f), file: f };
  return { data: {}, file: '' };
}

/** Whether a folder looks like a plugin at all: a manifest, or something at one of the usual places */
export function looksLikePlugin(root: string): boolean {
  if (findManifest(root).file) return true;
  return ['skills', 'commands', 'agents', 'flows', 'hooks/hooks.json', '.mcp.json', 'mcp.json', 'mods', 'SKILL.md', 'INSTRUCTIONS.md'].some((p) => fs.existsSync(path.join(root, p)));
}

export interface PackageOptions {
  /** The marketplace's entry for the plugin */
  entry?: Record<string, unknown>;
  /** The name of a plugin that gives none (its repository's or folder's) */
  fallback?: string;
}

/** Reads what a plugin's folder holds. Throws a PluginError when it cannot be used at all. */
export function readPackage(root: string, o: PackageOptions = {}): PluginPackage {
  const { data, file } = findManifest(root);
  const m = SCHEMA_RE.exec(String(data.$schema ?? ''));
  if (file === 'plugin.json' && m) return readPortable(root, data, m);
  const merged = withEntry(data, o.entry, file);
  const name = merged.name ?? o.fallback;
  if (!isPluginName(name)) throw new PluginError(name === undefined ? 'The plugin has no name' : `The plugin's name ${JSON.stringify(name)} must be letters, digits, ".", "_" and "-", at most 64`);
  const pkg = { ...emptyPackage(name), ...facts(merged) };
  pkg.title ||= name;
  const problem = (text: string) => pkg.problems.push(text);

  // Skills: the skills folder and the manifest's; a SKILL.md at the top is one skill when there are neither
  const own = list(merged.skills);
  const entrySkills = list(o.entry?.skills);
  const atMarketRoot = entrySkills.length > 0 && ['./', '.'].includes(String(o.entry?.source ?? ''));
  const seen = new Set<string>();
  const addSkill = (dir: string, fallback: string) => {
    if (!seen.has(dir) && isFile(path.join(dir, 'SKILL.md'))) pkg.skills.push({ dir, name: fallback });
    seen.add(dir);
  };
  const addSkills = (dir: string) => {
    if (isFile(path.join(dir, 'SKILL.md'))) return addSkill(dir, dir === root ? name : path.basename(dir));
    for (const d of folders(dir)) addSkill(path.join(dir, d), d);
  };
  if (!atMarketRoot) addSkills(path.join(root, 'skills'));
  for (const p of own) {
    const dir = pathInside(root, String(p));
    if (!dir || !isDir(dir)) problem(`skills: ${JSON.stringify(p)} is not a folder of the plugin`);
    else addSkills(dir);
  }
  if (!own.length && !isDir(path.join(root, 'skills'))) addSkill(root, name);

  pkg.commands = markdown(root, merged.commands, 'commands', problem);
  pkg.agents = markdown(root, merged.agents, 'agents', problem);
  pkg.flows = markdown(root, null, 'flows', problem);
  pkg.cases = markdown(root, null, 'cases', problem).filter((f) => f.parts.length === 1);

  // Hooks and MCP servers: the usual file, then what the manifest adds
  const hookFile = path.join(root, 'hooks', 'hooks.json');
  const addHooks = (raw: unknown, from: string) => {
    const block = isRecord(raw) && isRecord(raw.hooks) ? raw.hooks : raw;
    if (isRecord(block) && Object.keys(block).length) pkg.hooks.push({ raw: block, from, portable: false });
  };
  const readInto = (f: string, label: string, add: (raw: unknown, from: string) => void) => {
    try {
      add(readObject(f, label), label);
    } catch (err) {
      problem(err instanceof Error ? err.message : String(err));
    }
  };
  if (isFile(hookFile)) readInto(hookFile, 'hooks/hooks.json', addHooks);
  each(root, merged.hooks, 'hooks', file || 'the marketplace', problem, (f, label) => f !== hookFile && readInto(f, label, addHooks), addHooks);
  replaceEvents(pkg, o.entry, file !== '');
  const addServers = (raw: unknown) => {
    const map = isRecord(raw) && isRecord(raw.mcpServers) ? raw.mcpServers : raw;
    if (isRecord(map)) for (const [n, entry] of Object.entries(map)) if (n !== '$schema') pkg.servers = [...pkg.servers.filter((s) => s.name !== n), { name: n, raw: entry, portable: false }];
  };
  const mcpFile = ['.mcp.json', 'mcp.json'].map((f) => path.join(root, f)).find(isFile);
  if (mcpFile) readInto(mcpFile, path.basename(mcpFile), addServers);
  each(root, merged.mcpServers, 'mcpServers', file || 'the marketplace', problem, (f, label) => f !== mcpFile && readInto(f, label, addServers), addServers);

  if (folders(path.join(root, 'mods')).some((d) => isFile(path.join(root, 'mods', d, 'mod.json')))) pkg.mods = path.join(root, 'mods');
  // A whole setup: what it sets, and what it tells every session. The hooks of its settings.json go with its others
  const settings = path.join(root, 'settings.json');
  if (isFile(settings)) {
    pkg.settings = settings;
    readInto(settings, 'settings.json', (raw, from) => isRecord(raw) && raw.hooks !== undefined && addHooks(raw.hooks, from));
  }
  if (isFile(path.join(root, 'INSTRUCTIONS.md'))) pkg.instructions = path.join(root, 'INSTRUCTIONS.md');
  // (a folder of that name may hold prompts of another kind: only the names of parts count)
  for (const part of Object.keys(PROMPT_PARTS)) if (isFile(path.join(root, 'prompts', `${part}.md`))) pkg.prompts[part] = path.join(root, 'prompts', `${part}.md`);
  pkg.options = readOptions(merged.userConfig, problem);
  pkg.needs = readNeeds(merged.dependencies, problem);
  pkg.notes.push(...unused(root, merged));
  return pkg;
}

/** The plugins it needs: "name", "name@marketplace", or an object of name, version, marketplace and source (its link) */
function readNeeds(raw: unknown, problem: (text: string) => void): PluginNeed[] {
  const out: PluginNeed[] = [];
  for (const d of list(raw)) {
    const [, at, market] = typeof d === 'string' ? (/^([^@]+)(?:@(.+))?$/.exec(d.trim()) ?? []) : [];
    const need = isRecord(d) ? { name: line(d.name), version: line(d.version), marketplace: line(d.marketplace), source: line(d.source, 500) } : { name: at ?? '', version: '', marketplace: market ?? '', source: '' };
    if (!isPluginName(need.name)) problem(`dependencies: ${JSON.stringify(d)?.slice(0, 80)} names no plugin`);
    else if (!out.some((n) => n.name === need.name)) out.push({ name: need.name, ...(need.version ? { version: need.version } : {}), ...(need.marketplace ? { marketplace: need.marketplace } : {}), ...(need.source ? { source: need.source } : {}) });
  }
  return out;
}

/** Name, version and the like, as shown */
function facts(m: Record<string, unknown>): Pick<PluginPackage, 'title' | 'version' | 'description' | 'author' | 'homepage'> {
  const author = isRecord(m.author) ? line(m.author.name) || line(m.author.email) : line(m.author);
  const url = [m.homepage, m.repository].map((u) => line(u, 500)).find((u) => /^https?:\/\//i.test(u)) ?? '';
  return { title: line(m.displayName, 80), version: line(m.version, 40), description: line(m.description, 1024), author, homepage: url };
}

const PART_FIELDS = ['commands', 'agents', 'skills'];

/** A marketplace's entry over the manifest: with none it is the manifest, else it adds parts and names it (Claude Code's rules) */
function withEntry(m: Record<string, unknown>, entry: Record<string, unknown> | undefined, file: string): Record<string, unknown> {
  if (!entry) return m;
  if (!file) return entry;
  const parts = PART_FIELDS.filter((k) => entry[k] !== undefined);
  if (entry.strict === false && (parts.length || entry.hooks !== undefined)) throw new PluginError(`The plugin's ${file} and its marketplace both say what it holds ("strict": false), so it is not clear what to install`);
  const out: Record<string, unknown> = { ...m };
  for (const k of ['displayName', 'description', 'author', 'homepage', 'repository']) if (entry[k] !== undefined) out[k] = entry[k];
  if (out.version === undefined) out.version = entry.version;
  for (const k of parts) out[k] = [...list(m[k]), ...list(entry[k])];
  return out;
}

/** Whether a marketplace's entry says what the plugin holds, on top of its files or in place of a manifest */
export function entryBrings(root: string, entry: Record<string, unknown> | undefined): boolean {
  if (!entry) return false;
  const { data, file } = findManifest(root);
  if (file === 'plugin.json' && SCHEMA_RE.test(String(data.$schema ?? ''))) return false; // (the open format has no use for one)
  return !file || [...PART_FIELDS, 'hooks'].some((k) => entry[k] !== undefined);
}

/** An entry's hooks take the place of the manifest's for the events they name */
function replaceEvents(pkg: PluginPackage, entry: Record<string, unknown> | undefined, hasManifest: boolean): void {
  if (!hasManifest || !isRecord(entry?.hooks)) return;
  const own = isRecord(entry.hooks.hooks) ? entry.hooks.hooks : entry.hooks;
  for (const h of pkg.hooks) if (isRecord(h.raw)) h.raw = Object.fromEntries(Object.entries(h.raw).filter(([ev]) => !(ev in own)));
  pkg.hooks.push({ raw: own, from: 'the marketplace', portable: false });
}

/** A manifest field that is a path, an object, or a list of either */
function each(root: string, value: unknown, field: string, from: string, problem: (t: string) => void, onFile: (file: string, label: string) => void, onObject: (raw: unknown, from: string) => void): void {
  for (const v of list(value)) {
    if (isRecord(v)) onObject(v, from);
    else if (typeof v === 'string' && /\.(mcpb|dxt)$/i.test(v)) problem(`${field}: ${v} is a packed server, which this app does not read`);
    else {
      const f = typeof v === 'string' ? pathInside(root, v) : null;
      if (!f || !isFile(f)) problem(`${field}: ${JSON.stringify(v)} is not a file of the plugin`);
      else onFile(f, path.relative(root, f));
    }
  }
}

function folders(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || (e.isSymbolicLink() && isDir(path.join(dir, e.name)))))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** The .md files of `field`: the manifest's files and folders, or the folder of that name when it says nothing */
function markdown(root: string, value: unknown, field: 'commands' | 'agents' | 'flows' | 'cases', problem: (t: string) => void): PluginFile[] {
  const out: PluginFile[] = [];
  const add = (file: string, parts: string[]) => {
    if (!out.some((x) => x.file === file)) out.push({ file, parts });
  };
  const walk = (dir: string, parts: string[]) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) {
        if (parts.length < 4) walk(path.join(dir, e.name), [...parts, e.name]);
      } else if (/\.md$/i.test(e.name) && !/^readme\.md$/i.test(e.name)) add(path.join(dir, e.name), [...parts, e.name.slice(0, -3)]);
    }
  };
  const at = (v: unknown, name?: string) => {
    const p = typeof v === 'string' ? pathInside(root, v) : null;
    if (p && isDir(p)) walk(p, []);
    else if (p && isFile(p)) add(p, [name ?? path.basename(p).replace(/\.md$/i, '')]);
    else problem(`${field}: ${JSON.stringify(v)} is not a file or folder of the plugin`);
  };
  if (value === undefined || value === null) walk(path.join(root, field), []);
  else if (isRecord(value)) {
    for (const [name, v] of Object.entries(value)) {
      if (isRecord(v) && typeof v.source === 'string') at(v.source, name);
      else problem(`${field}: ${name} has no "source" file`);
    }
  } else for (const v of list(value)) at(v);
  return out;
}

/** What Claude Code's format has and this app does not, a clause each */
function unused(root: string, m: Record<string, unknown>): string[] {
  const has = (field: string, ...files: string[]) => (m[field] !== undefined && m[field] !== null) || files.some((f) => fs.existsSync(path.join(root, f)));
  const out: string[] = [];
  if (has('lspServers', '.lsp.json')) out.push('language servers');
  if (has('outputStyles', 'output-styles')) out.push('output styles');
  if (has('monitors', 'monitors')) out.push('monitors');
  if (has('themes', 'themes')) out.push('themes');
  if (has('workflows', 'workflows')) out.push('workflows');
  if (has('channels')) out.push('channels');
  if (isDir(path.join(root, 'bin'))) out.push('commands for the shell (bin)');
  return out;
}

// ---------- The open format (agent-plugins.org) ----------

function readPortable(root: string, m: Record<string, unknown>, schema: RegExpExecArray): PluginPackage {
  const [, version, what] = schema;
  if (what !== 'plugin' || !PORTABLE_VERSIONS.includes(version)) throw new PluginError(`plugin.json is for version ${version} of the plugin format; this app reads ${PORTABLE_VERSIONS.join(' and ')}`);
  const bad = (field: string, must: string): never => {
    throw new PluginError(`plugin.json: "${field}" must be ${must}`);
  };
  if (typeof m.name !== 'string' || m.name.length > 64 || !PORTABLE_NAME_RE.test(m.name)) bad('name', 'lower-case letters, digits, "." and "-", at most 64');
  for (const k of PORTABLE_TEXT) if (m[k] !== undefined && typeof m[k] !== 'string') bad(k, 'text');
  if (m.author !== undefined && (!isRecord(m.author) || Object.entries(m.author).some(([k, v]) => !['name', 'email', 'url'].includes(k) || typeof v !== 'string'))) bad('author', 'an object with "name", "email" and "url"');
  if (m.keywords !== undefined && (!Array.isArray(m.keywords) || m.keywords.some((k) => typeof k !== 'string'))) bad('keywords', 'a list of text');
  if (m.extensions !== undefined && (!isRecord(m.extensions) || Object.values(m.extensions).some((v) => !isRecord(v)))) bad('extensions', 'an object of objects');
  const name = m.name as string;
  const pkg = { ...emptyPackage(name), ...facts(m) };
  pkg.title ||= name;
  const extra = Object.keys(m).filter((k) => !['$schema', 'name', 'author', 'keywords', 'extensions', ...PORTABLE_TEXT].includes(k));
  if (extra.length) pkg.problems.push(`plugin.json: ${extra.map((k) => `"${k}"`).join(', ')} ${extra.length === 1 ? 'is' : 'are'} not in the format, and not used`);
  for (const d of folders(path.join(root, 'skills'))) if (isFile(path.join(root, 'skills', d, 'SKILL.md'))) pkg.skills.push({ dir: path.join(root, 'skills', d), name: d });
  /** mcp.json or hooks.json: for the same version of the format, holding only its own object */
  const component = (file: string, kind: 'mcp' | 'hooks', field: string): Record<string, unknown> | null => {
    if (!isFile(path.join(root, file))) return null;
    try {
      const raw = readObject(path.join(root, file), file);
      const s = SCHEMA_RE.exec(String(raw.$schema ?? ''));
      if (!s || s[2] !== kind) throw new PluginError(`${file} does not name the format's $schema`);
      if (s[1] !== version) throw new PluginError(`${file} is for version ${s[1]} of the format and plugin.json for ${version}`);
      const map = raw[field];
      if (!isRecord(map) || Object.keys(raw).some((k) => k !== '$schema' && k !== field)) throw new PluginError(`${file} must hold "${field}" and nothing else`);
      return map;
    } catch (err) {
      pkg.problems.push(err instanceof Error ? err.message : String(err));
      return null;
    }
  };
  for (const [n, raw] of Object.entries(component('mcp.json', 'mcp', 'mcpServers') ?? {})) pkg.servers.push({ name: n, raw, portable: true });
  if (version !== '1.0.0') {
    const hooks = component('hooks.json', 'hooks', 'hooks');
    if (hooks && Object.keys(hooks).length) pkg.hooks.push({ raw: hooks, from: 'hooks.json', portable: true });
  }
  if (folders(path.join(root, 'mods')).some((d) => isFile(path.join(root, 'mods', d, 'mod.json')))) pkg.mods = path.join(root, 'mods');
  return pkg;
}
