// The decisions of the app that a hook may take part in (docs/hooks.md): the answer to an approval card
// (PermissionRequest) and Auto mode's verdict on an action (SafetyCheck). What a hook's yes never settles is not here but
// where the decision is: approvals.ts mayHookAllow, auto-mode.ts autoCheck. A hook that fails, is late or says nothing
// leaves the card where it was, and allows nothing.

import type { AgentEvent, AppConfig } from '../../shared/types';
import type { HookEvent } from '../../shared/hooks';
import type { McpTools } from '../mcp';
import { claudeToolInput, claudeToolName, type HookEngine, toolMatchNames, type FireContext, type HookOutcome } from '../hooks';
import { localPart } from '../platform';
import type { ApprovalResult } from '../tools';
import { INTERRUPTED, plainReason } from './approval-keys';
import type { Checker } from './checker';
import type { ClassifiedAction } from './classifier';

export interface DecisionHost {
  readonly abortController: AbortController | null;
  readonly emit: (ev: AgentEvent) => void;
  readonly mcp: McpTools | null;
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
    host.emit({ type: 'error', kind: 'notice', message: `A PermissionRequest hook denied ${call.name}${why ? `: ${why}` : ''}.` });
    return { ok: false, by: 'hook', message: `Not permitted: a hook denied this action${why ? `: ${why}` : ''}. Do not retry it or look for another way to the same end; continue with other work, or ask the user.` };
  }
  if (out?.permission !== 'allow' || !mayAllow) return null;
  // Allowed as it would have been changed: the call that waits is another one
  if (out.updatedInput) {
    host.emit({ type: 'error', kind: 'notice', message: `A PermissionRequest hook allowed ${call.name} with other arguments, which only a PreToolUse hook can set, so it asks.` });
    return null;
  }
  return { ok: true };
}

/**
 * SafetyCheck: who judges an action in Auto mode when a hook is for it. Yours, a plugin's or an organisation's does in
 * place of the model, and no answer of theirs blocks. A project's comes before the model and can only block, since its yes
 * is no opinion; so does yours where `mayAllow` is false (a protected path). Without a hook for this action: `model`, as
 * it was.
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
      if (out?.permission === 'allow' && decide) return { decision: 'allow', reason: '' };
      if (out?.permission === 'ask' && facts.mayAsk) return { decision: 'ask', reason: out.permissionReason ?? '' };
      return decide ? null : model!.check(on, facts, signal);
    },
  };
}
