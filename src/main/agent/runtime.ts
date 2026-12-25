// The session runtime: one Agent per session, any number of sessions running at once (up to subagents.maxTotal), and the
// one on screen (the foreground) tracked separately from the ones that run. Every agent event passes through here,
// tagged with its session, so the runtime always knows what is in flight in each session (LiveState) and whether it
// needs the user (SessionStatus). No Electron here: the headless tests drive it directly.

import { randomUUID } from 'node:crypto';
import { subagentLimits } from '../config';
import { cardRules, isPermissionMode, normalizeStoredRules } from '../permissions';
import { appClosed, projectFolder } from '../platform';
import { modelOf, sessionConfig } from '../providers';
import type { AgentEvent, AppConfig, McpCallNames, ApprovalScope, ErrorHelp, ImageAttachment, LiveState, PermissionMode, PlanInfo, RefusedAction, RunEndReason, SendResult, SessionMeta, SessionAgent, SessionModel, SessionNote, SessionOrigin, SessionStatus, StoredRules } from '../../shared/types';
import { Agent, PLAN_APPROVED_TEXT, type SendOptions } from './agent';
import type { App, Disposer } from '../app';
import type { ArtifactStore } from '../outputs';
import type { BrowserController } from '../browser';
import type { McpManager } from '../mcp';
import { sessionServers, withMcpNames } from '../mcp';
import { addNote, type DraftStore, planWaits, shownUserCount, toMeta, type Session, type SessionStore } from '../sessions';
import { type Skill, withFolder } from '../workspace';
import type { TerminalManager } from '../tools';
import type { Tool } from '../tools';

export interface RuntimeOptions {
  store: SessionStore;
  /** Keeps what the user sent until the agent has it (without it, bare tests: nothing is kept) */
  drafts?: DraftStore;
  config: () => AppConfig;
  /** The config in a folder that may not be the one on screen (App.configIn); without it every session has the app's */
  configIn?: (cwd: string) => AppConfig;
  /** The skills of a folder (project ones first) */
  skills: (cwd: string) => Skill[];
  /** A session's own browser tabs in the window (made on first use), or null while there is no window */
  browser: (sessionId: string) => BrowserController | null;
  terminal?: TerminalManager;
  artifacts?: ArtifactStore;
  /** Read when an agent is made: the manager is created after the app, which it reads its config through */
  mcp?: () => McpManager | null;
  app?: App;
  /** Registered tools (app.tools) */
  tools?: () => Tool[];
  /**
   * Changes the app's config (app.updateConfig). Answering an approval may save a project rule; without it (bare
   * tests) that part is skipped.
   */
  updateConfig?: (change: (current: AppConfig) => AppConfig) => AppConfig;
  /** Nobody is there to answer (AgentOptions.unattended): the session and the action refused */
  unattended?: (sessionId: string, refused: RefusedAction, callId?: string) => void;
  /** The sessions are in an editor's panel (AgentOptions.editor) */
  editor?: { questions: boolean };
  /** Registered prompt sections (app.prompt), joined */
  prompt?: (info: { cwd: string; mode: PermissionMode; sessionId: string; essential?: boolean; restricted?: boolean; part?: 'shared' | 'session'; groups?: readonly string[]; onlyGroup?: string; edit?: (id: string, text: string) => string }) => string;
}

/**
 * Takes over the decision on a plan that is not a build plan (a dream's): returns true when it handled it, and the
 * runtime then neither switches the permission mode nor starts a build run.
 */
export type PlanClaim = (sessionId: string, plan: PlanInfo, decision: 'build-ask' | 'build-acceptEdits' | 'keep') => boolean;

export interface CreateOptions {
  /** Default: the app's folder */
  cwd?: string;
  /** Other folders it works in */
  folders?: string[];
  parentId?: string;
  /** Default 'user' */
  origin?: SessionOrigin;
  /** A fixed title (it is not replaced by a derived or generated one) */
  title?: string;
  /** Its own model from the start (default: the app's until its first reply) */
  model?: SessionModel;
  /** Its own permission mode from the start (default: the app's, whatever it is at the time) */
  mode?: PermissionMode;
  /** The custom agent it runs as */
  agent?: SessionAgent;
  /** The step of a flow it does */
  flow?: Session['flow'];
  /** Bring it on screen */
  foreground?: boolean;
}

/** What the runtime keeps per session about the run in progress (see LiveState). */
interface Live {
  running: boolean;
  startedAt?: number;
  /** When the turn going on now began (a message delivered during the run starts one), and whether one has begun */
  turnStartedAt?: number;
  turnSeen?: boolean;
  /** Since when a card waits for the user */
  waitingSince?: number;
  text: string;
  thinking: string;
  tools: Map<string, { id: string; name: string; args: unknown; mcp?: McpCallNames }>;
  approvals: Map<string, Extract<AgentEvent, { type: 'approval_request' }>>;
  /** ask_user cards waiting for an answer */
  questions: Map<string, Extract<AgentEvent, { type: 'question_request' }>>;
  compacting?: LiveState['compacting'];
  /** The error the run in progress has told */
  error?: string;
  /** What the run in progress began on, in a session with no model of its own: its first reply makes it the session's */
  model?: SessionModel;
}

/**
 * Each agent gets this instead of its session's BrowserController: the window (and with it the session's tabs) can be
 * closed and made again while the agents live on, so every call looks the current one up (and makes it on first use).
 */
function browserHandle(current: () => BrowserController | null): BrowserController {
  return new Proxy({} as BrowserController, {
    get(_target, key) {
      if (key === 'then') return undefined;
      const b = current();
      if (!b) return () => Promise.reject(new Error('The browser pane is not available: the window is closed.'));
      const v = (b as unknown as Record<PropertyKey, unknown>)[key];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(b) : v;
    },
  });
}

export class SessionRuntime {
  private readonly agents = new Map<string, Agent>();
  private readonly lives = new Map<string, Live>();
  private readonly held = new Set<string>();
  private fg: string;
  private readonly eventListeners = new Set<(sessionId: string, ev: AgentEvent) => void>();
  private readonly statusListeners = new Set<(sessionId: string, status: SessionStatus) => void>();
  private readonly listListeners = new Set<() => void>();
  private readonly foregroundListeners = new Set<(id: string, prev: string) => void>();
  private readonly forgetListeners = new Set<(id: string) => void>();
  private readonly modelListeners = new Set<(id: string) => void>();
  /** The last config made for a session (configFor), good while the app's config and the session's model and mode are the same */
  private readonly configs = new WeakMap<Session, { app: AppConfig; own: SessionModel | undefined; mode: PermissionMode | undefined; cfg: AppConfig }>();
  private sink: ((sessionId: string, ev: AgentEvent) => void) | null = null;
  private readonly planClaims = new Set<PlanClaim>();
  /** The app quits: no run starts any more, and what one is cut by now is that, not the user */
  private closing = false;
  /** Tools made for one session alone, by its id (handTool) */
  private readonly handed = new Map<string, Tool>();
  private readonly stopListeners = new Set<() => void>();
  /** The message a run starts with, until it is in the conversation, by session */
  private readonly starting = new Map<string, string>();

  constructor(private readonly opts: RuntimeOptions) {
    this.fg = opts.store.create({ cwd: opts.config().workingDirectory, origin: 'user' }).id;
    // Whatever was saving goes on; the user hears of it here, once until it works again (`silo run` says it its own way)
    if (!opts.unattended) {
      opts.store.onSaved((s, problem) =>
        this.dispatch(s.id, problem ? { type: 'error', message: `The conversation could not be saved: ${problem}. Silo keeps trying; until it works, do not quit.` } : { type: 'error', kind: 'notice', message: 'The conversation is saved again.' }),
      );
    }
  }

  get store(): SessionStore {
    return this.opts.store;
  }

  // ---------- Foreground ----------

  /** The session on screen. */
  foregroundId(): string {
    if (!this.opts.store.get(this.fg)) this.fg = this.opts.store.create({ cwd: this.opts.config().workingDirectory, origin: 'user' }).id;
    return this.fg;
  }

  /** Brings a session on screen: it is marked read, and the foreground listeners run (the app moves its folder there). */
  setForeground(id: string): Session {
    const s = this.opts.store.get(id);
    if (!s) throw new Error(`No conversation ${id}`);
    const prev = this.fg;
    this.fg = id;
    if (s.unread) {
      s.unread = false;
      this.opts.store.save(s, false);
      this.statusChanged(id);
    }
    if (prev !== id) for (const cb of [...this.foregroundListeners]) cb(id, prev);
    return s;
  }

  onForeground(cb: (id: string, prev: string) => void): Disposer {
    this.foregroundListeners.add(cb);
    return () => this.foregroundListeners.delete(cb);
  }

  // ---------- A session's own model and permission mode ----------

  /** The app's config as the session runs with it: with its own model and permission mode, once it has them. */
  configFor(id: string): AppConfig {
    const s = this.opts.store.get(id);
    return s ? this.sessionConfig(s) : this.opts.config();
  }

  private sessionConfig(s: Session): AppConfig {
    // A run goes on in the folder it began in
    const agent = this.agents.get(s.id);
    const cwd = s.cwd && agent?.running ? agent.cwd() : s.cwd;
    const app = (cwd && this.opts.configIn?.(cwd)) || this.opts.config();
    const own = s.model;
    const mode = isPermissionMode(s.mode) ? s.mode : undefined;
    const turns = s.agent?.maxTurns;
    if (!own && !mode && !turns) return app;
    const known = this.configs.get(s);
    if (known && known.app === app && known.own === own && known.mode === mode) return known.cfg;
    let cfg = sessionConfig(app, own);
    if (mode && mode !== cfg.permissionMode) cfg = { ...cfg, permissionMode: mode };
    if (turns && turns < cfg.maxTurns) cfg = { ...cfg, maxTurns: turns };
    this.configs.set(s, { app, own, mode, cfg });
    return cfg;
  }

  /** Gives the session a model of its own: a run in progress keeps the one it began with, the next message has this one. */
  setModel(id: string, model: SessionModel): void {
    const s = this.opts.store.get(id);
    if (!s) throw new Error(`No conversation ${id}`);
    this.opts.store.setModel(s, model);
    this.opts.store.save(s, false);
    for (const cb of [...this.modelListeners]) cb(id);
    this.listChanged();
  }

  /** Gives the session a permission mode of its own; a run in progress has it from its next step on. */
  setMode(id: string, mode: PermissionMode): void {
    const s = this.opts.store.get(id);
    if (!s) throw new Error(`No conversation ${id}`);
    if (!isPermissionMode(mode)) throw new Error(`There is no permission mode "${String(mode)}".`);
    if (s.mode === mode) return;
    this.opts.store.setMode(s, mode);
    this.opts.store.save(s, false);
    for (const cb of [...this.modelListeners]) cb(id);
    this.listChanged();
  }

  /** The mode of new sessions is about to change: a session at work keeps the one it runs in. */
  keepModes(): void {
    for (const id of this.running()) if (!this.opts.store.get(id)?.mode) this.setMode(id, this.configFor(id).permissionMode);
  }

  /** Sets the session's other folders (workspace/folders.ts): a run in progress works in them from its next step on. */
  setFolders(id: string, folders: string[]): void {
    const s = this.opts.store.get(id);
    if (!s) throw new Error(`No conversation ${id}`);
    s.folders = folders.length ? folders : undefined;
    this.opts.store.save(s, false);
    for (const cb of [...this.modelListeners]) cb(id);
  }

  /** Called when a session's own model, its mode or its folders changed */
  onModel(cb: (id: string) => void): Disposer {
    this.modelListeners.add(cb);
    return () => this.modelListeners.delete(cb);
  }

  // ---------- Sessions and their agents ----------

  get(id: string): Session | undefined {
    return this.opts.store.get(id);
  }

  /** The agent bound to the session for the rest of its life, made on first use. */
  agentFor(id: string): Agent {
    const known = this.agents.get(id);
    if (known) return known;
    const session = this.opts.store.get(id);
    if (!session) throw new Error(`No conversation ${id}`);
    const o = this.opts;
    const manager = o.mcp?.();
    const mcp = manager ? sessionServers(manager, () => projectFolder(this.agents.get(id)?.cwd() ?? session.cwd ?? o.config().workingDirectory)) : undefined;
    const agent = new Agent(() => this.sessionConfig(session), browserHandle(() => o.browser(id)), o.store, o.skills, (ev) => this.dispatch(id, withMcpNames(ev, mcp)), o.terminal, o.artifacts, mcp, {
      session,
      app: o.app,
      foreground: () => this.fg === id,
      closing: () => this.closing,
      tools: o.tools,
      handed: () => [this.handed.get(id)].filter((t) => t !== undefined),
      prompt: o.prompt,
      ...(o.unattended ? { unattended: (refused: RefusedAction, callId?: string) => o.unattended!(id, refused, callId) } : {}),
      ...(o.editor ? { editor: o.editor } : {}),
    });
    this.agents.set(id, agent);
    return agent;
  }

  /** A new session. It is listed once it has messages (send to it, or bring it on screen). */
  create(opts: CreateOptions = {}): SessionMeta {
    const s = this.opts.store.create({ cwd: opts.cwd ?? this.opts.config().workingDirectory, folders: opts.folders, parentId: opts.parentId, origin: opts.origin ?? 'user', title: opts.title, model: opts.model, mode: opts.mode, agent: opts.agent, flow: opts.flow });
    if (opts.foreground) this.setForeground(s.id);
    this.listChanged();
    return this.meta(s.id);
  }

  /** Stops and forgets a deleted session's agent. The caller deletes the session from the store. */
  forget(id: string): void {
    const agent = this.agents.get(id);
    agent?.stop();
    void agent?.endSession('deleted').catch(() => undefined);
    this.agents.delete(id);
    this.lives.delete(id);
    for (const cb of [...this.forgetListeners]) cb(id);
    this.listChanged();
  }

  /** A session was forgotten (deleted): its browser tabs close. */
  onForget(cb: (id: string) => void): Disposer {
    this.forgetListeners.add(cb);
    return () => this.forgetListeners.delete(cb);
  }

  /**
   * Starts a run in the session, or queues the message when the session is running (it reaches the model after the
   * current step). Refused while the session compacts or is rewound, when as many sessions run as the settings allow
   * (subagents.maxTotal), and once the app quits.
   */
  send(id: string, text: string, attachments: ImageAttachment[] = [], opts: SendOptions = {}): SendResult {
    if (!text.trim() && !attachments.length) return { ok: false, reason: 'empty', error: 'Nothing to send.' };
    if (this.closing) return { ok: false, reason: 'busy', error: 'The app is closing.' };
    let agent: Agent;
    try {
      agent = this.agentFor(id);
    } catch (err) {
      return { ok: false, reason: 'gone', error: err instanceof Error ? err.message : String(err) };
    }
    const typed = !opts.origin || opts.origin === 'user' || opts.origin === 'queue' || opts.origin === 'remote';
    if (agent.running) {
      const queued = agent.enqueue(text, attachments, { ...opts, origin: opts.origin ?? 'queue' });
      if (typed) this.opts.drafts?.hold(id, queued, true);
      return { ok: true, queued: true, id: queued.id };
    }
    const wait = this.whyWait(agent);
    if (wait) return { ok: false, ...wait };
    const message = { id: randomUUID(), text, attachments, createdAt: Date.now() };
    if (typed) {
      this.opts.drafts?.hold(id, message, true);
      this.starting.set(id, message.id);
    }
    agent.run(text, attachments, opts).catch((err: unknown) => {
      console.error('[agent] run failed', err);
      this.started(id, false);
    });
    return { ok: true, id: message.id };
  }

  /** The message a run started with is in the conversation, or it never will be (a hook refused it, a stop came first): then it is undelivered */
  private started(id: string, delivered: boolean): void {
    const message = this.starting.get(id);
    if (!message) return;
    this.starting.delete(id);
    if (delivered) this.opts.drafts?.release(id, message);
    else this.dispatch(id, { type: 'queue_dropped', id: message });
  }

  /** Takes a message out of its queue: the user does not want it sent. */
  unqueue(messageId: string): boolean {
    const agent = this.findQueued(messageId);
    if (!agent?.unqueue(messageId)) return false;
    this.opts.drafts?.release(agent.session.id, messageId);
    return true;
  }

  /** Why no other session can start a run now, or null */
  full(): string | null {
    const { maxTotal } = subagentLimits(this.opts.config());
    return this.running().length >= maxTotal ? `${maxTotal === 1 ? 'A session is' : `${maxTotal} sessions are`} already running. Stop or wait for one, then try again.` : null;
  }

  /** Why no run can start in this session now, or null. */
  private whyWait(agent: Agent): { reason: 'busy' | 'full'; error: string } | null {
    if (agent.compacting) return { reason: 'busy', error: 'Compacting the context. Try again in a moment.' };
    if (this.held.has(agent.session.id)) return { reason: 'busy', error: 'Rewinding. Try again in a moment.' };
    const full = this.full();
    return full ? { reason: 'full', error: full } : null;
  }

  /** Runs `work` on an idle session's files and messages: no run starts in it meanwhile. */
  async hold<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.held.add(id);
    try {
      return await work();
    } finally {
      this.held.delete(id);
      // (a plan that waited may be gone with the messages)
      this.statusChanged(id);
    }
  }

  isHeld(id: string): boolean {
    return this.held.has(id);
  }

  stop(id: string): void {
    this.agents.get(id)?.stop();
  }

  /** SessionEnd for every session that started in this app session (the app quits); resolves when their hooks are done. */
  async endSessions(reason: 'quit' | 'deleted' = 'quit'): Promise<void> {
    await Promise.all([...this.agents.values()].map((a) => a.endSession(reason).catch(() => undefined)));
  }

  stopAll(why?: Error): void {
    for (const cb of [...this.stopListeners]) cb();
    for (const a of this.agents.values()) a.stop(why);
  }

  /** The app quits: every run is cut and says so in its session, and none starts any more (a stopped sub-session's report would wake its parent). */
  shutDown(): void {
    this.closing = true;
    this.stopAll(appClosed());
  }

  /** shutDown, and the runs are waited for (`waitMs` at most). */
  async close(waitMs = 3000): Promise<void> {
    this.shutDown();
    for (const until = Date.now() + waitMs; this.running().length && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20));
  }

  /** Called before stopAll ends every run (the window closed, the app quits): what was cut off is not what a user stopped */
  onStopAll(cb: () => void): Disposer {
    this.stopListeners.add(cb);
    return () => this.stopListeners.delete(cb);
  }

  /** Offers a tool to this session only, until disposed: a step of a flow hands its result over with it */
  handTool(id: string, tool: Tool): Disposer {
    this.handed.set(id, tool);
    return () => {
      if (this.handed.get(id) === tool) this.handed.delete(id);
    };
  }

  isRunning(id: string): boolean {
    return this.agents.get(id)?.running === true;
  }

  /** The project folders sessions are at work in. */
  busyFolders(): string[] {
    return [...new Set([...this.agents.values()].filter((a) => a.running).map((a) => projectFolder(a.cwd())))];
  }

  /** Ids of the sessions with a run in progress. */
  running(): string[] {
    return [...this.agents.entries()].filter(([, a]) => a.running).map(([id]) => id);
  }

  status(id: string): SessionStatus {
    const live = this.lives.get(id);
    const running = this.isRunning(id);
    const st: SessionStatus = { running };
    if (live?.approvals.size) st.attention = 'approval';
    else if (live?.questions.size) st.attention = 'question';
    const s = this.opts.store.get(id);
    if (!st.attention && !running && s && planWaits(s)) st.attention = 'plan';
    if (s?.unread) st.unread = true;
    if (!running && s?.lastRun?.reason === 'error') st.failed = s.lastRun.message ?? 'The run failed.';
    return st;
  }

  /** What is in flight in the session (all empty when it is idle). */
  live(id: string): LiveState {
    const l = this.lives.get(id);
    const agent = this.agents.get(id);
    const running = agent?.running === true;
    const compacting = l?.compacting ? { compacting: { ...l.compacting } } : {};
    if (!l || !running) return { running: false, text: '', thinking: '', tools: [], approvals: [], questions: [], queue: [], ...compacting };
    // The clock stands still while a card waits (waitClock)
    const waiting = l.waitingSince === undefined ? 0 : Date.now() - l.waitingSince;
    const later = (at?: number) => (at === undefined ? undefined : at + waiting);
    return {
      running: true,
      ...compacting,
      startedAt: later(l.startedAt),
      turnStartedAt: later(l.turnStartedAt),
      text: l.text,
      thinking: l.thinking,
      tools: [...l.tools.values()].map((t) => ({ ...t })),
      approvals: [...l.approvals.values()].map((a) => ({ ...a })),
      questions: [...l.questions.values()].map((q) => ({ ...q })),
      queue: agent?.queue() ?? [],
    };
  }

  meta(id: string): SessionMeta {
    const s = this.opts.store.get(id);
    if (!s) throw new Error(`No conversation ${id}`);
    return { ...toMeta(s), status: this.status(id) };
  }

  /** The stored sessions, newest first, with their status. `drafts`: those with nothing but a draft too (the window's list). */
  list(drafts = false): SessionMeta[] {
    return this.opts.store.list(drafts).map((m) => ({ ...m, status: this.status(m.id) }));
  }

  /** The agent waiting on the approval card `id`. */
  findApproval(id: string): Agent | undefined {
    for (const a of this.agents.values()) if (a.hasApproval(id)) return a;
    return undefined;
  }

  /** The agent waiting on the question card `id` (ask_user). */
  findQuestion(id: string): Agent | undefined {
    for (const a of this.agents.values()) if (a.hasQuestion(id)) return a;
    return undefined;
  }

  /** Answers a question card, whichever session holds it (null skips it). False when no session waits on it any more. */
  respondQuestion(id: string, answers: unknown): boolean {
    return this.findQuestion(id)?.resolveQuestion(id, answers) ?? false;
  }

  /** The agent holding the queued message `id`. */
  findQueued(id: string): Agent | undefined {
    for (const a of this.agents.values()) if (a.hasQueued(id)) return a;
    return undefined;
  }

  /**
   * Answers an approval card, whichever session holds it, with everything the answer implies (a mode switch, a saved
   * project rule, a browser site always allowed). False when no session has that card any more.
   */
  respondApproval(id: string, ok: boolean, always = false, scope: ApprovalScope = 'session'): boolean {
    const agent = this.findApproval(id);
    if (!agent) return false;
    // The rule belongs to the project of the session that asked, which need not be the one on screen.
    const project = projectFolder(agent.cwd());
    const outcome = agent.resolveApproval(id, ok, always, scope === 'project' || scope === 'skill' ? scope : 'session');
    if (outcome.folder) {
      const s = agent.session;
      const next = withFolder(outcome.folder, agent.cwd(), s.folders);
      if ('folders' in next) this.setFolders(s.id, next.folders);
    }
    if (outcome.setMode) this.setMode(agent.session.id, outcome.setMode);
    const update = this.opts.updateConfig;
    if (!update) return true;
    const rule = outcome.rule;
    if (rule?.kind === 'site') {
      // "Always allow example.com": saved on this Mac for every project (Settings → Browser lists it), not in allowRules
      update((c) => ({ ...c, browser: { ...c.browser, alwaysAllowed: [...new Set([...(c.browser?.alwaysAllowed ?? []), ...rule.values])] } }));
    } else if (rule?.kind === 'skill') {
      const key = rule.skill!;
      update((c) => ({ ...c, skillTools: { ...c.skillTools, [key]: [...new Set([...(c.skillTools?.[key] ?? []), ...rule.values])] } }));
    } else if (rule) {
      update((c) => {
        // Saved as rule strings: "Always allow git" is Bash(git:*), edits Edit, a server mcp__server (permissions/rules.ts)
        const r: StoredRules = normalizeStoredRules(c.allowRules?.[project]) ?? {};
        const add = (list: string[] | undefined, values: string[]) => [...new Set([...(list ?? []), ...values])];
        if (rule.kind === 'reason') r.reasons = add(r.reasons, rule.values);
        else {
          const saved = cardRules(rule.kind as 'program' | 'edits' | 'mcp', rule.values);
          if (saved.allow.length) r.allow = add(r.allow, saved.allow);
          if (saved.programs.length) r.programs = add(r.programs, saved.programs);
          if (saved.mcp.length) r.mcp = add(r.mcp, saved.mcp);
        }
        return { ...c, allowRules: { ...(c.allowRules ?? {}), [project]: r } };
      });
    }
    return true;
  }

  /**
   * Allows an action Auto mode blocked in a session (Agent.allowBlocked): it runs once when the agent tries it again.
   * Not ok when the session or the block is not known in this app session.
   */
  allowBlocked(sessionId: string, id: string): { ok: boolean; error?: string } {
    const agent = this.agents.get(sessionId);
    if (!agent) return { ok: false, error: 'This block is from before the app started; ask the agent to try again.' };
    return agent.allowBlocked(id);
  }

  /** A feature that decides plans of its own (see PlanClaim). */
  claimPlans(fn: PlanClaim): Disposer {
    this.planClaims.add(fn);
    return () => this.planClaims.delete(fn);
  }

  /**
   * Decides a proposed plan of a session; the build decisions switch the permission mode and start the build run (when
   * none can start now they are refused, and the plan still waits).
   * A plan a feature claims (a dream's) is marked decided here and handed to it instead.
   */
  respondPlan(sessionId: string, planId: string, decision: 'build-ask' | 'build-acceptEdits' | 'keep', edited?: string): void {
    if (decision !== 'build-ask' && decision !== 'build-acceptEdits' && decision !== 'keep') throw new Error(`Unknown plan decision ${decision}`);
    const agent = this.agentFor(sessionId);
    if (agent.running) throw new Error('Wait for the current run to finish before deciding on the plan.');
    const proposed = agent.session.plans?.[planId];
    const wait = decision !== 'keep' && proposed?.status === 'proposed' && !proposed.kind ? this.whyWait(agent) : null;
    if (wait) throw new Error(wait.error);
    const plan = agent.respondPlan(planId, decision, edited);
    this.planDecided(sessionId);
    for (const claim of [...this.planClaims]) {
      if (!claim(sessionId, plan, decision)) continue;
      const s = this.opts.store.get(sessionId);
      if (s) this.dispatch(sessionId, { type: 'session_changed', session: toMeta(s) });
      return;
    }
    if (decision !== 'keep') this.setMode(sessionId, decision === 'build-ask' ? 'ask' : 'acceptEdits');
    const s = this.opts.store.get(sessionId);
    if (s) this.dispatch(sessionId, { type: 'session_changed', session: toMeta(s) });
    if (decision === 'keep') return;
    const r = this.send(sessionId, plan.proposed ? `${PLAN_APPROVED_TEXT} I changed the plan first. Follow this version:\n\n${plan.markdown}` : PLAN_APPROVED_TEXT);
    if (!r.ok) throw new Error(r.error ?? 'Could not start the build.');
  }

  /** The session's proposed plan was decided: it no longer waits for the user. */
  planDecided(id: string): void {
    this.statusChanged(id);
  }

  // ---------- Events ----------

  /** Every event of every session, in order, after the runtime has noted it and before the window gets it. */
  onEvent(cb: (sessionId: string, ev: AgentEvent) => void): Disposer {
    this.eventListeners.add(cb);
    return () => this.eventListeners.delete(cb);
  }

  /** A session's status changed (a run started or ended, it waits for the user or no longer does, it was read). */
  onStatus(cb: (sessionId: string, status: SessionStatus) => void): Disposer {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  /** Something the session list shows changed: a status, or a session was made or forgotten. */
  onListChanged(cb: () => void): Disposer {
    this.listListeners.add(cb);
    return () => this.listListeners.delete(cb);
  }

  /** The window: called last for each event (the app coalesces and sends it). */
  setSink(sink: ((sessionId: string, ev: AgentEvent) => void) | null): void {
    this.sink = sink;
  }

  private liveOf(id: string): Live {
    let l = this.lives.get(id);
    if (!l) {
      l = { running: false, text: '', thinking: '', tools: new Map(), approvals: new Map(), questions: new Map() };
      this.lives.set(id, l);
    }
    return l;
  }

  /**
   * Puts an event on a session's stream (app.events listeners, the window) when no run of that session produced it:
   * a merge note appended between runs, for example.
   */
  emit(id: string, ev: AgentEvent): void {
    this.dispatch(id, ev);
  }

  /** Keeps a line of the window's with the session, at the turn it came in (sessions/notes.ts). */
  private note(id: string, level: SessionNote['level'], text: string, { details, fix }: ErrorHelp = {}): void {
    const s = this.opts.store.get(id);
    if (!s) return;
    s.notes = addNote(s.notes, { turn: shownUserCount(s) - 1, level, text, at: Date.now(), ...(details ? { details } : {}), ...(fix ? { fix } : {}) });
    // (the run's end saves the ones it brought)
    if (!this.isRunning(id)) this.opts.store.save(s, false);
  }

  /** How the run ended, in words */
  private endWords(l: Live, reason: RunEndReason): string | undefined {
    if (reason === 'error') return l.error;
    if (reason === 'aborted') return this.closing ? 'Stopped: Silo Harness was closed.' : 'Interrupted.';
    return reason === 'max_turns' ? 'Stopped at the tool turn limit. Raise it in Settings.' : undefined;
  }

  /** A card came or went: the time the user takes to answer is not the agent's, so the clocks of the run begin that much later. */
  private waitClock(id: string, l: Live): void {
    if (l.approvals.size || l.questions.size) {
      l.waitingSince ??= Date.now();
      return;
    }
    if (l.waitingSince === undefined) return;
    const waited = Date.now() - l.waitingSince;
    l.waitingSince = undefined;
    if (l.startedAt !== undefined) l.startedAt += waited;
    if (l.turnStartedAt !== undefined) l.turnStartedAt += waited;
    const clock = this.agents.get(id)?.turnClock;
    if (clock) clock.startedAt += waited;
  }

  /** Notes what the event changes in the session's LiveState and status, then hands it on. */
  private dispatch(id: string, event: AgentEvent): void {
    // Said before the run's end, and before those that were queued behind it
    if (event.type === 'run_end' || event.type === 'queue_dropped') this.started(id, false);
    const l = this.liveOf(id);
    const message = event.type === 'run_end' && !event.continued ? this.endWords(l, event.reason) : undefined;
    const ev = message ? ({ ...event, message } as AgentEvent) : event;
    let status = false;
    switch (ev.type) {
      case 'error':
        if (ev.kind !== 'notice') l.error = ev.message;
        this.note(id, ev.kind === 'notice' ? 'notice' : 'error', ev.message, ev);
        break;
      case 'run_start':
        Object.assign(l, { running: true, error: undefined, startedAt: Date.now(), turnStartedAt: undefined, turnSeen: false, waitingSince: undefined, text: '', thinking: '', model: this.opts.store.get(id)?.model ? undefined : modelOf(this.opts.config()) });
        l.tools.clear();
        l.approvals.clear();
        l.questions.clear();
        status = true;
        break;
      case 'compact_start':
        l.compacting = { reason: ev.reason, startedAt: Date.now() };
        break;
      case 'compact_end':
        l.compacting = undefined;
        break;
      case 'queue_delivered':
        this.opts.drafts?.release(id, ev.id);
        break;
      case 'queue_dropped':
        this.opts.drafts?.dropped(id, ev.id);
        break;
      case 'user_message': {
        this.started(id, true);
        // The run's first message is its first turn; each one after it starts a turn of its own
        if (l.running) {
          if (l.turnSeen) l.turnStartedAt = Date.now();
          l.turnSeen = true;
        }
        // A message from another session reached a session that is not on screen: the sidebar marks it at once
        const s = ev.origin === 'session' && id !== this.fg ? this.opts.store.get(id) : undefined;
        if (s && !s.unread) {
          s.unread = true;
          this.opts.store.save(s, false);
          status = true;
        }
        break;
      }
      case 'text_delta':
        l.text += ev.text;
        break;
      case 'thinking_delta':
        l.thinking += ev.text;
        break;
      case 'reply_discarded':
        // A failed model call's text and thinking are not the answer: a window that switches here does not see them
        l.text = '';
        l.thinking = '';
        break;
      case 'thinking_done':
        // Emitted once the model call is complete: its text is about to become a message (assistant_message) or be
        // dropped (an empty reply), so nothing of it is in flight any more. A finished thought is not kept: the
        // transcript does not store thinking, so a window that switches here sees what a reload would.
        l.text = '';
        l.thinking = '';
        break;
      case 'assistant_message': {
        l.text = '';
        l.thinking = '';
        // The first reply: the session stays on what answered it, whatever new sessions start with later. Not before,
        // so a session whose first message failed (no key, Ollama not running) follows the app's settings to the fix.
        const s = l.model && this.opts.store.get(id);
        if (s && !s.model) this.opts.store.setModel(s, l.model!);
        l.model = undefined;
        break;
      }
      case 'tool_start':
        l.tools.set(ev.id, { id: ev.id, name: ev.name, args: ev.args, ...(ev.mcp ? { mcp: ev.mcp } : {}) });
        break;
      case 'tool_end':
        l.tools.delete(ev.id);
        break;
      case 'approval_request':
        l.approvals.set(ev.id, ev);
        this.waitClock(id, l);
        status = true;
        break;
      case 'approval_resolved':
        status = l.approvals.delete(ev.id);
        this.waitClock(id, l);
        break;
      case 'question_request':
        l.questions.set(ev.id, ev);
        this.waitClock(id, l);
        status = true;
        break;
      case 'question_resolved':
        status = l.questions.delete(ev.id);
        this.waitClock(id, l);
        break;
      case 'plan_proposed':
        // A plan put on a session between runs (a dream's) waits for the user from now on
        status = !this.isRunning(id);
        break;
      case 'run_end': {
        // Cut by "Send now": the next run starts at once (the agent is still running), so no unread mark, no status
        if (ev.continued) {
          l.tools.clear();
          l.approvals.clear();
          l.questions.clear();
          this.waitClock(id, l);
          break;
        }
        Object.assign(l, { running: false, startedAt: undefined, turnStartedAt: undefined, turnSeen: false, waitingSince: undefined, text: '', thinking: '' });
        l.tools.clear();
        l.approvals.clear();
        l.questions.clear();
        const s = this.opts.store.get(id);
        if (s) {
          const unseen = id !== this.fg && !s.unread;
          // (the usual end, after another usual one, is not worth writing the session again)
          const news = ev.reason !== 'done' || (s.lastRun?.reason ?? 'done') !== 'done';
          s.lastRun = { reason: ev.reason, ...(message ? { message } : {}), at: Date.now() };
          if (message && ev.reason !== 'error') this.note(id, 'info', message);
          if (unseen) s.unread = true;
          if (unseen || news) this.opts.store.save(s, false);
        }
        status = true;
        break;
      }
    }
    for (const cb of [...this.eventListeners]) {
      try {
        cb(id, ev);
      } catch (err) {
        console.warn('[runtime] an event listener failed:', err);
      }
    }
    try {
      this.sink?.(id, ev);
    } catch (err) {
      console.warn('[runtime] the window could not be told:', err);
    }
    if (status) this.statusChanged(id);
  }

  private statusChanged(id: string): void {
    const st = this.status(id);
    for (const cb of [...this.statusListeners]) {
      try {
        cb(id, st);
      } catch (err) {
        console.warn('[runtime] a status listener failed:', err);
      }
    }
    this.listChanged();
  }

  private listChanged(): void {
    for (const cb of [...this.listListeners]) {
      try {
        cb();
      } catch (err) {
        console.warn('[runtime] a list listener failed:', err);
      }
    }
  }
}
