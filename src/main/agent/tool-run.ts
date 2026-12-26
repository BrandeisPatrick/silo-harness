import fs from 'node:fs';
import type { AgentEvent, AppConfig, FileChange, PermissionMode, SandboxMark } from '../../shared/types';
import { errorMessage, type ToolCall } from '../providers';
import { localPart, notRun, projectFolder, refusalIn, wasNotRun } from '../platform';
import { policy } from '../config';
import { approvalDetail, type McpTools } from '../mcp';
import { FAILED_RESULT, HOOK_NOTE_PREFIX, type Msg, type Session } from '../sessions';
import { OUTPUT_BUDGET, truncate, truncateMiddle, type ApprovalResult, type ApproveOptions, type BrowserApproval, type Tool, type ToolContext, type ToolResult } from '../tools';
import { askedByRule, BASH_TOOLS, blockedReason, compileRules, deniedByRule, EDIT_TOOLS, guardCommand, isReadOnlyCommand, judgedCommand, NOT_READ, type RuleVerdict, ruleVerdict, UNREAD_RULE, unreadReason } from '../permissions';
import { claudeToolName, nativeToolInput } from '../hooks';
import { allTools } from './tool-set';
import { offBy, refusedByRule, toolOff } from './tools-off';
import { byHook, type Decisions, ruleNamed } from './decided';
import type { Together } from './together';
import type { ToolDecision } from '../../shared/records';
import { argsProblem, readArgs, tidyArgs } from './tool-args';
import { plainReason, TIMED_OUT } from './approval-keys';
import type { Allowed, CardShows } from './approvals';
import { type DecisionHost, hookCall, permissionHooks } from './decision-hooks';
import type { Outcome, PermissionProbe, ToolTimer } from './perf';
import type { CallRef, PreparedTool } from './agent';
import type { SkillUse } from './skill-use';
import { untilStop } from './hooks';
import { LiveOutput, resultIsHooked } from './live-output';

/** The built-in tools (the reads below are shared only when the tool is the built-in one, not a registered namesake) */
const BUILT_IN_TOOLS: ReadonlySet<Tool> = new Set([...allTools('ask'), ...allTools('plan'), ...allTools('plan', true), ...allTools('plan', 'sites'), ...allTools('plan', 'there')]);
/**
 * Whether the app asks before this tool runs: one that something else registered, that is not read-only and does not
 * say it asks for itself. (An MCP server's tools, a mod's among them, ask in mcp/view.ts.)
 */
const asksFor = (tool: Tool): boolean => !tool.mcp && !tool.readOnly && !tool.asksItself && !BUILT_IN_TOOLS.has(tool);
/** Built-in tools that only read, safe to run alongside each other (Agent.shareable; bash is judged per command) */
const SHARED_READS = new Set(['read_file', 'grep', 'glob', 'list_directory', 'web_fetch']);
/** How long a result the hooks get whole, so that they can take something out of any part of it */
const HOOK_READS = 400_000;
/** The tools that work on one file, which may have skills of its own (`paths`) */
const FILE_TOOLS = new Set(['read_file', ...EDIT_TOOLS]);

export interface ToolRunHost extends DecisionHost {
  session: Session;
  sandboxBy: Map<string, 'check' | 'user'>;
  readonly decisions: Decisions;
  readonly together: Together;
  shownArgs: Map<string, Record<string, unknown>>;
  lane: Promise<void>;
  /** The commands that run now, by their call's id: what they print, and whether they can go to the background */
  readonly commands: Map<string, LiveOutput>;
  readonly getConfig: () => AppConfig;
  readonly emit: (ev: AgentEvent) => void;
  readonly mcp: McpTools | null;
  readonly skillUse: SkillUse;
  modelView(): Msg[];
  sessionConfig(): AppConfig;
  planRefuses(name: string, args: unknown): boolean;
  requestApproval(name: string, detail: string, target?: string, opts?: ApproveOptions, hookAllowed?: Allowed, call?: CallRef): Promise<ApprovalResult>;
  ask(name: string, detail: string, mode: PermissionMode, reason: string | null, programs: string[], custom?: boolean, browser?: BrowserApproval, session?: { key: string; label: string }, probe?: PermissionProbe, callId?: string, sandboxLine?: string, skill?: undefined, folder?: undefined, note?: undefined, together?: undefined, shows?: CardShows): Promise<ApprovalResult>;
  inLane<T>(fn: () => Promise<T>): Promise<T>;
  outcomeOf(ok: boolean, interrupted: boolean, content: string, timing?: ToolTimer): Outcome;
}

/**
 * The tool calls as the transcript keeps them. A tool may hide an argument that holds a secret (browser_type's text
 * for a password field): the stored call, the tool row and hooks get that version, the call runs on the real one.
 */
export async function storedCalls(host: ToolRunHost, calls: ToolCall[], tools: Tool[], ctx: ToolContext): Promise<ToolCall[]> {
  const out: ToolCall[] = [];
  for (const call of calls) {
    const tool = tools.find((t) => t.name === call.function.name);
    let shown: Record<string, unknown> | null = null;
    if (tool?.shownArgs) {
      try {
        shown = await tool.shownArgs(JSON.parse(call.function.arguments || '{}'), ctx);
      } catch {
        shown = null;
      }
    }
    if (!shown) {
      out.push(call);
      continue;
    }
    host.shownArgs.set(call.id, shown);
    out.push({ ...call, function: { ...call.function, arguments: JSON.stringify(shown) } });
  }
  return out;
}

/**
 * Whether a call may run alongside the other reads of its reply (agent/schedule.ts), judged on `args` (after the
 * PreToolUse hook, which may have rewritten them): the built-in file reads; web_fetch (every call fetches on its own,
 * its page cache is changed only between awaits, and each site question is its own card); bash only for a
 * command the guard reads as read-only and has nothing to say about; an MCP tool its server marks as read-only (the
 * mark that also lets it run without a card). Everything else runs alone: writes, any other command, the terminal, the
 * browser, sub-sessions, questions, plans, any other MCP tool, web_search (its own card and a provider's rate limit), and anything this cannot tell.
 */
export function shareable(host: ToolRunHost, name: string, args: unknown, tools: Tool[], cwd: string): boolean {
  const tool = tools.find((t) => t.name === name);
  if (tool?.mcp) return tool.mcp.readOnly && !tool.mcp.destructive;
  if (!tool || !BUILT_IN_TOOLS.has(tool)) return false;
  if (SHARED_READS.has(name)) return true;
  if (name !== 'bash') return false;
  const command = judgedCommand(name, args, cwd);
  if (command === null || !command.trim()) return false;
  try {
    return isReadOnlyCommand(command) && guardCommand(command, localPart(cwd)) === null;
  } catch {
    return false;
  }
}

/** An organisation's ask rule covers the call, whatever other ask rule was found first */
function askedByManaged(host: ToolRunHost, name: string, args: unknown, cwd: string): boolean {
  const files = host.sessionConfig().permissions?.managed?.files ?? [];
  return files.some(({ file, ask }) => ruleVerdict(compileRules(undefined, { project: { file, ask, deny: [] } }), name, args, cwd, name.startsWith('mcp__') ? host.mcp?.lookup(name)?.server : undefined));
}

/**
 * A call's first part, in call order: its arguments, the early exits (not JSON, an unknown tool, arguments that do not
 * fit the tool), the PreToolUse hook (which may rewrite the arguments, block, deny, ask or allow) and
 * tool_start. Returns the result of an early exit, or the call ready to run: its final arguments, `finish` (approval,
 * the tool, PostToolUse, tool_end) and `skip` (a stop came before it ran). `row: false`: a call of the app's that is
 * not in the conversation (goal-command.ts), so the window gets no row for it.
 */
export async function prepareTool(host: ToolRunHost, call: ToolCall, tools: Tool[], ctx: ToolContext, timing?: ToolTimer, opts: { row?: boolean } = {}): Promise<{ result: ToolResult } | PreparedTool> {
  // (a rule that came a moment ago holds for the next call already)
  policy.refresh();
  let args: unknown = readArgs(call.function.arguments);
  const row = (ev: Extract<AgentEvent, { type: 'tool_start' | 'tool_end' }>) => {
    if (opts.row !== false) host.emit(ev);
    else if (ev.type === 'tool_end') host.emit({ type: 'call_unseen', name, args, ok: ev.ok, decided: ev.decided });
  };
  const name = call.function.name;
  // The call's timing ends with how it ended (agent/perf.ts Outcome); an early exit ends it as failed or blocked
  const end = (r: ToolResult, outcome: Outcome): { result: ToolResult } => {
    timing?.done(outcome);
    return { result: r };
  };
  // Its row's end when it does not run, with what kept it from running (none: it was no call that could)
  const unrun = (result: string, decided?: ToolDecision, halted?: 'refused' | 'skipped') => row({ type: 'tool_end', id: call.id, name, result, ok: false, ...(halted ? { halted } : {}), durationMs: 0, ...(decided ? { decided } : {}) });
  if (args === undefined) {
    row({ type: 'tool_start', id: call.id, name, args: call.function.arguments });
    const content = `Error: arguments for ${name} were not valid JSON, so it was not run. Send the call again with valid JSON. They were: ${truncate(call.function.arguments, 500)}`;
    unrun(content);
    return end({ content }, 'failed');
  }
  // Arguments that hold a secret (Tool.shownArgs) reach the tool row and hooks hidden; the tool gets the real ones.
  let shown = host.shownArgs.get(call.id);
  host.shownArgs.delete(call.id);
  const hiddenKeys = (): string[] => (shown ? Object.keys(shown).filter((k) => JSON.stringify(shown![k]) !== JSON.stringify((args as Record<string, unknown>)?.[k])) : []);
  let hidden = hiddenKeys();
  const visible = (a: unknown): unknown => {
    if (!hidden.length || !a || typeof a !== 'object') return a;
    const o = { ...(a as Record<string, unknown>) };
    for (const k of hidden) if (k in o) o[k] = shown![k];
    return o;
  };
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    row({ type: 'tool_start', id: call.id, name, args: visible(args) });
    // (one the user turned off, or a deny rule covers whole: the model may know it from earlier in the session)
    const off = toolOff(host.sessionConfig(), name, host.mcp);
    const content = off ?? `Error: unknown tool "${name}". Available tools: ${tools.map((t) => t.name).join(', ')}`;
    unrun(content, off ? offBy(host.sessionConfig(), name, host.mcp) : undefined, off ? 'refused' : undefined);
    return end({ content }, off ? 'blocked' : 'failed');
  }
  // Arguments that do not fit the tool (tool-args.ts): nothing runs, no card and no hook; the model reads what to mend
  const misfit = argsProblem(tool, args);
  if (misfit) {
    row({ type: 'tool_start', id: call.id, name, args: visible(args) });
    unrun(misfit);
    return end({ content: misfit }, 'failed');
  }

  // PreToolUse: before the tool's own approval check. deny refuses the call, ask forces the card, allow skips it,
  // updatedInput replaces the arguments.
  const claudeName = claudeToolName(name);
  const seen = () => hookCall(host.mcp, name, visible(args), ctx.cwd, call.id);
  const preAt = performance.now();
  const before = seen();
  const pre = await host.fireHook('PreToolUse', before.fields, { ...before.opts, signal: ctx.signal });
  timing?.preHook(performance.now() - preAt);
  if (pre?.updatedInput && !pre.block && pre.permission !== 'deny') {
    const real = args as Record<string, unknown>;
    args = tidyArgs(tool, nativeToolInput(name, pre.updatedInput));
    // A hook that hands the hidden value back as it saw it (•••) keeps the real one
    if (hidden.length && args && typeof args === 'object') {
      const o = args as Record<string, unknown>;
      for (const k of hidden) if (JSON.stringify(o[k]) === JSON.stringify(shown![k])) o[k] = real?.[k];
    }
    hidden = hiddenKeys();
  }
  row({ type: 'tool_start', id: call.id, name, args: visible(args) });
  if (pre?.block || pre?.permission === 'deny') {
    const content = pre.block ?? `PreToolUse:${claudeName} hook denied this tool call${pre.permissionReason ? `: ${pre.permissionReason}` : '.'}`;
    unrun(content, byHook(false, pre), 'refused');
    host.emit({ type: 'error', kind: 'notice', message: `A PreToolUse hook blocked ${name}: ${pre.block ? plainReason(content) : pre.permissionReason || 'denied'}` });
    return end({ content }, 'blocked');
  }
  // A hook's own arguments are checked like the model's
  const rewritten = pre?.updatedInput ? argsProblem(tool, args) : null;
  if (rewritten) {
    const content = rewritten.replace(/^Error: /, 'Error: a PreToolUse hook changed the arguments. ');
    unrun(content);
    return end({ content }, 'failed');
  }
  const hookContext = pre?.context ?? [];
  // PermissionDenied: hears of every refusal but a PreToolUse hook's own; what the check blocked it may let the model try again
  const denied = async (r: ApprovalResult): Promise<ApprovalResult> => {
    if (r.ok || ctx.signal?.aborted) return r;
    const { fields, opts: on } = seen();
    const out = await host.fireHook('PermissionDenied', { ...fields, reason: blockedReason(r.message) ?? r.message, silo_denied_by: r.by }, { ...on, signal: ctx.signal });
    return out?.retry && r.by === 'check' ? { ...r, message: `${r.message}\nA PermissionDenied hook says that you may try this call again.` } : r;
  };
  // (the hook's allow; or, once a card was answered below, whose card it was: an ask rule's Allow does not stand in for a browser card)
  let allowed: Allowed = pre?.permission === 'allow';
  let asks = pre?.permission === 'ask';
  let askReason = pre?.permissionReason || 'a PreToolUse hook asks you to confirm this call';
  let byRule = false;
  /** What that card showed of a write or an edit (nothing, when it could not be made then) */
  let onCard: { change?: FileChange } | undefined;
  // Permission rules (permissions/rules.ts), after the hook and whatever it said: a deny rule refuses in every mode, Bypass
  // included; an ask rule shows a card in every mode (but where Plan mode refuses the call anyway). A hook's allow
  // beats neither.
  const scfg = host.sessionConfig();
  const line = judgedCommand(name, args, localPart(ctx.cwd));
  let unread: string | null = null;
  let verdict: RuleVerdict | null = null;
  // An organisation that asks, by a rule or a hook, wants the user's own answer: no hook's yes stands for it
  let theirs = false;
  try {
    unread = line ? unreadReason(line, name === 'terminal_run') : null;
    if (!unread) verdict = ruleVerdict(compileRules(scfg.allowRules?.[projectFolder(ctx.cwd)], scfg.permissions), name, args, localPart(ctx.cwd), name.startsWith('mcp__') ? host.mcp?.lookup(name)?.server : undefined);
    theirs = (pre?.permission === 'ask' && pre.permissionBy === 'managed') || ((verdict?.list === 'ask' || asks) && askedByManaged(host, name, args, localPart(ctx.cwd)));
  } catch (err) {
    // (a line that Silo breaks on is no reason to end the run, nor to let it by)
    if (!line) throw err;
    unread = NOT_READ;
  }
  if (unread) {
    // (no rule and no guard has seen all of it: a hook's allow and Bypass count for nothing here either)
    unrun(unread, { ok: false, by: 'rule', rule: UNREAD_RULE }, 'refused');
    await denied({ ok: false, message: unread, by: 'rule' });
    return end({ content: unread }, 'blocked');
  }
  if (verdict?.list === 'deny') {
    const content = deniedByRule(verdict.rule, verdict.file);
    unrun(content, refusedByRule(verdict.rule, verdict.file), 'refused');
    await denied({ ok: false, message: content, by: 'rule' });
    return end({ content }, 'blocked');
  }
  if (verdict?.list === 'ask' && !host.planRefuses(name, args)) {
    asks = true;
    byRule = pre?.permission !== 'ask';
    askReason = askedByRule(verdict.rule, verdict.file);
  }
  /** What settled it, with the hook that allowed it, or the hook or rule that had a person asked */
  const decided = (): ToolDecision => {
    const d = host.decisions.take(call.id);
    if (d.by !== 'hook' && d.by !== 'person') return d;
    if (byRule) return { ...d, rule: policy.owns(verdict!.file) ? `permissions.ask: ${verdict!.rule}` : ruleNamed(verdict!.rule, verdict!.file) };
    if (!pre?.permission || d.hook) return d;
    return d.by === 'hook' ? byHook(d.ok, pre) : { ...d, hook: pre.by };
  };
  if (asks) {
    // The card comes up whatever the mode says; once answered, the tool's own check asks no more. One card at a
    // time: it waits for the cards of calls still running before it.
    const input = seen().opts.tool!.input;
    const what = typeof input.command === 'string' ? input.command : typeof input.file_path === 'string' ? input.file_path : truncate(JSON.stringify(args ?? {}), 800);
    const probe = timing?.permission();
    const answer = await host.inLane(async (): Promise<ApprovalResult> => {
      if (ctx.signal?.aborted) return { ok: false, message: notRun(ctx.signal) };
      const said = await permissionHooks(host, { name, args: visible(args), id: call.id }, { text: what, reason: askReason }, !theirs);
      allowed = said ? true : byRule ? 'rule' : 'card';
      // (a call that cannot be made says so once it runs)
      if (!said) onCard = { change: await tool.changeOf?.(args, ctx).catch(() => undefined) };
      return said ?? host.ask(name, what, host.getConfig().permissionMode, askReason, [], true, undefined, undefined, probe, call.id, undefined, undefined, undefined, undefined, undefined, onCard);
    });
    probe?.settle('hook', answer.ok);
    if (!answer.ok) {
      await denied(answer.by ? answer : { ...answer, by: 'user' });
      if (ctx.signal?.aborted) host.decisions.note(call.id, { ok: false, by: 'stop' });
      unrun(answer.message, decided(), ctx.signal?.aborted ? 'skipped' : 'refused');
      return end({ content: answer.message }, ctx.signal?.aborted ? 'stopped' : 'denied');
    }
  }
  timing?.ready();

  const finish = async (): Promise<ToolResult> => {
    // durationMs covers the tool's own work: time spent waiting on an approval card is left out.
    let waited = 0;
    // The last answer to whether it may
    let said: 'yes' | 'no' | undefined;
    const timedCtx: ToolContext = {
      ...ctx,
      others: () => host.together.after(call.id),
      approve: async (toolName, detail, target, approveOpts) => {
        const askedAt = Date.now();
        // What a rule's or a hook's card showed is what may be written: not what the file has become since
        if (onCard && approveOpts?.change && JSON.stringify(onCard.change) !== JSON.stringify(approveOpts.change)) throw new Error('Not written: the file changed on disk while this waited for an answer. Read it again first.');
        try {
          const answer = await denied(await host.requestApproval(toolName, detail, target, approveOpts, allowed, { id: call.id, args: visible(args), timing }));
          said = answer.ok ? 'yes' : 'no';
          return answer;
        } finally {
          waited += Date.now() - askedAt;
        }
      },
    };
    // ask_user's question card: the user's wait is its own number in the timing record, not tool time (agent/perf.ts)
    const ask = ctx.askUser;
    if (ask && timing) {
      timedCtx.askUser = async (questions) => {
        const probe = timing.permission();
        probe.cardShown();
        try {
          return await ask(questions);
        } finally {
          probe.cardAnswered();
          probe.settle('question', true);
        }
      };
    }
    if (name === 'bash' && opts.row !== false && !resultIsHooked(host.hookEngine(), { cwd: ctx.cwd, ...seen().opts })) {
      const live = new LiveOutput(call.id, host.emit);
      host.commands.set(call.id, live);
      timedCtx.live = (leave) => live.run(leave);
    }
    const started = Date.now();
    const elapsed = () => Math.max(0, Date.now() - started - waited);
    let result: ToolResult;
    timing?.started();
    try {
      const ok = asksFor(tool) ? await timedCtx.approve(name, approvalDetail(visible(args)), undefined, { custom: true, sessionKey: `tool:${name}`, sessionLabel: `Allow ${name} for this session` }) : null;
      result = ok && !ok.ok ? { content: ok.message } : await tool.run(args, timedCtx);
      result.content = truncate(result.content);
    } catch (err) {
      if (BASH_TOOLS.has(name) && !said && isMistake(err)) {
        // (the tool looks at the line before it asks whether it may: nothing has run)
        const no: ApprovalResult = { ok: false, message: NOT_READ, by: 'rule' };
        said = 'no';
        host.decisions.note(call.id, { ok: false, by: 'rule', rule: UNREAD_RULE });
        await denied(no);
        result = { content: NOT_READ };
      } else result = { content: `Error: ${errorMessage(err)}`, notAllowed: refusalIn(err) };
    } finally {
      host.commands.delete(call.id);
    }
    if (result.notAllowed) host.decisions.note(call.id, { ok: false, by: 'organisation', rule: policy.key(result.notAllowed) });
    timing?.ran();
    const durationMs = elapsed();
    // The same rule the saved transcript applies when it is shown again (sessions.ts).
    const ok = !FAILED_RESULT.test(result.content);
    // A bash call in the shell sandbox: its row's mark, kept with the session (who allowed a run outside, too)
    let sandbox: SandboxMark | undefined;
    if (result.sandbox) {
      const by = host.sandboxBy.get(call.id);
      sandbox = { ...result.sandbox, ...(result.sandbox.outside && by ? { by } : {}) };
      timing?.sandboxed(sandbox);
    }
    host.sandboxBy.delete(call.id);
    if (result.hiddenArgs && !hidden.length) {
      // The call found a secret the look before it missed (the field turned into a password field meanwhile): hide it
      // in the stored call too, which is this same object, and from the PostToolUse hooks.
      shown = result.hiddenArgs;
      hidden = hiddenKeys();
      call.function.arguments = JSON.stringify(visible(args));
    }

    // PostToolUse / PostToolUseFailure: what they say reaches the model with the result.
    const extra: string[] = hookContext.length ? [`${HOOK_NOTE_PREFIX}context: PreToolUse]\n${hookContext.join('\n\n')}`] : [];
    const interrupted = wasNotRun(result.content) || !!ctx.signal?.aborted;
    const outcome: Outcome = host.outcomeOf(ok, interrupted, result.content, timing);
    const postAt = performance.now();
    const after = seen();
    // Of a long result the hooks read the whole, which is about to go to a file, and not the start and the end
    const { whole, leaves, ...rest } = result;
    const given = whole && whole.text.length <= HOOK_READS ? whole.text : rest.content;
    result = rest;
    const post = ok
      ? await host.fireHook('PostToolUse', { ...after.fields, tool_response: given }, { ...after.opts, ...untilStop(ctx.signal) })
      : await host.fireHook('PostToolUseFailure', { ...after.fields, error: given, is_interrupt: interrupted }, { ...after.opts, ...untilStop(ctx.signal) });
    await ctx.afterHooks?.(Boolean(post?.ran)).catch((err: unknown) => console.warn('[agent] what the hooks made of a file could not be noted:', err));
    timing?.postHook(performance.now() - postAt);
    const event = ok ? 'PostToolUse' : 'PostToolUseFailure';
    // What a hook puts in the result's place is what the row, the model and the saved conversation get. No image then, and
    // no file: what the hook took out of the text may be in them
    const cut = whole ? (text: string) => truncateMiddle(text, OUTPUT_BUDGET) : truncate;
    const replaced = !!post?.withheld || post?.output !== undefined;
    if (replaced && leaves) fs.rmSync(leaves, { force: true });
    if (whole && !replaced) result.content = truncate(whole.keep(post?.ran && given !== whole.text ? 'it is too long for the hook that looks at results' : undefined));
    if (sandbox) {
      // (what the first run printed is not in the result: no hook has seen it)
      if (post?.ran) sandbox = { ...sandbox, first: undefined };
      if (replaced && sandbox.blocked && sandbox.blocked.kind !== 'site') sandbox = { ...sandbox, blocked: { ...sandbox.blocked, line: '' } };
      if (opts.row !== false) (host.session.sandboxed ??= {})[call.id] = sandbox;
    }
    if (result.change && opts.row !== false) (host.session.fileChanges ??= {})[call.id] = result.change;
    if (post?.withheld) result = { ...result, content: `${ok ? '' : 'Error: '}The call ran, and what it returned is withheld: a ${event} hook that has to see it failed.`, image: undefined };
    else if (post?.output !== undefined) result = { ...result, content: cut(ok || FAILED_RESULT.test(post.output) ? post.output : `Error: ${post.output}`), image: undefined };
    if (post?.block) {
      extra.push(post.block);
      host.emit({ type: 'error', kind: 'notice', message: `A ${event} hook flagged ${name}: ${plainReason(post.block)}` });
    }
    if (post?.context.length) extra.push(`${HOOK_NOTE_PREFIX}context: ${event}]\n${post.context.join('\n\n')}`);
    if (extra.length) result = { ...result, content: `${result.content}\n\n${extra.join('\n\n')}` };
    const no = said === 'no' || (!ok && result.notAllowed !== undefined);
    row({ type: 'tool_end', id: call.id, name, result: result.content, ok, ...(result.exit === undefined ? {} : { exit: result.exit }), ...(no || interrupted ? { halted: !no ? ('stopped' as const) : interrupted ? ('skipped' as const) : ('refused' as const) } : {}), image: result.image, durationMs, ...(sandbox ? { sandbox } : {}), ...(result.change ? { change: result.change } : {}), decided: decided() });
    timing?.done(outcome);
    // The skills that are for this file: for the model only, so after the row got its result
    const file = (args as { path?: unknown } | null)?.path;
    const note = ok && FILE_TOOLS.has(name) && typeof file === 'string' ? host.skillUse.noteFor(file, ctx.skills, localPart(ctx.cwd), () => host.modelView()) : '';
    return note ? { ...result, content: `${result.content}\n\n${note}` } : result;
  };
  // A stop came before the call could run: its row ends, and the model reads that it did not run
  const skip = (): ToolResult => {
    host.decisions.take(call.id);
    const content = notRun(ctx.signal);
    unrun(content, { ok: false, by: 'stop' }, 'skipped');
    timing?.done('stopped');
    return { content };
  };
  return { args, finish, skip };
}

/**
 * One approval card or safety check at a time, across the calls of a reply that run together: `fn` starts once the
 * one before it has ended. A call that needs neither never waits here.
 */
export function inLane<T>(host: ToolRunHost, fn: () => Promise<T>): Promise<T> {
  const run = host.lane.then(fn);
  host.lane = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** An error of the language, which no part of Silo throws on purpose: one of its own mistakes */
const isMistake = (err: unknown): boolean => [TypeError, RangeError, ReferenceError, SyntaxError, URIError].some((E) => err instanceof E);

/** How a call that ran ended, for its timing record: read from its permission answers and its result (not kept). */
export function outcomeOf(host: ToolRunHost, ok: boolean, interrupted: boolean, content: string, timing?: ToolTimer): Outcome {
  if (interrupted) return 'stopped';
  const refused = timing?.span.permission.find((p) => !p.ok);
  if (refused) return refused.check === 'block' || refused.check === 'error' ? 'blocked' : 'denied';
  if (TIMED_OUT.test(content)) return 'timed_out';
  return ok ? 'ok' : 'failed';
}
