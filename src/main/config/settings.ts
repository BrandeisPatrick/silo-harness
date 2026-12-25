// A Claude Code-style settings.json layer over the GUI's config.json.
//
//   <configDir>/settings.json                     user scope, always applied
//   <workingDirectory>/.silo-harness/settings.json   project scope (.open-harness/ when only that one is there), wins over user, applied only once trusted
//
//   <system folder>/managed-settings.json   an organisation's, which only an administrator writes (managed-file.ts), over all
//
// Precedence: defaults < config.json < user settings.json < project settings.json < managed settings.
//
// A project file comes with whatever repository was cloned, so it is not applied until the user approves its exact
// content (config.settingsTrusted[cwd] holds the SHA-256 of what was approved); an edit withdraws the approval, the
// same way a project's .mcp.json servers stay off until enabled. Until then it is read and described, and only its ask
// and deny rules hold: they tighten and nothing else (AppConfig.permissions.project, never stored).
//
// Every value is validated against its field; a bad one is skipped and reported, the rest of the file still applies.
// `env` is applied to process.env before the file's strings are expanded (`${VAR}`, `${VAR:-default}`), and every
// recompute first restores the variables an earlier recompute set, so one project's variables never outlive it. The
// `network` block goes to platform/network.ts and into the same variables (HTTPS_PROXY, …), last, so that it wins.
//
// The app has one config, for the project on screen. A session that works in another project gets its own from configIn():
// the same, without what the project on screen sets and with what its own project sets, variables included.
//
// Fields a file sets are owned by it: withoutSettings() puts them back to their stored values before config.json is
// written, so an override, or a secret, is never baked into config.json. A change made to an owned field while the
// app runs lives in memory until the next recompute applies the file again.
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig, FileRules, PermissionMode } from '../../shared/types';
import type { ProjectChanges, SettingsFileInfo, SettingsInfo } from '../../shared/settings-info';
import { expandEnvRefs, isRecord, keychainName, keychainProblem, networkEnv, secretValue, useNetwork, withEnv } from '../platform';
import { letShorter, type Managed, readManagedSettings, withManaged, withoutManaged } from './managed';
import { policy } from './policy';
import { projectChanges } from './project-changes';
import { analyse, contentHash, getPath, projectSettingsPath, type Scope, setPath, stampOf, trustKey, userSettingsPath } from './settings-file';

export { checkSetting, contentHash, projectSettingsPath, SECRET_FIELDS, settableFields, settingsSchema, trustKey, userSettingsPath, validatePrices } from './settings-file';

export interface LayerOptions {
  /** Default: userSettingsPath() at each read */
  userFile?: string;
}

/**
 * The settings.json layer: what the files set, which fields they own, the stored values of those fields and the
 * environment variables they changed. One instance serves the app (`settingsLayer`); tests make their own.
 */
/** Which file set a variable; 'keychain': yours, with the value kept in the macOS Keychain */
export type EnvOwner = Scope | 'keychain';

/** `cfg` with the ask and deny rules of its project's own file (none: without any it had) */
function withProjectRules(cfg: AppConfig, project?: FileRules['project']): AppConfig {
  if (!project && !cfg.permissions?.project) return cfg;
  const { project: _was, ...lists } = cfg.permissions ?? {};
  return { ...cfg, permissions: project ? { ...lists, project } : Object.keys(lists).length ? lists : undefined };
}

/** A check of the settings beside the whole config; `beside`: the line is of a file of yours next to settings.json; `managed`: of an organisation's */
type LayerCheck = (cfg: AppConfig) => { key: string; message: string; beside?: true; managed?: true }[];

/** The longest file kept as it was approved, to compare the next one with */
const APPROVED_TEXT = 64 * 1024;

/** The provider addresses you said yes to for a project's file of this content; undefined: all (approved before they were asked for) */
const addressesFor = (cfg: AppConfig, key: string) => (hash: string): readonly string[] | undefined => cfg.settingsApproved?.[key]?.addresses ?? (cfg.settingsTrusted?.[key] === hash ? undefined : []);

export class SettingsLayer {
  /** The config without the layer: owned fields hold the values config.json keeps for them */
  private baseline: AppConfig | null = null;
  private ownedBy: Record<string, Scope> = {};
  private fileInfo: SettingsFileInfo[] = [];
  /** Variables a file set, with the value each had before any file touched it (undefined: it did not exist) */
  private envSaved = new Map<string, string | undefined>();
  /** Which file set each variable (names only): a key from a variable no file set comes from the shell */
  private envBy: Record<string, EnvOwner> = {};
  private cwd = '';
  /** What the user's file sets, by path */
  private userValues = new Map<string, unknown>();
  /** The variables the project on screen set, with the value each had without it */
  private projectEnv = new Map<string, string | undefined>();
  /** The content of the project file that is applied ('' for none) */
  private projectHash = '';
  /**
   * Per folder that is not on screen: what a project sets, as it stood when the folder left the screen (a setting changed
   * in the window since must not fall back to the file's while a session goes on there)
   */
  private readonly left = new Map<string, { hash: string; values: Map<string, unknown> }>();
  /** configIn's last answer per folder, good while the config and the file are the same */
  private readonly others = new Map<string, { from: AppConfig; stamp: string; cfg: AppConfig }>();
  /** What an organisation's files set, as of the last recompute (which fields are theirs is known then too) */
  private managed: Managed | null = null;
  /** The last mode that was asked for and is not one they allow: a session that may have worked in it is told */
  private dropped: PermissionMode | null = null;

  /** Checks your file's values, and an organisation's, beside the whole config (addCheck) */
  private readonly checks: LayerCheck[] = [];

  constructor(private readonly opts: LayerOptions = {}) {}

  /**
   * A check of values that depend on the rest of the config: a model of a provider that must be there and have its key
   * (providers/purpose.ts), or of files of yours beside settings.json (`beside`: agent/prompt-changes.ts). info() asks
   * it each time, since that can change without the file.
   */
  addCheck(check: LayerCheck): () => void {
    this.checks.push(check);
    return () => void this.checks.splice(this.checks.indexOf(check), 1);
  }

  userFile(): string {
    return this.opts.userFile ?? userSettingsPath();
  }

  /** The project file of a folder (default: the folder of the last recompute). */
  projectFile(cwd = this.cwd): string {
    return projectSettingsPath(cwd);
  }

  /** What your own file sets at a path, whatever a project's puts over it. */
  yours(p: string): unknown {
    return this.userValues.get(p);
  }

  /** The folder the layer was last computed for. */
  folder(): string {
    return this.cwd;
  }

  /** At launch: config.json as stored, with the files applied. The user file's workingDirectory applies here only. */
  load(fromDisk: AppConfig): AppConfig {
    this.baseline = null;
    this.ownedBy = {};
    this.left.clear();
    return this.compute(fromDisk, true);
  }

  /**
   * The current config with owned fields put back to their stored values and the files applied again for its
   * folder. Non-owned fields keep whatever they hold now.
   */
  recompute(current: AppConfig): AppConfig {
    return this.compute(current, false);
  }

  /**
   * `current` for a session in the folder `cwd`. The project on screen: `current` itself. Any other: what the project on
   * screen sets is taken out again, and what that folder's own project file sets is put in, once its content is trusted;
   * its variables go with the config (envOf). `finish`: the last step before that (normalizeConfig).
   */
  configIn(current: AppConfig, cwd: string, finish: (cfg: AppConfig) => AppConfig = (c) => c): AppConfig {
    const key = trustKey(cwd);
    if (!this.baseline || key === this.cwd) return current;
    const file = this.projectFile(key);
    const stamp = stampOf(file);
    const known = this.others.get(key);
    if (known && known.from === current && known.stamp === stamp) return known.cfg;

    const env: NodeJS.ProcessEnv = { ...process.env };
    let ownEnv = this.projectEnv.size > 0;
    for (const [name, was] of this.projectEnv) {
      if (was === undefined) delete env[name];
      else env[name] = was;
    }
    const applyEnv = (entries: [string, string][]) => {
      for (const [name, v] of entries) env[name] = expandEnvRefs(v, env);
      ownEnv ||= entries.length > 0;
    };
    const values = this.ownValues();
    let own = current;
    for (const [p, value] of values) own = setPath(own, p, value);

    const trustedHash = current.settingsTrusted?.[key];
    const project = path.resolve(file) !== path.resolve(this.userFile()) ? analyse(file, { own, trustedHash, addresses: addressesFor(current, key), env, applyEnv, willApply: (hash) => hash === trustedHash }) : null;
    const applied = project?.info.applied ? project.values : [];
    // (what an organisation sets is not the project's to set)
    for (const { path: p, value } of applied) if (!this.managed?.values.has(p)) values.set(p, value);
    const left = this.left.get(key);
    if (left?.hash === (project?.info.applied ? trustedHash : '')) for (const [p, value] of left.values) if (values.has(p)) values.set(p, value);

    let cfg = withProjectRules(current, project?.rules);
    for (const [p, value] of values) cfg = setPath(cfg, p, value);
    if (ownEnv) for (const [name] of this.managed?.env ?? []) env[name] = process.env[name];
    cfg = this.hold(cfg);
    if (cfg !== current) cfg = finish(cfg);
    if (ownEnv) cfg = withEnv(cfg, env);
    this.others.set(key, { from: current, stamp, cfg });
    return cfg;
  }

  /** `cfg` with what an organisation holds put back, whatever changed it: every config the app or a session gets went through here */
  hold(cfg: AppConfig): AppConfig {
    const out = withManaged(cfg, (this.managed ??= readManagedSettings()));
    if (out.permissionMode !== cfg.permissionMode) this.dropped = cfg.permissionMode;
    return out;
  }

  /** The app is in this mode now: when it is not the one that came instead, somebody chose it, and there is nothing to tell */
  chose(mode: PermissionMode): void {
    if (this.dropped && mode !== policy.mode(this.dropped)) this.dropped = null;
  }

  droppedMode(): PermissionMode | null {
    return this.dropped;
  }

  /** What holds without the project on screen, for each field it sets */
  private ownValues(): Map<string, unknown> {
    const values = new Map<string, unknown>();
    for (const [p, scope] of Object.entries(this.ownedBy)) if (scope === 'project') values.set(p, this.userValues.has(p) ? this.userValues.get(p) : getPath(this.baseline!, p));
    return values;
  }

  /** What the settings.json of the project on screen would change as it is on disk now; null when there is none to apply. */
  projectChanges(current: AppConfig): ProjectChanges | null {
    const file = this.projectFile();
    if (!this.baseline || path.resolve(file) === path.resolve(this.userFile())) return null;
    let own = current;
    for (const [p, value] of this.ownValues()) own = setPath(own, p, value);
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const [name, was] of this.projectEnv) {
      if (was === undefined) delete env[name];
      else env[name] = was;
    }
    /** (nothing is applied: only what the file would come to) */
    const read = (text?: string) => {
      const theirs = { ...env };
      const applyEnv = (entries: [string, string][]) => entries.forEach(([name, v]) => (theirs[name] = expandEnvRefs(v, theirs)));
      return analyse(file, { own, addresses: addressesFor(current, this.cwd), preview: { text }, env: theirs, applyEnv, willApply: () => false });
    };
    const next = read();
    if (!next.info.exists || next.info.error) return null;
    const text = current.settingsApproved?.[this.cwd]?.text;
    return projectChanges({ file, own, next, prior: text === undefined ? null : read(text), hasEnv: (name) => env[name] !== undefined });
  }

  private compute(current: AppConfig, launch: boolean): AppConfig {
    const base = structuredClone(this.withoutSettings(current));
    const from = { cwd: this.baseline ? this.cwd : '', hash: this.projectHash, values: new Map(Object.keys(this.ownedBy).filter((p) => this.ownedBy[p] === 'project').map((p) => [p, getPath(current, p)] as const)) };
    this.restoreEnv();
    this.ownedBy = {};
    this.envBy = {};
    this.projectEnv.clear();
    this.others.clear();
    const notGiven: { key: string; message: string }[] = [];
    const applyEnvOf = (scope: Scope) => (entries: [string, string][]) => {
      for (const [name, v] of entries) {
        // Only your own file may name a key of the Keychain: a project's would get it into its commands
        const kept = scope !== 'project' && keychainName(v) !== null;
        const problem = kept ? keychainProblem(v) : null;
        if (problem) {
          notGiven.push({ key: `env.${name}`, message: problem });
          continue;
        }
        if (scope === 'project' && !this.projectEnv.has(name)) this.projectEnv.set(name, process.env[name]);
        if (!this.envSaved.has(name)) this.envSaved.set(name, process.env[name]);
        process.env[name] = kept ? secretValue(v) : expandEnvRefs(v);
        this.envBy[name] = kept ? 'keychain' : scope;
      }
    };

    const userFile = this.userFile();
    const user = analyse(userFile, { applyEnv: applyEnvOf('user'), willApply: () => true });
    user.info.invalid.push(...notGiven.splice(0));
    let cfg: AppConfig = base;
    this.userValues = new Map(user.values.map((v) => [v.path, v.value]));
    for (const { path: p, value } of user.values) {
      cfg = setPath(cfg, p, value);
      this.ownedBy[p] = 'user';
    }
    const opens = launch && (readManagedSettings().workingDirectory ?? user.workingDirectory);
    if (opens) cfg = { ...cfg, workingDirectory: opens };

    this.cwd = trustKey(cfg.workingDirectory);
    if (from.cwd && from.cwd !== this.cwd) this.left.set(from.cwd, { hash: from.hash, values: from.values });
    this.left.delete(this.cwd);
    this.projectHash = '';
    const files = [user.info];
    const projectFile = this.projectFile();
    // A user file whose workingDirectory is its own config folder's parent would otherwise be read twice.
    if (path.resolve(projectFile) !== path.resolve(userFile)) {
      const trustedHash = (cfg.settingsTrusted ?? {})[this.cwd];
      const project = analyse(projectFile, { own: cfg, trustedHash, addresses: addressesFor(cfg, this.cwd), applyEnv: applyEnvOf('project'), willApply: (hash) => trustedHash === hash });
      if (project.info.applied) {
        this.projectHash = trustedHash ?? '';
        for (const { path: p, value } of project.values) {
          cfg = setPath(cfg, p, value);
          this.ownedBy[p] = 'project';
        }
      }
      cfg = withProjectRules(cfg, project.rules);
      files.push(project.info);
    }
    // Last, so that nothing said before it counts
    const managed = (this.managed = letShorter(readManagedSettings(applyEnvOf('managed')), this.userValues));
    if (policy.why('mode', cfg.permissionMode)) this.dropped = cfg.permissionMode;
    cfg = withManaged(cfg, managed, true);
    for (const p of managed.values.keys()) this.ownedBy[p] = 'managed';
    managed.problems.push(...notGiven.splice(0).map((n) => ({ file: managed.from.at(-1)!.path, ...n })));
    this.fileInfo = files;
    this.baseline = base;
    // `network` wins over the variables, and every program the app starts gets it as those. (A project sets neither.)
    for (const [name, value] of Object.entries(networkEnv(cfg.network))) {
      if (!this.envSaved.has(name)) this.envSaved.set(name, process.env[name]);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    useNetwork(cfg.network, this.ownedBy['network.offline'] === 'managed' ? "your organisation's settings" : undefined);
    return cfg;
  }

  /** Puts every variable a file set back to what it was before. */
  restoreEnv(): void {
    for (const [name, prev] of this.envSaved) {
      if (prev === undefined) delete process.env[name];
      else process.env[name] = prev;
    }
    this.envSaved.clear();
  }

  /**
   * `current` with every owned field put back to its stored value: what config.json may hold. Returns `current`
   * itself when nothing is owned.
   */
  withoutSettings(current: AppConfig): AppConfig {
    const baseline = this.baseline;
    const paths = Object.keys(this.ownedBy);
    let out = withoutManaged(withProjectRules(current), this.managed, (p) => baseline && getPath(baseline, p));
    if (!baseline || !paths.length) return out;
    for (const p of paths) out = setPath(out, p, getPath(baseline, p));
    return out;
  }

  /**
   * `current` with the project file of its folder approved (or the approval removed). `shown`: the content the user was
   * shown, which it must still be, and the provider addresses they said yes to; without it, as it is on disk now and none.
   */
  withTrust(current: AppConfig, trust: boolean, shown?: { hash: string; addresses: string[] }): AppConfig {
    const key = trustKey(current.workingDirectory);
    const trusted = { ...(current.settingsTrusted ?? {}) };
    const approved = { ...(current.settingsApproved ?? {}) };
    if (!trust) {
      delete trusted[key];
      delete approved[key];
      return { ...current, settingsTrusted: trusted, settingsApproved: approved };
    }
    const file = projectSettingsPath(key);
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      throw new Error(`This project has no settings file (${file}).`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (!isRecord(parsed)) throw new Error(`${file} is not a JSON object; fix it before approving it.`);
    const hash = contentHash(raw);
    if (shown && shown.hash !== hash) throw new Error('The file changed while you were reading. Look at what it changes again.');
    // Approved before addresses had a question of their own: what it brought then stays
    const before = addressesFor(current, key)(hash) ?? (this.fileInfo.find((f) => f.scope === 'project' && f.hash === hash)?.addresses ?? []).map((a) => a.origin);
    trusted[key] = hash;
    approved[key] = { ...(raw.length <= APPROVED_TEXT ? { text: raw } : {}), addresses: [...new Set([...before, ...(shown?.addresses ?? [])])] };
    return { ...current, settingsTrusted: trusted, settingsApproved: approved };
  }

  /** The files and the fields they own. Keys only, never a value. `now`: the config the values stand in, for the checks that need all of it. */
  info(now?: AppConfig): SettingsInfo {
    const found = (now ? this.checks.flatMap((check) => check(now)) : []).map(({ key, message, beside, managed }) => ({ of: managed ? 'managed' : beside ? 'user' : this.ownedBy[key], line: { key, message } }));
    const of = (owner: Scope) => found.filter((f) => f.of === owner).map((f) => f.line);
    const more = of('user');
    return { files: this.fileInfo.map((f) => ({ ...f, ...(f.addresses ? { addresses: f.addresses.map((a) => ({ ...a })) } : {}), keys: [...f.keys], invalid: [...f.invalid, ...(f.scope === 'user' ? more : [])].map((i) => ({ ...i })) })), owned: { ...this.ownedBy }, ...this.managedInfo(of('managed')) };
  }

  private managedInfo(more: { key: string; message: string }[]): Pick<SettingsInfo, 'managed'> {
    const info = policy.info();
    if (!info) return {};
    const { lists, problems, from } = this.managed ?? { lists: new Map(), problems: [], from: [] };
    const fileOf = (key: string) => [...from].reverse().find((f) => getPath(f.data as unknown as AppConfig, key) !== undefined)?.path ?? info.path;
    return { managed: { ...info, problems: [...info.problems, ...problems, ...more.map((p) => ({ file: fileOf(p.key), ...p }))], ...(lists.size ? { lists: Object.fromEntries(lists) } : {}) } };
  }

  /** Which file set each variable of an env block now (names only, never a value). */
  envOwners(): Record<string, EnvOwner> {
    return { ...this.envBy };
  }

  /** Field paths owned now, e.g. ["portkey.model"]. */
  owned(): string[] {
    return Object.keys(this.ownedBy);
  }
}

/** The app's layer: config.ts loads and saves through it, setup.ts recomputes it. */
export const settingsLayer = new SettingsLayer();

/** config.json as stored, with the settings files applied (launch). */
export function applySettings(fromDisk: AppConfig): AppConfig {
  return settingsLayer.load(fromDisk);
}

/** What config.json may hold for `current`: owned fields restored. */
export function withoutSettings(current: AppConfig): AppConfig {
  return settingsLayer.withoutSettings(current);
}
