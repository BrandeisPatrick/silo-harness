import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig, AutoModeConfig, PermissionMode, StoredRules } from '../../shared/types';
import { isPermissionMode, normalizeStoredRules } from '../permissions';
import type { DreamingConfig } from '../../shared/dreaming';
import type { BrowserConfig } from '../../shared/browser';
import { applySettings, withoutSettings } from './settings';
import { isRecord, shownProxy } from '../platform';
import { writeJsonAtomic } from '../platform';
import { SECRET_FIELDS, settableFields } from './settings';
import { useDefaults } from './plugin-settings';
import { subagentLimits, subagentMode } from './subagent-limits';
import { bundledDefaultsPath, defaultWorkDir, onMachine, projectFolder } from '../platform';

/** Bumped when stored values change meaning: v2 renamed the old "auto" (run everything) to "bypass" and "readonly" to "plan". */
const SCHEMA_VERSION = 2;

export function defaultConfig(): AppConfig {
  return {
    provider: 'ollama',
    ollama: {
      baseURL: process.env.OLLAMA_HOST ? normalizeOllamaHost(process.env.OLLAMA_HOST) : 'http://localhost:11434/v1',
      model: 'qwen3:8b',
      numCtx: 16384,
      think: 'auto',
    },
    portkey: {
      baseURL: 'https://api.portkey.ai/v1',
      apiKey: '',
      model: '@openai/gpt-4o-mini',
      virtualKey: '',
      provider: '',
      providerApiKey: '',
      configId: '',
      contextWindow: 128000,
    },
    workingDirectory: defaultWorkDir(),
    permissionMode: 'ask',
    maxTurns: 40,
    sendScreenshotsToModel: false,
    systemPromptExtra: '',
    theme: 'system',
    autoTitles: true,
    mcpServers: {},
    mcpTrusted: {},
    mcpTrustedEntries: {},
    mcpProjectValues: {},
    autoCompact: true,
    notifications: true,
    allowRules: {},
    recentDirs: [],
    keepAwake: 'running',
    compactThreshold: 0.8,
    compactBeforePriceStep: true,
    pruneToolResults: true,
    toolSet: 'auto',
    toolActivity: 'summary',
    thinking: 'auto',
    historyTrashDays: 30,
    mods: {
      enabled: {},
      approved: {},
      disabledBundled: [],
      settings: {},
      layout: { railOpen: true, railWidth: 300, collapsed: [], closedTabs: [], background: null, backgroundImage: null, backgroundDim: 0.82, looks: { conversation: null, composer: null } },
      safeMode: false,
    },
    remote: { enabled: false, bind: 'lan', port: 0 },
    settingsTrusted: {},
    dreaming: { ...DEFAULT_DREAMING },
    providers: {},
    browser: { keepCookies: true, downloadsDir: '', openChatLinksInPane: false, alwaysAllowed: [], sensitive: [], exempt: [] },
    autoMode: { environment: '', allow: [], model: '', learn: true },
    subagents: subagentLimits(),
  };
}

/** Trust and approval records: they record what a person agreed to, so a bundle cannot carry them. */
const CONSENT_FIELDS = ['settingsTrusted', 'settingsApproved', 'mcpTrusted', 'mcpTrustedEntries', 'mcpProjectValues', 'mcpPluginsOff', 'allowRules', 'skillTools', 'recentDirs', 'worktreeSetup', 'flowsTrusted', 'casesTrusted', 'overPlugins'];

/** What was agreed to, by project folder and name: a hash each */
function agreedHashes(raw: unknown): Record<string, Record<string, string>> | undefined {
  return isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, Record<string, string>] => isRecord(e[1]) && Object.values(e[1]).every((h) => typeof h === 'string'))) : undefined;
}

/** settingsApproved as stored, anything that is not such a record dropped */
function approvedFiles(raw: Record<string, unknown>): NonNullable<AppConfig['settingsApproved']> {
  const out: NonNullable<AppConfig['settingsApproved']> = {};
  for (const [dir, r] of Object.entries(raw)) {
    if (!isRecord(r)) continue;
    out[dir] = { ...(typeof r.text === 'string' ? { text: r.text } : {}), addresses: Array.isArray(r.addresses) ? r.addresses.filter((a): a is string => typeof a === 'string') : [] };
  }
  return out;
}

/**
 * The top-level keys a bundle may set: those defaultConfig() fills in plus those settings-file.ts validates (so optional
 * fields like checkForUpdates count), without the settings-only ones that are not in config.json.
 */
function bundledKeys(): Set<string> {
  const fromSettings = settableFields().map((f) => f.split('.')[0]);
  const keys = new Set([...Object.keys(defaultConfig()), ...fromSettings]);
  for (const k of ['hooks', 'disableAllHooks', 'permissions', 'telemetry']) keys.delete(k);
  return keys;
}

/** Keys of a bundled named provider that hold a secret. */
const PROVIDER_SECRETS = ['apiKey', 'providerApiKey'];

/**
 * The defaults.json of a repackaged app, cleaned: only keys AppConfig has, and never a secret (an `env` block, the
 * SECRET_FIELDS, a provider's keys), because a key must not be able to ship inside an app bundle. Unreadable or not
 * an object counts as no bundle. Nothing here ever writes a file.
 */
export function readBundledDefaults(file: string | null = bundledDefaultsPath()): Partial<AppConfig> {
  if (!file || !fs.existsSync(file)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn(`[config] ignoring ${file}: ${err instanceof Error ? err.message : String(err)}`);
    return {};
  }
  if (!isRecord(parsed)) {
    console.warn(`[config] ignoring ${file}: expected a JSON object`);
    return {};
  }
  let stripped = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (k === 'env' || CONSENT_FIELDS.includes(k)) stripped = true;
    else if (bundledKeys().has(k)) out[k] = structuredClone(v);
  }
  // A bundle sets defaults, not consent: no allow rules, no bypass mode, no pre-approved mods.
  if (out.permissionMode === 'bypass') {
    delete out.permissionMode;
    stripped = true;
  }
  if (isRecord(out.autoMode) && 'allow' in out.autoMode) {
    delete out.autoMode.allow;
    stripped = true;
  }
  if (isRecord(out.mods) && 'approved' in out.mods) {
    delete out.mods.approved;
    stripped = true;
  }
  if (isRecord(out.mcpServers)) {
    for (const entry of Object.values(out.mcpServers)) {
      if (!isRecord(entry)) continue;
      for (const f of ['env', 'headers']) {
        if (f in entry) {
          delete entry[f];
          stripped = true;
        }
      }
    }
  }
  for (const p of SECRET_FIELDS) {
    const [a, b] = p.split('.');
    const sec = out[a];
    if (isRecord(sec) && b in sec) {
      delete sec[b];
      stripped = true;
    }
  }
  if (isRecord(out.network) && shownProxy(out.network.proxy).includes('…@')) {
    delete out.network.proxy;
    stripped = true;
  }
  if (isRecord(out.providers)) {
    for (const entry of Object.values(out.providers)) {
      if (!isRecord(entry)) continue;
      for (const f of PROVIDER_SECRETS) {
        if (f in entry) {
          delete entry[f];
          stripped = true;
        }
      }
    }
  }
  if (stripped) console.warn(`[config] ${file}: removed keys and secrets; a bundled defaults file may not carry them`);
  return out as Partial<AppConfig>;
}

// Read once per launch: saveConfig needs it on every save. A test that rewrites the file calls resetBundledDefaults().
let bundled: Partial<AppConfig> | undefined;
let bundledFrom: string | null | undefined;

function bundledDefaults(): Partial<AppConfig> {
  const file = bundledDefaultsPath();
  if (bundled === undefined || bundledFrom !== file) {
    bundled = readBundledDefaults(file);
    bundledFrom = file;
  }
  return bundled;
}

export function resetBundledDefaults(): void {
  bundled = undefined;
}

/** The named providers the bundle defines (without keys): Settings → Models neither removes them nor saves a key under a variable one names. */
export function bundledProviders(): Record<string, unknown> {
  const p = bundledDefaults().providers;
  return isRecord(p) ? p : {};
}

/** defaultConfig() with the bundled defaults merged over it, section by section the way a config.json is. */
export function baseConfig(): AppConfig {
  const d = defaultConfig();
  const b = bundledDefaults() as Record<string, unknown>;
  if (!Object.keys(b).length) return d;
  const sec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
  return normalizeConfig({
    ...d,
    ...(b as Partial<AppConfig>),
    ollama: { ...d.ollama, ...sec(b.ollama) },
    portkey: { ...d.portkey, ...sec(b.portkey) },
    mods: isRecord(b.mods) ? modsSection(d.mods, { approved: {}, ...b.mods }) : d.mods,
    remote: { ...d.remote, ...sec(b.remote) },
    dreaming: { ...d.dreaming, ...sec(b.dreaming) },
    providers: sec(b.providers) as AppConfig['providers'],
    browser: normalizeBrowser({ ...d.browser, ...sec(b.browser) }),
    autoMode: normalizeAutoMode({ ...d.autoMode, ...sec(b.autoMode) }),
    subagents: { ...d.subagents, ...sec(b.subagents) } as AppConfig['subagents'],
  });
}

/**
 * `stored` without the values the bundle defines and the user has not changed, so a later bundle reaches an existing
 * install. A section the user changed keeps its changed fields; an entry with nothing of the user's left is dropped.
 */
function withoutBundled(stored: Record<string, unknown>, bundle: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...stored };
  for (const [k, bv] of Object.entries(bundle)) {
    if (!(k in out)) continue;
    const sv = out[k];
    if (isRecord(sv) && isRecord(bv)) {
      const rest = withoutBundled(sv, bv);
      if (Object.keys(rest).length) out[k] = rest;
      else delete out[k];
    } else if (JSON.stringify(sv) === JSON.stringify(bv)) delete out[k];
  }
  return out;
}

/** Named providers with config.json's entries over the bundled ones, field by field within an entry of the same name. */
function mergeProviders(under: AppConfig['providers'], raw: unknown): AppConfig['providers'] {
  if (!isRecord(raw)) return { ...under };
  const out: Record<string, unknown> = { ...under };
  for (const [name, entry] of Object.entries(raw)) out[name] = isRecord(entry) && isRecord(out[name]) ? { ...(out[name] as object), ...entry } : entry;
  return out as AppConfig['providers'];
}

const MAX_RECENT = 8;

/**
 * The recent list with `dir` first, then the folder just left, then the others; the home folder and folders that no
 * longer exist are dropped, duplicates removed, at most MAX_RECENT kept.
 */
export function withRecentDir(list: string[] | undefined, dir: string, previous?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const folder of [dir, previous ?? '', ...(list ?? [])]) {
    const d = projectFolder(folder); // a worktree is listed as its project
    if (!d || seen.has(d) || d === os.homedir()) continue;
    seen.add(d);
    try {
      // (one on another machine cannot be looked at here)
      if (onMachine(d) || fs.statSync(d).isDirectory()) out.push(d);
    } catch {
      /* gone */
    }
  }
  return out.slice(0, MAX_RECENT);
}

/** The mods section of a stored config over the defaults: an older file has none of it, a hand-edited one part of it. */
function modsSection(d: AppConfig['mods'], raw: unknown): AppConfig['mods'] {
  const m = isRecord(raw) ? raw : {};
  const layout = isRecord(m.layout) ? m.layout : {};
  const looks = isRecord(layout.looks) ? layout.looks : {};
  const ref = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  // Themes were removed: a stored `theme` is dropped and never applied.
  const kept: Record<string, unknown> = { ...layout };
  delete kept.theme;
  // A mods section with neither `approved` nor `theme` is from before 0.10, when looks had switches: `approved` stays
  // missing and the mods code migrates it on start (both fields came in 0.10).
  const legacy = isRecord(raw) && !('approved' in m) && !('theme' in layout);
  return {
    ...d,
    ...m,
    approved: legacy ? undefined : isRecord(m.approved) ? m.approved : {},
    layout: { ...d.layout, ...kept, looks: { conversation: ref(looks.conversation), composer: ref(looks.composer) } },
  } as AppConfig['mods'];
}

function normalizeOllamaHost(host: string): string {
  let h = host.trim();
  if (!/^https?:\/\//.test(h)) h = `http://${h}`;
  return h.replace(/\/+$/, '') + '/v1';
}

/**
 * <userData>/config.json. Electron is loaded here only, and lazily, so the command-line tool (which runs without the
 * app) can use the rest of this file; it passes the path itself.
 */
export function configPath(): string {
  const { app } = require('electron') as typeof import('electron');
  return path.join(app.getPath('userData'), 'config.json');
}

/** Maps a stored mode (any version) to a current one. */
export function migrateMode(raw: unknown, autoApprove: unknown, schemaVersion: number): PermissionMode {
  let mode = typeof raw === 'string' ? raw : autoApprove ? 'bypass' : 'ask';
  if (mode === 'readonly') mode = 'plan';
  if (schemaVersion < SCHEMA_VERSION && mode === 'auto') mode = 'bypass'; // "auto" used to mean "run everything"
  return isPermissionMode(mode) ? mode : 'ask';
}

/** config.json on its own, before any settings.json layer. */
function storedConfig(): AppConfig {
  return readStoredConfig(configPath());
}

/** A config.json file over the defaults and any bundled defaults (those alone when it is missing or unreadable). */
export function readStoredConfig(file: string): AppConfig {
  const d = baseConfig();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AppConfig> & { schemaVersion?: number; autoApprove?: unknown };
    const version = Number(raw.schemaVersion) || 1;
    // The flag files from before permissionMode had: read to migrate the mode, never kept
    const autoApprove = raw.autoApprove;
    delete raw.schemaVersion;
    delete raw.autoApprove;
    // Global permission rules come from the user's settings.json only, never from config.json
    delete raw.permissions;
    // …and what is changed of the system prompt from the settings files and ~/.silo-harness/prompts
    delete raw.prompt;
    // So do turning the audit log off, how long things are kept and where telemetry goes: nothing in the window does any of it
    delete raw.audit;
    delete raw.retention;
    delete raw.telemetry;
    // These are a session's own (Session.folders): from here every session would work in them
    delete raw.folders;
    return normalizeConfig({
      ...d,
      ...raw,
      // A mode equal to the bundled one is not stored (see saveConfig): it falls back to the base, unless the old flag says bypass.
      permissionMode: migrateMode(raw.permissionMode ?? (autoApprove ? undefined : d.permissionMode), autoApprove, version),
      // Settings files written before generated titles existed have no flag: on by default.
      autoTitles: raw.autoTitles ?? d.autoTitles,
      ...(raw.keychain === false ? { keychain: false } : {}),
      autoCompact: raw.autoCompact ?? d.autoCompact,
      notifications: raw.notifications ?? d.notifications,
      allowRules: normalizeAllowRules(raw.allowRules),
      skillTools: isRecord(raw.skillTools) ? Object.fromEntries(Object.entries(raw.skillTools).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((r) => typeof r === 'string'))) : undefined,
      worktreeSetup: isRecord(raw.worktreeSetup) ? Object.fromEntries(Object.entries(raw.worktreeSetup).filter((e): e is [string, string] => typeof e[1] === 'string')) : undefined,
      flowsTrusted: agreedHashes(raw.flowsTrusted),
      casesTrusted: agreedHashes(raw.casesTrusted),
      overPlugins: Array.isArray(raw.overPlugins) ? raw.overPlugins.filter((p): p is string => typeof p === 'string') : undefined,
      recentDirs: Array.isArray(raw.recentDirs) ? raw.recentDirs.filter((d): d is string => typeof d === 'string') : [],
      mcpServers: { ...d.mcpServers, ...(isRecord(raw.mcpServers) ? raw.mcpServers : {}) },
      mcpTrusted: raw.mcpTrusted && typeof raw.mcpTrusted === 'object' && !Array.isArray(raw.mcpTrusted) ? raw.mcpTrusted : {},
      mcpTrustedEntries: isRecord(raw.mcpTrustedEntries) ? (raw.mcpTrustedEntries as Record<string, Record<string, string>>) : {},
      mcpProjectValues: isRecord(raw.mcpProjectValues) ? (raw.mcpProjectValues as Record<string, Record<string, Record<string, string>>>) : {},
      mcpPluginsOff: Array.isArray(raw.mcpPluginsOff) ? raw.mcpPluginsOff.filter((n): n is string => typeof n === 'string') : undefined,
      ollama: { ...d.ollama, ...(raw.ollama ?? {}) },
      portkey: { ...d.portkey, ...(raw.portkey ?? {}) },
      // Sections added after 0.1: an older file has none of them, a hand-edited one may have part of one.
      mods: modsSection(d.mods, raw.mods),
      remote: { ...d.remote, ...(isRecord(raw.remote) ? raw.remote : {}) },
      settingsTrusted: isRecord(raw.settingsTrusted) ? (raw.settingsTrusted as Record<string, string>) : {},
      ...(isRecord(raw.settingsApproved) ? { settingsApproved: approvedFiles(raw.settingsApproved) } : {}),
      dreaming: { ...d.dreaming, ...(isRecord(raw.dreaming) ? raw.dreaming : {}) },
      // Named providers are kept as written, even a broken one: resolving reports what is wrong with it. A bundled
      // entry stays underneath, so config.json's entry of the same name changes only the fields it sets.
      providers: mergeProviders(d.providers, raw.providers),
      browser: normalizeBrowser({ ...d.browser, ...(isRecord(raw.browser) ? raw.browser : {}) }),
      autoMode: normalizeAutoMode({ ...d.autoMode, ...(isRecord(raw.autoMode) ? raw.autoMode : {}) }),
      subagents: { ...d.subagents, ...(isRecord(raw.subagents) ? raw.subagents : {}) } as AppConfig['subagents'],
    });
  } catch {
    return d;
  }
}

/**
 * config.json with the user's settings.json and then the project's (when trusted) applied over it, at launch.
 * Afterwards setup.ts recomputes the layer; saveConfig restores the fields a file owns before writing,
 * so neither the Settings panel nor a recompute can bake an override into config.json.
 */
export function loadConfig(): AppConfig {
  return withWorkDir(normalizeConfig(applySettings(storedConfig())));
}

/**
 * The Silo folder (~/Documents/Silo) is made if it is missing, and a session never starts in the bare home folder:
 * the old default, a folder that is gone, or none becomes the Silo folder. A folder the user chose stays.
 */
export function withWorkDir(cfg: AppConfig): AppConfig {
  const silo = defaultWorkDir();
  try {
    fs.mkdirSync(silo, { recursive: true });
  } catch (err) {
    console.warn('[config] could not make the Silo folder:', err instanceof Error ? err.message : String(err));
    return cfg;
  }
  const dir = cfg.workingDirectory;
  let usable = false;
  try {
    usable = Boolean(dir) && path.resolve(dir) !== os.homedir() && (!!onMachine(dir) || fs.statSync(dir).isDirectory());
  } catch {
    usable = false;
  }
  if (!usable) return { ...cfg, workingDirectory: silo };
  // The last session worked in a git worktree: the app opens in its project (when it is still there)
  const project = projectFolder(dir);
  return project !== dir && fs.existsSync(project) ? { ...cfg, workingDirectory: project } : cfg;
}

// The dreaming defaults (src/shared is types only: both builds compile it). The tool names and the id pattern are in
// tools/proposals.ts; the window keeps a copy in src/renderer/pages/dreaming.ts, and test/dreaming.js checks they agree.
export const DEFAULT_DREAMING: DreamingConfig = { daily: false, time: '03:00', mode: 'approve', skills: true, mods: true, memory: true };

/** "HH:MM" (24-hour) for a time of day: "3:00" and "03:00" are fine, anything else is not. */
export const TIME_OF_DAY_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** The dreaming section over the defaults, each field checked: a hand-edited or older file may have any of it. */
export function normalizeDreaming(raw: unknown): DreamingConfig {
  const d = DEFAULT_DREAMING;
  const r = isRecord(raw) ? raw : {};
  const t = typeof r.time === 'string' ? TIME_OF_DAY_RE.exec(r.time.trim()) : null;
  const bool = (v: unknown, dflt: boolean) => (typeof v === 'boolean' ? v : dflt);
  return {
    daily: bool(r.daily, d.daily),
    time: t ? `${t[1].padStart(2, '0')}:${t[2]}` : d.time,
    mode: r.mode === 'auto' || r.mode === 'plan' || r.mode === 'approve' ? r.mode : d.mode,
    skills: bool(r.skills, d.skills),
    mods: bool(r.mods, d.mods),
    memory: bool(r.memory, d.memory),
  };
}

/** The browser section over its defaults: a file from before the Browser pane had a profile of its own has none. */
export function normalizeBrowser(raw: unknown): BrowserConfig {
  const r = isRecord(raw) ? raw : {};
  const list = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim()))] : []);
  return {
    keepCookies: typeof r.keepCookies === 'boolean' ? r.keepCookies : true,
    downloadsDir: typeof r.downloadsDir === 'string' ? r.downloadsDir.trim() : '',
    openChatLinksInPane: r.openChatLinksInPane === true,
    alwaysAllowed: list(r.alwaysAllowed),
    sensitive: list(r.sensitive),
    exempt: list(r.exempt),
  };
}

/** autoMode as stored or hand-edited, over the defaults: free text, a list of rules, a model reference. */
export function normalizeAutoMode(raw: unknown): AutoModeConfig {
  const r = isRecord(raw) ? raw : {};
  return {
    environment: typeof r.environment === 'string' ? r.environment.trim() : '',
    allow: Array.isArray(r.allow) ? [...new Set(r.allow.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim()))] : [],
    model: typeof r.model === 'string' ? r.model.trim() : '',
    learn: r.learn !== false,
  };
}

/**
 * Every project's saved rules in today's shape: the shape before 0.16 (programs, edits, mcp) read as the same rules
 * (Bash(git:*), Edit, mcp__server), anything that is not a rules object dropped.
 */
export function normalizeAllowRules(raw: unknown): Record<string, StoredRules> {
  const out: Record<string, StoredRules> = {};
  if (!isRecord(raw)) return out;
  for (const [cwd, r] of Object.entries(raw)) {
    const n = isRecord(r) ? normalizeStoredRules(r as StoredRules) : undefined;
    if (n) out[cwd] = n;
  }
  return out;
}

/** A known permissionMode (else ask), and autoTitles a boolean (default on). */
export function normalizeConfig(cfg: AppConfig): AppConfig {
  const mode: PermissionMode = isPermissionMode(cfg.permissionMode) ? cfg.permissionMode : 'ask';
  return { ...cfg, permissionMode: mode, autoTitles: cfg.autoTitles !== false, toolActivity: cfg.toolActivity === 'all' ? 'all' : 'summary', thinking: cfg.thinking === 'off' ? 'off' : 'auto', dreaming: normalizeDreaming(cfg.dreaming), providers: isRecord(cfg.providers) ? cfg.providers : {}, browser: normalizeBrowser(cfg.browser), autoMode: normalizeAutoMode(cfg.autoMode), subagents: { ...subagentLimits(cfg), ...(subagentMode(cfg) ? { mode: subagentMode(cfg) } : {}) } };
}

export function saveConfig(cfg: AppConfig): void {
  // Values the bundle defines and the user has not changed stay out of the file, or a later bundle could not reach this install.
  const bundle = bundledDefaults();
  // The old autoApprove flag is never written: only an old file's one-time migration reads it (readStoredConfig), and a
  // stray one would turn a mode that is not stored into bypass at the next launch.
  const { autoApprove: _flag, ...owned } = withoutSettings(cfg) as AppConfig & { autoApprove?: unknown };
  const stored = Object.keys(bundle).length ? (withoutBundled(owned as unknown as Record<string, unknown>, bundle as Record<string, unknown>) as unknown as AppConfig) : owned;
  // Owner-only: it may hold a key (the gateway's, a provider's) saved in Settings → Models
  writeJsonAtomic(configPath(), { ...stored, schemaVersion: SCHEMA_VERSION }, { mode: 0o600, space: 2 });
}

// What plugins set is held against these (plugin-settings.ts)
useDefaults(baseConfig, normalizeConfig);
