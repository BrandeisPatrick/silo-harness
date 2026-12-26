import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../../shared/types';
import { allGroupsUpFront, essentialToolsOnly, errorMessage, isNativeAnthropic, resolveProvider, type ToolCall } from '../providers';
import type { McpTools } from '../mcp';
import { clip, type Msg, type Session } from '../sessions';
import { allowsTool } from '../workspace';
import { FOLDED_GROUPS_HEADING, GROUP_GUIDANCE, LOAD_TOOLS, SHOWN as SHOWN_NEXT_STEP, TOOL_GROUPS, cleanGroups, isMcpGroup, isToolGroup, loadToolsTool, nextStepOrNull, requestedGroups, type GroupId, type McpGroup, type Tool } from '../tools';
import { accessOf, offeredIn } from './flow-wall';
import { allTools, windowlessTools } from './tool-set';
import { toolOff } from './tools-off';
import type { AgentOptions } from './agent';
import type { SessionPrompt } from './session-prompt';

/** The service 'tool-swap' of an app that only tries things out (a case, docs/cases.md): what every session of it gets instead of these tools. It adds none that acts */
export type ToolSwap = (tools: Tool[]) => Tool[];

export interface ToolPoolHost {
  session: Session;
  readonly mcp: McpTools | null;
  readonly opts: AgentOptions;
  ownTools(): string[] | undefined;
  toolPool(cfg: AppConfig): Tool[];
  loadedGroups(): GroupId[];
  groupOf(t: Tool): GroupId | undefined;
  loadableGroups(cfg: AppConfig, pool?: Tool[]): GroupId[];
  defersGroups(cfg: AppConfig): boolean;
  loadGroups(cfg: AppConfig, groups: readonly GroupId[], pool?: Tool[]): GroupId[];
  groupLoadText(cfg: AppConfig, group: GroupId, pool: Tool[]): string;
  loadToolsResult(cfg: AppConfig, pool: Tool[], asked: string[]): string;
  sandboxOffered(cfg: AppConfig): boolean | 'sites' | 'there';
  readonly prompt: Pick<SessionPrompt, 'edit'>;
}

/**
 * The tools a run in this mode may use: built-in, registered and MCP ones (plan mode: the read-only ones and those that ask there), without
 * the optional ones when the tool set is trimmed. A session with a tool set of its own gets exactly the built-in and
 * registered tools it names, in every mode, and never an MCP tool; scoped tools are offered to no other session. A
 * custom agent (Session.agent) gets what its file allows of the usual ones. A registered tool with a built-in one's
 * name stands in its place (app.tools.register with replace), in every mode. What the user's settings turn off
 * (tools-off.ts) no session has. A step of a flow gets what the flow lets it do (flow-wall.ts). What was handed to this
 * session alone (AgentOptions.handed: a step's result, the answer of `silo run --schema`) it has whatever its agent's file says.
 * Of these, a request offers those of the tool groups the session has loaded (toolsFor).
 */
export function toolPool(host: ToolPoolHost, cfg: AppConfig): Tool[] {
  const left = (t: Tool): boolean => !toolOff(cfg, t.name, host.mcp);
  const registered = host.opts.tools?.() ?? [];
  const names = new Set(registered.map((t) => t.name));
  const builtInOf = (mode: AppConfig['permissionMode']): Tool[] => allTools(mode, host.sandboxOffered(cfg)).filter((t) => !names.has(t.name));
  const own = host.ownTools();
  if (own) {
    const pool = [...builtInOf('ask'), ...builtInOf('plan'), ...registered];
    const out: Tool[] = [];
    for (const name of own) {
      const t = pool.find((x) => x.name === name && !x.mcp);
      if (t && !out.includes(t)) out.push(t);
    }
    return out.filter(left);
  }
  const mcpTools = host.mcp?.tools() ?? [];
  const plan = cfg.permissionMode === 'plan';
  const essential = essentialToolsOnly(cfg);
  const extraTools = registered.filter((t) => !t.scoped && !(essential && t.optional));
  // next_step's card ends a turn the user reads; a sub-session's turns end in its parent instead
  const usual = builtInOf(cfg.permissionMode);
  const { unattended, editor } = host.opts;
  const builtIn = unattended || editor ? windowlessTools(usual, !unattended && editor?.questions) : usual.filter((t) => !(host.session.parentId && t.name === 'next_step'));
  const usable = [...builtIn, ...(plan ? extraTools.filter((t) => t.readOnly || t.inPlan) : extraTools), ...(plan ? mcpTools.filter((t) => t.mcp?.readOnly) : mcpTools)].filter(left);
  const swap = host.opts.app?.service<ToolSwap>('tool-swap');
  const every = swap ? swap(usable).filter((t) => left(t) && (!plan || !t.mcp || t.mcp.readOnly)) : usable;
  // A custom agent works with the tools its file allows
  const theirs = host.session.agent ? every.filter((t) => allowsTool(host.session.agent, t.name)) : every;
  const may = accessOf(host.session);
  return [...(may ? theirs.filter((t) => offeredIn(may, t, extraTools.includes(t))) : theirs), ...(host.opts.handed?.() ?? [])];
}

/**
 * The next_step card this turn showed with no reply written after it yet: its recap, and whether the reply came
 * before the call instead (in the message that made it). Null when there is none, or a reply already follows it.
 */
export function pendingCard(host: ToolPoolHost): { recap: string; replied: boolean } | null {
  const msgs = host.session.messages;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i] as { role?: string; content?: unknown; tool_call_id?: string; tool_calls?: { id: string; function?: { name?: string; arguments?: string } }[] };
    if (m.role === 'user') {
      if (typeof m.content === 'string' && m.content.startsWith('You returned an empty response.')) continue;
      return null;
    }
    if (m.role === 'assistant') {
      if (typeof m.content === 'string' && m.content.trim()) return null;
      continue;
    }
    if (m.role !== 'tool' || m.content !== SHOWN_NEXT_STEP) continue;
    for (let k = i - 1; k >= 0; k--) {
      const a = msgs[k] as typeof m;
      if (a.role !== 'assistant') continue;
      const call = (a.tool_calls ?? []).find((c) => c.id === m.tool_call_id && c.function?.name === 'next_step');
      if (!call) return null;
      const step = nextStepOrNull(call.function?.arguments ?? '');
      return step ? { recap: step.recap, replied: typeof a.content === 'string' && Boolean(a.content.trim()) } : null;
    }
    return null;
  }
  return null;
}

/** The tool groups this session has loaded (Session.toolGroups), in the order it loaded them. */
export function loadedGroups(host: ToolPoolHost): GroupId[] {
  return cleanGroups(host.session.toolGroups ?? []);
}

/**
 * A tool's group, when it is one the tool may belong to: an MCP tool only its own server's (mcp:…), any other tool
 * only a built-in group. So no tool can load, or be loaded with, a server it does not come from.
 */
export function groupOf(host: ToolPoolHost, t: Tool): GroupId | undefined {
  const g = t.group;
  if (!g) return undefined;
  return t.mcp ? (isMcpGroup(g) ? g : undefined) : isToolGroup(g) ? g : undefined;
}

/**
 * The groups this session loads when it needs them, loaded yet or not: those with tools in the pool, in their fixed
 * order. None when every group is offered up front (AppConfig.toolSet 'all') or the session has a tool set of its own.
 */
export function loadableGroups(host: ToolPoolHost, cfg: AppConfig, pool: Tool[] = host.toolPool(cfg)): GroupId[] {
  if (host.ownTools() || allGroupsUpFront(cfg)) return [];
  const out: GroupId[] = TOOL_GROUPS.filter((g) => pool.some((t) => host.groupOf(t) === g));
  // Then each MCP server with tools in the pool (connected, and in plan mode with a read-only tool), in its order
  for (const t of pool) {
    const g = host.groupOf(t);
    if (g && isMcpGroup(g) && !out.includes(g)) out.push(g);
  }
  return out;
}

/**
 * The tools a request offers, append-only for prompt caching: the core tools of the pool with load_tools after the
 * built-in ones (its definition the same all session long), then each loaded group's tools in the order the session
 * loaded them. A load adds at the end; nothing else changes the list. On Anthropic's native path every loadable
 * group's tools come after load_tools from the first request, in the groups' fixed order, loaded or not: that path
 * sends them deferred and a load references them (providers/anthropic.ts), so the list never changes at all.
 */
export function toolsFor(host: ToolPoolHost, cfg: AppConfig): Tool[] {
  const pool = host.toolPool(cfg);
  const loadable = host.loadableGroups(cfg, pool);
  if (!loadable.length) return pool;
  const offered = pool.filter((t) => !host.groupOf(t));
  const builtIn = new Set(allTools(cfg.permissionMode, host.sandboxOffered(cfg)));
  let at = 0;
  offered.forEach((t, i) => {
    if (builtIn.has(t)) at = i + 1;
  });
  offered.splice(at, 0, loadToolsTool(loadable));
  const groups = host.defersGroups(cfg) ? loadable : host.loadedGroups().filter((g) => loadable.includes(g));
  for (const g of groups) offered.push(...pool.filter((t) => host.groupOf(t) === g));
  return offered;
}

/** Anthropic's native path, which sends the groups' tools deferred from the first request (see toolsFor). */
export function defersGroups(host: ToolPoolHost, cfg: AppConfig): boolean {
  try {
    return isNativeAnthropic(resolveProvider(cfg));
  } catch {
    return false;
  }
}

/**
 * Loads tool groups into this session: their tools are offered from the next request on, for the rest of the
 * session (saved with it), after those it had. Returns those that were not loaded before; groups the session cannot
 * use are left out.
 */
export function loadGroups(host: ToolPoolHost, cfg: AppConfig, groups: readonly GroupId[], pool: Tool[] = host.toolPool(cfg)): GroupId[] {
  const loadable = host.loadableGroups(cfg, pool);
  const loaded = host.loadedGroups();
  const fresh = cleanGroups(groups).filter((g) => loadable.includes(g) && !loaded.includes(g));
  if (fresh.length) host.session.toolGroups = [...loaded, ...fresh];
  return fresh;
}

/**
 * What a group's load tells the model: its tools, and what it needs to know about them (the browser's rules, the
 * registered prompt sections of the group), which a system prompt that never changes cannot carry.
 */
export function groupLoadText(host: ToolPoolHost, cfg: AppConfig, group: GroupId, pool: Tool[]): string {
  const names = pool.filter((t) => host.groupOf(t) === group).map((t) => t.name);
  const parts = [`Loaded ${group}: ${names.join(', ')}.`];
  // An MCP server's load says nothing of its own: its tools' descriptions are the server's text, in their definitions
  if (isMcpGroup(group)) return parts[0];
  const guidance = GROUP_GUIDANCE[group] && host.prompt.edit(cfg, group, GROUP_GUIDANCE[group]!);
  if (guidance) parts.push(guidance);
  if (host.opts.prompt) {
    try {
      const own = host.opts.prompt({ cwd: cfg.workingDirectory, mode: cfg.permissionMode, sessionId: host.session.id, essential: essentialToolsOnly(cfg), onlyGroup: group, edit: (id, text) => host.prompt.edit(cfg, id, text) });
      if (own.trim()) parts.push(own.trim());
    } catch (err) {
      console.warn('[agent] a prompt section failed:', errorMessage(err));
    }
  }
  return parts.join('\n');
}

/** A load_tools call the agent makes itself, for a load the model did not ask for (see loadForCalls, run). */
export function syntheticLoad(host: ToolPoolHost, groups: GroupId[]): ToolCall {
  return { id: `call_load_${randomUUID().slice(0, 8)}`, type: 'function', function: { name: LOAD_TOOLS, arguments: JSON.stringify({ groups }) } };
}

/**
 * Before a reply's calls run: loads the groups they ask for (load_tools) and those they need (a tool called by name
 * before its group was loaded: an old session, a model that knows the name), which then runs as usual. Returns
 * load_tools' results by call id, and the groups loaded for calls by name, which get a load_tools call of the
 * agent's own (so their result, like every load's, is in the conversation). The run loop stores the results
 * without a tool row, an approval or hooks.
 */
export function loadForCalls(host: ToolPoolHost, calls: ToolCall[], cfg: AppConfig): { results: Map<string, string>; implied: GroupId[] } {
  const results = new Map<string, string>();
  const implied: GroupId[] = [];
  if (host.ownTools()) return { results, implied };
  const pool = host.toolPool(cfg);
  for (const call of calls) {
    if (call.function.name !== LOAD_TOOLS) continue;
    let args: unknown = call.function.arguments;
    try {
      args = JSON.parse(call.function.arguments || '{}');
    } catch {
      /* a bare list of names is read as it is */
    }
    results.set(call.id, host.loadToolsResult(cfg, pool, requestedGroups(args)));
  }
  for (const call of calls) {
    const hit = call.function.name === LOAD_TOOLS ? undefined : pool.find((t) => t.name === call.function.name);
    const group = hit && host.groupOf(hit);
    if (group) implied.push(...host.loadGroups(cfg, [group], pool));
  }
  return { results, implied };
}

/** What a load_tools call gets back: each group it loaded with its tools and guidance, and any it could not load. */
export function loadToolsResult(host: ToolPoolHost, cfg: AppConfig, pool: Tool[], asked: string[]): string {
  const known = host.loadableGroups(cfg, pool);
  if (!asked.length) return `Error: name the groups to load (${known.join(', ') || 'none here'}).`;
  const out: string[] = [];
  const had: string[] = [];
  const missing: string[] = [];
  const servers: string[] = [];
  for (const asked1 of asked) {
    // A server may be named without its "mcp:" when no built-in group has that name
    const name = !isToolGroup(asked1) && !asked1.startsWith('mcp:') && known.includes(`mcp:${asked1}` as McpGroup) ? `mcp:${asked1}` : asked1;
    if (!known.includes(name as GroupId)) (name.startsWith('mcp:') ? servers : missing).push(clip(name, 70));
    else if (host.loadGroups(cfg, [name as GroupId], pool).length) out.push(host.groupLoadText(cfg, name as GroupId, pool));
    else had.push(name);
  }
  if (had.length) out.push(`Already loaded: ${had.join(', ')}.`);
  // An MCP server that is off, not trusted, signed out or not connected has nothing to load: said plainly, no guess
  const plan = cfg.permissionMode === 'plan';
  for (const s of servers) out.push(`${out.length ? '' : 'Error: '}${s} is not an MCP server with tools to load here${plan ? ' in plan mode' : ''}.`);
  if (missing.length) out.push(`${out.length ? 'Not' : 'Error: not'} a tool group here: ${missing.join(', ')}. The groups are ${known.join(', ') || 'none'}.`);
  return out.join('\n\n');
}

/**
 * For a compaction brief: what the loads of the groups still loaded told the model, when those loads are in the
 * part being folded (their results would be lost with it, the tools would not).
 */
export function foldedGroupsText(host: ToolPoolHost, cfg: AppConfig, kept: Msg[]): string {
  if (host.ownTools()) return '';
  const inKept = new Set<string>();
  for (const m of kept) {
    if (m.role !== 'assistant') continue;
    for (const c of m.tool_calls ?? []) {
      if (c.type !== 'function' || c.function.name !== LOAD_TOOLS) continue;
      try {
        for (const g of requestedGroups(JSON.parse(c.function.arguments || '{}'))) inKept.add(g);
      } catch {
        /* not a list: nothing kept */
      }
    }
  }
  const pool = host.toolPool(cfg);
  const groups = host.loadedGroups().filter((g) => !inKept.has(g) && pool.some((t) => host.groupOf(t) === g));
  return groups.length ? `${FOLDED_GROUPS_HEADING}\n${groups.map((g) => host.groupLoadText(cfg, g, pool)).join('\n\n')}` : '';
}
