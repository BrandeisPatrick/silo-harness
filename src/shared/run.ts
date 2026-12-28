import type { RunEndReason } from './events';
import type { FlowBatch, FlowFiles, FlowLimits, FlowRun } from './flows';
import type { PermissionMode } from './permissions';
import type { DecidedBy } from './records';

// A run without the window (`silo run`): what it is asked for, what it says on the way and what it hands back. The
// result and the events are printed by --json and --stream, so scripts read them: a field may be added, not changed.

/** An action that was not run, since something or somebody said no to it */
export interface RefusedAction {
  tool: string;
  /** On one line: the command, "edit src/a.ts", "tool on server" */
  action: string;
  /** Who said no, in the words of the audit log. nobody: it needs the user's answer, and nobody is there to give one */
  by: Exclude<DecidedBy, 'stop'>;
  /** The rule's text, or the organisation's key and entry; the hook, as Settings → Hooks lists it */
  rule?: string;
  hook?: string;
  /** Why it asks, when a rule says so ("uses sudo"); else why it was refused, as the agent was told */
  reason?: string;
  /** The permission rules that would have let it run (checked against the rules that refused it) */
  allow?: string[];
}

export interface SiloRunOptions {
  /** The app's data folder (config.json, sign-ins of MCP servers, the runs kept for --resume) */
  dataDir: string;
  /** Where the bundled skills are */
  appRoot: string;
  version: string;
  /** The folder the agent works in (absolute, there) */
  cwd: string;
  /** Other folders it works in too */
  folders?: string[];
  prompt: string;
  /** What must hold before the run is done (/goal): the agent is sent back to work until it does */
  goal?: string;
  /** The command that says whether the goal holds, by its exit code (without a goal, that it ends without an error is the goal) */
  check?: string;
  /** The answer is read by a program: the JSON schema it must fit */
  schema?: unknown;
  /** Text piped in: the agent gets it as data beside the prompt, never as the user's words */
  piped?: string;
  mode: PermissionMode;
  provider?: string;
  model?: string;
  /** Run as this custom agent: with its instructions, tools and model (unless `model` or `provider` is given), in `mode` or the tighter one its file has */
  agent?: string;
  maxTurns?: number;
  /** What the run may cost, in dollars, and how many tokens it may use (AppConfig.limits) */
  maxUsd?: number;
  maxTokens?: number;
  timeoutMs?: number;
  allow?: string[];
  deny?: string[];
  /** True: Auto and Plan mode's commands in the shell sandbox (macOS only). Unset: as settings.json says */
  sandbox?: boolean;
  /** Default true */
  mcp?: boolean;
  /** false: the agent's commands do not get the variables named like a secret */
  secrets?: boolean;
  /** Go on with an earlier run (SiloRunResult.run) */
  resume?: string;
  /** A file that gets this run's lines of the audit log, also when that is off */
  audit?: string;
}

/** `session`: the id of the sub-session it is about, which a `session` event has named; left out for the run's own */
export type SiloRunEvent =
  | { type: 'start'; run: string; folder: string; provider: string; model: string; mode: PermissionMode; agent?: string; /** Whose the agent is, where a plugin has one of that name: "yours, instead of the one of claims-kit" */ instead?: string }
  /** One whole message of the agent's: `last` for the answer. What a sub-session writes is not told: its report goes to the agent */
  | { type: 'text'; text: string; last: boolean }
  /** A sub-session begins or ends a turn; `reason`: why it ended */
  | { type: 'session'; session: string; title: string; state: 'running' | 'ended'; agent?: string; model: string; mode: PermissionMode; reason?: RunEndReason }
  | { type: 'tool'; id: string; name: string; action: string; session?: string }
  | { type: 'tool_end'; id: string; name: string; ok: boolean; ms: number; output: string; session?: string }
  /** Before the tool_end of the call `id` */
  | ({ type: 'refused'; id?: string; session?: string } & RefusedAction)
  /** `warn`: a limit that was asked for does not hold (said with --json too) */
  | { type: 'notice'; text: string; warn?: true; session?: string }
  | ({ type: 'end' } & SiloRunResult);

export interface SiloRunResult {
  ok: boolean;
  /** The agent's last message; the plan in Plan mode; the answer's JSON with a schema */
  result: string;
  /** Why it is not ok */
  error?: string;
  /** Why it ended: `stopped` by a signal, `timeout`, `hook` when a hook stopped it, `goal` when it ended without the goal met, `no_answer` when a schema was given and no answer that fits it came, else as the app's runs do */
  reason: Exclude<RunEndReason, 'aborted'> | 'stopped' | 'timeout' | 'hook' | 'goal' | 'no_answer';
  /** With a schema: the answer, once it fits */
  answer?: unknown;
  /** For --resume */
  run: string;
  folder: string;
  provider: string;
  model: string;
  mode: PermissionMode;
  /** The custom agent it ran as */
  agent?: string;
  /** Files changed with the agent's own file tools and its sub-sessions', relative to the folder (not those their commands changed) */
  changed: string[];
  refused: RefusedAction[];
  seconds: number;
  modelCalls: number;
  toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** Only when every call's price is known */
  usd?: number;
  /** With a goal: whether it was met, after how many checks, and what the last one said */
  goal?: { condition: string; check?: string; met: boolean; checks: number; reason?: string };
}

/** `silo run --flow`: a flow from its start to its end, or to where a person is needed */
export interface SiloFlowOptions extends Omit<SiloRunOptions, 'prompt' | 'goal' | 'check' | 'schema' | 'piped' | 'folders' | 'resume' | 'mode' | 'agent'> {
  /** Its steps work in it. Default: ask, or with resume the one the run is in. */
  mode?: PermissionMode;
  /** The flow to start: its name, or a file */
  flow?: string;
  /** With an answer missing, that of the run in `keep` */
  answers?: Record<string, string>;
  /** It goes on from this run of the flow (its name, or `last`), and keeps what did not change since */
  keep?: string;
  /** The user agrees to what the flow of a project or a plugin runs */
  agree?: boolean;
  /** Go on with this run (its name, or `last` for the newest of this folder that is not over) */
  resume?: string;
  /** With resume: the answer to what waits, approved or sent back with a note. leaveOut: files git ignores that the signature is not for */
  sign?: { approve: boolean; note?: string; leaveOut?: string[] };
  /** With resume: ends the run, which cannot go on then */
  end?: boolean;
  /** With resume: raised limits, as the file writes them: "$10, 2 h" */
  limits?: string;
  /** Writes the record of the run here when it ends or rests: JSON for a name that ends in .json, else Markdown */
  record?: string;
  /** It is one of several that one command started: none of them goes to make room for the next */
  batch?: FlowBatch;
}

export type SiloFlowEvent =
  /** `about`: what the run was started with, in a few words */
  | { type: 'start'; run: string; flow: string; about?: string; /** The plugin it is from, with its version: "contracts-kit 0.1.2" */ plugin?: string; folder: string; provider: string; model: string; mode: PermissionMode; resumed: boolean; /** Where it stops */ limits?: FlowLimits; /** Whose it is, where a plugin has a flow of that name: "yours, instead of the one of claims-kit" */ instead?: string }
  /** A step began, ended, or goes round again */
  | { type: 'step'; step: string; state: FlowRun['steps'][number]['state']; round: number; note?: string; /** So much of it was let through: not done */ through?: number; seconds?: number }
  | ({ type: 'refused'; step?: string } & RefusedAction)
  /** `warn`: a limit that was asked for does not hold (said with --json too) */
  | { type: 'notice'; text: string; warn?: true }
  | ({ type: 'end' } & SiloFlowResult);

export interface SiloFlowResult {
  /** The flow is done */
  ok: boolean;
  /** What the last step gave that is not a check; when a person is needed, what they have to look at */
  result: string;
  /** Why it is not done, and what to do next */
  error?: string;
  /** done, waiting (a signature), stuck (a person decides), paused (a limit, or a step that must not start again by itself), failed, stopped */
  state: FlowRun['state'];
  /** Why it ended when the caller ended it */
  reason?: 'stopped' | 'timeout';
  /** For --resume */
  run: string;
  flow: string;
  /** The plugin it is from, with the version the run goes by: "contracts-kit 0.1.2" */
  plugin?: string;
  /** What it was started with, in a few words: it tells the run from others of the same flow */
  about?: string;
  /** Whose it is, where a plugin has a flow of that name: "yours, instead of the one of claims-kit" */
  instead?: string;
  folder: string;
  /** Who has to sign or decide, and on what. `all`: the file with every changed file, a line each; the others only name some of them */
  waits?: { step: string; person: string; text: string; /** Not for a signature: a check that still says no (loop), or what could not be done (stuck) */ why?: 'loop' | 'stuck'; /** Who signed it in the run this one goes on from */ before?: string; uncovered?: string; flowNow?: string; mayNot?: string; twice?: string; all?: string } & FlowFiles;
  /** What a person let through, a line each: "Let through without a result: Rules: C-050, by ada" */
  through?: string[];
  steps: { step: string; state: FlowRun['steps'][number]['state']; round: number; note?: string; through?: number }[];
  spent: FlowRun['spent'];
  worktree?: FlowRun['worktree'];
  refused: RefusedAction[];
  /** Where each step's result is */
  results: string;
  /** Where its record was written, when one was asked for */
  record?: string;
  /** What was asked for and does not hold: a limit in dollars for a model whose price is not known */
  warnings?: string[];
}

/** `silo run --flow --each`: a run for each file, or for each line of a list (docs/flows.md). `record` is a folder, with a file for each. */
export interface SiloEachOptions extends Omit<SiloFlowOptions, 'resume' | 'sign' | 'end' | 'limits' | 'batch' | 'keep'> {
  /** "contract=contracts/*.docx", "claim=@claims.txt" (a line for each run) or "claims.csv" (its first line names what the flow asks for) */
  each: string;
  /** So many at once */
  parallel?: number;
}

/** An event of one of the runs has `of`: which one it is, from 0, and what it was started with, in a few words */
export type SiloEachEvent =
  | { type: 'each'; starts: Record<string, string>[]; parallel: number }
  | { type: 'notice'; text: string; warn?: true }
  | (SiloFlowEvent & { of: { nr: number; about: string; run?: string } })
  | ({ type: 'end' } & SiloEachResult);

export interface SiloEachResult {
  /** Every one of them is done */
  ok: boolean;
  flow: string;
  folder: string;
  /** In the order of the list */
  runs: (SiloFlowResult & { answers: Record<string, string> })[];
  /** With why, or without: it was stopped before their turn */
  notStarted: { answers: Record<string, string>; error?: string }[];
  spent: FlowRun['spent'];
}
