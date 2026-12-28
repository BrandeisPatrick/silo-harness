// What one project folder has of the MCP servers: its own project's, the user's and the plugins', with the names the
// model gets for their tools. manager.ts runs the servers and keeps a view for each folder; a session goes by the view
// of its own folder, so it neither sees nor calls another project's tools, whichever project is on screen.

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Tool as SdkTool } from '@modelcontextprotocol/sdk/types.js';
import type { McpCallNames, McpScope, McpServerConfig, McpStatus, McpToolInfo } from '../../shared/types';
import type { McpGroup, Tool, ToolResult } from '../tools';
import type { PluginServer } from '../workspace';
import { approvalDetail, type CallResult, MAX_GROUP_NAME, sanitizeName } from './results';

const MAX_TOOL_NAME = 64;

/** A server the manager runs */
export interface Entry {
  name: string;
  scope: McpScope;
  /** A project's server: the project's folder ('' for the user's own and a plugin's, which every folder shares) */
  folder: string;
  plugin?: PluginServer;
  config: McpServerConfig;
  /** JSON of the config: a changed signature means disconnect and reconnect */
  signature: string;
  status: McpStatus;
  error?: string;
  tools: McpToolInfo[];
  sdkTools: SdkTool[];
  client: Client | null;
  transport: 'stdio' | 'http' | 'sse';
  serverInfo?: { name: string; version: string; title?: string };
  stderr: string[];
  /** Bumped on every connect and disconnect so results of a superseded attempt are ignored */
  generation: number;
  /** Tools filtered out by enabledTools/disabledTools */
  hiddenTools: string[];
  /** The same tools, described (for Settings, which lists them as off) */
  offTools?: McpToolInfo[];
  /** The server's `instructions`, capped (untrusted) */
  instructions?: string;
  /** A stdio server that exited after it was connected: respawned once on the next tool call */
  respawn?: boolean;
  /** The automatic reconnection in progress, if any: the quick tries it has left, and what ends its wait before the next one */
  loop?: { cancelled: boolean; quick: number; wake?: () => void } | null;
  /** The last try found no way to the server (results.ts isAway) */
  away?: boolean;
  /** The sign-in in progress, if any */
  signIn?: AbortController | null;
  /** OAuth tokens are stored for this server */
  signedIn?: boolean;
  /** Why the last connection attempt failed */
  lastError?: string;
  /** Not a server at all: a mod's tools */
  mod?: ModServer;
}

/** The tools of a mod (mods/tools.ts): a session has them as a server's, so what holds for a server's holds for them. */
export interface ModServer {
  /** What rules and tool names call it: mod_<id> */
  name: string;
  /** The mod's name, for the window */
  label: string;
  scope: McpScope;
  /** A project's mod: the project's folder ('' for the others) */
  folder: string;
  tools: { name: string; description: string; parameters: Record<string, unknown>; readOnly: boolean }[];
  call(tool: string, input: unknown, signal?: AbortSignal, sessionId?: string): Promise<CallResult>;
}

/** The entry a mod's tools take among a folder's servers: always connected */
export function modEntry(mod: ModServer): Entry {
  return {
    name: mod.name,
    scope: mod.scope,
    folder: mod.folder,
    config: { command: '' },
    signature: '',
    status: 'connected',
    tools: mod.tools.map((t) => ({ name: t.name, fullName: '', description: t.description, readOnly: t.readOnly, destructive: false })),
    sdkTools: mod.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: { ...t.parameters, type: 'object' } })),
    client: null,
    transport: 'stdio',
    stderr: [],
    generation: 0,
    hiddenTools: [],
    mod,
  };
}

export interface McpToolRef {
  server: string;
  scope: McpScope;
  tool: string;
  readOnly: boolean;
  destructive: boolean;
  /** A mod's tool: no server checks its arguments, so the app does */
  mod?: true;
}

/** What a session does with the servers it has. `ready`: the wait for those its folder needs, when they still start (only a folder that is not on screen) */
export type McpTools = Pick<McpView, 'tools' | 'lookup' | 'names' | 'describe' | 'loadable' | 'serverInstructions'> & { ready?(signal?: AbortSignal): Promise<void> | undefined };

const SCOPES: McpScope[] = ['project', 'user', 'plugin'];

/** Project servers first, the plugins' last, each scope by name */
export const byScope = (a: Entry, b: Entry): number => (a.scope === b.scope ? a.name.localeCompare(b.name) : SCOPES.indexOf(a.scope) - SCOPES.indexOf(b.scope));

/**
 * Whether a server's tools are offered to the model: connected, reconnecting (a call waits), an exited stdio server
 * (the next call starts it again), one that cannot be reached now (the next call tries), or one being started again with
 * its tools kept. What stays offered keeps the request as it was, and the provider's cache of it.
 */
export function offered(e: Entry): boolean {
  return e.status === 'connected' || e.status === 'reconnecting' || (e.status === 'error' && (!!e.respawn || (!!e.away && e.tools.length > 0))) || (e.status === 'connecting' && e.tools.length > 0);
}

interface Row {
  entry: Entry;
  /** The tool group its tools load as (mcp:<name>, unique in the folder) */
  group: McpGroup;
  /** Its tools with the names the model has for them */
  tools: McpToolInfo[];
}

export class McpView {
  private byFullName = new Map<string, { row: Row; tool: SdkTool; info: McpToolInfo }>();
  /** By server, project servers first */
  private rows: Row[] = [];

  constructor(private readonly run: (e: Entry, tool: string, args: unknown, signal?: AbortSignal, sessionId?: string) => Promise<ToolResult>) {}

  /** Names the tools of `entries` (mcp__server__tool, unique and at most 64 characters), in the order given, and their groups. */
  rebuild(entries: Entry[]): void {
    this.byFullName.clear();
    // Each server's tool group: mcp: and its name, sanitised, lower case, unique (project servers first, by name)
    const groups = new Set<string>();
    this.rows = [];
    for (const e of [...entries].sort(byScope)) {
      if (!offered(e) && e.status !== 'connecting') continue;
      const base = `mcp:${sanitizeName(e.name).toLowerCase().slice(0, MAX_GROUP_NAME)}`;
      let group = base;
      for (let n = 2; groups.has(group); n++) group = `${base}_${n}`;
      groups.add(group);
      this.rows.push({ entry: e, group: group as McpGroup, tools: [] });
    }
    for (const e of entries) {
      const row = this.rows.find((r) => r.entry === e);
      if (!row) continue;
      row.tools = e.tools.map((t, i) => {
        let base = `mcp__${sanitizeName(e.name)}__${sanitizeName(t.name)}`;
        if (base.length > MAX_TOOL_NAME) base = base.slice(0, MAX_TOOL_NAME);
        let full = base;
        for (let n = 2; this.byFullName.has(full); n++) {
          const suffix = `_${n}`;
          full = base.slice(0, MAX_TOOL_NAME - suffix.length) + suffix;
        }
        const info = { ...t, fullName: full };
        this.byFullName.set(full, { row, tool: e.sdkTools[i], info });
        return info;
      });
    }
  }

  /** A server's tools with their model-facing names, for the window */
  toolsOf(e: Entry): McpToolInfo[] {
    return this.rows.find((r) => r.entry === e)?.tools ?? e.tools;
  }

  /** What the model gets: one Tool per offered server tool, approval included. */
  tools(): Tool[] {
    const out: Tool[] = [];
    for (const { row, tool, info } of this.byFullName.values()) {
      const { entry, group } = row;
      if (!offered(entry)) continue;
      const ref: McpToolRef = { server: entry.name, scope: entry.scope, tool: tool.name, readOnly: info.readOnly, destructive: info.destructive, ...(entry.mod ? { mod: true as const } : {}) };
      const description = `[${entry.name}] ${info.description || tool.name}`.slice(0, 1024);
      const parameters = (tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} }) as Record<string, unknown>;
      out.push({
        name: info.fullName,
        description,
        parameters,
        mcp: ref,
        group,
        run: async (args, ctx) => {
          const ok = await ctx.approve(info.fullName, approvalDetail(args));
          if (!ok.ok) return { content: ok.message };
          return this.call(info.fullName, args, ctx.signal, ctx.sessionId);
        },
      });
    }
    return out;
  }

  call(fullName: string, args: unknown, signal?: AbortSignal, sessionId?: string): Promise<ToolResult> {
    const hit = this.byFullName.get(fullName);
    if (!hit) return Promise.reject(new Error(`Unknown MCP tool ${fullName}`));
    return this.run(hit.row.entry, hit.tool.name, args, signal, sessionId);
  }

  /** The server and annotations behind a model-facing tool name. */
  lookup(fullName: string): McpToolRef | undefined {
    const hit = this.byFullName.get(fullName);
    if (!hit) return undefined;
    return { server: hit.row.entry.name, scope: hit.row.entry.scope, tool: hit.tool.name, readOnly: hit.info.readOnly, destructive: hit.info.destructive };
  }

  /** The real server and tool names (and the tool's title, if any) behind a model-facing name, for the interface. */
  names(fullName: string): McpCallNames | undefined {
    const hit = this.byFullName.get(fullName);
    if (!hit) return undefined;
    const { name, plugin, mod } = hit.row.entry;
    return { server: mod?.label ?? (plugin ? `${plugin.plugin}: ${plugin.server}` : name), tool: hit.tool.name, ...(hit.info.title ? { title: hit.info.title } : {}) };
  }

  /**
   * The `instructions` of each server whose tools are offered (what it tells a client about using it), capped; kept
   * through a reconnect, as its tools are, so the system prompt does not change. Untrusted text from the server: the
   * system prompt quotes it as such. `keep`: only tools of these names are offered.
   */
  serverInstructions(keep: (tool: string) => boolean = () => true): { server: string; scope: McpScope; instructions: string }[] {
    return this.rows
      .filter(({ entry: e, tools }) => offered(e) && e.instructions && tools.some((t) => keep(t.fullName)))
      .map(({ entry: e }) => ({ server: e.name, scope: e.scope, instructions: e.instructions! }));
  }

  /**
   * One line per server whose tools are offered, for the system prompt, or '' when there is none. A server that
   * reconnects keeps its line, as it keeps its tools, so the prompt does not change.
   */
  describe(loadable = false, keep: (tool: string) => boolean = () => true): string {
    const lines: string[] = [];
    for (const { entry: e, group, tools: all } of this.rows) {
      const tools = all.filter((t) => keep(t.fullName));
      if (!offered(e) || !tools.length) continue;
      // The names are the server's text: only the characters a tool name may have, clipped
      const names = tools.map((t) => sanitizeName(t.name).slice(0, 40));
      const count = `${tools.length} tool${tools.length === 1 ? '' : 's'}`;
      let shown = names.slice(0, 15).join(', ');
      if (loadable) {
        // Loaded when needed: the server's group and its tools' names
        if (shown.length > 300) shown = `${shown.slice(0, 300).replace(/,[^,]*$/, '')}, …`;
        else if (names.length > 15) shown += ', …';
        lines.push(`- ${group} (${count}): ${shown}`);
      } else lines.push(`- ${e.name} (${count}): ${shown}${names.length > 15 ? `, … (${names.length} tools)` : ''}`);
    }
    return lines.join('\n');
  }

  /** The servers whose tools a session can load: each one's group and its name as configured (for mcpGroupsForMessage). */
  loadable(): { group: McpGroup; name: string }[] {
    return this.rows.filter(({ entry: e, tools }) => offered(e) && tools.length > 0).map(({ entry, group }) => ({ group, name: entry.mod?.label ?? entry.name }));
  }
}

/** The servers as a session has them: always those of the folder it is in now. */
export function sessionServers(mcp: { view(folder?: string): McpView; start(folder: string, signal?: AbortSignal): Promise<void> | undefined }, folder: () => string): McpTools {
  const v = () => mcp.view(folder());
  return {
    tools: () => v().tools(),
    lookup: (n) => v().lookup(n),
    names: (n) => v().names(n),
    describe: (loadable, keep) => v().describe(loadable, keep),
    loadable: () => v().loadable(),
    serverInstructions: (keep) => v().serverInstructions(keep),
    ready: (signal) => mcp.start(folder(), signal),
  };
}
