// Hooks: commands, HTTP endpoints and mod handlers that run before and after the agent acts, in the shape of Claude
// Code's `hooks` setting (docs/hooks.md). What the Settings page and the window see of them. Types only.

/** The events this app fires; SafetyCheck, GoalCheck and Compact are its own. Claude Code's other events are accepted in a file but never fire (a problem line says so). */
export type HookEvent =
  | 'SessionStart'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PermissionRequest'
  | 'PermissionDenied'
  | 'SafetyCheck'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'Notification'
  | 'Stop'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'TaskCompleted'
  | 'GoalCheck'
  | 'PreCompact'
  | 'Compact'
  | 'PostCompact'
  | 'SessionEnd';

/** Where a hook comes from: an organisation's managed settings, a settings.json file, an installed plugin, or a mod (its key). */
export type HookSourceKind = 'managed' | 'user' | 'project' | 'plugin' | 'mod';

/** One hook in effect, as Settings → Hooks lists it. */
export interface HookEntryInfo {
  /** What hooksOff calls it: "PreToolUse(Bash) ./check.sh" */
  name: string;
  /** You turned it off (Settings → Hooks) */
  off?: boolean;
  event: HookEvent;
  /** The group's matcher ("" when it has none, which matches everything) */
  matcher: string;
  type: 'command' | 'http' | 'mod';
  /** The command line (with its args), the URL, or the mod's name */
  command: string;
  /** What that comes to with the plugin's settings filled in, when it is something else; a secret is cut */
  runs?: string;
  /** The `if` rule, when the handler has one */
  if?: string;
  async?: boolean;
  /** Seconds */
  timeout: number;
  onFailure?: 'continue' | 'block';
  statusMessage?: string;
  source: HookSourceKind;
  /** The settings file's path, or the plugin's or the mod's name */
  sourceLabel: string;
  /** Why it does not run: an organisation's list of hooks does not have it */
  refused?: string;
}

/** One run of a hook in this app session. */
export interface HookRunInfo {
  id: number;
  at: number;
  /** The hook's own (HookEntryInfo.name) */
  name: string;
  event: HookEvent;
  /** The tool name, the matcher value (startup, manual, permission_prompt …) or "" */
  target: string;
  type: 'command' | 'http' | 'mod';
  command: string;
  source: HookSourceKind;
  sourceLabel: string;
  /** The exit code (command), the HTTP status (http); absent for a mod or a hook that did not start */
  exitCode?: number;
  /** What it decided: allow, deny, ask, block, context, timeout, error, skipped, or "" for nothing */
  decision: string;
  durationMs: number;
  /** The first line of stderr, or of the error */
  stderr?: string;
  sessionId?: string;
}

export interface HooksInfo {
  hooks: HookEntryInfo[];
  runs: HookRunInfo[];
  /** disableAllHooks is set in your own settings.json */
  disabled: boolean;
  /** Problems in the files' hooks blocks, as "file: key: message" */
  problems: { file: string; key: string; message: string }[];
}

/** A hook written in Settings → Hooks */
export interface NewHook {
  event: HookEvent;
  /** "": every time */
  matcher: string;
  /** A command line, or an http(s) address that is sent the event */
  run: string;
  scope: 'user' | 'project';
  /** The project the form was opened in, whose settings.json gets it; without it, the one on screen */
  folder?: string;
}

/** A hook of a settings.json: its name, and its `if`, since two may differ in that alone */
export interface HookRef {
  name: string;
  if?: string;
}

export interface HooksRpc {
  'hooks.info': () => HooksInfo;
  /** Writes a hook into your settings.json or the project's. `applied` false: the project's file still waits for your approval */
  'hooks.add': (hook: NewHook) => { info: HooksInfo; applied: boolean };
  /** Changes one where it stands; what is not in NewHook stays as it is in the file. One that is off stays off */
  'hooks.change': (was: HookRef, hook: NewHook) => { info: HooksInfo; applied: boolean };
  /** Takes a hook of a settings.json out of it, by its name; `folder` as in NewHook */
  'hooks.remove': (scope: 'user' | 'project', name: string, folder?: string) => HooksInfo;
  'hooks.clearRuns': () => HooksInfo;
  /** A mod view answered a hook request (the window relays it): `result` is the output object or null */
  'mods.hookResult': (id: string, reply: { result?: unknown; error?: string; skipped?: string }) => void;
}

/** A hook request for a mod's views: the window sends it to every view of `mod` that registered a handler for `event`. */
export interface ModHookRequest {
  id: string;
  mod: string;
  event: HookEvent;
  input: Record<string, unknown>;
  timeoutMs: number;
}

export interface HooksEvents {
  /** The hooks in effect or the recent runs changed */
  'hooks:changed': HooksInfo;
  /** Ask a mod's views to handle a hook; the answer comes back with mods.hookResult */
  'mods:hook': ModHookRequest;
}
