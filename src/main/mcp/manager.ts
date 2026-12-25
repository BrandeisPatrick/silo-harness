// MCP (Model Context Protocol) servers: external tool providers the model calls as mcp__<server>__<tool>, the
// naming Claude Code uses. Servers come from the app's settings (user scope) and from <workingDirectory>/.mcp.json
// (project scope, the file Claude Code reads too) and from the installed plugins, and run as child processes (stdio) or over HTTP.
// The user's and the plugins' run once, for every session. A project's run while its folder is on screen or a session
// works there (and KEEP_MS after); what a session has of it all is its folder's view (view.ts).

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
import { expandEnvRefs, forNode, loginPath, maskedConfig, scrub } from '../platform';
import { guardedFetch, hasTokens, InsecureEndpointError, McpOAuthProvider, MemoryTokenStore, moveRecord, NeedsSignInError, signIn as runSignIn, type TokenStore } from './mcp-auth';
import { CHANGED_SINCE_TRUSTED, configVars, expandHome, NOT_TRUSTED_YET, parseServerSpec, PROJECT_FILE, projectKeys, projectValues, readProjectServers, refuseSecrets, targetOf, transportOf, writeProjectServers } from './config';
import { pluginOptionVars, pluginVars } from './plugin-servers';
import { approvalDetail, type CallResult, connectErrorText, contentToResult, errorText, firstLine, formatMs, isAway, isConnectionLoss, isOldServerAnswer, isTimeout, MAX_GROUP_NAME, sanitizeName, spillResult, toolTitle } from './results';
import { byScope, type Entry, McpView, modEntry, type ModServer } from './view';
import { entryKey, keyOf, type Wanted, wantedServers } from './wanted';

const CONNECT_TIMEOUT_MS = 60_000; // "npx -y …" may download the server on first use
const CALL_TIMEOUT_MS = 120_000;
/** A call whose server keeps sending progress may run this long in all (or its own timeout, when longer) */
const MAX_TOTAL_CALL_MS = 10 * 60_000;
const STDERR_LINES = 12;
/** How long a folder that is not on screen keeps its servers after the last run there */
const KEEP_MS = 5 * 60_000;
/** How long a run in such a folder waits for its servers to start */
const START_WAIT_MS = 15_000;
/** The quick tries for a server whose connection dropped */
const TRIES = 5;
/** Server instructions kept (untrusted text from the server) */
export const MAX_INSTRUCTIONS = 2000;

export interface McpManagerOptions {
  getConfig: () => AppConfig;
  /** Persists changed settings (user servers, trusted project servers) */
  saveConfig: (patch: Partial<AppConfig>) => void;
  /** The project folder on screen */
  cwd: () => string;
  /** The project folders sessions are at work in */
  busy?: () => string[];
  /** How long such a folder keeps its servers after the last run there (default KEEP_MS) */
  keepMs?: number;
  /** The environment in a project folder (default: the app's) */
  env?: (folder: string) => NodeJS.ProcessEnv;
  /** The servers of the plugins that are on */
  plugins?: () => PluginServer[];
  /** A check of the connections (app/reach.ts): no program is started, only remote servers are asked */
  remoteOnly?: boolean;
  version?: string;
  /** OAuth for remote servers: where tokens are kept, and how the authorization page is opened (shell.openExternal) */
  auth?: { store: TokenStore; openExternal: (url: string) => Promise<void>; signInTimeoutMs?: number };
  /** Where big tool results are written (default <os tmp>/silo-harness/mcp-results) */
  resultsDir?: string;
  /** Automatic reconnection of remote servers (tests shorten it) */
  reconnect?: { tries?: number; baseMs?: number; maxMs?: number; slowMs?: number };
  /** How long a connect may take, and how long a call waits for a reconnecting server (default 60 s) */
  connectTimeoutMs?: number;
  /** Waits between reconnection tries (tests inject one) */
  sleep?: (ms: number) => Promise<void>;
}

/** Not something this server's row can do: it is the plugin's */
const ofPlugin = (what: string) => new Error(`${what} belongs to a plugin: turn that off or remove it in Settings → Plugins.`);

const noTools = (e: Entry): void => void Object.assign(e, { tools: [], sdkTools: [], hiddenTools: [] });

type ConnectMode = 'initial' | 'reconnect' | 'respawn';
type ConnectOutcome = 'connected' | 'needs-auth' | 'failed' | 'stale';

export class McpManager extends EventEmitter {
  private entries = new Map<string, Entry>();
  /** By project folder: what it has of the servers, with the names of their tools there */
  private readonly views = new Map<string, McpView>();
  /** The tools of mods, which sessions have as servers' (view.ts ModServer) */
  private mods: Entry[] = [];
  /** Folders that are not on screen, by when a session last worked there */
  private readonly used = new Map<string, number>();
  private leave: NodeJS.Timeout | null = null;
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
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => void setTimeout(r, ms).unref()));
    void cleanSavedOutput(this.resultsDir).catch(() => undefined);
  }

  list(): McpServerInfo[] {
    return this.here().map((e) => this.infoOf(e));
  }

  /** The entries of the folder on screen, project servers first, the plugins' last, each scope by name. */
  private here(): Entry[] {
    return this.entriesOf(this.opts.cwd()).sort(byScope);
  }

  private entriesOf(folder: string): Entry[] {
    return [...this.entries.values()].filter((e) => !e.folder || e.folder === folder);
  }

  /** What a folder's sessions have: its servers and the mods' tools, which no list of servers shows */
  private offeredIn(folder: string): Entry[] {
    return [...this.entriesOf(folder), ...this.mods.filter((e) => !e.folder || e.folder === folder)];
  }

  /** The mods that give the agent tools now (mods/tools.ts). */
  setMods(mods: ModServer[]): void {
    if (!mods.length && !this.mods.length) return;
    this.mods = mods.map(modEntry);
    this.notify();
  }

  /** What a project folder has of the servers (default: the one on screen). */
  view(folder = this.opts.cwd()): McpView {
    let v = this.views.get(folder);
    if (!v) {
      v = new McpView((e, tool, args, signal, sessionId) => this.callTool(e, tool, args, signal, sessionId));
      v.rebuild(this.offeredIn(folder));
      this.views.set(folder, v);
    }
    return v;
  }

  // The folder on screen, for the window and for callers without a session
  tools: McpView['tools'] = () => this.view().tools();
  lookup: McpView['lookup'] = (name) => this.view().lookup(name);
  names: McpView['names'] = (name) => this.view().names(name);
  describe: McpView['describe'] = (loadable, keep) => this.view().describe(loadable, keep);
  loadable: McpView['loadable'] = () => this.view().loadable();
  serverInstructions: McpView['serverInstructions'] = (keep) => this.view().serverInstructions(keep);
  call: McpView['call'] = (name, args, signal, sessionId) => this.view().call(name, args, signal, sessionId);

  /** The entry the window means: a project's is the one of the folder on screen */
  private find(name: string, scope: McpScope): Entry | undefined {
    return this.entries.get(entryKey(scope, name, scope === 'project' ? this.opts.cwd() : ''));
  }

  private infoOf(e: Entry): McpServerInfo {
    const info: McpServerInfo = {
      name: e.name,
      scope: e.scope,
      transport: e.transport,
      target: targetOf(e.config),
      status: e.status,
      tools: e.status === 'connected' ? this.view().toolsOf(e).map((t) => ({ ...t })) : [],
      config: maskedConfig(e.name, e.config),
    };
    if (e.plugin) info.plugin = { name: e.plugin.plugin, server: e.plugin.server };
    const vars = e.plugin?.portable ? [] : configVars(e.config, this.envFor(e)).filter((v) => !e.plugin || !(v.name in { ...this.pluginEnv(e.plugin), ...pluginOptionVars(e.plugin) }));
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
    const e = this.find(name, scope);
    return e ? this.infoOf(e) : undefined;
  }

  private notify(): void {
    for (const [folder, v] of this.views) v.rebuild(this.offeredIn(folder));
    this.emit('servers', this.list());
    for (const check of [...this.settleWaiters]) check();
  }

  /** Names of project servers that wait for the user's OK (the renderer shows a notice). */
  blocked(): string[] {
    return this.entriesOf(this.opts.cwd()).filter((e) => e.status === 'blocked').map((e) => e.name);
  }

  /**
   * Re-reads the settings and the project files, connects new or changed servers and drops removed ones; resolves when
   * those, and the ones an earlier reload still connects, are done. What changes, changes at once: a server that hangs
   * does not hold up another folder's.
   */
  reload(): Promise<void> {
    const before = this.reloading?.catch(() => undefined);
    const all = Promise.all([this.doReload(), before]).then(() => undefined);
    this.reloading = all;
    const over = () => {
      if (this.reloading === all) this.reloading = null;
    };
    all.then(over, over);
    return all;
  }

  /** The folders whose servers run: the one on screen, those a session works in, and those one did a moment ago. */
  private folders(): string[] {
    const now = Date.now();
    for (const f of this.opts.busy?.() ?? []) this.used.set(f, now);
    for (const [f, at] of this.used) if (now - at >= (this.opts.keepMs ?? KEEP_MS)) this.used.delete(f);
    return [...new Set([this.opts.cwd(), ...this.used.keys()])];
  }

  /**
   * A session starts to work in a folder that need not be the one on screen: its servers start unless they run, and
   * the promise waits (not for ever) until they are there, so that the first request has their tools. Undefined when
   * there is nothing to wait for.
   */
  start(folder: string, signal?: AbortSignal): Promise<void> | undefined {
    for (const e of this.entriesOf(folder)) if (e.status === 'error') this.retry(e);
    if (folder === this.opts.cwd() || this.closed) return undefined;
    const known = this.used.has(folder);
    this.used.set(folder, Date.now());
    if (!known) this.reload().catch((err: unknown) => console.warn('[mcp] reload failed:', errorText(err)));
    const starting = this.entriesOf(folder).filter((e) => e.folder && e.status === 'connecting');
    if (!starting.length) return undefined;
    return Promise.all(starting.map((e) => this.waitSettled(e, START_WAIT_MS, signal).catch(() => undefined))).then(() => undefined);
  }

  /** A run in a folder ended: unless it is on screen or another starts there, its servers stop in a while. */
  ended(folder: string): void {
    if (folder === this.opts.cwd() || this.closed) return;
    this.used.set(folder, Date.now());
    if (this.leave) clearTimeout(this.leave);
    this.leave = setTimeout(() => void this.reload().catch(() => undefined), (this.opts.keepMs ?? KEEP_MS) + 50);
    this.leave.unref?.();
  }

  private async doReload(): Promise<void> {
    if (this.closed) return;
    const cfg = this.opts.getConfig();
    const { servers: desired, adopted } = wantedServers(cfg, this.folders(), this.opts.plugins?.() ?? []);
    if (adopted) this.opts.saveConfig({ mcpTrustedEntries: { ...(cfg.mcpTrustedEntries ?? {}), ...adopted } });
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
      if (this.entries.has(key) || (this.opts.remoteOnly && transportOf(want.config) === 'stdio')) continue;
      const e: Entry = {
        name: want.name,
        scope: want.scope,
        folder: want.folder,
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
    return !this.closed && this.entries.get(entryKey(e.scope, e.name, e.folder)) === e;
  }

  private isRemote(e: Entry): boolean {
    return transportOf(e.config) !== 'stdio';
  }

  /** The key of a server's record in the token store: two projects' servers of one name may be two accounts, also at one address. */
  private authKey(e: Entry): string {
    return entryKey(e.scope, e.name, e.folder);
  }

  /** Has the record an earlier version kept for this server under its own key */
  private async moveSignIn(e: Entry): Promise<void> {
    if (e.folder && this.isRemote(e)) await moveRecord(this.store, keyOf(e.scope, e.name), this.authKey(e), this.urlOf(e));
  }

  private urlOf(e: Entry): string {
    return this.fill(e, (e.config as Extract<McpServerConfig, { url: string }>).url);
  }

  /**
   * What a server's ${VAR} references expand from: the app's environment, and for a project server its project's
   * (settings.json env), with the values typed for it on this Mac first (they are its own, never another server's); for a plugin's, the plugin's folders and settings.
   */
  private envFor(e: Entry): NodeJS.ProcessEnv {
    if (e.plugin) return { ...process.env, ...this.pluginEnv(e.plugin), ...pluginOptionVars(e.plugin) };
    const base = this.baseEnv(e);
    const own = e.folder && this.opts.getConfig().mcpProjectValues?.[e.folder]?.[e.name];
    return own && typeof own === 'object' ? { ...base, ...own } : base;
  }

  private baseEnv(e: Entry): NodeJS.ProcessEnv {
    return (e.folder && this.opts.env?.(e.folder)) || process.env;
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
    if (mode === 'initial') noTools(e);
    e.stderr = [];
    e.respawn = false;
    this.notify();
    await this.moveSignIn(e);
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
      e.away = false;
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
        e.away = false;
        noTools(e);
        e.signedIn = await hasTokens(this.store, this.authKey(e), this.urlOf(e));
        this.notify();
        return 'needs-auth';
      }
      let text = connectErrorText(err);
      if (/connection closed/i.test(text)) text = e.transport === 'stdio' ? 'The server exited right after starting.' : 'The server closed the connection.';
      text += e.stderr.length ? `\n${e.stderr.slice(-4).join('\n')}` : '';
      e.lastError = text;
      e.away = this.isRemote(e) && isAway(err);
      if (mode === 'reconnect') return 'failed'; // the loop decides; the status stays as it is
      e.status = 'error';
      e.error = text;
      noTools(e);
      this.notify();
      if (e.away) this.scheduleReconnect(e, text, 0);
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

  /**
   * Reconnects a remote server: `quick` attempts, waiting baseMs, doubling up to maxMs, before each. While what fails is the
   * way to it, it goes on after them, every slowMs: a laptop may be back in an hour.
   */
  private scheduleReconnect(e: Entry, reason: string, quick = this.opts.reconnect?.tries ?? TRIES): void {
    if (this.closed || e.loop || !this.isLive(e) || !this.isRemote(e)) return;
    const loop: NonNullable<Entry['loop']> = { cancelled: false, quick };
    e.loop = loop;
    const old = e.client;
    e.client = null;
    e.generation++; // the old client's callbacks no longer count
    void old?.close().catch(() => undefined);
    if (quick) {
      e.status = 'reconnecting';
      e.error = `Connection lost: ${firstLine(reason)}`;
      this.notify();
    }
    const { baseMs = 1000, maxMs = 30_000, slowMs = 60_000 } = this.opts.reconnect ?? {};
    void (async () => {
      for (let n = 0; loop.quick || e.away; ) {
        let wait = slowMs;
        if (loop.quick) {
          loop.quick--;
          wait = Math.min(baseMs * 2 ** n++, maxMs);
        } else {
          n = 0;
          e.status = 'error';
          e.error = `Not reachable: ${firstLine(e.lastError ?? reason)}. Silo keeps trying.`;
          this.notify();
        }
        await Promise.race([this.sleep(wait), new Promise<void>((r) => (loop.wake = r))]);
        if (loop.cancelled || !this.isLive(e)) return;
        const outcome = await this.connect(e, 'reconnect');
        if (loop.cancelled) return;
        if (outcome !== 'failed') return void (e.loop = null);
      }
      e.loop = null;
      e.status = 'error';
      e.error = `Could not reconnect: ${firstLine(e.lastError ?? reason)}`;
      noTools(e);
      this.notify();
    })();
  }

  /** A server that is away is tried now, and some more times soon (`quick`) */
  private retry(e: Entry, quick = 0): void {
    if (!e.loop) return;
    e.loop.quick = Math.max(e.loop.quick, quick);
    e.status = 'reconnecting';
    this.notify();
    e.loop.wake?.();
  }

  /** The computer woke up: the network is back, or will be in a moment */
  woke(): void {
    for (const e of this.entries.values()) this.retry(e, this.opts.reconnect?.tries ?? TRIES);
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
    const fetchFn = authProvider ? authProvider.noting(guardedFetch(url)) : guardedFetch(url);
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
    for (const [k, v] of Object.entries(this.baseEnv(e))) if (typeof v === 'string') base[k] = v;
    Object.assign(base, forNode(base), { PATH: await loginPath() });
    const home = e.folder || this.opts.cwd();
    const cwd = s.cwd ? path.resolve(home, expandHome(this.fill(e, s.cwd))) : home;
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
        fullName: '', // given per folder (view.ts)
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

  private async disconnect(e: Entry): Promise<void> {
    e.generation++;
    if (e.loop) e.loop.cancelled = true;
    e.loop = null;
    if (e.signIn) e.signIn.abort();
    e.signIn = null;
    e.respawn = false;
    e.away = false;
    const client = e.client;
    e.client = null;
    noTools(e);
    if (client) await client.close().catch(() => undefined);
  }

  /** A local server's last lines of stderr (at most 12), secrets cut: for the user's "Show log", never the model. */
  log(name: string, scope: McpScope): string[] {
    const e = this.find(name, scope);
    if (!e) throw new Error(`No ${scope} server named "${name}".`);
    return e.stderr.map((l) => scrub(l));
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

  private async callTool(e: Entry, toolName: string, args: unknown, signal?: AbortSignal, sessionId?: string): Promise<ToolResult> {
    if (e.mod) return spillResult(contentToResult(await e.mod.call(toolName, args, signal, sessionId)), { dir: this.resultsDir, sessionId, server: e.name, tool: toolName });
    // (one that is away is tried once more, and not waited for as long as one that was there a moment ago)
    const away = e.status === 'error' && !!e.loop;
    if (away) this.retry(e);
    if (e.status === 'reconnecting' || e.status === 'connecting') await this.waitSettled(e, away ? Math.min(START_WAIT_MS, this.connectTimeout) : this.connectTimeout, signal);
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
    noTools(e);
    this.notify();
    void this.refreshSignedIn(e);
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
    const entry = this.find(name, scope);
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
    if (entry) await this.forgetSignIn(entry);
    return this.list();
  }

  /** Stops a plugin's servers and forgets their sign-ins, when the plugin is removed */
  async forgetPlugin(plugin: string): Promise<void> {
    for (const e of [...this.entries.values()].filter((x) => x.plugin?.plugin === plugin)) {
      await this.disconnect(e);
      await this.forgetSignIn(e);
    }
  }

  private async forgetSignIn(e: Entry): Promise<void> {
    try {
      await this.moveSignIn(e);
      await this.store.delete(this.authKey(e));
    } catch (err) {
      console.warn('[mcp] could not delete the sign-in of a removed server:', errorText(err));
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
      if (!this.find(name, 'project')) throw new Error(`No project server named "${name}" in ${PROJECT_FILE}.`);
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
    const e = this.find(name, scope);
    if (!e) throw new Error(`No ${scope} server named "${name}".`);
    if (e.status === 'disabled' || e.status === 'blocked') return this.list();
    if (e.loop) {
      this.retry(e); // (with the tools it had)
      await this.waitSettled(e, this.connectTimeout).catch(() => undefined);
    } else {
      await this.disconnect(e);
      await this.connect(e);
    }
    return this.list();
  }

  private remoteEntry(name: string, scope: McpScope): Entry {
    const e = this.find(name, scope);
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
    noTools(e);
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
    if (this.leave) clearTimeout(this.leave);
    for (const v of this.views.values()) v.rebuild([]);
    for (const check of [...this.settleWaiters]) check();
    await Promise.allSettled(all.map((e) => this.disconnect(e)));
  }
}

function stripUndefined<T extends object>(o: T): T {
  return JSON.parse(JSON.stringify(o)) as T;
}
