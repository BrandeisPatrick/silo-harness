// Running one hook handler and reading what it said, by Claude Code's rules: the event's JSON on stdin (or as the
// POST body), exit 0 with JSON on stdout applied, exit 2 a block with stderr as the reason, any other code a
// non-blocking error; a timeout or a hook that cannot start is a failure, which blocks only with onFailure "block".

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { HookEvent } from '../../shared/hooks';
import type { CommandHandler, HookHandler, HttpHandler } from './config';
import { commandLine, isRecord, netFetch, OPTION_REF, optionVar, reachMessage, scrub } from '../platform';
import { portableArg, programOf } from './portable';

/** Read of what a hook answers. It may give back a long result it was handed (agent/tool-run.ts HOOK_READS), each character as \u0000 */
const MAX_OUTPUT = 4 * 1024 * 1024;
const EXTRA_PATH = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', `${os.homedir()}/.local/bin`, '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

/** What came back from a handler before it is read. */
export type RawResult =
  | { kind: 'exit'; code: number; stdout: string; stderr: string }
  | { kind: 'timeout' }
  /** Its run was stopped: it says nothing any more */
  | { kind: 'stopped' }
  | { kind: 'error'; message: string };

/** The plugin a hook is from: its folder, its own folder for what it keeps, and whether it is in the open format */
export interface HookPlugin {
  name: string;
  root: string;
  data: string;
  portable: boolean;
  /** Its settings, by key */
  settings?: Record<string, string>;
}

export interface RunOptions {
  cwd: string;
  /** The project folder: $CLAUDE_PROJECT_DIR and $SILO_PROJECT_DIR */
  projectDir: string;
  timeoutMs: number;
  signal?: AbortSignal;
  plugin?: HookPlugin;
  /** The session's environment (default: the app's) */
  env?: NodeJS.ProcessEnv;
  /** Why what is about to start may not (an organisation's list), or null */
  refuses?: (at: HookStart) => string | null;
}

/**
 * What a handler comes to when it runs, with every setting of its plugin filled in. What may run is asked about this, and
 * this is what runs: there is no other way from one to the other (hookStart).
 */
export type HookStart = { url: string; headers: Record<string, string> } | { program: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; /** The line for the shell, when `program` is one */ line?: string };

function hookPath(from: NodeJS.ProcessEnv): string {
  const merged = (from.PATH ?? '').split(':').filter(Boolean);
  for (const p of EXTRA_PATH) if (!merged.includes(p)) merged.push(p);
  return merged.join(':');
}

const expandHome = (s: string) => s.replace(/^~(?=$|\/)/, os.homedir());
const placeholders = (s: string, dir: string) => s.replace(/\$\{(CLAUDE_PROJECT_DIR|SILO_PROJECT_DIR)\}/g, dir).replace(/\$(CLAUDE_PROJECT_DIR|SILO_PROJECT_DIR)\b/g, dir);

/** ${CLAUDE_PLUGIN_ROOT} and ${CLAUDE_PLUGIN_DATA}, for a plugin's hook */
const pluginPlaceholders = (s: string, p: HookPlugin | undefined, ok: (dir: string) => boolean = () => true) =>
  p ? s.replace(/\$\{(?:CLAUDE_)?PLUGIN_(ROOT|DATA)\}/g, (all, which: string) => (ok(which === 'ROOT' ? p.root : p.data) ? (which === 'ROOT' ? p.root : p.data) : all)) : s;
/** A path a shell reads as it stands, quoted or not */
const SHELL_SAFE = /^[\w@%+=:,./-]+$/;

/** Its settings, as a hook's process has them */
const settingVars = (p: HookPlugin) => Object.fromEntries(Object.entries(p.settings ?? {}).map(([key, v]) => [optionVar(key), v]));

/** $VAR and ${VAR} in an HTTP hook's header, and a plugin's ${user_config.key} */
const HEADER_REF = new RegExp(`${OPTION_REF.source}|\\$\\{([A-Za-z_]\\w*)\\}|\\$([A-Za-z_]\\w*)`, 'g');

/** The variables an HTTP hook sends: those its headers name and it may read */
export const sentVars = (h: HttpHandler): string[] =>
  [...new Set(Object.values(h.headers ?? {}).flatMap((v) => [...v.matchAll(HEADER_REF)].map((m) => m[2] ?? m[3])))].filter((name) => name && h.allowedEnvVars?.includes(name));

/** The address, or the program to start with its arguments and where: a shell line, the exec form, or the open plugin format's. Throws for one that cannot run. */
export function hookStart(h: HookHandler, o: Pick<RunOptions, 'cwd' | 'projectDir' | 'plugin' | 'env'>): HookStart {
  const p = o.plugin;
  const from = o.env ?? process.env;
  const setting = (all: string, key: string) => (p?.settings && Object.hasOwn(p.settings, key) ? p.settings[key] : all);
  const option = (s: string) => s.replace(OPTION_REF, setting);
  if (h.type === 'http') {
    const [vars, allowed] = [{ ...from, ...(p ? settingVars(p) : {}) }, sentVars(h)];
    const header = (v: string) => v.replace(HEADER_REF, (all, key: string | undefined, a: string | undefined, b: string | undefined) => (key !== undefined ? setting(all, key) : allowed.includes((a ?? b) as string) ? (vars[(a ?? b) as string] ?? '') : ''));
    return { url: option(h.url), headers: Object.fromEntries(Object.entries(h.headers ?? {}).map(([k, v]) => [k, header(v)])) };
  }
  const env = { ...from, PATH: hookPath(from), CLAUDE_PROJECT_DIR: o.projectDir, SILO_PROJECT_DIR: o.projectDir, ...(p ? { ...settingVars(p), CLAUDE_PLUGIN_ROOT: p.root, CLAUDE_PLUGIN_DATA: p.data, PLUGIN_ROOT: p.root, PLUGIN_DATA: p.data } : {}) };
  if (p?.portable) return { program: programOf(h.command, p.root) ?? h.command, args: (h.args ?? []).map((a) => portableArg(a, p)), cwd: p.root, env };
  const fill = (s: string) => option(pluginPlaceholders(placeholders(s, o.projectDir), p));
  if (h.args) return { program: expandHome(fill(h.command)), args: h.args.map(fill), cwd: o.cwd, env };
  // A shell would read a value again as code: it gets settings as variables alone
  const named = p ? new RegExp(OPTION_REF.source).exec(h.command) : null;
  if (named) throw new Error(`the plugin's hook has ${named[0]} in a shell line: it can use "args", or $CLAUDE_PLUGIN_OPTION_${named[1].toUpperCase()}`);
  // In a shell line the variables are set as well, so a folder whose name a shell would split is left to them
  const line = pluginPlaceholders(h.command, p, (dir) => SHELL_SAFE.test(dir));
  return { program: '/bin/sh', args: ['-c', line], cwd: o.cwd, env, line };
}

/** What it runs, as one line for a person: the plugin's settings filled in, a secret cut */
export const startText = (at: HookStart): string => scrub('url' in at ? at.url : (at.line ?? commandLine([at.program, ...at.args])));

/** Runs a command handler: shell form through sh -c, exec form (args) directly. Never rejects. */
export function runCommand(h: CommandHandler, input: string, o: RunOptions): Promise<RawResult> {
  return new Promise((resolve) => {
    if (o.signal?.aborted) return resolve({ kind: 'stopped' });
    let child: ReturnType<typeof spawn>;
    try {
      const at = hookStart(h, o) as Extract<HookStart, { program: string }>;
      const no = o.refuses?.(at);
      if (no) return resolve({ kind: 'error', message: no });
      if (o.plugin) fs.mkdirSync(o.plugin.data, { recursive: true });
      child = spawn(at.program, at.args, { cwd: at.cwd, env: at.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return resolve({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          /* gone */
        }
      }
    };
    const finish = (r: RawResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const timer = setTimeout(() => {
      kill();
      finish({ kind: 'timeout' });
    }, o.timeoutMs);
    const onAbort = () => {
      kill();
      finish({ kind: 'stopped' });
    };
    o.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf8');
    });
    child.on('error', (err) => finish({ kind: 'error', message: err.message }));
    child.on('close', (code, sig) => finish({ kind: 'exit', code: code ?? (sig ? 128 : 1), stdout, stderr }));
    child.stdin?.on('error', () => undefined); // a hook that does not read its input
    child.stdin?.end(input);
  });
}

/** POSTs the input; the status is the "exit code" (2xx is success), the body the stdout. Never rejects. */
export async function runHttp(h: HttpHandler, input: string, o: RunOptions): Promise<RawResult> {
  const at = hookStart(h, o) as Extract<HookStart, { url: string }>;
  const no = o.refuses?.(at);
  if (no) return { kind: 'error', message: no };
  const { url } = at;
  const headers: Record<string, string> = { 'content-type': 'application/json', ...at.headers };
  const timeout = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  try {
    const res = await netFetch(url, { method: 'POST', headers, body: input, signal });
    const body = (await res.text()).slice(0, MAX_OUTPUT);
    if (res.status < 200 || res.status > 299) return { kind: 'exit', code: res.status, stdout: '', stderr: `HTTP ${res.status}${body.trim() ? `: ${body.trim().split('\n')[0]}` : ''}` };
    return { kind: 'exit', code: 0, stdout: body, stderr: '' };
  } catch (err) {
    if (o.signal?.aborted) return { kind: 'stopped' };
    if (timeout.aborted) return { kind: 'timeout' };
    return { kind: 'error', message: reachMessage(err) ?? (err instanceof Error ? err.message : String(err)) };
  }
}

export function runHandler(h: HookHandler, input: string, o: RunOptions): Promise<RawResult> {
  return h.type === 'http' ? runHttp(h, input, o) : runCommand(h, input, o);
}

// ---------- Reading the output ----------

/** What a GoalCheck hook says of the session's goal, in the words of the app's own check (agent/goal-check.ts) */
export interface GoalSaid {
  decision: 'met' | 'not_yet' | 'impossible' | 'user' | 'limit';
  reason: string;
}
/** Of several hooks' words the first in this list counts: a goal is met when nobody says otherwise */
export const GOAL_WORDS: readonly GoalSaid['decision'][] = ['user', 'impossible', 'limit', 'not_yet', 'met'];

/** The JSON output fields this app reads. */
export interface HookOutput {
  continue?: boolean;
  stopReason?: string;
  suppressOutput?: boolean;
  systemMessage?: string;
  decision?: 'block' | 'approve';
  reason?: string;
  hookSpecificOutput?: {
    hookEventName?: string;
    permissionDecision?: 'allow' | 'deny' | 'ask';
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;
    additionalContext?: string;
    /** PermissionRequest */
    decision?: { behavior: 'allow' | 'deny'; message?: string; interrupt?: boolean; updatedInput?: Record<string, unknown> };
    /** PermissionDenied */
    retry?: boolean;
    /** GoalCheck */
    goalDecision?: GoalSaid['decision'];
    goalDecisionReason?: string;
    /** Compact: what stands in place of the earlier messages */
    summary?: string;
    /** PostToolUse, PostToolUseFailure: what the call returned instead (Claude Code's name; the second for an MCP tool, the third this app's) */
    updatedToolOutput?: unknown;
    updatedMCPToolOutput?: unknown;
    updatedOutput?: unknown;
  };
}

const OUTPUT_FIELDS = ['continue', 'stopReason', 'suppressOutput', 'systemMessage', 'decision', 'reason', 'hookSpecificOutput'];

/** Why an output object does not fit the schema, or null. */
export function outputProblem(o: Record<string, unknown>): string | null {
  const t = (k: string, type: string) => o[k] !== undefined && typeof o[k] !== type;
  if (t('continue', 'boolean')) return 'continue: expected true or false';
  if (t('stopReason', 'string')) return 'stopReason: expected a string';
  if (t('suppressOutput', 'boolean')) return 'suppressOutput: expected true or false';
  if (t('systemMessage', 'string')) return 'systemMessage: expected a string';
  if (o.decision !== undefined && o.decision !== 'block' && o.decision !== 'approve') return 'decision: expected "block"';
  if (t('reason', 'string')) return 'reason: expected a string';
  const s = o.hookSpecificOutput;
  if (s !== undefined) {
    if (!isRecord(s)) return 'hookSpecificOutput: expected an object';
    if (s.permissionDecision !== undefined && !['allow', 'deny', 'ask'].includes(String(s.permissionDecision))) return 'hookSpecificOutput.permissionDecision: expected "allow", "deny" or "ask"';
    if (s.permissionDecisionReason !== undefined && typeof s.permissionDecisionReason !== 'string') return 'hookSpecificOutput.permissionDecisionReason: expected a string';
    if (s.updatedInput !== undefined && !isRecord(s.updatedInput)) return 'hookSpecificOutput.updatedInput: expected an object';
    if (s.additionalContext !== undefined && typeof s.additionalContext !== 'string') return 'hookSpecificOutput.additionalContext: expected a string';
    if (s.goalDecision !== undefined && !(GOAL_WORDS as readonly unknown[]).includes(s.goalDecision)) return `hookSpecificOutput.goalDecision: expected ${GOAL_WORDS.map((w) => `"${w}"`).join(', ')}`;
    if (s.goalDecisionReason !== undefined && typeof s.goalDecisionReason !== 'string') return 'hookSpecificOutput.goalDecisionReason: expected a string';
    if (s.summary !== undefined && typeof s.summary !== 'string') return 'hookSpecificOutput.summary: expected a string';
    if (s.retry !== undefined && typeof s.retry !== 'boolean') return 'hookSpecificOutput.retry: expected true or false';
    if (s.decision !== undefined) {
      const at = 'hookSpecificOutput.decision';
      const d = s.decision;
      if (!isRecord(d) || (d.behavior !== 'allow' && d.behavior !== 'deny')) return `${at}: expected { "behavior": "allow" } or { "behavior": "deny" }`;
      if (d.message !== undefined && typeof d.message !== 'string') return `${at}.message: expected a string`;
      if (d.interrupt !== undefined && typeof d.interrupt !== 'boolean') return `${at}.interrupt: expected true or false`;
      if (d.updatedInput !== undefined && !isRecord(d.updatedInput)) return `${at}.updatedInput: expected an object`;
    }
  }
  return null;
}

/**
 * Stdout read by Claude Code's rule: one JSON object with only whitespace around it is JSON output; anything that does
 * not start with { and end with } is plain text; several lines that each parse are plain text unless one of them sets
 * an output field (then a parse failure); anything else that looks like an object and does not parse is a failure.
 */
export function parseStdout(stdout: string): { json: HookOutput } | { text: string } | { error: string } {
  const t = stdout.trim();
  if (!t) return { text: '' };
  if (!t.startsWith('{') || !t.endsWith('}')) return { text: t };
  try {
    const v = JSON.parse(t);
    if (!isRecord(v)) return { text: t };
    const p = outputProblem(v);
    return p ? { error: `JSON output failed validation: ${p}` } : { json: v as HookOutput };
  } catch (e) {
    const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1) {
      const parsed = lines.map((l) => {
        try {
          return { ok: true, v: JSON.parse(l) as unknown };
        } catch {
          return { ok: false, v: null };
        }
      });
      if (parsed.every((p) => p.ok)) {
        const sets = parsed.some((p) => isRecord(p.v) && OUTPUT_FIELDS.some((f) => f in (p.v as object)));
        return sets ? { error: 'stdout holds several JSON values; print the output object alone' } : { text: t };
      }
    }
    return { error: `JSON output could not be parsed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** What one handler decided, before the decisions of an event's hooks are merged. */
export interface Verdict {
  /** A failure (cannot start, timeout, bad output, non-blocking exit code): reported, and a block with onFailure "block" */
  failure?: string;
  /** The action is blocked; the reason (stderr, the JSON reason, or the failure with onFailure "block") */
  block?: string;
  permission?: 'allow' | 'deny' | 'ask';
  permissionReason?: string;
  updatedInput?: Record<string, unknown>;
  /** additionalContext, or plain stdout where it is context (UserPromptSubmit, SessionStart, PreCompact) */
  context?: string;
  systemMessage?: string;
  /** continue: false */
  stop?: { reason: string };
  /** PermissionDenied: the model may try the call again */
  retry?: boolean;
  /** GoalCheck */
  goal?: GoalSaid;
  /** Compact */
  summary?: string;
  /** PostToolUse, PostToolUseFailure: what stands for the call's result */
  output?: string;
  /** … and a hook that must see the result (failClosed) could not: nobody gets it */
  withheld?: true;
  /** It was not to run (engine.ts HooksInTry), which is told elsewhere */
  left?: true;
  exitCode?: number;
  /** The first line of stderr */
  stderr?: string;
  /** For the runs list: allow, deny, ask, a goal's word, summary, output, retry, block, context, timeout, stopped, error, or "" */
  label: string;
}

const firstLine = (s: string) => s.trim().split('\n')[0]?.trim() ?? '';

/** Events where plain stdout is context the model sees (PreCompact: instructions for the summary). */
const TEXT_IS_CONTEXT = new Set<HookEvent>(['UserPromptSubmit', 'SessionStart', 'PreCompact']);

/** Events that ask for a permission: their answer is allow, deny or ask, whichever of the spellings it comes in */
const ASKS_PERMISSION: ReadonlySet<HookEvent> = new Set<HookEvent>(['PreToolUse', 'PermissionRequest', 'SafetyCheck']);

/** Reads a JSON output object (from stdout, an HTTP body or a mod handler) into a verdict. */
export function verdictFromOutput(event: HookEvent, out: HookOutput, base: Partial<Verdict> = {}): Verdict {
  const v: Verdict = { label: '', ...base };
  const s = out.hookSpecificOutput ?? {};
  if (out.systemMessage?.trim()) v.systemMessage = out.systemMessage.trim();
  if (out.continue === false) v.stop = { reason: out.stopReason?.trim() ?? '' };
  if (ASKS_PERMISSION.has(event)) {
    // PermissionRequest has an object of its own; decision "approve"/"block" is the older spelling of permissionDecision allow/deny
    const own = event === 'PermissionRequest' ? s.decision : undefined;
    const p = own?.behavior ?? s.permissionDecision ?? (out.decision === 'approve' ? 'allow' : out.decision === 'block' ? 'deny' : undefined);
    if (p) {
      v.permission = p;
      const r = own?.message ?? s.permissionDecisionReason ?? out.reason;
      if (r?.trim()) v.permissionReason = r.trim();
      if (own?.behavior === 'deny' && own.interrupt) v.stop ??= { reason: v.permissionReason ?? '' };
    }
    const updated = own?.updatedInput ?? s.updatedInput;
    if (updated) v.updatedInput = updated;
  } else if (event === 'GoalCheck') {
    // (decision "block" is a Stop hook's way to say that there is more to do)
    const said = s.goalDecision ?? (out.decision === 'block' ? 'not_yet' : undefined);
    if (said) v.goal = { decision: said, reason: (s.goalDecisionReason ?? out.reason ?? '').trim() };
  } else if (out.decision === 'block') {
    v.block = out.reason?.trim() || 'Blocked by a hook.';
  }
  if (event === 'PermissionDenied' && s.retry) v.retry = true;
  if (AFTER_TOOL.has(event)) {
    const output = s.updatedToolOutput ?? s.updatedOutput ?? s.updatedMCPToolOutput;
    if (output !== undefined && output !== null) v.output = asText(output);
  }
  if (event === 'Compact' && s.summary?.trim()) v.summary = s.summary.trim();
  if (typeof s.additionalContext === 'string' && s.additionalContext.trim()) v.context = s.additionalContext.trim();
  v.label = v.block ? 'block' : v.permission ?? v.goal?.decision ?? (v.summary ? 'summary' : v.output !== undefined ? 'output' : v.retry ? 'retry' : v.stop ? 'stop' : v.context ? 'context' : v.systemMessage ? 'message' : '');
  return v;
}

const AFTER_TOOL: ReadonlySet<HookEvent> = new Set<HookEvent>(['PostToolUse', 'PostToolUseFailure']);

/** A tool's result as a hook writes it: text, Claude Code's `{ stdout, stderr }` or an MCP result's text parts; anything else as JSON */
function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (isRecord(v) && typeof v.stdout === 'string') return [v.stdout, v.stderr].filter((x): x is string => typeof x === 'string' && !!x).join('\n');
  const parts = isRecord(v) && Array.isArray(v.content) ? v.content : v;
  if (Array.isArray(parts) && parts.length && parts.every((p) => isRecord(p) && typeof p.text === 'string')) return parts.map((p: { text: string }) => p.text).join('\n');
  return JSON.stringify(v, null, 2);
}

/** Reads a raw result into a verdict, by the exit-code table of Claude Code's reference. */
export function readResult(event: HookEvent, h: { onFailure?: 'continue' | 'block' }, r: RawResult): Verdict {
  const blocksOnFailure = h.onFailure === 'block' && event !== 'Stop' && event !== 'SubagentStop';
  const fail = (what: string, detail: string, label: string, exitCode?: number): Verdict => {
    const v: Verdict = { failure: detail ? `${what}: ${detail}` : what, label, ...(exitCode !== undefined ? { exitCode } : {}) };
    if (detail) v.stderr = firstLine(detail);
    if (blocksOnFailure) {
      v.block = `${what === 'timed out' ? 'timed out' : 'failed'}; blocking because onFailure is "block"${detail ? `\n${firstLine(detail)}` : ''}`;
      v.label = 'block';
      if (AFTER_TOOL.has(event)) v.withheld = true;
    }
    return v;
  };
  // No failure to tell of, nor one that blocks: the action does not come about in a run that was stopped. A call's result
  // would still go into the conversation
  if (r.kind === 'stopped') return { label: 'stopped', ...(blocksOnFailure && AFTER_TOOL.has(event) ? { withheld: true as const } : {}) };
  if (r.kind === 'timeout') return fail('timed out', '', 'timeout');
  if (r.kind === 'error') return fail('could not run', r.message, 'error');
  const parsed = parseStdout(r.stdout);
  const stderr = firstLine(r.stderr);
  const base: Partial<Verdict> = { exitCode: r.code, ...(stderr ? { stderr } : {}) };
  if (r.code === 2) {
    // A missing script is not a reason to keep the model working (dash, the sh of many Linux systems, says "No such file" alone).
    if ((event === 'Stop' || event === 'SubagentStop' || event === 'TaskCompleted') && !r.stdout.trim() && /No such file|not found/i.test(r.stderr)) {
      return fail('Failed with non-blocking status code', stderr, 'error', r.code);
    }
    const v: Verdict = 'json' in parsed ? verdictFromOutput(event, parsed.json, base) : { label: '', ...base };
    // A goal's check that ends with 2 says "not yet", as `/goal --check` would read it: that is an answer, and blocks nothing
    if (event === 'GoalCheck') return { ...v, goal: { decision: 'not_yet', reason: (v.goal?.decision === 'not_yet' && v.goal.reason) || r.stderr.trim() }, label: 'not_yet' };
    // Exit 2 blocks whatever the JSON says; a JSON blocking decision's reason is used when it gives one.
    const jsonReason = 'json' in parsed ? (ASKS_PERMISSION.has(event) && v.permission === 'deny' ? v.permissionReason : v.block) : undefined;
    v.block = jsonReason || r.stderr.trim() || 'Blocked by a hook (exit code 2).';
    delete v.permission;
    delete v.updatedInput;
    v.label = 'block';
    return v;
  }
  if ('error' in parsed) return fail(parsed.error, '', 'error', r.code);
  if (r.code === 0) {
    if ('json' in parsed) return verdictFromOutput(event, parsed.json, base);
    const v: Verdict = { label: '', ...base };
    if (parsed.text && TEXT_IS_CONTEXT.has(event)) {
      v.context = parsed.text;
      v.label = 'context';
    }
    return v;
  }
  // Another exit code: valid JSON decides on its own (a failure with onFailure "block"), plain text is an error.
  if ('json' in parsed && !blocksOnFailure) return verdictFromOutput(event, parsed.json, base);
  return fail('Failed with non-blocking status code', stderr || `exit code ${r.code}`, 'error', r.code);
}
