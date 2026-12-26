// The settings page's pure pieces: the sections, the field validators, the search matcher and the small
// derivations the sections show. Nothing here touches the DOM, so the headless suite
// (test/settings-page.js) loads the compiled file directly.

import type { AppConfig } from '../../shared/types';
import type { UsageSum } from '../../shared/records';
import type { ScheduleWhen } from '../../shared/schedules';
import type { SettingsFileInfo } from '../../shared/settings-info';
import type { HookEntryInfo, HookEvent, HookRunInfo } from '../../shared/hooks';
import type { NetworkStatus, ReachResult } from '../../shared/network';
import type { PartSource } from '../../shared/parts';
import type { PluginInfo } from '../../shared/plugins';
import type { IconName } from '../icons.js';
import { isModTab, type ChipTone, type ModTab } from '../mods/index.js';

// ---------- Sections ----------

export type SectionId = 'general' | 'model' | 'instructions' | 'tools' | 'permissions' | 'appearance' | 'browser' | 'remote' | 'mods' | 'mcp' | 'skills' | 'agents' | 'flows' | 'hooks' | 'plugins' | 'usage' | 'history' | 'developer' | 'pages';

export interface SectionInfo {
  id: SectionId;
  title: string;
  icon: IconName;
  /** Navigation group; a hairline separates groups */
  group: number;
  /** Only a search shows it: no entry in the navigation, and openSettings cannot open it */
  searchOnly?: boolean;
}

export const SECTIONS: SectionInfo[] = [
  { id: 'general', title: 'General', icon: 'settings', group: 0 },
  { id: 'model', title: 'Models', icon: 'server', group: 0 },
  { id: 'instructions', title: 'Instructions', icon: 'file-text', group: 0 },
  { id: 'tools', title: 'Tools', icon: 'terminal', group: 0 },
  { id: 'permissions', title: 'Permissions', icon: 'shield-check', group: 0 },
  { id: 'appearance', title: 'Appearance', icon: 'palette', group: 0 },
  { id: 'browser', title: 'Browser', icon: 'globe', group: 1 },
  { id: 'remote', title: 'Remote control', icon: 'smartphone', group: 1 },
  { id: 'plugins', title: 'Plugins', icon: 'package', group: 1 },
  { id: 'mods', title: 'Mods', icon: 'puzzle', group: 1 },
  { id: 'mcp', title: 'MCP servers', icon: 'plug', group: 1 },
  { id: 'skills', title: 'Skills', icon: 'sparkles', group: 1 },
  { id: 'agents', title: 'Agents', icon: 'sub-session', group: 1 },
  { id: 'flows', title: 'Flows', icon: 'list-checks', group: 1 },
  { id: 'hooks', title: 'Hooks', icon: 'zap', group: 1 },
  { id: 'usage', title: 'Usage', icon: 'gauge', group: 2 },
  { id: 'history', title: 'History', icon: 'archive', group: 2 },
  { id: 'developer', title: 'Developer', icon: 'code', group: 2 },
  // Customize, Scheduled tasks and Dreaming have pages of their own; a search for them finds rows that open those pages
  { id: 'pages', title: 'Pages', icon: 'list', group: 3, searchOnly: true },
];

/** A description up to the end of its first sentence, for a row's one line ('' for none) */
export function firstSentence(text: string): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return /^(.+?[.!?])(\s|$)/.exec(t)?.[1] ?? t;
}

/** Names openSettings takes that are pages: it opens the page */
export const PAGE_SECTIONS = ['customize', 'scheduled', 'dreaming'] as const;

/** What a row of the search opens: a page, or the New task form of one */
export type PageTarget = (typeof PAGE_SECTIONS)[number] | 'scheduled:new';

export function isSectionId(s: unknown): s is SectionId {
  return typeof s === 'string' && SECTIONS.some((x) => x.id === s && !x.searchOnly);
}

/** Where a target lands: a section, and a row of it to bring on screen (opening Advanced when it is inside) */
export interface Landing {
  section: SectionId;
  row?: string;
  tab?: string;
}

/**
 * Pages that are gone and the ids older callers used for a whole section: each lands where its settings live now.
 * Context's rows are under Models → Advanced; Configuration files and About are cards of Developer.
 */
export const LEGACY_SECTIONS: Record<string, Landing> = {
  context: { section: 'model', row: 'autoCompact' },
  files: { section: 'developer', row: 'file-user' },
  about: { section: 'developer', row: 'cli' },
  'mcp-section': { section: 'mcp' },
  'rules-section': { section: 'permissions', row: 'rules' },
  'ollama-fields': { section: 'model', row: 'provider' },
  'portkey-fields': { section: 'model', row: 'provider' },
};

/**
 * Rows that moved or were folded into another: the old row id (also the old id of its control, where it had one)
 * and the row that holds the setting now. A target that is still on the page is used as it is.
 */
export const ROW_MOVES: Record<string, string> = {
  // General
  'about-app': 'checkForUpdates',
  // Models: one card for the provider, the model and the key
  'provider-service': 'provider',
  'provider-key': 'provider-apiKey',
  'portkey-apiKey': 'provider-apiKey',
  'provider-files': 'provider-add',
  'ollama-model': 'provider-model',
  'portkey-model': 'provider-model',
  'autoMode-checkTest': 'autoMode-model',
  // Appearance: the looks are chosen on its tabs
  'appearance-background': 'background',
  'appearance-composer': 'look-composer',
  'appearance-conversation': 'look-conversation',
  // Hooks
  'hooks-none': 'hooks-open',
  'hooks-runs': 'hooks-open',
  // Developer
  'files-reload': 'file-user',
  'file-user-keys': 'file-user',
  'file-project-keys': 'file-project',
  'history-delete-all': 'reset-sessions',
  'mods-remove-all': 'reset-mods',
};

/** The landing an openSettings(target) call means when the target names a section (else null: look for an element). */
export function landingFor(target: string): Landing | null {
  if (isSectionId(target)) return { section: target };
  // The look tabs were Mods tabs: "mods:backgrounds" lands on Appearance's Background tab
  const tab = tabForTarget(target);
  if (tab) return tab === 'mods' ? { section: 'mods' } : { section: 'appearance', tab };
  return LEGACY_SECTIONS[target] ?? null;
}

/** The section an openSettings(target) call means, when the target names one (else null: look for an element). */
export function sectionForTarget(target: string): SectionId | null {
  return landingFor(target)?.section ?? null;
}

/** The tab a target names: "mods:backgrounds" (or "mods/backgrounds", "appearance:chat-bar"), else null. */
export function tabForTarget(target: string): ModTab | null {
  const m = /^(?:mods|appearance)[:/](.+)$/.exec(target);
  return m && isModTab(m[1]) ? m[1] : null;
}

/** The row a moved target stands for now ('' when it did not move). */
export function movedRow(target: string): string {
  const id = target.replace(/^sp-row-/, '');
  return ROW_MOVES[id] ?? '';
}

// ---------- Usage ----------

/** "1.2M tokens": all of them, those read from the cache too */
export function usageTokens(u: UsageSum): string {
  const n = u.input + u.cacheRead + u.cacheWrite + u.output;
  const short = n >= 999_500 ? `${(n / 1e6).toFixed(n < 9_950_000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);
  return `${short} token${n === 1 ? '' : 's'}`;
}

/** "$4.10", "$4.10 + 3 calls without a price", "No price known" */
export function usageCost(u: UsageSum): string {
  const usd = u.usd > 0 && u.usd < 0.01 ? '<$0.01' : `$${u.usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (!u.unpriced) return usd;
  return u.unpriced === u.calls ? 'No price known' : `${usd} + ${u.unpriced.toLocaleString('en-US')} call${u.unpriced === 1 ? '' : 's'} without a price`;
}

/** Where what holds comes from, on the Customize page and in Tools */
export const PART_SOURCES: Record<PartSource, string> = { builtin: 'Built in', user: 'You', project: 'This project', plugin: 'Plugin', managed: 'Organisation' };

/** The row of a plugin in Settings → Plugins */
export const pluginRowId = (name: string): string => `plugin-${name.replace(/[^\w-]+/g, '_')}`;

// ---------- Search ----------

export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Every word of the query starts a word of the haystack (title, description, keywords): "api k" finds "API key". */
export function matchesQuery(fields: (string | undefined)[], query: string): boolean {
  const words = normalizeText(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const hay = ` ${normalizeText(fields.filter(Boolean).join(' '))}`;
  return words.every((w) => hay.includes(` ${w}`));
}

/**
 * `text` cut in the middle to at most `max` characters, so both ends stay readable ("~/Documents/…/my-project");
 * `keepEnd` is how many of the last characters always stay (default: half).
 */
export function cutMiddle(text: string, max: number, keepEnd?: number): string {
  const t = String(text ?? '');
  if (t.length <= max || max < 5) return t;
  const end = Math.min(keepEnd ?? Math.floor((max - 1) / 2), max - 2);
  const start = max - 1 - end;
  return `${t.slice(0, start)}…${t.slice(t.length - end)}`;
}

// ---------- Validators ----------

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** A whole number in [min, max]; thousands separators and an underscore are allowed ("16,384"). */
export function parseInteger(text: string, min: number, max: number): Parsed<number> {
  const t = String(text ?? '').trim().replace(/[,_\s]/g, '');
  if (!t) return { ok: false, error: 'Enter a number.' };
  if (!/^-?\d+$/.test(t)) return { ok: false, error: `Enter a whole number from ${fmt(min)} to ${fmt(max)}.` };
  const n = Number(t);
  if (n < min || n > max) return { ok: false, error: `Must be from ${fmt(min)} to ${fmt(max)}.` };
  return { ok: true, value: n };
}

/** The one name of maxTurns, for you and for a project */
export const MODEL_CALLS = 'Model calls a request';

/** "5", "$2.50"; empty: no limit */
export function parseDollars(text: string): Parsed<number | undefined> {
  const t = String(text ?? '').replace(/[$\s]/g, '');
  if (!t) return { ok: true, value: undefined };
  return /^\d+(\.\d{1,2})?$/.test(t) && Number(t) > 0 ? { ok: true, value: Number(t) } : { ok: false, error: 'Enter an amount above 0, such as 5 or 2.50.' };
}

/** "4000000", "4,000,000", "500k", "4M"; empty: no limit */
export function parseTokens(text: string): Parsed<number | undefined> {
  const t = String(text ?? '').replace(/[,\s]/g, '');
  if (!t) return { ok: true, value: undefined };
  const m = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(t);
  const n = m ? Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] ?? 1)) : 0;
  return n > 0 ? { ok: true, value: n } : { ok: false, error: 'Enter a number of tokens above 0, such as 500k or 4,000,000.' };
}

/**
 * The limits on sub-sessions, as Settings → Agents lists them. `most` is the main process's (config/subagent-limits.ts);
 * test/settings-page.js checks that the two agree.
 */
export const SUB_SESSION_LIMITS = [
  { key: 'maxRunning', title: 'Running per session', desc: 'Sub-sessions one session has at work at once.', most: 12 },
  { key: 'maxChildren', title: 'Started per session', desc: 'Sub-sessions one session may start in all.', most: 100 },
  { key: 'maxDepth', title: 'Levels', desc: '1: a sub-session starts none of its own.', most: 4 },
  { key: 'maxTotal', title: 'Running in all', desc: 'Every session at work at once, yours included.', most: 12 },
] as const;

const fmt = (n: number) => n.toLocaleString('en-US');

/** An http(s) URL; the trailing slash is dropped. */
export function parseUrl(text: string): Parsed<string> {
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, error: 'Enter a URL, like http://localhost:11434/v1.' };
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return { ok: false, error: 'Not a URL. Start it with http:// or https://.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Use an http:// or https:// address.' };
  return { ok: true, value: t.replace(/\/+$/, '') };
}

/**
 * A site for one of Settings → Browser's lists, as the browser's policy reads them: `example.com`, `*.example.com`,
 * `localhost:3000`, `[::1]`; a pasted URL keeps its host (and port). `prefixes`: `login.` (every host that starts
 * with it) is allowed too; `folders`: a folder (`/path`, `~/path`, `file:///path`) makes the files in it count;
 * `schemes`: a typed `http://` or `https://` is kept (`http://example.com`), since an approval covers one scheme.
 */
export function parseSitePattern(text: string, opts: { prefixes?: boolean; folders?: boolean; schemes?: boolean } = {}): Parsed<string> {
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, error: 'Enter a site, like example.com.' };
  if (/^(\/|~\/|~$|file:\/\/)/i.test(t)) {
    if (!opts.folders) return { ok: false, error: 'Enter a site, like example.com, not a folder.' };
    const p = t.replace(/^file:\/\//i, '').replace(/(.)\/+$/, '$1');
    return /^[/~]/.test(p) ? { ok: true, value: p } : { ok: false, error: 'A folder starts with / or ~/.' };
  }
  const scheme = opts.schemes ? (/^(https?):\/\//i.exec(t)?.[1].toLowerCase() ?? '') : '';
  let v = t.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '');
  if (/[^\x00-\x7f]/.test(v)) {
    try {
      const wild = v.startsWith('*.');
      v = (wild ? '*.' : '') + new URL(`http://${wild ? v.slice(2) : v}`).host;
    } catch {
      return { ok: false, error: 'This is not a site name.' };
    }
  }
  const ipv6 = /^\[[0-9a-f:.]+\](:\d{1,5})?$/;
  const host = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?(:\d{1,5})?$/;
  const prefix = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+$/;
  if (ipv6.test(v) || host.test(v)) return { ok: true, value: scheme ? `${scheme}://${v}` : v };
  if (opts.prefixes && prefix.test(v)) return { ok: true, value: v };
  return { ok: false, error: 'Enter a site like example.com, *.example.com or localhost:3000.' };
}

/** Free text with surrounding space removed (an empty value is allowed). */
export function parseText(text: string): Parsed<string> {
  return { ok: true, value: String(text ?? '').trim() };
}

// ---------- Config paths ----------

/** The value at "portkey.model" in the config. */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/**
 * The smallest change that sets one field: { portkey: { model } }. The main process merges a change over its own
 * copy (the provider objects field by field), so the rest of the window's copy, possibly stale, is never sent back.
 */
export function patchFor(path: string, value: unknown): Partial<AppConfig> {
  const parts = path.split('.');
  let out: Record<string, unknown> = { [parts[parts.length - 1]]: value };
  for (let i = parts.length - 2; i >= 0; i--) out = { [parts[i]]: out };
  return out as Partial<AppConfig>;
}

// ---------- Choices ----------

export const TOOL_SET: { value: AppConfig['toolSet']; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'all', label: 'All' },
  { value: 'essential', label: 'Essential' },
];

export const TOOL_ACTIVITY: { value: AppConfig['toolActivity']; label: string }[] = [
  { value: 'summary', label: 'Summary' },
  { value: 'all', label: 'Every call' },
];

export const KEEP_AWAKE: { value: AppConfig['keepAwake']; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'running', label: 'While running' },
  { value: 'always', label: 'Always' },
];

export const COMPACT_AT: number[] = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];

/** The nearest offered step to a stored threshold (older files may hold any fraction). */
export function nearestCompactStep(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0.8;
  return COMPACT_AT.reduce((best, s) => (Math.abs(s - n) < Math.abs(best - n) ? s : best), COMPACT_AT[0]);
}

export const TRASH_DAYS: { value: number; label: string }[] = [
  { value: 0, label: 'Off' },
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
];

/** A mod id from its name: "Word count!" → "word-count" (lower-case letters, digits and -, 2 to 40, starts with a letter). */
export function deriveModId(name: string): string {
  let id = normalizeText(name).replace(/ /g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '');
  id = id.slice(0, 40).replace(/-+$/, '');
  return id.length >= 2 ? id : id ? `${id}-mod` : '';
}

// ---------- Configuration files ----------

/** The state chip of a settings.json file. */
export function fileState(f: SettingsFileInfo): { label: string; tone: ChipTone } {
  if (!f.exists) return { label: 'Not found', tone: 'neutral' };
  if (f.error) return { label: 'Could not be read', tone: 'danger' };
  if (f.scope === 'project' && f.changed) return { label: 'Changed since you approved it', tone: 'warn' };
  if (f.scope === 'project' && !f.trusted) return { label: 'Needs your approval', tone: 'warn' };
  if (f.applied) return { label: 'Applied', tone: 'ok' };
  return { label: 'Not applied', tone: 'neutral' };
}

// ---------- Hooks ----------

/** The events in the order they come, in words, and what "Only for" takes where an event has kinds */
export const HOOK_EVENTS: { event: HookEvent; when: string; only?: string }[] = [
  { event: 'SessionStart', when: 'A session starts', only: 'startup, for a new one, or resume' },
  { event: 'UserPromptSubmit', when: 'You send a message' },
  { event: 'PreToolUse', when: 'Before a tool runs', only: 'Tools by name, as Bash or Edit|Write' },
  { event: 'PermissionRequest', when: 'Before it asks you, to answer in your place', only: 'Tools by name, as Bash or Edit|Write' },
  { event: 'PermissionDenied', when: 'A tool was refused', only: 'Tools by name, as Bash or Edit|Write' },
  { event: 'SafetyCheck', when: 'As the check of Auto mode', only: 'Tools by name, as Bash or Edit|Write' },
  { event: 'PostToolUse', when: 'After a tool ran', only: 'Tools by name, as Bash or Edit|Write' },
  { event: 'PostToolUseFailure', when: 'After a tool failed', only: 'Tools by name, as Bash or Edit|Write' },
  { event: 'Notification', when: 'It needs you', only: 'permission_prompt or idle_prompt' },
  { event: 'Stop', when: 'It has finished' },
  { event: 'SubagentStart', when: 'Before a sub-session starts', only: 'Agents by name, as Explore' },
  { event: 'SubagentStop', when: 'A sub-session has finished', only: 'Agents by name, as Explore' },
  { event: 'TaskCompleted', when: 'A step of a flow has finished' },
  { event: 'GoalCheck', when: 'To say whether a goal is met' },
  { event: 'PreCompact', when: 'Before a long session is summarized', only: 'manual or auto' },
  { event: 'Compact', when: 'To write that summary', only: 'manual or auto' },
  { event: 'PostCompact', when: 'After it was summarized', only: 'manual or auto' },
  { event: 'SessionEnd', when: 'A session ends', only: 'deleted, quit or other' },
];

/** "Before a tool runs": the same words in the list, the form and the runs */
export const hookWhen = (event: HookEvent): string => HOOK_EVENTS.find((e) => e.event === event)?.when ?? event;

/** What a hook has that the form does not show, in words; what is as usual is not said */
export function hookKeeps(e: HookEntryInfo): string[] {
  const parts: string[] = [];
  if (e.if) parts.push(`if ${e.if}`);
  if (e.async) parts.push('in the background');
  if (e.onFailure === 'block') parts.push('blocks when it fails');
  if (e.type !== 'mod' && e.timeout !== (e.event === 'UserPromptSubmit' ? 30 : e.event === 'SafetyCheck' ? 60 : 600)) parts.push(`${e.timeout} s`);
  return parts;
}

/** "Before a tool runs · for Bash · if Bash(rm *) · 60 s · ~/.silo-harness/settings.json" */
export function hookEntryLine(e: HookEntryInfo, tilde: (p: string) => string = (p) => p): string {
  const parts: string[] = [...(e.refused ? [e.refused] : []), hookWhen(e.event)];
  if (e.matcher && e.matcher !== '*') parts.push(`for ${e.matcher}`);
  parts.push(...hookKeeps(e));
  parts.push(e.source === 'managed' ? 'your organisation' : e.source === 'mod' ? `the mod ${e.sourceLabel}` : e.source === 'plugin' ? `the plugin ${e.sourceLabel}` : tilde(e.sourceLabel));
  return parts.join(' · ');
}

/** How a run went, in a few words, for the hook's own row; `bad`: it did not do its work */
export function hookResult(r: HookRunInfo, now = Date.now()): { text: string; bad: boolean } {
  const bad = r.decision === 'error' || r.decision === 'timeout' || r.decision === 'skipped';
  const what = { '': 'nothing to say', error: 'it failed', timeout: 'it took too long', skipped: 'no answer', deny: 'said no', block: 'stopped it', allow: 'allowed it', ask: 'asked you', context: 'added a note' }[r.decision] ?? r.decision;
  const ago = Math.max(0, Math.round((now - r.at) / 1000));
  return { text: `${what}${bad && r.stderr ? `: ${r.stderr}` : ''}, ${ago < 60 ? 'just now' : ago < 3600 ? `${Math.round(ago / 60)} min ago` : `${Math.round(ago / 3600)} h ago`}`, bad };
}

/** "exit 2 · 34 ms · Blocked: rm is not allowed" */
export function hookRunLine(r: HookRunInfo, now = Date.now()): string {
  const parts: string[] = [];
  parts.push(r.type === 'mod' ? `mod ${r.command}` : r.command);
  if (r.exitCode !== undefined) parts.push(r.type === 'http' ? `HTTP ${r.exitCode === 0 ? '2xx' : r.exitCode}` : `exit ${r.exitCode}`);
  parts.push(r.durationMs < 1000 ? `${r.durationMs} ms` : `${(r.durationMs / 1000).toFixed(1)} s`);
  const ago = Math.max(0, Math.round((now - r.at) / 1000));
  parts.push(ago < 60 ? `${ago} s ago` : `${Math.round(ago / 60)} min ago`);
  if (r.stderr) parts.push(r.stderr);
  return parts.join(' · ');
}

// ---------- The way to the network ----------

/** "http://proxy.example.com:8080 (HTTPS_PROXY), not for example.com": the proxy in effect and who says so */
export function proxyLine(s: NetworkStatus): string {
  if (!s.proxy) return s.from === 'network.proxy' ? 'None, whatever the environment and macOS say (network.proxy)' : 'None. A company’s goes in network.proxy.';
  const but = s.noProxy.length ? `, not for ${s.noProxy.slice(0, 3).join(', ')}${s.noProxy.length > 3 ? ` and ${s.noProxy.length - 3} more` : ''}` : '';
  // (macOS decides per address, and only this app asks it)
  return `${s.proxy} (${s.from})${but}${s.from === 'macOS' ? '. For MCP servers and commands, set network.proxy.' : ''}`;
}

/** "llm.example.com · 201 ms · certificate from Example CA": one connection that was tried */
export function reachLine(r: ReachResult, proxy: string | null): string {
  const parts = r.host ? [r.host] : [];
  if (r.skipped) parts.push(r.skipped);
  else parts.push(r.ms < 1000 ? `${r.ms} ms` : `${(r.ms / 1000).toFixed(1)} s`);
  if (r.via && r.via !== proxy) parts.push(`through ${r.via}`);
  if (r.issuer) parts.push(`certificate from ${r.issuer}`);
  return parts.join(' · ');
}

// ---------- Schedules ----------

/** "2026-11-06T09:00" (a datetime-local value) → "2026-11-06T09:00:00-05:00", in the offset that local time has then. */
export function localToIso(value: string, offsetMinutes?: number): Parsed<string> {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value ?? '').trim());
  if (!m) return { ok: false, error: 'Pick a date and a time.' };
  const [, y, mo, d, hh, mm, ss] = m;
  const local = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss ?? 0));
  if (Number.isNaN(local.getTime())) return { ok: false, error: 'Pick a date and a time.' };
  const off = offsetMinutes ?? local.getTimezoneOffset();
  const sign = off <= 0 ? '+' : '-';
  const a = Math.abs(off);
  const tz = `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
  return { ok: true, value: `${y}-${mo}-${d}T${hh}:${mm}:${ss ?? '00'}${tz}` };
}

/** The rhythm of a new task from the form's fields. */
export function parseWhen(kind: 'at' | 'every' | 'cron', text: string, now = Date.now()): Parsed<ScheduleWhen> {
  if (kind === 'at') {
    const iso = localToIso(text);
    if (!iso.ok) return iso;
    if (new Date(iso.value).getTime() <= now) return { ok: false, error: 'Pick a time in the future.' };
    return { ok: true, value: { kind: 'at', at: iso.value } };
  }
  if (kind === 'every') {
    const n = parseInteger(text, 5, 60 * 24 * 7);
    if (!n.ok) return { ok: false, error: n.error.replace('Must be', 'Minutes must be') };
    return { ok: true, value: { kind: 'every', minutes: n.value } };
  }
  const expr = String(text ?? '').trim().replace(/\s+/g, ' ');
  const fields = expr.split(' ');
  if (fields.length !== 5 || fields.some((f) => !/^[\d*/,\-A-Za-z]+$/.test(f))) return { ok: false, error: 'A cron expression has five fields: minute hour day month weekday, like 0 9 * * 1-5.' };
  return { ok: true, value: { kind: 'cron', expr } };
}

/** "Today at 09:00", "Tomorrow at 14:30", "Nov 6 at 09:00", "Nov 6, 2027 at 09:00" */
export function formatWhenAt(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const n = new Date(now);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(d) - dayStart(n)) / 86_400_000);
  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Tomorrow at ${time}`;
  if (days === -1) return `Yesterday at ${time}`;
  const month = d.toLocaleString('en-US', { month: 'short' });
  return `${month} ${d.getDate()}${d.getFullYear() !== n.getFullYear() ? `, ${d.getFullYear()}` : ''} at ${time}`;
}

/** "in 3 days", "2 hours ago" for dates in the trash. */
export function relativeDays(ms: number, now = Date.now()): string {
  const diff = ms - now;
  const a = Math.abs(diff);
  const unit = a >= 86_400_000 ? ['day', 86_400_000] : a >= 3_600_000 ? ['hour', 3_600_000] : ['minute', 60_000];
  const v = Math.max(1, Math.round(a / (unit[1] as number)));
  const words = `${v} ${unit[0]}${v === 1 ? '' : 's'}`;
  return diff >= 0 ? `in ${words}` : `${words} ago`;
}

// ---------- Settings → Plugins ----------

/** What an installed plugin still needs of the user, for its row: "5 settings wait for your yes", "Your token is empty" */
export function waitsFor(p: Pick<PluginInfo, 'sets' | 'settings' | 'local'>): string[] {
  const moved = (p.local?.moved ?? []).filter((m) => !m.seen);
  const by = new Set(moved.map((m) => m.version)).size === 1 && moved[0].version;
  const asks = p.sets.filter((s) => s.asks && !s.agreed);
  const yes = new Set(asks.map((s) => s.key)).size;
  const empty = p.settings.filter((s) => !s.set && (s.value ?? s.default ?? '') === '');
  // (one it can do without counts when something waits for it, as a key does that a provider of its asks for)
  const must = empty.filter((s) => s.required || (s.secret && p.sets.some((x) => x.after.includes(`your setting "${s.title}"`))));
  const its = must.length ? must : asks.some((s) => s.waits) ? empty : [];
  return [
    ...(yes ? [yes === 1 ? '1 setting waits for your yes' : `${yes} settings wait for your yes`] : []),
    ...(moved.length ? [`${by || 'An update'} changed ${moved.length === 1 ? 'a file' : `${moved.length} files`} you changed too`] : []),
    ...(its.length === 1 ? [`${its[0].title} is empty`] : its.length ? [`${its.length} of its own settings are empty`] : []),
  ];
}
