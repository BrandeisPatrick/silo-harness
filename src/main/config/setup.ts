// Feature: Settings. Keeps the settings.json layer (settings.ts) current while the app runs and answers the
// Settings page: which files are in play, whether the project's is trusted, which fields they own, facts about the app.
//
// The layer is recomputed when the folder changes, when either file changes on disk, when trust changes and on
// settings.reload. A recompute takes the app's config as it is at that moment, so a change made a moment ago to a
// field no file owns survives; the result becomes the app's config through app.updateConfig, whose save goes through
// withoutSettings, so an owned value never reaches config.json.
import { app as electronApp, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../../shared/types';
import type { AppInfo, SettingsInfo } from '../../shared/settings-info';
import type { App, AuditService } from '../app';
import { claudeCopies } from './claude-copy';
import { claudeHome } from './claude-settings';
import { normalizeConfig } from './config';
import type { PartNow } from '../../shared/parts';
import { count, projectSays, whose } from '../parts';
import { modeWords, normalizeStoredRules, storedLists } from '../permissions';
import { editUserSettings } from '../providers';
import type { SettingsFilesService } from '../app';
import { configDir, editJsonFile, folderNamed, forgetKeychain, isRecord, mustBeHere, projectFolder, readJson } from '../platform';
import { envChanges } from './env-changes';
import { LOOK_MS, policy } from './policy';
import { pluginsOn, projectFolders } from '../workspace';
import { backToPlugin } from './plugin-settings';
import { projectForm, putFields, whyNot } from './project-form';
import { settingsLayer, type SettingsLayer } from './settings';
import { contentHash, stampOf, trustKey } from './settings-file';

/** The folders of yours that Settings → Agents, Skills, Flows, Mods and Plugins open */
const LISTS = new Set<string>(['skills', 'agents', 'flows', 'mods', 'plugins']);

export interface SettingsServiceOptions {
  /** Default: the app's layer, the one config.ts loads and saves through */
  layer?: SettingsLayer;
  /** How often the files are polled for changes (ms). fs.watchFile also sees files that do not exist yet. */
  pollMs?: number;
  /** Quiet time after a change on disk before the layer is recomputed (ms) */
  debounceMs?: number;
  /** Opens a file or folder with the system (default: Electron's shell.openPath) */
  openPath?: (p: string) => Promise<string>;
}

export interface SettingsHandle {
  recompute(): SettingsInfo;
  dispose(): void;
}

/** The running feature's recompute, for a change the app itself made to your settings.json (providers/setup.ts) */
let recomputeNow: (() => SettingsInfo) | null = null;

/** Reads the settings files again at once and applies them; false when the settings feature is not running. */
export function reloadSettingsNow(): boolean {
  if (!recomputeNow) return false;
  recomputeNow();
  return true;
}

/** Order-insensitive deep equality of two JSON-like values. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Electron's shell, or null under plain Node (the headless suites), where require('electron') is a path string. */
const electronShell = (): typeof shell | null => (shell && typeof shell.openPath === 'function' ? shell : null);

export function setupSettings(app: App, opts: SettingsServiceOptions = {}): SettingsHandle {
  const layer = opts.layer ?? settingsLayer;
  const pollMs = opts.pollMs ?? 500;
  const debounceMs = opts.debounceMs ?? 150;
  const openPath =
    opts.openPath ??
    (async (p: string) => {
      const sh = electronShell();
      if (!sh) throw new Error('Opening files needs the app window.');
      return sh.openPath(p);
    });

  const watched = new Map<string, () => void>();
  let timer: NodeJS.Timeout | null = null;
  let disposed = false;
  const reported = new Set<string>();

  const onDisk = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      // (the silo command writes the file when it changes a key the Keychain has)
      forgetKeychain();
      if (!disposed) recompute();
    }, debounceMs);
  };
  // An organisation's files: looked at by what is asked of them at every step anyway, so here only for what is running
  policy.refresh();
  const offPolicy = [
    policy.onChange(() => void recompute(), true),
    // (which hooks, modes and features there are may have changed with no field of the config)
    policy.onChange(() => {
      app.push('settings:changed', layer.info());
      app.push('config:changed', app.windowConfig());
    }),
  ];
  const managed = setInterval(() => policy.refresh(), opts.pollMs ? pollMs * 4 : LOOK_MS);
  managed.unref?.();

  /** Watches exactly the user file, the current folder's project file, Claude Code's and those of the plugins that are on (their words for the prompt too). */
  const syncWatches = () => {
    const want = new Set([layer.userFile(), layer.projectFile(), ...layer.claudeFiles(), ...pluginsOn().flatMap((p) => [p.pkg.settings ?? [], Object.values(p.pkg.prompts)].flat())].map((f) => path.resolve(f)));
    for (const [file, stop] of watched) {
      if (!want.has(file)) {
        stop();
        watched.delete(file);
      }
    }
    for (const file of want) {
      if (watched.has(file)) continue;
      const listener = (cur: fs.Stats, prev: fs.Stats) => {
        if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size || cur.ino !== prev.ino) onDisk();
      };
      fs.watchFile(file, { interval: pollMs, persistent: false }, listener);
      watched.set(file, () => fs.unwatchFile(file, listener));
      // A change before the watch took its first look is not one to it: looked for once here
      const seen = stampOf(file);
      setTimeout(() => {
        if (watched.has(file) && stampOf(file) !== seen) onDisk();
      }, pollMs * 2).unref?.();
    }
  };

  /** Logs each problem once, so a broken file is visible in the log without repeating on every poll. */
  const report = (info: SettingsInfo) => {
    const lines = info.files.flatMap((f) => [...(f.error ? [`${f.path} ${f.error}`] : []), ...f.invalid.map((i) => `${f.path}: ${i.key}: ${i.message}`)]);
    for (const f of info.claude ?? []) lines.push(...(f.error ? [`${f.path} ${f.error}`] : []), ...f.invalid.map((i) => `${f.path}: ${i.key}: ${i.message}`));
    if (info.managed) lines.push(...(info.managed.stop ? [info.managed.stop] : []), ...info.managed.problems.map((i) => `${i.file}: ${i.key}: ${i.message}`));
    for (const line of lines) {
      if (reported.has(line)) continue;
      reported.add(line);
      console.warn(`[settings] ${line}`);
    }
  };

  /**
   * Recomputes the layer over the app's config (after `change`, if given) and makes the result the app's config.
   * Pushes settings:changed when the files' description or the effective config changed.
   */
  function recompute(change?: (cfg: AppConfig) => AppConfig): SettingsInfo {
    const cur = app.config();
    const before = layer.info(cur);
    const next = normalizeConfig(layer.recompute(change ? change(cur) : cur));
    syncWatches();
    const info = layer.info(next);
    report(info);
    for (const line of envChanges(before, info)) app.service<AuditService>('audit')?.note(line);
    const configChanged = !same(next, cur);
    if (configChanged) app.updateConfig(() => next);
    if (configChanged || !same(info, before)) {
      app.push('settings:changed', info);
      app.parts.changed();
    }
    // The files changed but the config did not (an env block, which fields are owned): the window's resolved
    // providers (key set or not, who owns an entry) may still have changed.
    if (!configChanged && !same(info, before)) app.push('config:changed', app.windowConfig());
    return info;
  }

  // A folder change (from the UI, or following the session brought on screen), a trust change made elsewhere, or a
  // setting of a plugin's that you changed: from now on it is yours.
  // Deferred to a microtask: recomputing inside another updateConfig's listeners would hand the listeners after
  // this one, and the window, the outer change's config after ours.
  let queued = false;
  const offConfig = app.onConfig((next, prev) => {
    if (next.workingDirectory === prev.workingDirectory && same(next.settingsTrusted, prev.settingsTrusted) && !layer.changedPlugin(next)) return;
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!disposed) recompute();
    });
  });

  /** SettingsFilesService: what the pages of Settings write in a file rather than in config.json */
  const edit: SettingsFilesService['edit'] = (scope, mutate, folder = app.config().workingDirectory) => {
    if (scope === 'user') {
      editUserSettings(layer.userFile(), mutate);
      recompute();
      return { file: layer.userFile(), applied: true };
    }
    // (a git worktree's is its project's)
    const key = trustKey(folder);
    const file = layer.projectFile(key);
    // (what was there right before the write, not what was read of it a moment ago: a pull may have brought a line since)
    const { was, now } = editJsonFile(file, mutate, { what: `The settings.json of ${path.basename(key)}`, within: projectFolders(key).root });
    const applied = !was || app.config().settingsTrusted?.[key] === contentHash(was);
    recompute(applied ? (cfg) => layer.withTrust(cfg, true, { hash: contentHash(now), addresses: [] }, folder) : undefined);
    return { file, applied };
  };
  app.provide('settings-files', { edit } satisfies SettingsFilesService);

  const claude = () => claudeCopies(layer, app.config());

  const disposers = [
    offConfig,
    app.rpc.handle('settings.info', () => layer.info(app.config())),
    app.rpc.handle('settings.claudeFound', () => claude().map((c) => c.found)),
    app.rpc.handle('settings.copyClaude', (page, stamp, folder) => {
      mustBeHere(folder, app.config().workingDirectory);
      recompute();
      const copy = claude().find((c) => c.found.page === page);
      if (!copy || copy.found.stamp !== stamp) throw new Error('The files changed while you were reading. Look at what is copied again.');
      if (copy.user.length) edit('user', (data) => copy.user.forEach((change) => change(data)));
      const applied = !copy.project.length || edit('project', (data) => copy.project.forEach((change) => change(data))).applied;
      if (copy.rules.length || copy.mode)
        app.updateConfig((c) => {
          const at = trustKey(c.workingDirectory);
          const was = normalizeStoredRules(c.allowRules?.[at]) ?? {};
          return { ...c, ...(copy.mode ? { permissionMode: copy.mode } : {}), ...(copy.rules.length ? { allowRules: { ...c.allowRules, [at]: { ...was, allow: [...(was.allow ?? []), ...copy.rules] } } } : {}) };
        });
      // (an allow rule and the mode are in no file: Settings reads its lists again)
      app.push('settings:changed', layer.info(app.config()));
      return { found: claude().map((c) => c.found), applied };
    }),
    app.rpc.handle('settings.projectChanges', () => layer.projectChanges(app.config())),
    app.rpc.handle('settings.trustProject', (trust, shown) => recompute((cfg) => layer.withTrust(cfg, Boolean(trust), isRecord(shown) ? { hash: String(shown.hash), addresses: Array.isArray(shown.addresses) ? shown.addresses.map(String) : [] } : undefined))),
    app.rpc.handle('settings.projectForm', () => {
      const key = trustKey(app.config().workingDirectory);
      const theirs = layer.projectRead(app.config(), key);
      if (!theirs) return null;
      let data: unknown = null;
      try {
        data = readJson(layer.projectFile(key));
      } catch {
        /* none, or one that says so itself */
      }
      return projectForm(key, theirs.read(), isRecord(data) ? data : null, theirs.own);
    }),
    app.rpc.handle('settings.saveProject', (values, folder) => {
      if (!isRecord(values)) throw new Error('Nothing to save.');
      const at = folderNamed(folder) ?? app.config().workingDirectory;
      const theirs = layer.projectRead(app.config(), trustKey(at));
      if (!theirs) throw new Error('This folder has no settings of its own: it is where yours are.');
      const { applied } = edit('project', (data) => {
        putFields(data, values);
        const why = whyNot(theirs.read(JSON.stringify(data)), Object.keys(values));
        if (why) throw new Error(why);
      }, at);
      return { applied };
    }),
    app.rpc.handle('settings.usePlugin', (p) => recompute((cfg) => (Object.hasOwn(layer.info().plugins ?? {}, String(p)) ? backToPlugin(cfg, String(p)) : cfg))),
    app.rpc.handle('settings.reload', () => recompute()),
    app.rpc.handle('settings.open', async (scope) => {
      const file = scope === 'project' ? layer.projectFile(trustKey(app.config().workingDirectory)) : layer.userFile();
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '{}\n', { flag: 'wx' });
      }
      const err = await openPath(file);
      if (err) throw new Error(`Could not open ${file}: ${err}`);
    }),
    app.rpc.handle('app.info', () => appInfo(app)),
    app.rpc.handle('app.reveal', async (which) => {
      // skills, agents …: your own folder of them (made when it is not there yet, so the button always opens something)
      const dir = which === 'userData' ? app.userData : which === 'project' ? app.config().workingDirectory : LISTS.has(which) ? path.join(configDir(), which) : configDir();
      fs.mkdirSync(dir, { recursive: true });
      const err = await openPath(dir);
      if (err) throw new Error(`Could not open ${dir}: ${err}`);
    }),
  ];

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (recomputeNow === mine) recomputeNow = null;
    if (timer) clearTimeout(timer);
    clearInterval(managed);
    for (const off of offPolicy) off();
    for (const stop of watched.values()) stop();
    watched.clear();
    for (const d of disposers) d();
  };
  app.onQuit(dispose);

  registerParts(app);
  const mine = () => recompute();
  recomputeNow = mine;

  // config.ts applied the files at launch; this picks up a layer that was not loaded through it and starts the watches.
  recompute();
  return { recompute: () => recompute(), dispose };
}

/** The permission mode with the rules, and the limits, for the Customize page */
function registerParts(app: App): void {
  /** The rules that count: where only the organisation's allow rules do, yours that allow are none */
  const rulesOf = (cwd: string): PartNow & { file: number } => {
    const cfg = app.configIn(cwd);
    const mine = storedLists(cfg.allowRules?.[projectFolder(cwd)]);
    const org = cfg.permissions?.managed;
    const allow = org?.only ? [] : [mine.allow, mine.reasons, mine.programs, mine.mcp, cfg.permissions?.allow];
    const claude = (own: boolean) => (cfg.permissions?.claude ?? []).flatMap((f) => ((f.file === claudeHome()) === own ? [f.ask, f.deny] : []));
    const yours = [...allow, mine.ask, mine.deny, cfg.permissions?.ask, cfg.permissions?.deny, ...claude(true)].reduce((n, l) => n + (l?.length ?? 0), 0);
    const file = (cfg.permissions?.project?.ask?.length ?? 0) + (cfg.permissions?.project?.deny?.length ?? 0) + claude(false).flat().length;
    const theirs = (cfg.permissions?.plugins ?? []).reduce((n, p) => n + (org?.only ? 0 : p.allow.length) + p.ask.length + p.deny.length, 0);
    const its = (org?.files ?? []).reduce((n, f) => n + f.allow.length + f.ask.length + f.deny.length, 0);
    const mode = modeWords(cfg.permissionMode);
    const from = [...whose(app, cwd, 'permissionMode').filter((s) => s !== 'builtin'), ...(yours ? ['user' as const] : []), ...(file ? ['project' as const] : []), ...(theirs ? ['plugin' as const] : []), ...(its ? ['managed' as const] : [])];
    const all = yours + file + theirs + its;
    return { text: `${mode.name}: ${mode.description.charAt(0).toLowerCase()}${mode.description.slice(1)}${all ? `. ${count(all, 'rule')}` : ''}`, from: from.length ? from : undefined, file };
  };
  app.parts.register({
    id: 'permissions',
    name: 'Permissions',
    what: 'What runs by itself and what asks you first.',
    group: 'The agent',
    order: 4,
    opens: { settings: 'permissions' },
    held: { keys: ['policy.allowedModes', 'policy.managedRulesOnly', 'policy.sandboxRequired'] },
    now: rulesOf,
    project(cwd) {
      const { file } = rulesOf(cwd);
      return { text: [projectSays('Sets the mode', 'permissionMode'), file ? count(file, 'stricter rule') : ''].filter(Boolean).join(', '), opens: { form: 'permissions' } };
    },
  });
  app.parts.register({
    id: 'limits',
    name: 'Limits',
    what: 'When a request stops and asks you to go on.',
    group: 'The agent',
    order: 5,
    opens: { settings: 'maxTurns' },
    now(cwd) {
      const cfg = app.configIn(cwd);
      const spend = [cfg.limits?.usd ? `$${cfg.limits.usd}` : '', cfg.limits?.tokens ? count(cfg.limits.tokens, 'token') : ''].filter(Boolean).join(' or ');
      return { text: `${count(cfg.maxTurns, 'model call')} a request, ${spend || 'no spending limit'}`, from: whose(app, cwd, 'maxTurns', 'limits', 'guards') };
    },
    project: () => ({ text: projectSays('Lowers yours', 'maxTurns', 'goalMaxChecks'), opens: { form: 'limits' } }),
  });
}

function appInfo(app: App): AppInfo {
  const ea = electronApp && typeof electronApp.getVersion === 'function' ? electronApp : null;
  let version = ea?.getVersion() ?? '';
  if (!version) {
    try {
      version = String(JSON.parse(fs.readFileSync(path.join(app.appRoot, 'package.json'), 'utf8')).version ?? '');
    } catch {
      /* unknown */
    }
  }
  return {
    name: ea?.getName() ?? 'Silo Harness',
    version,
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    userData: app.userData,
    configDir: configDir(),
  };
}
