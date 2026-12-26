import type { AutoModeConfig, FileRules, PermissionMode, SandboxConfig, StoredRules } from './permissions';
import type { ModelPrice, NamedProviderConfig, OllamaConfig, PortkeyConfig, ProviderKind, ProvidersView, WebSearchConfig } from './providers';
import type { McpServerConfig } from './mcp';
import type { BrowserConfig } from './browser';
import type { DreamingConfig } from './dreaming';
import type { FlowLimits } from './flows';
import type { ModsConfig } from './mods';
import type { ManagedInfo } from './settings-info';
import type { VoiceConfig } from './voice';
import type { NetworkConfig } from './network';

export interface SubagentLimits {
  /** How deep sub-sessions nest: 1, and a sub-session starts none of its own */
  maxDepth: number;
  /** Sub-sessions of one session that run at the same time */
  maxRunning: number;
  /** Sub-sessions one session may start in all */
  maxChildren: number;
  /** Sessions that run at the same time in the whole app, the user's own included */
  maxTotal: number;
}

/** What one request may cost, what its sub-sessions cost included (agent/spending.ts) */
export interface SpendingLimits {
  /** Dollars: they count only where the model's price is known */
  usd?: number;
  /** Every token read and written, those from the prompt cache too */
  tokens?: number;
}

export interface GuardLimits {
  /** How often a reply cut at the output limit is continued, per message */
  continuations?: number;
  /** After this many identical calls in a row with the same result, the agent is told to try something else */
  repeatWarn?: number;
  /** …and after this many the run ends */
  repeatStop?: number;
}

/** What a call beside a session's own replies is for: a summary of the conversation, a title, a goal's check, a commit message, a merge report */
export type ModelPurpose = 'compaction' | 'title' | 'goal' | 'commit' | 'report';

/** What is changed of the system prompt's parts (workspace/prompt-names.ts lists them) */
export interface PromptChanges {
  /** A part's id → its text, or a file that holds it (one line that starts with /, ~/, ./ or ../) */
  replace?: Record<string, string>;
  /** Parts left out */
  off?: string[];
  /** Text for the end of the prompt */
  append?: string;
}

export interface AppConfig {
  /** The provider in use: 'ollama', 'portkey' or a name in `providers` */
  provider: ProviderKind;
  ollama: OllamaConfig;
  portkey: PortkeyConfig;
  /** Named providers (OpenRouter, OpenAI, Anthropic, LM Studio, any OpenAI-compatible service, …) */
  providers: Record<string, NamedProviderConfig>;
  /** Only in the window's copy: the providers resolved, keys reduced to set / not set. Never stored. */
  providerView?: ProvidersView;
  /** Only in the window's copy, and only where there are any: what an organisation's managed settings hold. Never stored. */
  managed?: ManagedInfo;
  workingDirectory: string;
  /** Only in a session's config and the window's copy: the session's other folders (Session.folders). Never stored. */
  folders?: string[];
  /** Only in the window's copy: the own mode of the session on screen (Session.mode). Never stored. */
  sessionMode?: PermissionMode;
  /** The mode of every session without one of its own. See PermissionMode. Older files with 'readonly' map to 'plan'; older 'auto' maps to 'bypass'. */
  permissionMode: PermissionMode;
  maxTurns: number;
  /** Attach browser screenshots to the conversation as images (needs a vision-capable model) */
  sendScreenshotsToModel: boolean;
  systemPromptExtra: string;
  theme: 'system' | 'light' | 'dark';
  /** The zoom of the app's window, in percent (absent: 100) */
  textSize?: 90 | 100 | 110 | 125 | 150;
  /** After a session's first completed run, ask the model for a short title (like Claude Code's generated titles) */
  autoTitles: boolean;
  /** Keys typed in Settings or given to the silo command go to the macOS Keychain (platform/keychain.ts). Default true */
  keychain?: boolean;
  /** User-scope MCP servers by name (project ones come from <workingDirectory>/.mcp.json) */
  mcpServers: Record<string, McpServerConfig>;
  /** Project .mcp.json servers the user enabled, by working directory */
  mcpTrusted: Record<string, string[]>;
  /**
   * What each trusted project server was trusted for: the SHA-256 of its .mcp.json entry, by working directory and
   * name. An entry that changes since is not trusted. (A separate key, so older builds still read mcpTrusted.)
   */
  mcpTrustedEntries?: Record<string, Record<string, string>>;
  /** MCP servers of plugins turned off on their own (Settings → MCP servers), by name: plugin_<plugin>_<server> */
  mcpPluginsOff?: string[];
  /**
   * Values typed for a project's MCP servers, kept on this Mac (the .mcp.json gets ${KEY} references): by working
   * directory, server name and variable. Used only to expand that server's own references.
   */
  mcpProjectValues?: Record<string, Record<string, Record<string, string>>>;
  /** Summarise the conversation on its own when it nears the context window (see ContextInfo.threshold) */
  autoCompact: boolean;
  /** macOS notifications when a run ends or waits for approval while the window is in the background */
  notifications: boolean;
  /** "Always allow … in this project" answers, by working directory (see ProjectRules) */
  allowRules: Record<string, StoredRules>;
  /** Rules for every project from the user's own settings.json, and the ask and deny rules of the project's file (never config.json) */
  permissions?: FileRules;
  /** Working directories used before, most recent first (at most 8); the welcome screen offers them */
  recentDirs: string[];
  /** Keep the Mac awake: never, while a session is running, or whenever the app is open */
  keepAwake: 'off' | 'running' | 'always';
  /** Fraction of the context window at which a run compacts on its own (0.5 to 0.95) */
  compactThreshold: number;
  /** Compact earlier on a model that costs more past a length, so that no request gets there */
  compactBeforePriceStep: boolean;
  /** Shorten old tool results the model no longer needs word for word: in what it is sent past 48K tokens, and before summarising */
  pruneToolResults: boolean;
  /**
   * Which tools the model is offered. Every offered tool's definition is sent with every request, so the browser,
   * terminal, sub-session, schedule and mod tools are groups a session loads when it needs them (tools/groups.ts).
   * auto: every group, each when needed. all: every group from the first request. essential: groups when needed, but
   * never the scheduled tasks, sub-sessions or mod authoring.
   */
  toolSet: 'auto' | 'all' | 'essential';
  /** The tool calls in the conversation: summary folds each run of two or more into one line, all shows every call as its own row */
  toolActivity: 'summary' | 'all';
  /**
   * Thinking before acting, on Anthropic's own API: auto asks every Claude model that has adaptive thinking for it,
   * with readable summaries, as Claude Code does; off turns it off where the model allows (faster, costs less). Other
   * providers ignore it (the effort control is theirs). Absent in a config.json written before 0.20: auto.
   */
  thinking?: 'auto' | 'off';
  /** Days a deleted session stays in the trash before it is removed for good (0: at once) */
  historyTrashDays: number;
  /** Mods: which are on, their settings, and how the rail and background are arranged */
  mods: ModsConfig;
  /** Remote control: whether it is on, who can reach it (this Mac or the local network) and the port (0: any free one) */
  remote: { enabled: boolean; bind: 'localhost' | 'lan'; port: number; https?: boolean };
  /** Project settings.json files the user agreed to apply, by working directory: the SHA-256 of the content that was approved */
  settingsTrusted: Record<string, string>;
  /**
   * With settingsTrusted: the content as it was approved, to say what changed when the file does (absent when it is long),
   * and the addresses for a provider approved with it. None: approved before addresses had a question of their own.
   */
  settingsApproved?: Record<string, { text?: string; addresses: string[] }>;
  /** Dreaming: once a day at a time (off by default), the mode, and what to look for (see src/shared/dreaming.ts) */
  dreaming: DreamingConfig;
  /** The Browser pane: whether its profile's cookies survive a quit (see src/shared/browser.ts) */
  browser: BrowserConfig;
  /** Auto mode's safety check: what it is told about this Mac, the user's own allow rules, and its model */
  autoMode?: AutoModeConfig;
  /** The shell sandbox around bash (src/main/sandbox): off unless the user's own settings.json turns it on */
  sandbox?: SandboxConfig;
  /** web_search's backend (docs/web.md); absent: DuckDuckGo */
  webSearch?: WebSearchConfig;
  /** Voice input in the chat bar (app/voice.ts); absent or without a provider: off */
  voice?: VoiceConfig;
  /** The proxy, certificate files and `offline` (platform/network.ts), from the user's own settings.json; absent: the environment's, else the system's */
  network?: NetworkConfig;
  /** Look for a newer release on GitHub once a day (absent: on) */
  checkForUpdates?: boolean;
  /** Append each run's timing (numbers only, docs/latency.md) to <profile>/timing/timing.jsonl: on unless false; SILO_TIMING=1 forces it on */
  timingLog?: boolean;
  /** How many read-only tool calls of one reply run at the same time (1 to 10; absent: 4; 1: one after another) */
  toolConcurrency?: number;
  /** How many times a goal's check may send the agent back to work before the user's next message (absent: 25) */
  goalMaxChecks?: number;
  /**
   * How deep sub-sessions nest and how many there are, and how many sessions run at once (config/subagent-limits.ts has
   * the defaults). `mode`: the permission mode sub-sessions start in; '' or absent: that of the session that starts one
   */
  subagents?: SubagentLimits & { mode?: PermissionMode | '' };
  /** When the agent is told that a reply went wrong, and when the run ends for it (agent/turn-guards.ts); absent: 2, 3 and 5 */
  guards?: GuardLimits;
  /** What a request may cost before it stops and asks the user to go on; absent: no limit */
  limits?: SpendingLimits;
  /** A label its calls are counted under (`silo usage`), for an invoice, say: a project's file may set it */
  costCode?: string;
  /** The audit log (docs/records.md): on unless `off`. Your own settings.json only, never config.json */
  audit?: { off?: boolean };
  /**
   * After how many days something goes (docs/records.md); what is not set is kept. Your own settings.json only, never
   * config.json. `trashDays` is historyTrashDays by its name here: a file that has it sets that too.
   */
  retention?: { sessionsDays?: number; auditDays?: number; runsDays?: number; trashDays?: number };
  /** Where numbers about the work go, as OpenTelemetry (docs/telemetry.md): nowhere unless set. Your own settings.json only, never config.json */
  telemetry?: { endpoint?: string; headers?: Record<string, string> };
  /** `/worktree setup`: the command that runs in a new git worktree, by project folder; '' for none though a settings.json names one */
  worktreeSetup?: Record<string, string>;
  /** Flows (docs/flows.md): the limits of a run where its file names none, and which accounts may sign as what */
  flows?: { limits?: FlowLimits; signers?: Record<string, string[]> };
  /** A project's flows the user agreed to run, by project folder and name: the hash of what was shown (flows/files.ts) */
  flowsTrusted?: Record<string, Record<string, string>>;
  /** The same for the scripts of a project's or a plugin's cases (cases/files.ts) */
  casesTrusted?: Record<string, Record<string, string>>;
  /** Settings you changed though a plugin sets them, by path: yours is used (config/plugin-settings.ts) */
  overPlugins?: string[];
  /** Skills turned off, by name (Settings → Skills): not offered to the model, not in the / menu */
  skillsOff?: string[];
  /** Flows turned off, by name (Settings → Flows): they do not start, and nothing offers them */
  flowsOff?: string[];
  /** Hooks turned off, by name: "<event>(<matcher>) <command or URL>" (Settings → Hooks); yours alone, since a hook may be a guard */
  hooksOff?: string[];
  /** Tools the agent goes without, by name or pattern ("browser_*", "WebSearch", "mcp__github"); settings.json only */
  tools?: { off?: string[] };
  /** Custom agents turned off, by name (Settings → Agents): the model is not told of them and they do not start */
  agentsOff?: string[];
  /** The model the user picked for a custom agent, by its name: "<provider>:<model>" or "inherit". It wins over the agent's file. */
  agentModels?: Record<string, string>;
  /** The model of the calls the app makes beside a session's own replies: "<provider>:<model>"; absent: the session's (providers/purpose.ts) */
  models?: Partial<Record<ModelPurpose, string>>;
  /**
   * What the user changed of the system prompt's parts, settings.json only (agent/prompt-changes.ts). `managed`: what an
   * organisation changed of them, over all else and also the fixed ones; written by the managed layer alone. `plugins`:
   * what the user agreed to of their plugins', under all of theirs, a base first. Never stored.
   */
  prompt?: PromptChanges & { managed?: PromptChanges; plugins?: (Pick<PromptChanges, 'replace' | 'off'> & { name: string })[] };
  /**
   * The rules of a skill's `allowed-tools` the user agreed to on a card, by the skill's file: they hold while the skill
   * is in use. Written by the app alone, never read from a settings.json or a bundle.
   */
  skillTools?: Record<string, string[]>;
  /** Prices the user set, by model id (src/main/providers/cost.ts): they override the built-in table and price any other model */
  prices?: Record<string, ModelPrice>;
}
