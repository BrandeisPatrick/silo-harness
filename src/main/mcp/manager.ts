// MCP (Model Context Protocol) servers: external tool providers the model calls as mcp__<server>__<tool>, the
// naming Claude Code uses. Servers come from the app's settings (user scope) and from <workingDirectory>/.mcp.json
// (project scope, the file Claude Code reads too) and from the installed plugins, and run as child processes (stdio) or over HTTP.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { ErrorCode, McpError, ToolListChangedNotificationSchema, type Tool as SdkTool } from '@modelcontextprotocol/sdk/types.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { AppConfig, McpCallNames, McpScope, McpServerConfig, McpServerInfo, McpStatus, McpToolInfo } from '../../shared/types';
import type { Tool, ToolResult } from '../tools';
import type { PluginServer } from '../workspace';
import type { McpGroup } from '../tools';
import { cleanSavedOutput, savedOutputDir } from '../tools';
import { expandEnvRefs } from '../platform';
import { maskedConfig } from '../platform';
import { guardedFetch, hasTokens, InsecureEndpointError, McpOAuthProvider, MemoryTokenStore, NeedsSignInError, signIn as runSignIn, type TokenStore } from './mcp-auth';
import { scrub } from '../platform';
import { CHANGED_SINCE_TRUSTED, configVars, expandHome, loginPath, NOT_TRUSTED_YET, parseServerSpec, PROJECT_FILE, projectKeys, projectValues, readProjectServers, refuseSecrets, targetOf, transportOf, writeProjectServers } from './config';
import { pluginVars } from './plugin-servers';
import { approvalDetail, type CallResult, connectErrorText, contentToResult, errorText, firstLine, formatMs, isConnectionLoss, isOldServerAnswer, isTimeout, MAX_GROUP_NAME, sanitizeName, spillResult, toolTitle } from './results';
import { keyOf, type Wanted, wantedServers } from './wanted';

const CONNECT_TIMEOUT_MS = 60_000; // "npx -y …" may download the server on first use
const CALL_TIMEOUT_MS = 120_000;
/** A call whose server keeps sending progress may run this long in all (or its own timeout, when longer) */
const MAX_TOTAL_CALL_MS = 10 * 60_000;
const MAX_TOOL_NAME = 64;
const STDERR_LINES = 12;
/** Server instructions kept (untrusted text from the server) */
export const MAX_INSTRUCTIONS = 2000;

export interface McpManagerOptions {
  getConfig: () => AppConfig;
  /** Persists changed settings (user servers, trusted project servers) */
  saveConfig: (patch: Partial<AppConfig>) => void;
  cwd: () => string;
  /** The servers of the plugins that are on */
  plugins?: () => PluginServer[];
  version?: string;
  /** OAuth for remote servers: where tokens are kept, and how the authorization page is opened (shell.openExternal) */
  auth?: { store: TokenStore; openExternal: (url: string) => Promise<void>; signInTimeoutMs?: number };
  /** Where big tool results are written (default <os tmp>/silo-harness/mcp-results) */
  resultsDir?: string;
  /** Automatic reconnection of remote servers (tests shorten it) */
  reconnect?: { tries?: number; baseMs?: number; maxMs?: number };
  /** How long a connect may take, and how long a call waits for a reconnecting server (default 60 s) */
  connectTimeoutMs?: number;
  /** Waits between reconnection tries (tests inject one) */
  sleep?: (ms: number) => Promise<void>;
}

interface Entry {
  name: string;
  scope: McpScope;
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
  /** The automatic reconnection in progress, if any */
  loop?: { cancelled: boolean } | null;
  /** The sign-in in progress, if any */
  signIn?: AbortController | null;
  /** OAuth tokens are stored for this server */
  signedIn?: boolean;
  /** Why the last connection attempt failed */
  lastError?: string;
  /** The tool group its tools load as (mcp:<name>, unique), set while its tools are indexed */
  group?: McpGroup;
}

export interface McpToolRef {
  server: string;
  scope: McpScope;
  tool: string;
  readOnly: boolean;
  destructive: boolean;
}

interface ToolIndexEntry {
  entry: Entry;
  tool: SdkTool;
  info: McpToolInfo;
}

const SCOPES: McpScope[] = ['project', 'user', 'plugin'];
/** Not something this server's row can do: it is the plugin's */
const ofPlugin = (what: string) => new Error(`${what} belongs to a plugin: turn that off or remove it in Settings → Plugins.`);

type ConnectMode = 'initial' | 'reconnect' | 'respawn';
type ConnectOutcome = 'connected' | 'needs-auth' | 'failed' | 'stale';

export class McpManager extends EventEmitter {
  private entries = new Map<string, Entry>();
  private byFullName = new Map<string, ToolIndexEntry>();
  private clientInfo: { name: string; version: string };
  private reloading: Promise<void> | null = null;
  private closed = false;
  private readonly store: TokenStore;
  private readonly resultsDir: string;
  private readonly connectTimeout: number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Calls waiting for a reconnecting server: checked on every change */
  private readonly settleWaiters = new Set<() => void>();

  constructor(private readonly opts: McpManagerOptions) {
    super();
    this.clientInfo = { name: 'Silo Harness', version: opts.version ?? '0.1.0' };
    this.store = opts.auth?.store ?? new MemoryTokenStore();
    this.resultsDir = opts.resultsDir ?? savedOutputDir('mcp-results');
    this.connectTimeout = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    void cleanSavedOutput(this.resultsDir).catch(() => undefined);
  }

  list(): McpServerInfo[] {
    return this.sorted().map((e) => this.infoOf(e));
  }

  /** The entries, project servers first, the plugins' last, each scope by name. */
  private sorted(): Entry[] {
    return [...this.entries.values()].sort((a, b) => (a.scope === b.scope ? a.name.localeCompare(b.name) : SCOPES.indexOf(a.scope) - SCOPES.indexOf(b.scope)));
  }

  private infoOf(e: Entry): McpServerInfo {
    const info: McpServerInfo = {
      name: e.name,
      scope: e.scope,
      transport: e.transport,
      target: targetOf(e.config),
      status: e.status,
      tools: e.status === 'connected' ? e.tools.map((t) => ({ ...t })) : [],
      config: maskedConfig(e.name, e.config),
    };
    if (e.plugin) info.plugin = { name: e.plugin.plugin, server: e.plugin.server };
    const vars = e.plugin?.portable ? [] : configVars(e.config, this.envFor(e)).filter((v) => !e.plugin || !(v.name in this.pluginEnv(e.plugin)));
    if (vars.length) info.vars = vars;
    const unset = vars.filter((x) => !x.set).map((x) => x.name);
    if (unset.length) info.unset = [...new Set(unset)];
    if (e.error) info.error = e.error;
    if (e.serverInfo) info.serverInfo = { ...e.serverInfo };
    if (e.status === 'connected' && e.hiddenTools.length) info.hiddenTools = [...e.hiddenTools];
    if (e.status === 'connected' && e.offTools?.length) info.offTools = e.offTools.map((t) => ({ ...t }));
    if (e.signedIn) info.signedIn = true;
    return info;
  }

  /** The config of a listed server, for callers that edit it (the IPC layer). */
  get(name: string, scope: McpScope): McpServerInfo | undefined {
    const e = this.entries.get(keyOf(scope, name));
    return e ? this.infoOf(e) : undefined;
  }

  private notify(): void {
    this.rebuildIndex();
    this.emit('servers', this.list());
    for (const check of [...this.settleWaiters]) check();
  }

  /** Names of project servers that wait for the user's OK (the renderer shows a notice). */
  blocked(): string[] {
    return [...this.entries.values()].filter((e) => e.status === 'blocked').map((e) => e.name);
  }

  /**
   * The `instructions` of each server whose tools are offered (what it tells a client about using it), at most
   * MAX_INSTRUCTIONS characters; kept through a reconnect, as its tools are, so the system prompt does not change.
   * Untrusted text from the server: the system prompt quotes it as such. `keep`: only tools of these names are offered.
   */
  serverInstructions(keep: (tool: string) => boolean = () => true): { server: string; scope: McpScope; instructions: string }[] {
    return this.sorted()
      .filter((e) => this.offered(e) && e.instructions && e.tools.some((t) => keep(t.fullName)))
      .map((e) => ({ server: e.name, scope: e.scope, instructions: e.instructions! }));
  }

  /** Re-reads the settings and the project file, connects new or changed servers and drops removed ones. */
  reload(): Promise<void> {
    if (this.reloading) return this.reloading.then(() => this.reload());
    this.reloading = this.doReload().finally(() => (this.reloading = null));
    return this.reloading;
  }

  private async doReload(): Promise<void> {
    if (this.closed) return;
    const cfg = this.opts.getConfig();
    const cwd = this.opts.cwd();
    const { servers: desired, adopted } = wantedServers(cfg, cwd, this.opts.plugins?.() ?? []);
    if (adopted) this.opts.saveConfig({ mcpTrustedEntries: { ...(cfg.mcpTrustedEntries ?? {}), [cwd]: adopted } });
    // Another copy of a plugin is another server, even when its entry reads the same
    const signatureOf = (w: Wanted) => JSON.stringify({ c: w.config, i: w.invalid ?? null, t: w.trust, ...(w.plugin ? { p: [w.plugin.root, w.plugin.portable, w.plugin.rev] } : {}) });
    const pending: Promise<unknown>[] = [];
    const order = [...this.entries.keys()];
    // Drop entries that are gone or changed.
    for (const [key, e] of [...this.entries]) {
      const want = desired.get(key);
      if (!want || signatureOf(want) !== e.signature) {
        this.entries.delete(key);
        pending.push(this.disconnect(e));
      }
    }
    // Add new ones.
    for (const [key, want] of desired) {
      if (this.entries.has(key)) continue;
      const e: Entry = {
        name: want.name,
        scope: want.scope,
        plugin: want.plugin,
        config: want.config,
        signature: signatureOf(want),
        status: 'connecting',
        tools: [],
        sdkTools: [],
        client: null,
        transport: transportOf(want.config),
        stderr: [],
        generation: 0,
        hiddenTools: [],
      };
      this.entries.set(key, e);
      if (want.invalid) {
        e.status = 'error';
        e.error = `Invalid entry: ${want.invalid}`;
      } else if (want.config.disabled) {
        e.status = 'disabled';
      } else if (want.trust !== 'yes') {
        e.status = 'blocked';
        e.error = want.trust === 'changed' ? CHANGED_SINCE_TRUSTED : NOT_TRUSTED_YET;
      } else {
        pending.push(this.connect(e));
      }
    }
    // An edited server keeps its place, so the tools after its own keep theirs in the request
    const at = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
    this.entries = new Map([...this.entries].sort((a, b) => at(a[0]) - at(b[0])));
    this.notify();
    await Promise.allSettled(pending);
  }

  /** The entry is still the one listed under its key (not replaced or removed) and the manager runs. */
  private isLive(e: Entry): boolean {
    return !this.closed && this.entries.get(keyOf(e.scope, e.name)) === e;
  }

  private isRemote(e: Entry): boolean {
    return transportOf(e.config) !== 'stdio';
  }

  /** The key of a server's record in the token store. */
  private authKey(e: Entry): string {
    return keyOf(e.scope, e.name);
  }

  private urlOf(e: Entry): string {
    return this.fill(e, (e.config as Extract<McpServerConfig, { url: string }>).url);
  }

  /**
   * What a server's ${VAR} references expand from: the app's environment, and for a project server the values typed
   * for it on this Mac first (they are its own, never another server's); for a plugin's, the plugin's folders.
   */
  private envFor(e: Pick<Entry, 'name' | 'scope' | 'plugin'>): NodeJS.ProcessEnv {
    if (e.plugin) return { ...process.env, ...this.pluginEnv(e.plugin) };
    if (e.scope !== 'project') return process.env;
    const own = this.opts.getConfig().mcpProjectValues?.[this.opts.cwd()]?.[e.name];
    return own && typeof own === 'object' ? { ...process.env, ...own } : process.env;
  }

  private pluginEnv(p: PluginServer): Record<string, string> {
    return pluginVars(p, this.opts.cwd());
  }

  /** A value of a server's config, its references filled in (a portable plugin's is used as it stands) */
  private fill(e: Entry, value: string): string {
    return e.plugin?.portable ? value : expandEnvRefs(value, this.envFor(e));
  }

  /** OAuth applies to a remote server unless it sends its own Authorization header and has no "oauth" key. */
  private usesOAuth(e: Entry): boolean {
    if (!this.isRemote(e)) return false;
    const c = e.config as Extract<McpServerConfig, { url: string }>;
    if (c.oauth) return true;
    return !Object.keys(c.headers ?? {}).some((h) => h.toLowerCase() === 'authorization');
  }

  private isAuthFailure(err: unknown, e: Entry): boolean {
    if (err instanceof UnauthorizedError || err instanceof NeedsSignInError) return true;
    return this.usesOAuth(e) && !!err && typeof err === 'object' && (err as { code?: unknown }).code === 401;
  }

  private async refreshSignedIn(e: Entry): Promise<void> {
    if (!this.isRemote(e)) return;
    const now = await hasTokens(this.store, this.authKey(e), this.urlOf(e));
    if (now !== !!e.signedIn) {
      e.signedIn = now;
      if (this.isLive(e)) this.notify();
    }
  }

  private async connect(e: Entry, mode: ConnectMode = 'initial'): Promise<ConnectOutcome> {
    const gen = ++e.generation;
    const current = () => e.generation === gen && this.isLive(e);
    if (mode !== 'reconnect') {
      e.status = 'connecting';
      e.error = undefined;
    }
    if (mode === 'initial') {
      e.tools = [];
      e.sdkTools = [];
      e.hiddenTools = [];
    }
    e.stderr = [];
    e.respawn = false;
    this.notify();
    if (this.isRemote(e)) e.signedIn = await hasTokens(this.store, this.authKey(e), this.urlOf(e));
    if (!current()) return 'stale';
    let client = new Client(this.clientInfo, { capabilities: {} });
    const open: { transport: Transport | null } = { transport: null };
    try {
      const attempt = async (kind: 'stdio' | 'http' | 'sse') => {
        const transport = await this.makeTransport(e, kind);
        open.transport = transport;
        e.transport = kind;
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`No answer within ${Math.round(this.connectTimeout / 1000)} s`)), this.connectTimeout);
          timer.unref();
        });
        try {
          await Promise.race([client.connect(transport, { timeout: this.connectTimeout }), timeout]);
        } finally {
          clearTimeout(timer);
        }
      };
      const kind = transportOf(e.config);
      try {
        await attempt(kind);
      } catch (err) {
        // An "http" server that only speaks the older SSE transport answers the streamable POST with 4xx.
        if (kind === 'http' && !this.isAuthFailure(err, e) && !(err instanceof InsecureEndpointError) && isOldServerAnswer(err)) {
          await open.transport?.close().catch(() => undefined);
          await client.close().catch(() => undefined);
          client = new Client(this.clientInfo, { capabilities: {} });
          await attempt('sse');
        } else throw err;
      }
      if (!current()) {
        await client.close().catch(() => undefined);
        return 'stale';
      }
      e.client = client;
      const v = client.getServerVersion();
      if (v) e.serverInfo = { name: String(v.name).slice(0, 200), version: String(v.version).slice(0, 80), ...(typeof v.title === 'string' && v.title.trim() ? { title: v.title.trim().slice(0, 200) } : {}) };
      const instructions = client.getInstructions();
      e.instructions = typeof instructions === 'string' && instructions.trim() ? instructions.trim().slice(0, MAX_INSTRUCTIONS) : undefined;
      const mine = () => current() && e.client === client;
      client.onclose = () => {
        if (mine()) this.onDropped(e, 'Connection closed');
      };
      client.onerror = (err) => {
        if (!mine()) return; // a client already given up (closing it aborts its streams)
        const text = errorText(err);
        console.warn(`[mcp:${e.name}]`, text);
        // The streamable HTTP transport reports a lost stream here rather than closing.
        if (mine() && e.transport !== 'stdio' && e.status === 'connected' && isConnectionLoss(err)) this.onDropped(e, text);
      };
      try {
        client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
          if (!current()) return;
          await this.refreshTools(e, gen).catch((err: unknown) => console.warn(`[mcp:${e.name}] tool list refresh failed:`, errorText(err)));
        });
      } catch {
        /* a server without the capability */
      }
      await this.refreshTools(e, gen);
      if (!current()) return 'stale';
      e.status = 'connected';
      e.error = undefined;
      e.lastError = undefined;
      this.notify();
      return 'connected';
    } catch (err) {
      if (!current()) {
        await client.close().catch(() => undefined);
        return 'stale';
      }
      // A process that exits at once closes the connection before its stderr has been read: give it a moment.
      if (e.transport === 'stdio') await new Promise((r) => setTimeout(r, 200));
      if (!current()) return 'stale';
      e.client = null;
      await client.close().catch(() => undefined);
      if (this.isRemote(e) && this.isAuthFailure(err, e)) {
        // Nothing more until the user clicks "Sign in": no browser, no retry loop.
        e.status = 'needs-auth';
        e.error = undefined;
        e.tools = [];
        e.sdkTools = [];
        e.hiddenTools = [];
        e.signedIn = await hasTokens(this.store, this.authKey(e), this.urlOf(e));
        this.notify();
        return 'needs-auth';
      }
      let text = connectErrorText(err);
      if (/connection closed/i.test(text)) text = e.transport === 'stdio' ? 'The server exited right after starting.' : 'The server closed the connection.';
      text += e.stderr.length ? `\n${e.stderr.slice(-4).join('\n')}` : '';
      e.lastError = text;
      if (mode === 'reconnect') return 'failed'; // the loop decides; the status stays "reconnecting"
      e.status = 'error';
      e.error = text;
      e.tools = [];
      e.sdkTools = [];
      e.hiddenTools = [];
      this.notify();
      return 'failed';
    }
  }

  /** A connected server's transport went away: a stdio server waits for its next call, a remote one reconnects. */
  private onDropped(e: Entry, reason: string): void {
    if (e.status !== 'connected') return;
    if (e.transport === 'stdio') {
      e.client = null;
      e.status = 'error';
      e.error = `The server exited${e.stderr.length ? `: ${e.stderr.slice(-3).join(' · ')}` : ''}. It restarts on the next tool call.`;
      e.respawn = true; // its tools stay offered; the next call starts it again, once
      this.notify();
      return;
    }
    this.scheduleReconnect(e, reason);
  }

  /** Reconnects a remote server: up to `tries` attempts, waiting baseMs, doubling up to maxMs, before each. */
  private scheduleReconnect(e: Entry, reason: string): void {
    if (this.closed || e.loop || !this.isLive(e) || !this.isRemote(e)) return;
    const loop = { cancelled: false };
    e.loop = loop;
    const old = e.client;
    e.client = null;
    e.generation++; // the old client's callbacks no longer count
    void old?.close().catch(() => undefined);
    e.status = 'reconnecting';
    e.error = `Connection lost: ${firstLine(reason)}`;
    this.notify();
    const { tries = 5, baseMs = 1000, maxMs = 30_000 } = this.opts.reconnect ?? {};
    void (async () => {
      let last = firstLine(reason);
      for (let i = 0; i < tries; i++) {
        await this.sleep(Math.min(baseMs * 2 ** i, maxMs));
        if (loop.cancelled || !this.isLive(e)) return;
        const outcome = await this.connect(e, 'reconnect');
        if (loop.cancelled) return;
        if (outcome !== 'failed') {
          e.loop = null;
          return;
        }
        last = firstLine(e.lastError ?? last);
      }
      if (loop.cancelled || !this.isLive(e)) return;
      e.loop = null;
      e.status = 'error';
      e.error = `Could not reconnect after ${tries} tries: ${last}`;
      e.tools = [];
      e.sdkTools = [];
      e.hiddenTools = [];
      this.notify();
    })();
  }

  private makeTransport(e: Entry, kind: 'stdio' | 'http' | 'sse'): Promise<Transport> | Transport {
    const c = e.config;
    if (kind === 'stdio') return this.makeStdio(e);
    const h = c as Extract<McpServerConfig, { url: string }>;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(h.headers ?? {})) headers[k] = this.fill(e, v);
    const url = new URL(this.fill(e, h.url));
    const authProvider = this.usesOAuth(e)
      ? new McpOAuthProvider({ key: this.authKey(e), serverUrl: this.urlOf(e), store: this.store, oauth: h.oauth, onChange: () => void this.refreshSignedIn(e) })
      : undefined;
    const fetchFn = guardedFetch(url);
    if (kind === 'sse') return new SSEClientTransport(url, { requestInit: { headers }, authProvider, fetch: fetchFn });
    return new StreamableHTTPClientTransport(url, { requestInit: { headers }, authProvider, fetch: fetchFn });
  }

  private async makeStdio(e: Entry): Promise<Transport> {
    const s = e.config as Extract<McpServerConfig, { command: string }>;
    const envExtra: Record<string, string> = {};
    for (const [k, v] of Object.entries(s.env ?? {})) envExtra[k] = this.fill(e, v);
    if (e.plugin) Object.assign(envExtra, this.pluginEnv(e.plugin));
    if (e.plugin) fs.mkdirSync(e.plugin.data, { recursive: true });
    const base: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') base[k] = v;
    base.PATH = await loginPath();
    const cwd = s.cwd ? path.resolve(this.opts.cwd(), expandHome(this.fill(e, s.cwd))) : this.opts.cwd();
    const t = new StdioClientTransport({
      command: expandHome(this.fill(e, s.command)),
      args: (s.args ?? []).map((a) => (e.plugin?.portable ? a : expandHome(this.fill(e, a)))),
      env: { ...base, ...envExtra },
      cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
      stderr: 'pipe',
    });
    // stderr exists once the process is spawned (inside connect → start); attach on the next tick.
    setImmediate(() => {
      const stream = t.stderr;
      if (!stream) return;
      let buf = '';
      stream.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
          if (!clean) continue;
          e.stderr.push(clean.slice(0, 300));
          if (e.stderr.length > STDERR_LINES) e.stderr.shift();
        }
      });
    });
    return t;
  }

  private async refreshTools(e: Entry, gen: number): Promise<void> {
    const client = e.client ?? null;
    if (!client) return;
    const tools: SdkTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await client.listTools(cursor ? { cursor } : undefined, { timeout: this.connectTimeout });
      tools.push(...res.tools);
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    if (e.generation !== gen) return;
    const allow = e.config.enabledTools;
    const deny = new Set(e.config.disabledTools ?? []);
    const kept = tools.filter((t) => (!allow || allow.includes(t.name)) && !deny.has(t.name));
    e.hiddenTools = tools.filter((t) => !kept.includes(t)).map((t) => t.name);
    e.sdkTools = kept;
    const info = (t: SdkTool): McpToolInfo => {
      const title = toolTitle(t);
      return {
        name: t.name,
        fullName: '', // assigned by rebuildIndex (needs the global view for collisions)
        description: String(t.description ?? '').trim(),
        readOnly: t.annotations?.readOnlyHint === true,
        destructive: t.annotations?.destructiveHint === true,
        ...(title ? { title } : {}),
      };
    };
    e.tools = kept.map(info);
    e.offTools = tools.filter((t) => !kept.includes(t)).map(info);
    this.notify();
  }

  /**
   * Whether a server's tools are offered to the model: connected, reconnecting (a call waits), an exited stdio server
   * (the next call starts it again), or one being started again with its tools kept.
   */
  private offered(e: Entry): boolean {
    return e.status === 'connected' || e.status === 'reconnecting' || (e.status === 'error' && !!e.respawn) || (e.status === 'connecting' && e.tools.length > 0);
  }

  /** Assigns the model-facing names (mcp__server__tool, unique and at most 64 characters) and indexes them. */
  private rebuildIndex(): void {
    this.byFullName.clear();
    // Each server's tool group: mcp: and its name, sanitised, lower case, unique (project servers first, by name)
    const groups = new Set<string>();
    for (const e of this.sorted()) {
      e.group = undefined;
      if (!this.offered(e) && e.status !== 'connecting') continue;
      const base = `mcp:${sanitizeName(e.name).toLowerCase().slice(0, MAX_GROUP_NAME)}`;
      let group = base;
      for (let n = 2; groups.has(group); n++) group = `${base}_${n}`;
      groups.add(group);
      e.group = group as McpGroup;
    }
    for (const e of this.entries.values()) {
      if (!this.offered(e) && e.status !== 'connecting') continue;
      e.tools.forEach((info, i) => {
        let base = `mcp__${sanitizeName(e.name)}__${sanitizeName(info.name)}`;
        if (base.length > MAX_TOOL_NAME) base = base.slice(0, MAX_TOOL_NAME);
        let full = base;
        for (let n = 2; this.byFullName.has(full); n++) {
          const suffix = `_${n}`;
          full = base.slice(0, MAX_TOOL_NAME - suffix.length) + suffix;
        }
        info.fullName = full;
        this.byFullName.set(full, { entry: e, tool: e.sdkTools[i], info });
      });
    }
  }

  private async disconnect(e: Entry): Promise<void> {
    e.generation++;
    if (e.loop) e.loop.cancelled = true;
    e.loop = null;
    if (e.signIn) e.signIn.abort();
    e.signIn = null;
    e.respawn = false;
    const client = e.client;
    e.client = null;
    e.tools = [];
    e.sdkTools = [];
    e.hiddenTools = [];
    if (client) await client.close().catch(() => undefined);
  }

  /** What the model gets: one Tool per offered server tool, approval included. */
  tools(): Tool[] {
    const out: Tool[] = [];
    for (const { entry, tool, info } of this.byFullName.values()) {
      if (!this.offered(entry)) continue;
      const ref: McpToolRef = { server: entry.name, scope: entry.scope, tool: tool.name, readOnly: info.readOnly, destructive: info.destructive };
      const description = `[${entry.name}] ${info.description || tool.name}`.slice(0, 1024);
      const parameters = (tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} }) as Record<string, unknown>;
      out.push({
        name: info.fullName,
        description,
        parameters,
        mcp: ref,
        ...(entry.group ? { group: entry.group } : {}),
        run: async (args, ctx) => {
          const ok = await ctx.approve(info.fullName, approvalDetail(args));
          if (!ok.ok) return { content: ok.message };
          return this.call(info.fullName, args, ctx.signal, ctx.sessionId);
        },
      });
    }
    return out;
  }

  /** The server and annotations behind a model-facing tool name. */
  lookup(fullName: string): McpToolRef | undefined {
    const hit = this.byFullName.get(fullName);
    if (!hit) return undefined;
    return { server: hit.entry.name, scope: hit.entry.scope, tool: hit.tool.name, readOnly: hit.info.readOnly, destructive: hit.info.destructive };
  }

  /** A local server's last lines of stderr (at most 12), secrets cut: for the user's "Show log", never the model. */
  log(name: string, scope: McpScope): string[] {
    const e = this.entries.get(keyOf(scope, name));
    if (!e) throw new Error(`No ${scope} server named "${name}".`);
    return e.stderr.map((l) => scrub(l));
  }

  /** The real server and tool names (and the tool's title, if any) behind a model-facing name, for the interface. */
  names(fullName: string): McpCallNames | undefined {
    const hit = this.byFullName.get(fullName);
    if (!hit) return undefined;
    const { name, plugin } = hit.entry;
    return { server: plugin ? `${plugin.plugin}: ${plugin.server}` : name, tool: hit.tool.name, ...(hit.info.title ? { title: hit.info.title } : {}) };
  }

  /** Waits while a server connects or reconnects, up to `ms`; rejects on abort or when the time is up. */
  private waitSettled(e: Entry, ms: number, signal?: AbortSignal): Promise<void> {
    const busy = () => this.isLive(e) && (e.status === 'reconnecting' || e.status === 'connecting');
    if (!busy()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = (err?: Error) => {
        clearTimeout(timer);
        this.settleWaiters.delete(check);
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve();
      };
      const check = () => {
        if (!busy()) done();
      };
      const onAbort = () => done(new Error('The call was aborted.'));
      const timer = setTimeout(() => done(new Error(`MCP server "${e.name}" is reconnecting and did not come back within ${formatMs(ms)}.`)), ms);
      this.settleWaiters.add(check);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private notConnectedText(e: Entry): string {
    if (e.status === 'needs-auth' || e.status === 'authorizing') return `MCP server "${e.name}" needs sign-in. The user can sign in under Settings → MCP servers.`;
    return `MCP server "${e.name}" is not connected (${firstLine(e.error ?? e.status)})`;
  }

  async call(fullName: string, args: unknown, signal?: AbortSignal, sessionId?: string): Promise<ToolResult> {
    const hit = this.byFullName.get(fullName);
    if (!hit) throw new Error(`Unknown MCP tool ${fullName}`);
    const e = hit.entry;
    const toolName = hit.tool.name;
    if (e.status === 'reconnecting' || e.status === 'connecting') await this.waitSettled(e, this.connectTimeout, signal);
    else if (e.respawn && !e.client && this.isLive(e)) await this.connect(e, 'respawn'); // once: connect clears the flag
    const client = e.client;
    if (!client || e.status !== 'connected') throw new Error(this.notConnectedText(e));
    if (!e.sdkTools.some((t) => t.name === toolName)) throw new Error(`MCP server "${e.name}" no longer offers "${toolName}".`);
    const params = { name: toolName, arguments: (args && typeof args === 'object' ? args : {}) as Record<string, unknown> };
    const timeout = e.config.timeout ?? CALL_TIMEOUT_MS;
    let res: CallResult;
    try {
      // onprogress asks the server for progress notifications; each one restarts the timeout.
      res = (await client.callTool(params, undefined, { timeout, resetTimeoutOnProgress: true, maxTotalTimeout: Math.max(MAX_TOTAL_CALL_MS, timeout), signal, onprogress: () => undefined })) as CallResult;
    } catch (err) {
      if (signal?.aborted) throw err;
      if (isTimeout(err)) throw new Error(`"${toolName}" on MCP server "${e.name}" did not finish in time (timeout ${formatMs(timeout)}).`);
      if (this.isRemote(e) && this.isAuthFailure(err, e)) {
        this.markNeedsAuth(e);
        throw new Error(this.notConnectedText(e));
      }
      const closed = err instanceof McpError && err.code === ErrorCode.ConnectionClosed;
      if (this.isRemote(e) && (closed || isConnectionLoss(err))) {
        // The transport's own error report may have started the reconnection already (and closed this client).
        if (e.client === client) this.scheduleReconnect(e, errorText(err));
        if ((e.status as McpStatus) === 'reconnecting') throw new Error(`Lost the connection to MCP server "${e.name}"; it is reconnecting. Try the call again in a moment.`);
      }
      if (closed) throw new Error(`MCP server "${e.name}" closed the connection during the call.`);
      throw new Error(errorText(err));
    }
    return spillResult(contentToResult(res), { dir: this.resultsDir, sessionId, server: e.name, tool: toolName });
  }

  /** A remote server's tokens stopped working (and refreshing them failed): back to "Sign in", nothing automatic. */
  private markNeedsAuth(e: Entry): void {
    if (!this.isLive(e)) return;
    const client = e.client;
    e.client = null;
    e.generation++;
    if (e.loop) e.loop.cancelled = true;
    e.loop = null;
    void client?.close().catch(() => undefined);
    e.status = 'needs-auth';
    e.error = undefined;
    e.tools = [];
    e.sdkTools = [];
    e.hiddenTools = [];
    this.notify();
    void this.refreshSignedIn(e);
  }

  /**
   * One line per server whose tools are offered, for the system prompt, or '' when there is none. A server that
   * reconnects keeps its line, as it keeps its tools, so the prompt does not change.
   */
  describe(loadable = false, keep: (tool: string) => boolean = () => true): string {
    const lines: string[] = [];
    for (const e of this.sorted()) {
      const tools = e.tools.filter((t) => keep(t.fullName));
      if (!this.offered(e) || !tools.length) continue;
      if (loadable && e.group) {
        // Loaded when needed: the server's group and its tools' names, each clipped (the names are the server's text)
        const names = tools.map((t) => sanitizeName(t.name).slice(0, 40));
        let shown = names.slice(0, 15).join(', ');
        if (shown.length > 300) shown = `${shown.slice(0, 300).replace(/,[^,]*$/, '')}, …`;
        else if (names.length > 15) shown += ', …';
        lines.push(`- ${e.group} (${tools.length} tool${tools.length === 1 ? '' : 's'}): ${shown}`);
        continue;
      }
      // The names are the server's text: only the characters a tool name may have, clipped, as in the line above
      const names = tools.map((t) => sanitizeName(t.name).slice(0, 40));
      const shown = names.slice(0, 15).join(', ') + (names.length > 15 ? `, … (${names.length} tools)` : '');
      lines.push(`- ${e.name} (${tools.length} tool${tools.length === 1 ? '' : 's'}): ${shown}`);
    }
    return lines.join('\n');
  }

  /** The servers whose tools a session can load: each one's group and its name as configured (for mcpGroupsForMessage). */
  loadable(): { group: McpGroup; name: string }[] {
    return this.sorted()
      .filter((e) => this.offered(e) && e.tools.length > 0 && e.group)
      .map((e) => ({ group: e.group!, name: e.name }));
  }

  /** Adds servers from what the user typed, persists them and connects. Returns the new list. */
  async add(name: string, spec: string, scope: McpScope, env?: Record<string, string>, headers?: Record<string, string>): Promise<McpServerInfo[]> {
    const cfg = this.opts.getConfig();
    const cwd = this.opts.cwd();
    // For the project, what was typed under Environment or Headers stays on this Mac: the file gets ${KEY} references
    const project = scope === 'project' ? projectValues(name, spec, env, headers) : null;
    const configs = project ? project.configs : parseServerSpec(name, spec, env, headers);
    if (scope === 'project' && /^\s*\{/.test(spec)) refuseSecrets(configs);
    const existing = scope === 'user' ? Object.keys(cfg.mcpServers ?? {}) : projectKeys(cwd);
    for (const n of Object.keys(configs)) if (existing.includes(n)) throw new Error(`There is already a ${scope === 'user' ? 'server' : 'project server'} named ${n}.`);
    if (scope === 'user') {
      this.opts.saveConfig({ mcpServers: { ...(cfg.mcpServers ?? {}), ...configs } });
    } else {
      writeProjectServers(cwd, (map) => {
        for (const [n, c] of Object.entries(configs)) map[n] = stripUndefined(c);
      });
      if (project && Object.keys(project.values).length) {
        const now = this.opts.getConfig();
        const byServer = { ...(now.mcpProjectValues?.[cwd] ?? {}), ...project.values };
        this.opts.saveConfig({ mcpProjectValues: { ...(now.mcpProjectValues ?? {}), [cwd]: byServer } });
      }
      // The user added it themselves: no separate "enable" step.
      this.saveTrust(cwd, Object.keys(configs), true);
    }
    await this.reload();
    return this.list();
  }

  async remove(name: string, scope: McpScope): Promise<McpServerInfo[]> {
    if (scope === 'plugin') throw ofPlugin(`"${name}"`);
    const cfg = this.opts.getConfig();
    if (scope === 'user') {
      if (!cfg.mcpServers?.[name]) throw new Error(`No server named "${name}".`);
      const next = { ...cfg.mcpServers };
      delete next[name];
      this.opts.saveConfig({ mcpServers: next });
    } else {
      const cwd = this.opts.cwd();
      writeProjectServers(cwd, (map) => {
        if (!(name in map)) throw new Error(`No project server named "${name}".`);
        delete map[name];
      });
      this.saveTrust(cwd, [name], false);
      const values = { ...(this.opts.getConfig().mcpProjectValues ?? {}) };
      if (values[cwd]?.[name]) {
        const rest = { ...values[cwd] };
        delete rest[name];
        values[cwd] = rest;
        this.opts.saveConfig({ mcpProjectValues: values });
      }
    }
    await this.reload();
    // Its sign-in goes with it: tokens and client registration (Claude Code does the same on remove)
    await this.store.delete(keyOf(scope, name)).catch((err: unknown) => console.warn('[mcp] could not delete the sign-in of a removed server:', errorText(err)));
    return this.list();
  }

  /** Stops a plugin's servers and forgets their sign-ins, when the plugin is removed */
  async forgetPlugin(plugin: string): Promise<void> {
    for (const e of [...this.entries.values()].filter((x) => x.plugin?.plugin === plugin)) {
      await this.disconnect(e);
      await this.store.delete(this.authKey(e)).catch((err: unknown) => console.warn('[mcp] could not delete the sign-in of a removed server:', errorText(err)));
    }
  }

  /** User servers: the disabled flag. Project servers: trusted for this working directory, or not. A plugin's: a list of those turned off. */
  async setEnabled(name: string, scope: McpScope, enabled: boolean): Promise<McpServerInfo[]> {
    const cfg = this.opts.getConfig();
    if (scope === 'plugin') {
      const rest = (cfg.mcpPluginsOff ?? []).filter((n) => n !== name);
      this.opts.saveConfig({ mcpPluginsOff: enabled ? rest : [...rest, name] });
    } else if (scope === 'user') {
      const c = cfg.mcpServers?.[name];
      if (!c) throw new Error(`No server named "${name}".`);
      const next = { ...c } as McpServerConfig & { disabled?: boolean };
      if (enabled) delete next.disabled;
      else next.disabled = true;
      this.opts.saveConfig({ mcpServers: { ...cfg.mcpServers, [name]: next } });
    } else {
      const cwd = this.opts.cwd();
      if (!this.entries.has(keyOf('project', name))) throw new Error(`No project server named "${name}" in ${PROJECT_FILE}.`);
      this.saveTrust(cwd, [name], enabled);
    }
    await this.reload();
    return this.list();
  }

  /**
   * Trusts project servers of a folder (their names, and the fingerprints of their entries as the file has them now),
   * or withdraws the trust.
   */
  private saveTrust(cwd: string, list: string[], trusted: boolean): void {
    const cfg = this.opts.getConfig();
    const names = new Set(cfg.mcpTrusted?.[cwd] ?? []);
    const prints = { ...(cfg.mcpTrustedEntries?.[cwd] ?? {}) };
    const now = trusted ? readProjectServers(cwd).fingerprints : {};
    for (const n of list) {
      if (trusted && now[n]) {
        names.add(n);
        prints[n] = now[n];
      } else {
        names.delete(n);
        delete prints[n];
      }
    }
    this.opts.saveConfig({ mcpTrusted: { ...(cfg.mcpTrusted ?? {}), [cwd]: [...names] }, mcpTrustedEntries: { ...(cfg.mcpTrustedEntries ?? {}), [cwd]: prints } });
  }

  /**
   * Turns one tool of a user server off (adds it to disabledTools) or back on. Project servers' tools are not changed
   * here: their file is shared.
   */
  async setToolEnabled(name: string, scope: McpScope, tool: string, enabled: boolean): Promise<McpServerInfo[]> {
    if (scope === 'plugin') throw ofPlugin('The tool');
    if (scope !== 'user') throw new Error("A project server's tools are set in its .mcp.json.");
    const cfg = this.opts.getConfig();
    const c = cfg.mcpServers?.[name];
    if (!c) throw new Error(`No server named "${name}".`);
    const toolName = String(tool).trim();
    if (!toolName) throw new Error('No tool named.');
    const next = { ...c } as McpServerConfig;
    const off = new Set(next.disabledTools ?? []);
    if (enabled) {
      off.delete(toolName);
      if (next.enabledTools && !next.enabledTools.includes(toolName)) next.enabledTools = [...next.enabledTools, toolName];
    } else off.add(toolName);
    if (off.size) next.disabledTools = [...off];
    else delete next.disabledTools;
    this.opts.saveConfig({ mcpServers: { ...cfg.mcpServers, [name]: next } });
    await this.reload();
    return this.list();
  }

  async reconnect(name: string, scope: McpScope): Promise<McpServerInfo[]> {
    const e = this.entries.get(keyOf(scope, name));
    if (!e) throw new Error(`No ${scope} server named "${name}".`);
    if (e.status === 'disabled' || e.status === 'blocked') return this.list();
    await this.disconnect(e);
    await this.connect(e);
    return this.list();
  }

  private remoteEntry(name: string, scope: McpScope): Entry {
    const e = this.entries.get(keyOf(scope, name));
    if (!e) throw new Error(`No ${scope} server named "${name}".`);
    if (!this.isRemote(e)) throw new Error(`"${name}" is not a remote server: sign-in is for servers with a URL.`);
    return e;
  }

  /**
   * The user's sign-in (OAuth) for a remote server: opens the authorization page in the browser and waits for its
   * return on 127.0.0.1. The promise settles when sign-in ends (signed in and connected, failed, cancelled or timed
   * out); the status is "authorizing" meanwhile. Only ever started by the user.
   */
  async signIn(name: string, scope: McpScope): Promise<McpServerInfo[]> {
    const e = this.remoteEntry(name, scope);
    if (e.status === 'disabled' || e.status === 'blocked') throw new Error(`Turn "${name}" on first.`);
    if (e.signIn) return this.list();
    const open = this.opts.auth?.openExternal;
    if (!open) throw new Error('Sign-in is not available in this build.');
    if (e.loop) e.loop.cancelled = true;
    e.loop = null;
    const old = e.client;
    e.client = null;
    e.generation++;
    void old?.close().catch(() => undefined);
    const ctl = new AbortController();
    e.signIn = ctl;
    e.status = 'authorizing';
    e.error = undefined;
    e.tools = [];
    e.sdkTools = [];
    e.hiddenTools = [];
    this.notify();
    const url = this.urlOf(e);
    try {
      await runSignIn({
        key: this.authKey(e),
        serverUrl: url,
        store: this.store,
        oauth: (e.config as Extract<McpServerConfig, { url: string }>).oauth,
        open,
        fetchFn: guardedFetch(new URL(url)),
        signal: ctl.signal,
        timeoutMs: this.opts.auth?.signInTimeoutMs,
      });
      if (e.signIn !== ctl || !this.isLive(e)) return this.list();
      e.signIn = null;
      await this.connect(e);
    } catch (err) {
      if (e.signIn !== ctl || !this.isLive(e)) return this.list();
      e.signIn = null;
      e.status = 'needs-auth';
      e.error = ctl.signal.aborted ? undefined : errorText(err);
      e.signedIn = await hasTokens(this.store, this.authKey(e), url);
      this.notify();
    }
    return this.list();
  }

  /** Stops a sign-in that waits for the browser (the callback listener closes). */
  async cancelSignIn(name: string, scope: McpScope): Promise<McpServerInfo[]> {
    const e = this.remoteEntry(name, scope);
    const ctl = e.signIn;
    if (!ctl) return this.list();
    e.signIn = null;
    ctl.abort();
    e.status = 'needs-auth';
    e.error = undefined;
    this.notify();
    return this.list();
  }

  /** Deletes the server's tokens and client registration, then connects without them. */
  async signOut(name: string, scope: McpScope): Promise<McpServerInfo[]> {
    const e = this.remoteEntry(name, scope);
    await this.disconnect(e);
    await this.store.delete(this.authKey(e));
    e.signedIn = false;
    if (e.status === 'disabled' || e.status === 'blocked') {
      this.notify();
      return this.list();
    }
    await this.connect(e);
    return this.list();
  }

  /** Stops every server (app quit). */
  async close(): Promise<void> {
    this.closed = true;
    const all = [...this.entries.values()];
    this.entries.clear();
    this.byFullName.clear();
    for (const check of [...this.settleWaiters]) check();
    await Promise.allSettled(all.map((e) => this.disconnect(e)));
  }
}

function stripUndefined<T extends object>(o: T): T {
  return JSON.parse(JSON.stringify(o)) as T;
}
