// What the Settings page needs to know beyond the config itself: the settings.json files in play, which fields
// they own, and facts about the app. Types only.

import type { PermissionMode } from './permissions';
import type { SkillInfo } from './workspace';

/** An address of a project's own for a provider: your conversation would go there, so it needs a yes of its own */
export interface ProjectAddress {
  /** https://gateway.example.com:8443 */
  origin: string;
  /** gateway.example.com:8443 */
  host: string;
  /** You said yes to it for this project */
  allowed: boolean;
}

/** One value a project's settings.json changes, as text */
export interface ProjectChange {
  /** "permissionMode", "providers.work.model", "env.CI"; for a hook, when it runs ("PostToolUse · Edit") */
  key: string;
  /** What holds now ('' for nothing); absent for what is added to yours */
  before?: string;
  /** What it would be ('' for nothing) */
  after: string;
}

/** Somewhere what you say would go */
export interface ProjectSend {
  host: string;
  /** An address the file brings for a provider, which needs a yes of its own (ProjectAddress.origin) */
  origin?: string;
  /** All of the conversation, or what a hook is told of (a tool call, your message) */
  what: 'conversation' | 'hook';
  changes: ProjectChange[];
}

/** What a project's settings.json would change, for the question before it applies */
export interface ProjectChanges {
  path: string;
  /** Names the content described: trustProject takes no other */
  hash: string;
  /** Compared with the file as you approved it before, not with your own settings */
  again: boolean;
  sends: ProjectSend[];
  /** Every command it would run, and the variables that decide what runs */
  runs: ProjectChange[];
  others: ProjectChange[];
  /** Settings it sets to what you have already */
  same: string[];
}

/** Which file sets a field: yours, the project's, or an organisation's managed settings, which win over both */
export type SettingOwner = 'user' | 'project' | 'managed';

/** One settings.json file. */
export interface SettingsFileInfo {
  scope: 'user' | 'project';
  /** Absolute path, whether or not the file exists */
  path: string;
  exists: boolean;
  /** It is a symbolic link (a write goes to the file it points to; a full reset moves the link only) */
  link?: true;
  /** Its values are in effect */
  applied: boolean;
  /** project scope: the user has agreed to this exact content. The user's own file is always trusted. */
  trusted: boolean;
  /** project scope: it was trusted, then edited; it is not applied until it is trusted again */
  changed?: boolean;
  /** It exists and could not be read as a JSON object */
  error?: string;
  /** What it sets: field paths ("portkey.model", "permissionMode") and "env.NAME" for each variable. Values are never included. */
  keys: string[];
  /** The commands and URLs its hooks run, and its worktrees' setup command (the trust prompt says it runs commands) */
  hookCommands?: string[];
  /** project scope: how many ask and deny rules it adds. They hold whether or not the file is trusted: they only tighten. */
  rules?: number;
  /** project scope: which content this describes (SHA-256) */
  hash?: string;
  /** project scope: the addresses it brings for a provider that are not yours already */
  addresses?: ProjectAddress[];
  /** Entries that were skipped, and why ("maxTurns: expected a number") */
  invalid: { key: string; message: string }[];
}

/** One of Claude Code's settings files, as far as it counts here: its ask and deny rules */
export interface ClaudeFileInfo {
  path: string;
  /** project: .claude/settings.json; local: .claude/settings.local.json; user: ~/.claude/settings.json */
  scope: 'project' | 'local' | 'user';
  /** How many of its ask and deny rules hold */
  rules: number;
  /** It could not be read at all */
  error?: string;
  /** The rules that could not be read, and why */
  invalid: { key: string; message: string }[];
}

/** What Claude Code's settings files hold that would loosen something here or run it: it counts only once it is copied */
export interface ClaudeFound {
  /** The page of Settings it belongs to */
  page: 'permissions' | 'hooks' | 'environment';
  /** "2 allow rules, 1 mode" */
  text: string;
  /** What a copy writes, by where it goes, each thing in full */
  copies: { to: string; items: string[] }[];
  /** What a copy leaves, and why */
  leaves: string[];
  /** Names what is described here: a copy takes no other */
  stamp: string;
}

export interface SettingsInfo {
  files: SettingsFileInfo[];
  /** Claude Code's settings files, where there are any */
  claude?: ClaudeFileInfo[];
  /** Field path → the file that sets it. The Settings page shows these fields as read-only. */
  owned: Record<string, SettingOwner>;
  /** Field path → the plugin whose settings.json sets it. You can still change it; `yours`: you did, and yours is used. */
  plugins?: Record<string, { name: string; title: string; yours?: boolean }>;
  /** An organisation's managed settings, on a copy that has them */
  managed?: ManagedInfo;
}

/** What an organisation can turn off (policy.features) */
export type ManagedFeature = 'remoteControl' | 'voice' | 'mods' | 'browser' | 'plugins' | 'schedules' | 'flows' | 'machines' | 'keyCommand';

/** Something in an organisation's files that could not be read as it stands */
export interface ManagedProblem {
  file: string;
  key: string;
  message: string;
}

/** One thing an organisation holds: where it is written, and what it comes to */
export interface ManagedLock {
  key: string;
  text: string;
}

/** An organisation's managed settings on this copy (docs/enterprise.md), as they are shown. The rules themselves are the main process's. */
export interface ManagedInfo {
  /** Where the main file is */
  path: string;
  /** The files that count, in their order; or the one that cannot be used */
  files: string[];
  /** The SHA-256 of what they hold */
  hash?: string;
  /** Why no run starts, as a sentence */
  stop?: string;
  /** The plugins it requires that are not in use here, a sentence each */
  lacks?: string[];
  locks: ManagedLock[];
  problems: ManagedProblem[];
  /** The modes and features that are not allowed, each with the sentence that says so */
  modes: Partial<Record<PermissionMode, string>>;
  features: Partial<Record<ManagedFeature, string>>;
  /** Lists of yours it adds to, by field path ("skillsOff"), with what it added: that stays */
  lists?: Record<string, string[]>;
  /** Why only the organisation's rules count, only its hooks run, and Auto's commands stay in the sandbox */
  rules?: string;
  hooks?: string;
  sandbox?: string;
}

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  /** Where sessions, history and config.json live */
  userData: string;
  /** Where settings.json, skills and mods live */
  configDir: string;
}

/** What a project's settings.json says of the settings Customize → This project has a field for (config/project-form.ts) */
export interface ProjectForm {
  /** The project it is of, also when another one is on screen by the time it is saved */
  folder: string;
  file: string;
  /** waits: it is there and you have not approved it as it is, so what it says does not count yet; broken: `error` says why */
  state: 'none' | 'applied' | 'waits' | 'broken';
  error?: string;
  /** By field path ("maxTurns", "tools.off"): what the file says */
  says: Record<string, unknown>;
  /** The same fields as they hold without the file */
  yours: Record<string, unknown>;
  /** The names of the services it brings */
  services: string[];
}

export interface SettingsRpc {
  'settings.info': () => SettingsInfo;
  /** What the project's settings.json would change as it is right now; null when there is none to apply */
  'settings.projectChanges': () => ProjectChanges | null;
  /**
   * Applies (or stops applying) the project's settings.json. `shown`: the content you were shown (refused when the file
   * is another by now) and which of its addresses you said yes to; those you said yes to before stay.
   */
  'settings.trustProject': (trust: boolean, shown?: { hash: string; addresses: string[] }) => SettingsInfo;
  /** The form of Customize → This project, of the project on screen; null where a folder has no file of its own */
  'settings.projectForm': () => ProjectForm | null;
  /** Writes those fields into the project's settings.json (null takes one out). `applied`: they count now, since the file is yours or approved. */
  'settings.saveProject': (values: Record<string, unknown>, folder: string) => { applied: boolean };
  /** Uses a plugin's value again for a setting you had changed (SettingsInfo.plugins) */
  'settings.usePlugin': (path: string) => SettingsInfo;
  /** What Claude Code's settings files hold for the project on screen that is not in use here */
  'settings.claudeFound': () => ClaudeFound[];
  /** Copies one page's of it, as it was shown (ClaudeFound.stamp). `applied`: it counts now; false: the project's settings.json waits for your approval. */
  'settings.copyClaude': (page: ClaudeFound['page'], stamp: string, folder?: string) => { found: ClaudeFound[]; applied: boolean };
  /** Reads the files again */
  'settings.reload': () => SettingsInfo;
  /** Opens the file in the default editor, creating it with {} when it does not exist */
  'settings.open': (scope: 'user' | 'project') => void;
  'app.info': () => AppInfo;
  /** Takes back the user's agreement to what a skill's `allowed-tools` list (SkillInfo.path); the skills as they are then */
  'skills.forgetTools': (path: string) => SkillInfo[];
  /** Shows a folder in Finder */
  'app.reveal': (which: 'userData' | 'configDir' | 'project' | 'skills' | 'agents' | 'flows' | 'mods' | 'plugins') => void;
}

export interface SettingsEvents {
  /** The files or their trust changed; a 'config:changed' push carries the new effective config */
  'settings:changed': SettingsInfo;
}
