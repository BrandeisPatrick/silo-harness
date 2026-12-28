/**
 * Permission modes, modelled on Claude Code's:
 * - ask: commands, writes and edits show an approval card (default)
 * - acceptEdits: writes and edits inside the working directory run without asking; commands still ask
 * - auto: everything runs, except actions the guard flags (sudo, destructive git, writes outside the
 *   working directory, piping downloads into a shell, …), which show an approval card with the reason
 * - plan: read-only exploration; the model ends by calling submit_plan and the user approves the plan before building
 * - bypass: everything runs without asking (what "auto" used to mean; older settings files are migrated)
 */
export type PermissionMode = 'ask' | 'acceptEdits' | 'auto' | 'plan' | 'bypass';

/**
 * AppConfig.autoMode ("autoMode" in your own settings.json; a project's file may not set it). `environment` is free
 * text the check reads ("aisolutions-dev is a dev AWS account"); `allow` plain-language rules it allows; `model` the
 * check's model, "<provider>:<model>" or a model id of the session's provider ('' : classifierTarget's default,
 * Claude Haiku 5.5 for a larger Claude model on Anthropic's API, else the session's own model).
 */
export interface AutoModeConfig {
  environment: string;
  allow: string[];
  model: string;
  /** Record the user's answers on approval cards and give them to the check (absent: on) */
  learn?: boolean;
}

/**
 * AppConfig.sandbox ("sandbox" in your own settings.json; a project's file may not set it). `enabled`: in Auto mode a
 * command no rule settles runs in a macOS sandbox that writes only in the project and temp folders, with no network
 * and no secrets, instead of going to the safety check; Plan mode's reads run read-only. `loopback`: sandboxed
 * commands may use this Mac's own ports (but well-known services and Silo's own). `allowWrite`: folders they may
 * also write. `allowSites`: websites they may reach (platform/sites.ts), through a filter in the app; with none, no
 * network. Each absent: off, off, none, none.
 */
export interface SandboxConfig {
  enabled?: boolean;
  loopback?: boolean;
  allowWrite?: string[];
  allowSites?: string[];
}

/**
 * What a sandbox block was: an operation it refused (a write, a secret, a connection), a name it did not look up, or a
 * website that is not on the user's list (`site`: known from the filter, not from the command's output).
 */
export type BlockKind = 'refused' | 'lookup' | 'site';

/**
 * How a bash call went in the shell sandbox (its row's mark): it ran inside, read-only in Plan mode, or hit the
 * sandbox (`blocked`: the kind, and the line of its output that showed it) and then, allowed by the check or by the
 * user, ran again outside (`outside`, `by`, and `first`: the run inside, cut short).
 */
export interface SandboxMark {
  readOnly?: boolean;
  blocked?: { kind: BlockKind; line: string };
  outside?: boolean;
  by?: 'check' | 'user';
  first?: string;
}

/** A sandboxed call in fixed words, for the timing log and /report: it stayed inside, was blocked, or ran again outside */
export type SandboxWord = 'inside' | 'blocked' | 'rerun';

/** What an approval card's "always" answer covers: the rest of this session, this working directory from now on, or what the skill in use lists whenever it is used */
export type ApprovalScope = 'session' | 'project' | 'skill';

/**
 * A browser tool's approval card (approval_request.browser): `site` is the first approval of a site, with "Allow
 * <site> for this session" and "Always allow <site>" (saved on this Mac, not per project); `sensitive` an act on a
 * sign-in, email or financial site; `eval` a browser_eval; `purchase` and `account` a click that buys something or
 * makes an account. All but `site` have Allow and Deny only.
 */
export interface BrowserCardInfo {
  card: 'site' | 'sensitive' | 'eval' | 'purchase' | 'account';
  /** The site as the card names it (example.com, localhost:3000, a file's path with ~) */
  site: string;
}

/** Permission rules in Claude Code's format ("Bash(npm run test:*)", "Edit", "mcp__github"): see docs/reference.md#permission-rules */
export interface PermissionLists {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

/** AppConfig.permissions: the rules of the settings files */
export interface FileRules extends PermissionLists {
  /** From the project's own settings.json: ask and deny only, which hold before the file is trusted. Never stored. */
  project?: { file: string; ask: string[]; deny: string[] };
  /** From Claude Code's own settings files, the project's and yours (config/claude-settings.ts): ask and deny only. Never stored. */
  claude?: { file: string; ask: string[]; deny: string[] }[];
  /** From the settings.json of your plugins, by plugin; of allow those you agreed to. Never stored. */
  plugins?: { name: string; file: string; allow: string[]; ask: string[]; deny: string[] }[];
  /** An organisation's (docs/enterprise.md). `only`: no other allow rule and no lasting yes counts beside them. Never stored. */
  managed?: { files: ManagedRules[]; only?: true };
}

/** The rules of one of an organisation's files */
export interface ManagedRules {
  file: string;
  allow: string[];
  ask: string[];
  deny: string[];
}

/**
 * A project's saved rules (AppConfig.allowRules[cwd]): rule strings, and guard reasons ("uses sudo") that no longer
 * pause. Before 0.16 it held programs, edits and mcp: they are read as Bash(p:*), Edit and mcp__s (permissions/rules.ts).
 */
export interface StoredRules extends PermissionLists {
  /** Auto-mode guard reasons ("uses sudo") that no longer pause */
  reasons?: string[];
  /** What cards saved of a program (`npm test`: main permissions/rule-offer.ts). Before 0.16 whole programs (git, npm, …), read as Bash(p:*) */
  programs?: string[];
  /** Before 0.16: writes and edits inside the working directory run without asking */
  edits?: boolean;
  /** Before 0.16: MCP servers whose tools run without asking */
  mcp?: string[];
}

export type RuleList = 'allow' | 'ask' | 'deny';

/** One rule as Settings lists it; `error` when it does not parse (it is then ignored) */
export interface RuleEntry {
  text: string;
  error?: string;
}

/** The rules for the current working directory and the global ones (the user's settings.json), for Settings */
export interface ProjectRules {
  cwd: string;
  allow: RuleEntry[];
  ask: RuleEntry[];
  deny: RuleEntry[];
  reasons: string[];
  /** From the project's own settings.json, when it has any: read-only here too */
  file?: { file: string; ask: RuleEntry[]; deny: RuleEntry[] };
  /** From Claude Code's own settings files, one by one, with the rules of them that cannot be read: read-only here too */
  claude?: { file: string; yours: boolean; ask: RuleEntry[]; deny: RuleEntry[] }[];
  /** An organisation's, when it has any; `only`: why no other allow rule counts */
  managed?: { files: { file: string; allow: RuleEntry[]; ask: RuleEntry[]; deny: RuleEntry[] }[]; only?: string };
  /** From the settings.json of each plugin that brings some: read-only here (Settings → Plugins) */
  plugins?: { name: string; allow: RuleEntry[]; ask: RuleEntry[]; deny: RuleEntry[] }[];
  /** From the user's settings.json: read-only here (edit the file) */
  global: { file: string; allow: RuleEntry[]; ask: RuleEntry[]; deny: RuleEntry[] };
}

export interface RulesApi {
  list(): Promise<ProjectRules>;
  /** Removes one of the project's rules (a rule string, or a reason). Returns the rules left. */
  remove(kind: RuleList | 'reason', value: string): Promise<ProjectRules>;
  /** Adds a rule to one of the project's lists; throws with the reason when it does not parse. */
  add(list: RuleList, text: string, folder?: string): Promise<ProjectRules>;
  /** Why a rule would be refused, or null when it parses */
  check(list: RuleList, text: string): Promise<string | null>;
}
