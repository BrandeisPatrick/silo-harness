// What a change of the settings was, as lines of the audit log: which setting, what it was and what it is now. Values are
// told where they are a switch, a number, a word or a list the user wrote as rules; a key's never, nor a text for the model.

import type { AppConfig } from '../../shared/types';
import type { AuditNote } from '../../shared/records';
import { SECRET_FIELDS } from '../config';
import { isRecord } from '../platform';
import { short } from './audit-line';

type Tell = (n: AuditNote) => void;

/** Where the window stands, what the app keeps for itself, and copies of something told elsewhere */
const NOT_TOLD = new Set(['workingDirectory', 'recentDirs', 'folders', 'sessionMode', 'providerView', 'settingsApproved', 'mcpTrustedEntries', 'mods.layout', 'mods.settings']);
/** Those with lines of their own, below */
const OWN = new Set(['allowRules', 'permissions', 'skillTools', 'mcpServers', 'mcpPluginsOff', 'mcpProjectValues', 'settingsTrusted', 'mcpTrusted', 'flowsTrusted', 'casesTrusted']);
/** Texts for a model: that they changed is told, not what they say */
const WORDS = new Set(['systemPromptExtra', 'autoMode.environment']);
/** Sections that hold one entry per name, each told by itself */
const BY_NAME = ['providers', 'mods.enabled', 'mods.approved'];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const keysOf = (...of: unknown[]): string[] => [...new Set(of.flatMap((v) => (isRecord(v) ? Object.keys(v) : [])))];
const at = (v: unknown, ...keys: string[]): unknown => keys.reduce((o, k) => (isRecord(o) ? o[k] : undefined), v);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const became = (was: unknown, now: unknown): string => (was === undefined ? 'added' : now === undefined ? 'removed' : 'changed');
const isSecret = (path: string): boolean => SECRET_FIELDS.includes(path) || /^providers\..+\.(apiKey|providerApiKey)$/.test(path);

/** A switch, a number or one word; undefined: it is more than that */
function word(v: unknown): string | undefined {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  return typeof v === 'string' && v && !/\s/.test(v) && v.length <= 200 ? short(v) : undefined;
}

/** The settings one by one: a section by its fields, a provider by its own; what lies deeper (headers, a price) is one thing */
function flat(v: unknown, path = '', depth = 0, out = new Map<string, unknown>()): Map<string, unknown> {
  if (NOT_TOLD.has(path) || OWN.has(path)) return out;
  const most = BY_NAME.some((p) => path === p || path.startsWith(`${p}.`)) ? 3 : 2;
  if (!isRecord(v) || depth >= most) return out.set(path, v);
  // (a provider that comes or goes is a line, by its type)
  if (path.startsWith('providers.')) out.set(path, v.type ?? '');
  for (const [k, inner] of Object.entries(v)) if (!(path.startsWith('providers.') && k === 'type')) flat(inner, path ? `${path}.${k}` : k, depth + 1, out);
  return out;
}

/** Each entry of a list that came or went */
function listed(was: unknown, now: unknown, tell: (item: string, change: string) => void): void {
  const [a, b] = [texts(was), texts(now)];
  for (const item of b) if (!a.includes(item)) tell(short(item), 'added');
  for (const item of a) if (!b.includes(item)) tell(short(item), 'removed');
}

/** The lines for what changed between two configs (App.configIn, without a project's own settings) */
export function settingsChanges(was: AppConfig, now: AppConfig, tell: Tell): void {
  const [a, b] = [flat(was), flat(now)];
  for (const path of new Set([...a.keys(), ...b.keys()])) {
    const [x, y] = [a.get(path), b.get(path)];
    if (same(x, y)) continue;
    // A provider that went took its fields with it
    const gone = y === undefined && !isSecret(path) && path.startsWith('providers.') && [...a.keys()].some((p) => p.startsWith('providers.') && path.startsWith(`${p}.`) && !b.has(p));
    if (gone) continue;
    if (isSecret(path)) {
      // (one the Keychain has is told when it is put there and taken out: what stands here is only its name)
      if (![x, y].some((v) => typeof v === 'string' && v.startsWith('keychain:')) && (x || y)) tell({ event: 'key', target: path, change: y ? 'saved' : 'removed' });
    } else if (Array.isArray(x) || Array.isArray(y)) listed(x, y, (value, change) => tell({ event: 'setting', target: path, change, value }));
    else tell({ event: 'setting', target: path, change: became(x, y), ...(WORDS.has(path) ? {} : { was: word(x), value: word(y) }) });
  }
  rules(was.permissions, now.permissions, { event: 'rule' }, tell);
  each(was.allowRules, now.allowRules, (dir, x, y) => rules(x, y, { event: 'rule', folder: dir }, tell));
  each(was.skillTools, now.skillTools, (file, x, y) => listed(x, y, (rule, change) => tell({ event: 'rule', target: short(file), rule, change })));
  each(was.mcpServers, now.mcpServers, (name, x, y) => tell({ event: 'mcp', target: short(name), change: switched(x, y) ?? became(x, y) }));
  listed(was.mcpPluginsOff, now.mcpPluginsOff, (name, change) => tell({ event: 'mcp', target: name, change: change === 'added' ? 'off' : 'on' }));
  // Values typed for a project's MCP servers: the variable's name, never what it holds
  each(was.mcpProjectValues, now.mcpProjectValues, (folder, p, q) => each(p, q, (server, x, y) => each(x, y, (name, _v, v) => tell({ event: 'key', folder, target: short(`${server} ${name}`), change: v === undefined ? 'removed' : 'saved' }))));
  // What a person agreed to in a folder
  each(was.settingsTrusted, now.settingsTrusted, (folder, x, y) => tell({ event: 'trust', folder, target: 'settings.json', change: became(x, y) }));
  each(was.mcpTrusted, now.mcpTrusted, (folder, x, y) => listed(x, y, (name, change) => tell({ event: 'trust', folder, target: `MCP server ${name}`, change })));
  each(was.flowsTrusted, now.flowsTrusted, (folder, p, q) => each(p, q, (name, x, y) => tell({ event: 'trust', folder, target: `flow ${short(name)}`, change: became(x, y) })));
  each(was.casesTrusted, now.casesTrusted, (folder, p, q) => each(p, q, (name, x, y) => tell({ event: 'trust', folder, target: `script of the case ${short(name)}`, change: became(x, y) })));
}

/** The entries of two records that differ */
function each(was: unknown, now: unknown, tell: (key: string, was: unknown, now: unknown) => void): void {
  for (const key of keysOf(was, now)) if (!same(at(was, key), at(now, key))) tell(key, at(was, key), at(now, key));
}

function rules(was: unknown, now: unknown, about: AuditNote, tell: Tell): void {
  for (const list of ['allow', 'ask', 'deny', 'reasons', 'programs', 'mcp']) listed(at(was, list), at(now, list), (rule, change) => tell({ ...about, target: list === 'ask' || list === 'deny' ? list : 'allow', rule, change }));
}

/** A server that was only turned on or off */
function switched(was: unknown, now: unknown): string | null {
  if (!isRecord(was) || !isRecord(now)) return null;
  const { disabled: a, ...restA } = was;
  const { disabled: b, ...restB } = now;
  return same(restA, restB) && a !== b ? (b ? 'off' : 'on') : null;
}
