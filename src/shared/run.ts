import type { RunEndReason } from './events';
import type { PermissionMode } from './permissions';

// A run without the window (`silo run`): what it is asked for, what it says on the way and what it hands back. The
// result and the events are printed by --json and --stream, so scripts read them: a field may be added, not changed.

/** An action that was not run because it needs the user's answer, and nobody is there to give one */
export interface RefusedAction {
  tool: string;
  /** On one line: the command, "edit src/a.ts", "tool on server" */
  action: string;
  /** Why it asks, when a rule says so ("uses sudo"), or why Auto mode's check blocked it */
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
  /** The answer is read by a program: the JSON schema it must fit */
  schema?: unknown;
  /** Text piped in: the agent gets it as data beside the prompt, never as the user's words */
  piped?: string;
  mode: PermissionMode;
  provider?: string;
  model?: string;
  maxTurns?: number;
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
}

export type SiloRunEvent =
  | { type: 'start'; run: string; folder: string; provider: string; model: string; mode: PermissionMode }
  /** One whole message of the agent's: `last` for the answer */
  | { type: 'text'; text: string; last: boolean }
  | { type: 'tool'; id: string; name: string; action: string }
  | { type: 'tool_end'; id: string; name: string; ok: boolean; ms: number; output: string }
  /** Before the tool_end of the call `id` */
  | ({ type: 'refused'; id?: string } & RefusedAction)
  | { type: 'notice'; text: string }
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
  /** Files changed with the agent's own file tools, relative to the folder (not those its commands changed) */
  changed: string[];
  refused: RefusedAction[];
  seconds: number;
  modelCalls: number;
  toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** Only when every call's price is known */
  usd?: number;
  /** With a goal: whether it was met, after how many checks, and what the last one said */
  goal?: { condition: string; met: boolean; checks: number; reason?: string };
}
