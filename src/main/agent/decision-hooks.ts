// The decisions of the app that a hook may take part in (docs/hooks.md): the answer to an approval card
// (PermissionRequest). What a hook's yes never settles is not here but where the card is: approvals.ts mayHookAllow.
// A hook that fails, is late or says nothing leaves the decision where it was.

import type { AgentEvent, AppConfig } from '../../shared/types';
import type { HookEvent } from '../../shared/hooks';
import type { McpTools } from '../mcp';
import { claudeToolInput, claudeToolName, toolMatchNames, type FireContext, type HookOutcome } from '../hooks';
import { localPart } from '../platform';
import type { ApprovalResult } from '../tools';
import { INTERRUPTED, plainReason } from './approval-keys';

export interface DecisionHost {
  readonly abortController: AbortController | null;
  readonly emit: (ev: AgentEvent) => void;
  readonly mcp: McpTools | null;
  sessionConfig(): AppConfig;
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
    const why = (out.block ? plainReason(out.block) : (out.permissionReason ?? '')).trim().replace(/[.\s]+$/, '');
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
