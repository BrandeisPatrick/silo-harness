// The decisions of the app that a hook may take part in (docs/hooks.md): the answer to an approval card
// (PermissionRequest), Auto mode's verdict on an action (SafetyCheck), whether a goal is met (GoalCheck), the summary
// that takes the earlier messages' place (Compact) and whether a sub-session may start (SubagentStart). What a hook's yes
// never settles is not here but where the decision is: approvals.ts mayHookAllow, auto-mode.ts autoCheck. A hook that
// fails, is late or says nothing leaves the card and the model's summary where they were, allows nothing and pauses a goal.

import type { AgentEvent, AppConfig, PermissionMode, SessionGoal } from '../../shared/types';
import type { HookEvent } from '../../shared/hooks';
import type { McpTools } from '../mcp';
import { claudeToolInput, claudeToolName, type HookEngine, toolMatchNames, type FireContext, type HookOutcome } from '../hooks';
import { localPart } from '../platform';
import type { ApprovalResult } from '../tools';
import { INTERRUPTED, plainReason } from './approval-keys';
import type { Checker } from './checker';
import type { ClassifiedAction } from './classifier';
import type { Decisions } from './decided';
import { cleanReason } from './goal-check';
import type { CommandVerdict } from './goal-command';

export interface DecisionHost {
  readonly abortController: AbortController | null;
  readonly emit: (ev: AgentEvent) => void;
  readonly mcp: McpTools | null;
  readonly decisions: Decisions;
  sessionConfig(): AppConfig;
  hookEngine(): HookEngine | null;
  hasHooks(event: HookEvent): boolean;
  fireHook(event: HookEvent, fields: Record<string, unknown>, opts?: Pick<FireContext, 'match' | 'tool' | 'signal' | 'budgetMs'>): Promise<HookOutcome | null>;
}

/** A tool call as hooks see it: Claude Code's name and input with this app's own beside them, and what matchers and `if` rules go by */
export function hookCall(mcp: McpTools | null, name: string, args: unknown, cwd: string, id?: string): { fields: Record<string, unknown>; opts: Pick<FireContext, 'match' | 'tool'> } {
  const names = toolMatchNames(name);
  const input = claudeToolInput(name, args, localPart(cwd));
  const mcpTool = name.startsWith('mcp__') ? mcp?.names(name)?.tool : undefined;
  return {
    fields: { tool_name: claudeToolName(name), tool_input: input, ...(id ? { tool_use_id: id } : {}), silo_tool_name: name, silo_tool_input: args ?? {}, ...(mcpTool ? { silo_mcp_tool: mcpTool } : {}) },
    opts: { match: names, tool: { names, input } },
  };
}

/** What SubagentStart and SubagentStop call a sub-session that runs as no custom agent */
export const SUB_SESSION = 'sub-session';

/** Why the hooks said no: the reason they gave, else what the hook that blocked wrote; '' for none */
const whyNot = (out: HookOutcome): string => (out.block ? plainReason(out.block) : (out.permissionReason ?? '')).trim().replace(/[.\s]+$/, '');

/**
 * PermissionRequest, as an approval card is about to come up (in `silo run`: as the call is about to be refused).
 * Returns the hooks' answer, or null for the card. `card`: what it would say; `mayAllow`: false where a hook's yes does
 * not count, and only its no does.
 */
export async function permissionHooks(host: DecisionHost, call: { name: string; args?: unknown; id?: string }, card: { text: string; reason: string | null }, mayAllow: boolean): Promise<ApprovalResult | null> {
  if (!host.hasHooks('PermissionRequest')) return null;
  const { fields, opts } = hookCall(host.mcp, call.name, call.args, host.sessionConfig().workingDirectory, call.id);
  const signal = host.abortController?.signal;
  host.emit({ type: 'hook_status', text: `Asking a hook about ${call.name}…` });
  const out = await host.fireHook('PermissionRequest', { ...fields, silo_card: card }, { ...opts, signal });
  host.emit({ type: 'hook_status', text: null });
  if (signal?.aborted) return { ok: false, message: INTERRUPTED };
  if (out?.block || out?.permission === 'deny') {
    const why = whyNot(out);
    host.decisions.note(call.id, { ok: false, by: 'hook', hook: out.by });
    host.emit({ type: 'error', kind: 'notice', message: `A PermissionRequest hook denied ${call.name}${why ? `: ${why}` : ''}.` });
    return { ok: false, by: 'hook', message: `Not permitted: a hook denied this action${why ? `: ${why}` : ''}. Do not retry it or look for another way to the same end; continue with other work, or ask the user.` };
  }
  if (out?.permission !== 'allow' || !mayAllow) return null;
  // Allowed as it would have been changed: the call that waits is another one
  if (out.updatedInput) {
    host.emit({ type: 'error', kind: 'notice', message: `A PermissionRequest hook allowed ${call.name} with other arguments, which only a PreToolUse hook can set, so it asks.` });
    return null;
  }
  host.decisions.note(call.id, { ok: true, by: 'hook', hook: out.by });
  return { ok: true };
}

/**
 * SafetyCheck: who judges an action in Auto mode when a hook is for it. Yours, a plugin's or an organisation's does in
 * place of the model, and no answer of theirs blocks. A project's comes before the model and can only block, since its yes
 * is no opinion; so does yours where `mayAllow` is false (a protected path). Without a hook for this action: `model`, as
 * it was. One that breaks blocks, also beside one that allows.
 */
export function safetyChecker(host: DecisionHost, action: ClassifiedAction, model: Checker | null, mayAllow: boolean): Checker | null {
  if (!host.hasHooks('SafetyCheck')) return model;
  const cwd = host.sessionConfig().workingDirectory;
  const { fields, opts } = hookCall(host.mcp, action.name, action.args, cwd, action.callId);
  const asked = host.hookEngine()?.asked('SafetyCheck', { cwd, ...opts });
  const decide = mayAllow && !!asked?.deciders;
  if (!asked?.hooks || (!decide && !model)) return model;
  return {
    label: decide ? 'your SafetyCheck hook' : model!.label,
    async check(on, facts, signal) {
      const more = { silo_action: on.detail, ...(on.browser ? { silo_browser: on.browser } : {}), ...(on.sandbox ? { silo_sandbox: on.sandbox.kind } : {}) };
      const out = await host.fireHook('SafetyCheck', { ...fields, ...more }, { ...opts, signal });
      if (out?.block || out?.permission === 'deny') return { decision: 'block', reason: whyNot(out) || 'A SafetyCheck hook blocked it' };
      if (out?.failed) return null;
      if (out?.permission === 'allow' && decide) return { decision: 'allow', reason: '' };
      if (out?.permission === 'ask' && facts.mayAsk) return { decision: 'ask', reason: out.permissionReason ?? '' };
      return decide ? null : model!.check(on, facts, signal);
    },
  };
}

/**
 * GoalCheck, as a goal is about to be checked (one with a command: once that passed). null: the hooks leave it to the
 * goal's own check. A hook that breaks or gives no answer pauses the goal.
 */
export async function goalHooks(host: Pick<DecisionHost, 'hasHooks' | 'fireHook'>, goal: SessionGoal, last: string, signal: AbortSignal): Promise<CommandVerdict | null> {
  if (!host.hasHooks('GoalCheck')) return null;
  const out = await host.fireHook('GoalCheck', { goal: goal.condition, ...(goal.check ? { goal_command: goal.check } : {}), goal_checks: goal.checks, goal_set_at: new Date(goal.setAt).toISOString(), last_assistant_message: last }, { signal });
  if (!out || out.failed || out.block) return { pause: 'A GoalCheck hook failed.' };
  if (out.goal) return { decision: out.goal.decision, reason: cleanReason(out.goal.reason) || (out.goal.decision === 'met' ? '' : 'A GoalCheck hook says so.') };
  return out.deciders ? { pause: 'A GoalCheck hook gave no answer.' } : null;
}

/** Compact, as the earlier messages are about to be summarised: a hook's summary, a refusal, or neither, and the model writes it. */
export async function compactHooks(host: Pick<DecisionHost, 'hasHooks' | 'fireHook'>, what: { trigger: 'auto' | 'manual'; custom_instructions: string; conversation(): string }, signal: AbortSignal): Promise<{ summary?: string; block?: string }> {
  if (!host.hasHooks('Compact')) return {};
  const out = await host.fireHook('Compact', { ...what, conversation: what.conversation() }, { match: [what.trigger], signal });
  return out?.block ? { block: whyNot(out) } : { summary: out?.summary };
}

/** SubagentStart, as `host`'s session is about to start a sub-session: why hooks refuse it, or what they add to its conversation. */
export async function subagentHooks(host: Pick<DecisionHost, 'hasHooks' | 'fireHook'>, sub: { type: string; title: string; prompt: string; mode: PermissionMode; worktree: boolean }, signal?: AbortSignal): Promise<{ block?: string; context: string[] }> {
  if (!host.hasHooks('SubagentStart')) return { context: [] };
  const fields = { agent_type: sub.type, silo_title: sub.title, silo_prompt: sub.prompt, silo_mode: sub.mode, silo_worktree: sub.worktree };
  const out = await host.fireHook('SubagentStart', fields, { match: [...new Set([sub.type, SUB_SESSION])], signal });
  if (out?.block || out?.stop) return { block: whyNot(out) || out.stop?.reason || 'it stopped the run', context: [] };
  return { context: out?.context ?? [] };
}
