// The App: the one object every feature setup receives (see docs/architecture.md). It owns the config, the session
// store and runtime, the event bus, the RPC registry and the registries for tools, prompt sections, slash commands
// and services. No Electron at run time (only its types), so the headless tests can build one.

import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentEvent, AppConfig, CommandInfo, CommandResult, LiveState, PermissionMode, RefusedAction, SessionModel, TranscriptItem } from '../../shared/types';
import type { PartInfo } from '../../shared/parts';
import type { RpcEvents, RpcMethods } from '../../shared/rpc';
import type { ArtifactStore } from '../outputs';
import type { BrowserController } from '../browser';
import { normalizeConfig, policy, withRecentDir } from '../config';
import { defaultWorkDir, onMachine, projectFolder } from '../platform';
import { windowConfig } from '../providers';
import { settingsLayer, type SettingsLayer } from '../config';
import type { McpManager } from '../mcp';
import { type Part, Parts } from '../parts';
import { builtInToolNames, SessionRuntime } from '../agent';
import { DraftStore, SessionStore, toTranscript } from '../sessions';
import { loadSkills, skillsOn, unknownCommand } from '../workspace';
import type { TerminalManager } from '../tools';
import { LOAD_TOOLS, type Tool } from '../tools';
import type { ToolGroup } from '../tools';

export type Disposer = () => void;

/** A slash command that is not a skill (app.commands.register). */
export type Command = CommandInfo & { run(args: string, ctx: { sessionId: string }): CommandResult | Promise<CommandResult> };

export interface App {
  /** Electron's userData folder */
  readonly userData: string;
  /** app.getAppPath(): where the bundled skills/ (and later mods/) live */
  readonly appRoot: string;
  /** The effective config; its provider, model and permission mode are what new sessions start with */
  config(): AppConfig;
  /** The config a session runs with: config() with the session's own model and permission mode, once it has them */
  configFor(sessionId: string): AppConfig;
  /** No window, and nobody to answer a card (`silo run`) */
  readonly unattended: boolean;
  /** The config of what works in a folder, which need not be the one on screen */
  configIn(cwd: string): AppConfig;
  /** What the window gets: keys masked, the providers, and the model, mode and folders of the session on screen */
  windowConfig(): AppConfig;
  /** Applies a change, normalises, saves config.json, then tells subscribers and the window ('config:changed'). Returns the new config. */
  updateConfig(change: Partial<AppConfig> | ((current: AppConfig) => AppConfig)): AppConfig;
  onConfig(cb: (next: AppConfig, prev: AppConfig) => void): Disposer;
  /** The main window, or null */
  window(): BrowserWindow | null;
  /** A push event to the window (oc.onPush); dropped when there is no window */
  push<K extends keyof RpcEvents>(channel: K, payload: RpcEvents[K]): void;
  readonly rpc: { handle<K extends keyof RpcMethods>(method: K, fn: (...args: Parameters<RpcMethods[K]>) => ReturnType<RpcMethods[K]> | Promise<ReturnType<RpcMethods[K]>>): Disposer };
  readonly store: SessionStore;
  readonly runtime: SessionRuntime;
  /** Every agent event of every session, in order */
  readonly events: { on(cb: (sessionId: string, ev: AgentEvent) => void): Disposer };
  /** Extra tools offered to the model next to the built-in and MCP ones */
  /**
   * Tools the agent is offered besides the built-in ones. One that is neither read-only nor marked asksItself shows a
   * card before each run. A built-in tool's name is taken, unless `replace` puts the tool in its place.
   */
  readonly tools: { register(tool: Tool, opts?: { replace?: boolean }): Disposer; list(): Tool[] };
  /** Extra system-prompt sections; an empty string adds nothing */
  /** `optional` sections belong to optional tools and are left out with them (see AppConfig.toolSet). A session with a */
  /** tool set of its own (Session.tools) gets only the sections added with `restricted` (they say what it can do). */
  /** `perSession` sections differ from session to session (its name, its parent): they go at the very end of the */
  /** prompt, so the part every session shares stays the same from its first character (for prompt caching). A `group` */
  /** section belongs to that tool group (tools/groups.ts): when groups load as needed it is not in the system prompt but */
  /** in the result of the group's load, so the prompt stays the same as groups load. */
  readonly prompt: { add(id: string, section: (info: { cwd: string; mode: PermissionMode; sessionId: string }) => string, opts?: { optional?: boolean; restricted?: boolean; perSession?: boolean; group?: ToolGroup }): Disposer };
  /** Slash commands that are not skills */
  readonly commands: { register(cmd: Command): Disposer; list(): CommandInfo[] };
  /** What a person can change, for the Customize page (docs/customize.md). `changed`: what a part shows may be another now, and the config does not say so */
  readonly parts: { register(part: Part): Disposer; changed(): void; onChanged(cb: () => void): Disposer; list(cwd: string): Promise<PartInfo[]> };
  /** Named services features expose to each other, e.g. app.service<HistoryService>('history') */
  provide(name: string, service: unknown): Disposer;
  service<T>(name: string): T | undefined;
  /** Runs at quit, last registered first */
  onQuit(fn: () => void | Promise<void>): void;
}

export interface AppOptions {
  userData: string;
  appRoot: string;
  loadConfig: () => AppConfig;
  saveConfig: (cfg: AppConfig) => void;
  /** Default: <userData>/sessions */
  sessionsDir?: string;
  /** A session's own tabs in the window's browser pane (null while there is no window) */
  browser?: (sessionId: string) => BrowserController | null;
  terminal?: TerminalManager;
  artifacts?: ArtifactStore;
  /** Made once the app exists, since the manager reads and saves the config through it */
  mcp?: (app: App) => McpManager | null;
  /** No window and nobody to answer a card (`silo run`): each action refused for that is told here */
  unattended?: (sessionId: string, refused: RefusedAction, callId?: string) => void;
  /** No window, and its sessions are in an editor's panel (`silo acp`). `questions`: the editor can show ask_user's */
  editor?: { questions: boolean };
  /** The settings files it reads (default: the one layer of the process); one per app where a process has several */
  settings?: SettingsLayer;
}

type SectionFn = (info: { cwd: string; mode: PermissionMode; sessionId: string }) => string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn = (...args: any[]) => unknown;

const isDir = (p: string): boolean => {
  if (onMachine(p)) return true; // known when it is worked in
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Merges runs of text_delta / thinking_delta events into one message every 30 ms. A local model emits a token
 * every few milliseconds; one IPC message and one renderer update per token is wasted work nobody can see.
 * Any other event flushes what is pending first, so the order is kept. flush() sends what is pending now.
 */
export function coalesceDeltas(send: (ev: AgentEvent) => void): { send: (ev: AgentEvent) => void; flush: () => void } {
  let pending: { type: 'text_delta' | 'thinking_delta'; text: string } | null = null;
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      const p = pending;
      pending = null;
      send(p);
    }
  };
  return {
    flush,
    send: (ev) => {
      if (ev.type === 'text_delta' || ev.type === 'thinking_delta') {
        if (pending && pending.type === ev.type) {
          pending.text += ev.text;
          return;
        }
        flush();
        pending = { type: ev.type, text: ev.text };
        timer = setTimeout(flush, 30);
        return;
      }
      flush();
      send(ev);
    },
  };
}

export class AppHost implements App {
  readonly userData: string;
  readonly appRoot: string;
  readonly store: SessionStore;
  /** What the user typed and no agent has got yet */
  readonly drafts: DraftStore;
  readonly runtime: SessionRuntime;
  readonly terminal?: TerminalManager;
  readonly artifacts?: ArtifactStore;
  /** MCP servers. Project servers come from the app's folder (the session on screen), not each session's own. */
  readonly mcp: McpManager | null;
  readonly events: App['events'];
  readonly tools: App['tools'];
  readonly prompt: App['prompt'];
  readonly commands: App['commands'];
  readonly parts: App['parts'] = new Parts();
  readonly rpc: App['rpc'];

  private cfg: AppConfig;
  private win: BrowserWindow | null = null;
  private readonly saveFn: (cfg: AppConfig) => void;
  private readonly settings: SettingsLayer;
  private readonly configListeners = new Set<(next: AppConfig, prev: AppConfig) => void>();
  private readonly handlers = new Map<string, AnyFn>();
  private readonly toolList: Tool[] = [];
  private readonly sections = new Map<string, SectionFn>();
  private readonly optionalSections = new Set<string>();
  private readonly restrictedSections = new Set<string>();
  private readonly perSessionSections = new Set<string>();
  /** The tool group a section belongs to, by section id */
  private readonly sectionGroups = new Map<string, ToolGroup>();
  private readonly commandMap = new Map<string, Command>();
  private readonly services = new Map<string, unknown>();
  private readonly quitFns: (() => void | Promise<void>)[] = [];
  private readonly windowSinks = new Map<string, ReturnType<typeof coalesceDeltas>>();
  /** The LiveState taken together with a switch's transcript, handed out once by sessions.live (see showSession) */
  private readonly switchLive = new Map<string, LiveState>();
  private listTimer: NodeJS.Timeout | null = null;
  readonly unattended: boolean;

  constructor(opts: AppOptions) {
    this.unattended = !!opts.unattended;
    this.userData = opts.userData;
    this.appRoot = opts.appRoot;
    this.saveFn = opts.saveConfig;
    this.settings = opts.settings ?? settingsLayer;
    this.cfg = this.settled(opts.loadConfig());
    this.terminal = opts.terminal;
    this.artifacts = opts.artifacts;
    const sessionsDir = opts.sessionsDir ?? path.join(opts.userData, 'sessions');
    // (a run for a script or an editor has no Undo, and its folder goes as a whole)
    this.store = new SessionStore(sessionsDir, { copies: !opts.sessionsDir });
    // (the first quit handler registered is the last to run)
    this.onQuit(() => this.store.saveUnsaved());
    this.drafts = new DraftStore(path.join(sessionsDir, 'drafts'), this.store, () => this.scheduleListPush());
    this.onQuit(() => this.drafts.flush());

    this.events = { on: (cb) => this.runtime.onEvent(cb) };
    this.tools = {
      register: (tool, opts) => {
        if (!tool || !tool.name) throw new Error('A tool needs a name.');
        // The names of MCP tools, whose server is read from the name, and the tool the agent itself answers
        if (tool.name.startsWith('mcp__') || tool.name === LOAD_TOOLS) throw new Error(`A tool cannot be named ${tool.name}: the app uses that name itself.`);
        if (!opts?.replace && builtInToolNames().includes(tool.name)) throw new Error(`${tool.name} is a built-in tool. Choose another name, or register it with { replace: true } to put it in its place.`);
        if (this.toolList.some((t) => t.name === tool.name)) throw new Error(`A tool named ${tool.name} is already registered.`);
        this.toolList.push(tool);
        return () => {
          const i = this.toolList.indexOf(tool);
          if (i >= 0) this.toolList.splice(i, 1);
        };
      },
      list: () => [...this.toolList],
    };
    this.prompt = {
      add: (id, section, opts) => {
        if (this.sections.has(id)) throw new Error(`A prompt section ${id} is already registered.`);
        this.sections.set(id, section);
        if (opts?.optional) this.optionalSections.add(id);
        if (opts?.restricted) this.restrictedSections.add(id);
        if (opts?.perSession) this.perSessionSections.add(id);
        if (opts?.group) this.sectionGroups.set(id, opts.group);
        return () => {
          if (this.sections.get(id) === section) {
            this.sections.delete(id);
            this.optionalSections.delete(id);
            this.restrictedSections.delete(id);
            this.perSessionSections.delete(id);
            this.sectionGroups.delete(id);
          }
        };
      },
    };
    this.commands = {
      register: (cmd) => {
        const name = String(cmd?.name ?? '').replace(/^\//, '');
        if (!/^[\w-]+$/.test(name)) throw new Error(`Not a command name: ${cmd?.name}`);
        if (this.commandMap.has(name)) throw new Error(`A command /${name} is already registered.`);
        const entry = { ...cmd, name };
        this.commandMap.set(name, entry);
        return () => {
          if (this.commandMap.get(name) === entry) this.commandMap.delete(name);
        };
      },
      list: () => [...this.commandMap.values()].map(({ name, description, source, argsHint }) => (argsHint ? { name, description, source, argsHint } : { name, description, source })),
    };
    this.rpc = {
      handle: (method, fn) => {
        const name = String(method);
        if (this.handlers.has(name)) throw new Error(`The RPC method ${name} is already handled.`);
        this.handlers.set(name, fn as AnyFn);
        return () => {
          if (this.handlers.get(name) === fn) this.handlers.delete(name);
        };
      },
    };

    this.runtime = new SessionRuntime({
      store: this.store,
      drafts: this.drafts,
      config: () => this.cfg,
      configIn: (cwd) => this.configIn(cwd),
      skills: (cwd) => skillsOn(loadSkills(cwd, this.appRoot), this.configIn(cwd).skillsOff),
      browser: opts.browser ?? (() => null),
      terminal: opts.terminal,
      artifacts: opts.artifacts,
      mcp: () => this.mcp,
      app: this,
      tools: () => this.tools.list(),
      prompt: (info) => this.promptFor(info),
      updateConfig: (fn) => this.updateConfig(fn),
      droppedMode: () => this.settings.droppedMode(),
      unattended: opts.unattended,
      editor: opts.editor,
    });
    this.mcp = opts.mcp?.(this) ?? null;
    if (this.mcp) this.provide('mcp', this.mcp);

    // The window: every event, coalesced per session, tagged with its session.
    this.runtime.setSink((id, ev) => this.windowSink(id).send(ev));
    this.runtime.onListChanged(() => this.scheduleListPush());

    // Invariant: config.workingDirectory is the folder of the session on screen.
    this.runtime.onForeground((id) => {
      this.followSession(id);
      const s = this.store.get(id);
      if (this.shown.model !== s?.model || this.shown.mode !== s?.mode || this.shown.folders !== s?.folders) this.pushConfig();
    });
    // The window shows the model, the mode and the folders of the session on screen, and its context meter counts against the model
    this.runtime.onModel((id) => {
      if (id !== this.runtime.foregroundId()) return;
      this.pushConfig();
      this.runtime.agentFor(id).emitContext();
    });
    this.onConfig((next, prev) => {
      if (next.workingDirectory === prev.workingDirectory) return;
      // The folder was changed from the UI (or followed the session): the session on screen works there from its next run on.
      const s = this.store.get(this.runtime.foregroundId());
      if (s && s.cwd !== next.workingDirectory) {
        s.cwd = next.workingDirectory;
        if (s.folders?.includes(s.cwd)) this.runtime.setFolders(s.id, s.folders.filter((f) => f !== s.cwd));
        else this.store.save(s, false);
      }
    });

    this.rpc.handle('commands.list', () => this.commands.list());
    this.rpc.handle('commands.unknown', (text, names) => unknownCommand(String(text ?? ''), loadSkills(this.config().workingDirectory, this.appRoot), [...(Array.isArray(names) ? names.map(String) : []), ...this.commands.list().map((c) => c.name)], this.config().skillsOff));
    this.rpc.handle('commands.run', async (name, args, session) => {
      const cmd = this.commandMap.get(String(name ?? '').replace(/^\//, ''));
      if (!cmd) return { error: `Unknown command /${name}` };
      if (session && !this.store.get(String(session))) return { error: 'That session is gone.' };
      try {
        const r = await cmd.run(String(args ?? ''), { sessionId: session ? String(session) : this.runtime.foregroundId() });
        return r && typeof r === 'object' ? r : {};
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    });
    this.rpc.handle('sessions.live', (id) => {
      const key = String(id);
      this.windowSinks.get(key)?.flush();
      const taken = this.switchLive.get(key);
      this.switchLive.delete(key);
      return taken ?? this.runtime.live(key);
    });
    this.rpc.handle('sessions.transcript', (id) => {
      const s = this.store.get(String(id));
      if (!s) throw new Error(`No conversation ${id}`);
      return toTranscript(s, { running: this.runtime.isRunning(s.id) });
    });
    this.rpc.handle('drafts.get', (id) => ({ ...this.drafts.get(String(id)), unsent: this.drafts.unsent(String(id)) }));
    this.rpc.handle('drafts.save', (id, draft, taken) => this.drafts.save(String(id), draft, taken));
    this.rpc.handle('drafts.hold', (id, message) => this.drafts.hold(String(id), message));
    this.rpc.handle('drafts.release', (id, message) => this.drafts.release(String(id), String(message)));
    this.rpc.handle('drafts.saved', () => this.windowSaved());
    this.rpc.handle('config.defaultWorkDir', () => {
      const dir = defaultWorkDir();
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch {
        /* switching to it says it is gone */
      }
      return dir;
    });
  }

  // ---------- Config ----------

  config(): AppConfig {
    return this.cfg;
  }

  /** The config of what works in the folder `cwd`, which need not be the one on screen: its own project's settings, not those of the project on screen. */
  configIn(cwd: string): AppConfig {
    return this.settings.configIn(this.cfg, cwd, normalizeConfig);
  }

  configFor(sessionId: string): AppConfig {
    return this.runtime.configFor(sessionId);
  }

  /** The model, the mode and the folders of its own the session on screen had when the window last got the config */
  private shown: { model?: SessionModel; mode?: PermissionMode; folders?: string[] } = {};

  windowConfig(): AppConfig {
    const id = this.runtime.foregroundId();
    const s = this.store.get(id);
    const { owned, managed } = this.settings.info();
    // (a mode the organisation does not allow is not the one the session runs in)
    const sessionMode = s?.mode && policy.mode(s.mode);
    return { ...windowConfig(this.cfg, owned, this.settings.envOwners(), s?.model && this.configFor(id)), folders: s?.folders, sessionMode, ...(managed ? { managed } : {}) };
  }

  private pushConfig(): void {
    const s = this.store.get(this.runtime.foregroundId());
    this.shown = { model: s?.model, mode: s?.mode, folders: s?.folders };
    this.push('config:changed', this.windowConfig());
  }

  /** A config as it may stand: checked, and with what an organisation holds in it, whoever changed it */
  private settled(cfg: AppConfig): AppConfig {
    return normalizeConfig(this.settings.hold(cfg));
  }

  updateConfig(change: Partial<AppConfig> | ((current: AppConfig) => AppConfig)): AppConfig {
    const prev = this.cfg;
    let next = this.settled(typeof change === 'function' ? change(prev) : { ...prev, ...change });
    // Every folder change puts the new folder first in the recent list (and drops folders that are gone).
    if (next.workingDirectory !== prev.workingDirectory && next.recentDirs === prev.recentDirs) {
      next = { ...next, recentDirs: withRecentDir(prev.recentDirs, next.workingDirectory, prev.workingDirectory) };
    }
    if (next.permissionMode !== prev.permissionMode) this.settings.chose(next.permissionMode);
    this.cfg = next;
    this.saveFn(next);
    for (const cb of [...this.configListeners]) {
      try {
        cb(next, prev);
      } catch (err) {
        console.warn('[app] a config listener failed:', err);
      }
    }
    this.pushConfig();
    return next;
  }

  onConfig(cb: (next: AppConfig, prev: AppConfig) => void): Disposer {
    this.configListeners.add(cb);
    return () => this.configListeners.delete(cb);
  }

  /**
   * The app's folder follows the session brought on screen, when that folder still exists. A session without a
   * folder (stored before folders were per session), or whose folder is gone, adopts the current one instead.
   * The settings layer follows (config/setup.ts); a session that goes on in the folder left keeps its own (configIn).
   */
  private followSession(id: string): void {
    const s = this.store.get(id);
    if (!s) return;
    const current = this.cfg.workingDirectory;
    if (!s.cwd || !isDir(s.cwd)) {
      // A git worktree that was removed: back to its project
      const project = s.cwd ? projectFolder(s.cwd) : '';
      s.cwd = project !== s.cwd && isDir(project) ? project : current;
      this.store.save(s, false);
      if (s.cwd === current) return;
    }
    if (s.cwd !== current) this.updateConfig({ workingDirectory: s.cwd });
  }

  // ---------- Window ----------

  window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  setWindow(win: BrowserWindow | null): void {
    this.win = win;
  }

  private windowSaved: () => void = () => undefined;

  /** The app quits: the window saves what was typed in the last moment; a page that does not answer is not waited for */
  async saveWindow(waitMs = 500): Promise<void> {
    if (!this.window()) return;
    await new Promise<void>((resolve) => {
      this.windowSaved = resolve;
      setTimeout(resolve, waitMs);
      this.push('drafts:save', null);
    });
  }

  push<K extends keyof RpcEvents>(channel: K, payload: RpcEvents[K]): void {
    const w = this.window();
    if (w) w.webContents.send('rpc:push', channel, payload);
  }

  /** Runs an RPC call from the window. Unknown methods reject. */
  async invokeRpc(method: string, args: unknown[]): Promise<unknown> {
    const fn = this.handlers.get(String(method));
    if (!fn) throw new Error(`Unknown RPC method ${method}`);
    return fn(...args);
  }

  private windowSink(id: string): ReturnType<typeof coalesceDeltas> {
    let sink = this.windowSinks.get(id);
    if (!sink) {
      sink = coalesceDeltas((ev) => {
        const w = this.window();
        if (w) w.webContents.send('agent:event', ev, id);
      });
      this.windowSinks.set(id, sink);
    }
    return sink;
  }

  /** The session list changed: one 'sessions:changed' push per burst. */
  private scheduleListPush(): void {
    if (this.listTimer) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = null;
      this.push('sessions:changed', this.runtime.list(true));
    }, 40);
  }

  /**
   * Brings a session on screen and returns its transcript. The LiveState is taken at the same moment, after the
   * session's pending deltas went out, and kept for the window's sessions.live call that follows: the transcript and
   * the live state then describe the same instant, and every event after it reaches the window after this reply.
   */
  showSession(id: string): TranscriptItem[] {
    const s = this.runtime.setForeground(id);
    this.windowSinks.get(id)?.flush();
    const running = this.runtime.isRunning(id);
    this.switchLive.set(id, this.runtime.live(id));
    return toTranscript(s, { running });
  }

  // ---------- Registries ----------

  /**
   * The registered prompt sections for one request, joined (failures are logged and left out). `restricted`: the
   * session has a tool set of its own, and only the sections written for such sessions apply. `part`: only the sections
   * every session shares, or only the per-session ones; without it all of them, the shared ones first.
   */
  /**
   * `groups`: the tool groups whose sections go in (a section of another group is left out); unset: all of them.
   * `onlyGroup`: only the sections of that group, both parts (what the group's load tells the model).
   * `edit`: what was changed of a shared section, by its id (agent/prompt-changes.ts); '' leaves it out.
   */
  promptFor(info: { cwd: string; mode: PermissionMode; sessionId: string; essential?: boolean; restricted?: boolean; part?: 'shared' | 'session'; groups?: readonly string[]; onlyGroup?: string; edit?: (id: string, text: string) => string }): string {
    if (!info.part) return [this.promptFor({ ...info, part: 'shared' }), this.promptFor({ ...info, part: 'session' })].filter(Boolean).join('\n\n');
    const out: string[] = [];
    for (const [id, fn] of this.sections) {
      if (info.restricted ? !this.restrictedSections.has(id) : this.restrictedSections.has(id)) continue;
      if (info.essential && this.optionalSections.has(id)) continue;
      const group = this.sectionGroups.get(id);
      if (info.onlyGroup !== undefined ? group !== info.onlyGroup : group && info.groups && !info.groups.includes(group)) continue;
      if (this.perSessionSections.has(id) !== (info.part === 'session')) continue;
      try {
        const said = fn(info);
        const usual = typeof said === 'string' ? said.trim() : '';
        const text = usual && info.edit && !this.perSessionSections.has(id) ? info.edit(id, usual) : usual;
        if (text) out.push(text);
      } catch (err) {
        console.warn(`[app] prompt section ${id} failed:`, err);
      }
    }
    return out.join('\n\n');
  }

  provide(name: string, service: unknown): Disposer {
    if (this.services.has(name)) throw new Error(`A service ${name} is already provided.`);
    this.services.set(name, service);
    return () => {
      if (this.services.get(name) === service) this.services.delete(name);
    };
  }

  service<T>(name: string): T | undefined {
    return this.services.get(name) as T | undefined;
  }

  onQuit(fn: () => void | Promise<void>): void {
    this.quitFns.push(fn);
  }

  /** Runs the quit handlers, last registered first; each gets `perHandlerMs` before the next one runs. */
  async runQuit(perHandlerMs = 3000): Promise<void> {
    const fns = this.quitFns.splice(0).reverse();
    for (const fn of fns) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([Promise.resolve().then(fn), new Promise((r) => (timer = setTimeout(r, perHandlerMs)))]);
      } catch (err) {
        console.warn('[app] a quit handler failed:', err);
      } finally {
        // (left standing it held a silo command that had nothing more to say open for as long)
        clearTimeout(timer);
      }
    }
  }
}

export function createApp(opts: AppOptions): AppHost {
  return new AppHost(opts);
}
