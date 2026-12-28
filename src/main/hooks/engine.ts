// The hook engine: for one occurrence of an event, the hooks that match it (from the settings files and from mods),
// run in parallel, each within its timeout, and their decisions merged: deny wins over ask wins over allow, and any
// block blocks. It keeps the recent runs for Settings → Hooks. No Electron: the headless tests drive it directly.

import os from 'node:os';
import type { HookEntryInfo, HookEvent, HookRunInfo, HookSourceKind } from '../../shared/hooks';
import { defaultTimeout, handlerKey, handlerLabel, hookName, MATCHER_EVENTS, SESSION_END_BUDGET_MS, SESSION_END_MAX_MS, TOOL_EVENTS, type HookGroup, type HookHandler } from './config';
import { ifRuleMatches, matcherMatches } from './match';
import { portableInput, readPortable } from './portable';
import { GOAL_WORDS, type GoalSaid, readResult, hookStart, runHandler, startText, verdictFromOutput, outputProblem, type HookOutput, type HookPlugin, type HookStart, type RawResult, type RunOptions, type Verdict } from './run';
import { isRecord, localPart, onMachine } from '../platform';

const RUNS_MAX = 200;
/** How long a mod's handler may take unless its manifest says otherwise (ms) */
export const MOD_HOOK_TIMEOUT_MS = 10_000;

/** A settings file's or a plugin's hooks, with where they come from. */
export interface SettingsHookSet {
  groups: HookGroup[];
  source: 'managed' | 'user' | 'project' | 'plugin';
  /** The file's path, or the plugin's name */
  label: string;
  plugin?: HookPlugin;
}

/** What the settings files and the plugins come to for a session's folder. */
export interface HooksInEffect {
  sets: SettingsHookSet[];
  /** disableAllHooks is set: only an organisation's own run (and mods') */
  disabled: boolean;
  /** An organisation lets no hook run but its own, mods' included */
  managedOnly?: boolean;
  /** … or counts no yes but that of its own hooks (mayAllow); the others still ask, refuse and add context */
  managedAllow?: boolean;
}

/** A mod that handles hooks: which events, and how long each may take. */
export interface ModHookSet {
  key: string;
  name: string;
  events: { event: HookEvent; timeoutMs: number }[];
}

export type ModHookReply = { result?: unknown; error?: string; skipped?: string };

export interface EngineOptions {
  /** The settings files' and the plugins' hooks that apply to a session in `cwd`, and whether your disableAllHooks is set */
  settings: (cwd: string) => HooksInEffect;
  /** The hooks the user turned off, by name (AppConfig.hooksOff); a mod's go with their mod */
  off?: () => readonly string[] | undefined;
  /** The mods that handle hooks now */
  mods?: () => ModHookSet[];
  /** Asks a mod's views to handle a hook */
  runMod?: (mod: string, event: HookEvent, input: Record<string, unknown>, timeoutMs: number) => Promise<ModHookReply>;
  /** Why this may not run (an organisation's list of what a hook may start and where it may post), or null. It then counts as one that cannot start. */
  refuses?: (at: HookStart, source: HookSourceKind) => string | null;
  /** The recent runs changed */
  onRuns?: () => void;
  log?: (line: string) => void;
}

/** What holds for the hooks where something is only tried out (a case, docs/cases.md) */
export interface HooksInTry {
  /** Why this one does not run there, or null */
  leaves(at: HookStart, source: HookSourceKind): string | null;
  /** One that would have run was left out */
  left(event: HookEvent, why: string): void;
}

/** What one occurrence of an event is, for the hooks that may handle it. */
export interface FireContext {
  sessionId: string;
  cwd: string;
  /** $CLAUDE_PROJECT_DIR (default: cwd; a session in a git worktree gives its project's folder, where the hooks' scripts are) */
  projectDir?: string;
  /** The session's environment (default: the app's) */
  env?: NodeJS.ProcessEnv;
  transcriptPath: string;
  /** This app's permission mode; the input carries Claude Code's name for it */
  permissionMode: string;
  /** A sub-session's event */
  sub?: boolean;
  /** The event's own fields of the input */
  fields: Record<string, unknown>;
  /** The values the matcher is tested against (tool names, the source, the trigger …) */
  match?: string[];
  /** Tool events: the tool's names and its Claude Code-shaped input, for `if` rules */
  tool?: { names: string[]; input: Record<string, unknown> };
  /** Ends the hooks that run with it (a Stop) */
  signal?: AbortSignal;
  /** Called with a handler's statusMessage while it runs, then with null */
  status?: (text: string | null) => void;
  /** All of them together get no longer than this (ms); on SessionEnd a longer timeout of a hook's own raises it */
  budgetMs?: number;
}

/**
 * Where a hook's process runs. Hooks are this Mac's: for a session on another machine theirs starts in the home folder, is
 * told the project's path there, and finds the machine's name in $SILO_MACHINE.
 */
function whereOf(ctx: Pick<FireContext, 'cwd' | 'projectDir' | 'env'>): { cwd: string; projectDir: string; env?: NodeJS.ProcessEnv } {
  const there = onMachine(ctx.cwd);
  if (!there) return { cwd: ctx.cwd, projectDir: ctx.projectDir ?? ctx.cwd, env: ctx.env };
  return { cwd: os.homedir(), projectDir: localPart(ctx.projectDir ?? ctx.cwd), env: { ...(ctx.env ?? process.env), SILO_MACHINE: there.host } };
}

/** The merged decision of an event's hooks. */
export interface HookOutcome {
  /** Hooks that ran (async ones included) */
  ran: number;
  /** Of those, how many were waited for and could have said yes (mayAllow) */
  deciders: number;
  /** One could not run, ran out of time or gave no valid answer */
  failed?: boolean;
  /** Set when the action is blocked: what the model (or the user) is told */
  block?: string;
  /** … and one of those that blocked only did not work (failClosed) */
  broke?: true;
  /** A hook blocked with a JSON decision (not exit code 2 or a failure) */
  jsonBlock?: boolean;
  permission?: 'allow' | 'deny' | 'ask';
  permissionReason?: string;
  /** Where the hook is from whose word that is */
  permissionBy?: HookSourceKind;
  /** The hook that blocked it or decided the permission, as Settings → Hooks lists it, and where it is from */
  by?: string;
  from?: HookSourceKind;
  updatedInput?: Record<string, unknown>;
  /** additionalContext and plain-stdout context, in the order the hooks are listed */
  context: string[];
  /** systemMessage of each hook, and the non-blocking errors: quiet notices in the transcript */
  notices: string[];
  /** continue: false. The run stops after this step; `reason` is shown to the user */
  stop?: { reason: string };
  /** PermissionDenied: the model may try the call again */
  retry?: boolean;
  /** GoalCheck: what they say of the goal */
  goal?: GoalSaid;
  /** Compact: the summary, the first hook's that has one */
  summary?: string;
  /** PostToolUse, PostToolUseFailure: what stands for the call's result, the first hook's that changed it */
  output?: string;
  /** … and a hook that must see it (failClosed) could not: nobody gets the result */
  withheld?: true;
}

interface Candidate {
  event: HookEvent;
  matcher: string;
  handler: HookHandler | { type: 'mod'; mod: string; name: string; timeoutMs: number };
  source: HookSourceKind;
  sourceLabel: string;
  plugin?: HookPlugin;
  /** Its yes counts (mayAllow) */
  yes: boolean;
}

/**
 * Whether a hook's yes counts: that a call may run, a goal is met, the summary is this. A project's file is someone
 * else's text: its hooks may refuse, ask and add. `managedOnly`: an organisation counts only its own (policy.managedRulesOnly).
 */
const mayAllow = (source: HookSourceKind, managedOnly?: boolean): boolean => source === 'managed' || (!managedOnly && source !== 'project');

/** What a hook said, as far as it has a say (mayAllow) */
function asHeard(c: Candidate, v: Verdict): Verdict {
  const yes = v.permission === 'allow' ? 'allow' : v.goal?.decision === 'met' ? 'say that a goal is met' : v.summary ? 'write the summary' : null;
  if (c.yes || !yes) return v;
  const { permission, permissionReason, goal, summary, ...rest } = v;
  const why = c.source === 'project' ? `a project's hook cannot ${yes}` : `only a hook of your organisation can ${yes}`;
  return { ...rest, label: v.context ? 'context' : '', stderr: v.stderr ?? why };
}

const PERMISSION_MODES: Record<string, string> = { ask: 'default', bypass: 'bypassPermissions' };

/** This app's permission mode as Claude Code names it. */
export function claudePermissionMode(mode: string): string {
  return PERMISSION_MODES[mode] ?? mode;
}

const nameOf = (c: Candidate): string => hookName(c.event, c.matcher, c.handler.type === 'mod' ? c.handler.name : handlerLabel(c.handler));

export class HookEngine {
  private runs: HookRunInfo[] = [];
  private nextRun = 1;
  private readonly o: EngineOptions;
  private trying: HooksInTry | null = null;

  constructor(o: EngineOptions) {
    this.o = o;
  }

  /** Every hook there is for a session in `cwd`, in the order they would run; those turned off say so. */
  entries(cwd: string): HookEntryInfo[] {
    const where = whereOf({ cwd });
    return this.candidates(cwd).map((c) => {
      const h = c.handler;
      const e: HookEntryInfo = {
        name: nameOf(c),
        ...(this.isOff(c) ? { off: true } : {}),
        event: c.event,
        matcher: c.matcher,
        type: h.type,
        command: h.type === 'mod' ? h.name : handlerLabel(h),
        timeout: h.type === 'mod' ? h.timeoutMs / 1000 : (h.timeout ?? defaultTimeout(c.event)),
        source: c.source,
        sourceLabel: c.sourceLabel,
      };
      if (h.type !== 'mod') {
        if (h.if) e.if = h.if;
        if (h.onFailure) e.onFailure = h.onFailure;
        if (h.statusMessage) e.statusMessage = h.statusMessage;
        if (h.type === 'command' && h.async) e.async = true;
        try {
          const at = hookStart(h, { ...where, plugin: c.plugin });
          const refused = this.o.refuses?.(at, c.source);
          if (refused) e.refused = refused;
          if (c.plugin && startText(at) !== e.command) e.runs = startText(at);
        } catch {
          /* it cannot run, and its last run says why */
        }
      }
      return e;
    });
  }

  /** Plugs the mods in: the ones that handle hooks, and how to ask their views (the mods feature calls this). */
  attachMods(list: () => ModHookSet[], run: NonNullable<EngineOptions['runMod']>): () => void {
    this.o.mods = list;
    this.o.runMod = run;
    return () => {
      if (this.o.mods === list) {
        this.o.mods = undefined;
        this.o.runMod = undefined;
      }
    };
  }

  /** From now on hooks run for something that is only tried out: they find $SILO_CASE in their environment and `silo_case` in their input, and some are left out */
  inTry(how: HooksInTry): void {
    this.trying = how;
  }

  disabled(cwd: string): boolean {
    return this.o.settings(cwd).disabled;
  }

  /** The settings hooks first (an organisation's, user, then project; the same handler once), then the plugins', then each mod's. */
  private candidates(cwd: string, event?: HookEvent): Candidate[] {
    const out: Candidate[] = [];
    const s = this.o.settings(cwd);
    const seen = new Set<string>();
    for (const set of s.sets) {
      if (set.source !== 'managed' && (s.disabled || s.managedOnly)) continue;
      for (const g of set.groups) {
        if (event && g.event !== event) continue;
        for (const h of g.handlers) {
          const key = `${set.plugin?.root ?? ''}\u0000${g.matcher}\u0000${handlerKey(g.event, h)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ event: g.event, matcher: g.matcher, handler: h, source: set.source, sourceLabel: set.label, plugin: set.plugin, yes: mayAllow(set.source, s.managedAllow) });
        }
      }
    }
    for (const m of (!s.managedOnly && this.o.mods?.()) || []) {
      for (const e of m.events) {
        if (event && e.event !== event) continue;
        out.push({ event: e.event, matcher: '', handler: { type: 'mod', mod: m.key, name: m.name, timeoutMs: e.timeoutMs }, source: 'mod', sourceLabel: m.name, yes: mayAllow('mod', s.managedAllow) });
      }
    }
    return out;
  }

  private isOff(c: Candidate): boolean {
    const off = this.o.off?.();
    return Boolean(off?.length) && (c.source === 'user' || c.source === 'project' || c.source === 'plugin') && off!.includes(nameOf(c));
  }

  /** Whether any hook could fire for `event` (so the caller can skip building the input). */
  has(event: HookEvent, cwd: string): boolean {
    return this.candidates(cwd, event).some((c) => !this.isOff(c));
  }

  /** Of the hooks one occurrence would run: how many, how many of them are waited for, and how many of those may say yes */
  asked(event: HookEvent, ctx: Pick<FireContext, 'cwd' | 'match' | 'tool' | 'sub'>): { hooks: number; waited: number; deciders: number } {
    const list = this.candidates(ctx.cwd, event).filter((c) => this.applies(c, event, ctx));
    const waited = list.filter((c) => !(c.handler.type === 'command' && c.handler.async));
    return { hooks: list.length, waited: waited.length, deciders: waited.filter((c) => c.yes).length };
  }

  /** The input JSON a handler receives. */
  input(event: HookEvent, ctx: FireContext): Record<string, unknown> {
    return { session_id: ctx.sessionId, transcript_path: ctx.transcriptPath, cwd: localPart(ctx.cwd), ...(onMachine(ctx.cwd) ? { machine: onMachine(ctx.cwd)!.host } : {}), ...(this.trying ? { silo_case: true } : {}), permission_mode: claudePermissionMode(ctx.permissionMode), hook_event_name: event, ...ctx.fields };
  }

  /** Runs the hooks of one occurrence and merges what they decided. Never throws. */
  async fire(event: HookEvent, ctx: FireContext): Promise<HookOutcome> {
    const outcome: HookOutcome = { ran: 0, deciders: 0, context: [], notices: [] };
    let list: Candidate[];
    try {
      list = this.candidates(ctx.cwd, event).filter((c) => this.applies(c, event, ctx));
    } catch (err) {
      this.o.log?.(`[hooks] ${event}: could not read the hooks: ${err instanceof Error ? err.message : String(err)}`);
      return outcome;
    }
    if (!list.length) return outcome;
    const input = this.input(event, ctx);
    const json = JSON.stringify(input);
    const label = ctx.tool ? `${event}:${ctx.tool.names[0]}` : event;
    const target = ctx.tool?.names[0] ?? ctx.match?.[0] ?? '';
    // SessionEnd shares one budget, raised by a longer timeout set on one of its hooks (up to 60 s).
    let budget = ctx.budgetMs;
    if (event === 'SessionEnd') {
      const longest = Math.max(0, ...list.map((c) => (c.handler.type === 'mod' ? 0 : (c.handler.timeout ?? 0) * 1000)));
      budget = Math.min(SESSION_END_MAX_MS, Math.max(budget ?? SESSION_END_BUDGET_MS, longest));
    }
    const started = Date.now();
    const where = whereOf(ctx);
    if (this.trying) where.env = { ...(where.env ?? process.env), SILO_CASE: '1' };
    const statuses = list.map((c) => (c.handler.type !== 'mod' ? c.handler.statusMessage : undefined)).filter((s): s is string => !!s);
    if (statuses.length) ctx.status?.(statuses[0]);
    const verdicts = await Promise.all(
      list.map(async (c): Promise<{ c: Candidate; v: Verdict | null }> => {
        const h = c.handler;
        const plugin = c.plugin;
        const text = plugin?.portable ? JSON.stringify(portableInput(event, input)) : json;
        const read = (r: RawResult, o: { onFailure?: 'continue' | 'block' }) => asHeard(c, plugin?.portable ? readPortable(event, r) : readResult(event, o, r));
        const why = this.leftOut(c, event, where);
        if (why !== null) return { c, v: { ...read({ kind: 'error', message: why }, h.type === 'mod' || (h.type === 'command' && h.async) ? {} : h), left: true } };
        outcome.ran++;
        const run = (cmd: HookHandler, o: RunOptions): Promise<RawResult> => runHandler(cmd, text, { ...o, refuses: (at) => this.o.refuses?.(at, c.source) ?? null });
        const own = h.type === 'mod' ? h.timeoutMs : (h.timeout ?? defaultTimeout(event)) * 1000;
        const left = budget === undefined ? own : Math.max(1, budget - (Date.now() - started));
        const timeoutMs = event === 'SessionEnd' ? left : Math.min(own, left);
        const t0 = Date.now();
        if (h.type === 'command' && h.async) {
          // In the background: no decision is waited for; its output is reported when it ends.
          void run(h, { ...where, timeoutMs: (h.timeout ?? defaultTimeout(event)) * 1000, plugin }).then((r) => {
            const v = read(r, {});
            this.record(c, event, target, v, Date.now() - t0, ctx.sessionId, r);
          });
          return { c, v: null };
        }
        if (c.yes) outcome.deciders++;
        if (h.type === 'mod') {
          const v = await this.runModHandler(h.mod, h.name, event, input, timeoutMs, ctx.signal);
          this.record(c, event, target, v, Date.now() - t0, ctx.sessionId);
          return { c, v };
        }
        const r = await run(h, { ...where, timeoutMs, signal: ctx.signal, plugin });
        const v = read(r, h);
        this.record(c, event, target, v, Date.now() - t0, ctx.sessionId, r);
        return { c, v };
      }),
    );
    if (statuses.length) ctx.status?.(null);
    this.merge(event, label, verdicts, outcome, input.tool_response ?? input.error);
    return outcome;
  }

  /** Why this hook does not run in a try, which is told of it, or null. It then counts as one that cannot start, and is no mistake of anybody's */
  private leftOut(c: Candidate, event: HookEvent, where: ReturnType<typeof whereOf>): string | null {
    if (!this.trying || c.handler.type === 'mod') return null;
    let why: string | null;
    try {
      why = this.trying.leaves(hookStart(c.handler, { ...where, plugin: c.plugin }), c.source);
    } catch {
      // (it cannot start at all, and says so itself)
      return null;
    }
    if (why !== null) this.trying.left(event, why);
    return why;
  }

  private applies(c: Candidate, event: HookEvent, ctx: Pick<FireContext, 'cwd' | 'match' | 'tool' | 'sub'>): boolean {
    if (this.isOff(c)) return false;
    if (MATCHER_EVENTS.has(event) && !matcherMatches(c.matcher, ctx.match ?? [])) return false;
    // The open format starts a session, and asks about a request, for the user's own sessions only
    if (c.plugin?.portable && ctx.sub && (event === 'SessionStart' || event === 'UserPromptSubmit')) return false;
    const rule = c.handler.type !== 'mod' ? c.handler.if : undefined;
    if (rule) {
      // `if` belongs to tool events; elsewhere a handler with it never runs.
      if (!TOOL_EVENTS.has(event) || !ctx.tool) return false;
      if (!ifRuleMatches(rule, ctx.tool.names, ctx.tool.input, localPart(ctx.cwd))) return false;
    }
    return true;
  }

  private async runModHandler(mod: string, name: string, event: HookEvent, input: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Verdict> {
    if (!this.o.runMod) return { label: 'skipped', failure: undefined };
    if (signal?.aborted) return { label: 'stopped' };
    let reply: ModHookReply | null;
    let stopped = () => {};
    try {
      reply = await Promise.race([
        new Promise<null>((r) => signal?.addEventListener('abort', (stopped = () => r(null)), { once: true })),
        this.o.runMod(mod, event, input, timeoutMs),
        new Promise<ModHookReply>((r) => setTimeout(() => r({ skipped: `did not answer within ${Math.round(timeoutMs / 100) / 10} s` }), timeoutMs + 50)),
      ]);
    } catch (err) {
      reply = { error: err instanceof Error ? err.message : String(err) };
    } finally {
      signal?.removeEventListener('abort', stopped);
    }
    if (!reply) return { label: 'stopped' };
    if (reply.skipped) {
      this.o.log?.(`[hooks] ${event}: the mod ${name} was skipped: ${reply.skipped}`);
      return { label: 'skipped', stderr: reply.skipped };
    }
    if (reply.error) return { label: 'error', failure: `the mod's handler failed: ${reply.error}`, stderr: reply.error.split('\n')[0] };
    const r = reply.result;
    if (r === undefined || r === null) return { label: '' };
    if (!isRecord(r)) return { label: 'error', failure: 'the mod\'s handler returned something that is not an output object', stderr: 'not an object' };
    const p = outputProblem(r);
    if (p) return { label: 'error', failure: `the mod's output failed validation: ${p}`, stderr: p };
    return verdictFromOutput(event, r as HookOutput);
  }

  /** `given`: a tool's result as the hooks got it. One that gives it back as it is changed nothing, and stands in nobody's way */
  private merge(event: HookEvent, label: string, verdicts: { c: Candidate; v: Verdict | null }[], out: HookOutcome, given?: unknown): void {
    const blocks: string[] = [];
    const rank = { allow: 1, ask: 2, deny: 3 } as const;
    for (const { c, v } of verdicts) {
      if (!v) continue;
      const cmd = c.handler.type === 'mod' ? `mod ${c.handler.name}` : handlerLabel(c.handler);
      if (v.failure) out.failed = true;
      if (v.failure && !v.block && !v.left) out.notices.push(`${label} hook error: [${cmd}]: ${v.failure}`);
      if (v.block) {
        if (!blocks.length) [out.by, out.from] = [cmd, c.source];
        const viaExit = v.exitCode === 2 || !!v.failure;
        // Claude Code's wording; on these events it is feedback for the model, not an error.
        const word = event === 'Stop' || event === 'SubagentStop' || event === 'TaskCompleted' ? 'feedback' : 'error';
        blocks.push(viaExit ? `${label} hook ${word}: [${cmd}]: ${v.block}` : v.block);
        if (!viaExit) out.jsonBlock = true;
        if (v.failure) out.broke = true;
      }
      if (v.permission && (!out.permission || rank[v.permission] > rank[out.permission])) {
        out.permission = v.permission;
        out.permissionBy = c.source;
        if (!blocks.length) [out.by, out.from] = [cmd, c.source];
        out.permissionReason = v.permissionReason;
        out.updatedInput = v.permission === 'allow' || v.permission === 'ask' ? v.updatedInput : undefined;
      } else if (v.permission && v.permission === out.permission && !out.updatedInput && v.updatedInput) {
        out.updatedInput = v.updatedInput;
      } else if (!v.permission && v.updatedInput && !out.permission && !out.updatedInput) out.updatedInput = v.updatedInput;
      if (v.context) out.context.push(v.context);
      if (v.systemMessage) out.notices.push(v.systemMessage);
      if (v.stop && !out.stop) out.stop = v.stop;
      if (v.retry) out.retry = true;
      if (v.goal && (!out.goal || GOAL_WORDS.indexOf(v.goal.decision) < GOAL_WORDS.indexOf(out.goal.decision))) out.goal = v.goal;
      out.summary ??= v.summary;
      if (v.output !== given) out.output ??= v.output;
      if (v.withheld) out.withheld = true;
    }
    // A hook that leaves the permission alone may still rewrite the input; one that denies takes any rewrite away.
    if (out.permission === 'deny') delete out.updatedInput;
    if (blocks.length) out.block = blocks.join('\n');
  }

  private record(c: Candidate, event: HookEvent, target: string, v: Verdict, durationMs: number, sessionId: string, raw?: RawResult): void {
    const h = c.handler;
    const run: HookRunInfo = {
      id: this.nextRun++,
      at: Date.now(),
      name: nameOf(c),
      event,
      target,
      type: h.type,
      command: h.type === 'mod' ? h.name : handlerLabel(h),
      source: c.source,
      sourceLabel: c.sourceLabel,
      decision: v.label,
      durationMs,
      sessionId,
    };
    if (raw?.kind === 'exit') run.exitCode = raw.code;
    const err = v.stderr ?? (v.failure ? v.failure.split('\n')[0] : undefined);
    if (err) run.stderr = err.slice(0, 300);
    this.runs.push(run);
    if (this.runs.length > RUNS_MAX) this.runs.splice(0, this.runs.length - RUNS_MAX);
    if (v.label === 'error' || v.label === 'timeout' || v.label === 'skipped') this.o.log?.(`[hooks] ${event}${target ? ` (${target})` : ''}: ${run.command}: ${v.label}${err ? `: ${err}` : ''}`);
    this.o.onRuns?.();
  }

  recentRuns(): HookRunInfo[] {
    return this.runs.map((r) => ({ ...r }));
  }

  clearRuns(): void {
    this.runs = [];
    this.o.onRuns?.();
  }
}
