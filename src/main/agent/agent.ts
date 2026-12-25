import type { ContextBreakdown } from '../../shared/context';
import type { AgentEvent, AppConfig, ApprovalScope, ArtifactInfo, ContextInfo, ImageAttachment, MessageOrigin, PermissionMode, PlanInfo, QuestionAnswer, QueuedMessage, RefusedAction, RunEndReason, SessionGoal, TaskItem, UserQuestion } from '../../shared/types';
import { effortOf, isOllama, makeClient, modelCapabilities, ollamaOf, resolveProvider } from '../providers';
import type { ToolCall, Usage } from '../providers';
import { allGroupsUpFront, essentialToolsOnly } from '../providers';
import type { McpTools } from '../mcp';
import { builtInToolNames } from './tool-set';
import { toSpec, type ApprovalResult, type ApproveOptions, type BrowserApproval, type SandboxPlan, type Tool, type ToolContext, type ToolResult } from '../tools';
import { sandboxPlan } from './sandbox-plan';
import { actionKey, realish, sandboxableFolder, sandboxHostNow, sandboxSettings } from '../permissions';
import { groupsForMessage, mcpGroupsForMessage, TerminalManager, type GroupId } from '../tools';
import type { BrowserController } from '../browser';
import type { Skill } from '../workspace';
import { isContextLengthError, lastContextNote, noteChange, noteHooks, STOPPED_NOTE, toMeta, type Msg, type Session, type SessionStore, type Turn } from '../sessions';
import { ContextKeeper } from './context';
import { GoalKeeper } from './goal';
import { runGoalCommand, type CommandVerdict } from './goal-command';
import { Thoughts } from './thoughts';
import { generateSessionTitle } from './titles';
import { ArtifactStore, type ArtifactInput } from '../outputs';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { listChanges, readInstructionsThere } from '../workspace';
import type { App } from '../app';
import type { HookEvent } from '../../shared/hooks';
import type { FireContext, HookEngine, HookOutcome } from '../hooks';
import { contextNote, ESSENTIAL_NOTE, placeOf, sessionContext, systemPrompt, systemPromptParts, userMessage, type PromptExtra, type PromptParts } from './prompt';
import { errorMessage, providerErrorMessage } from '../providers';
import { complete, noToolsNotice, uniqueCallIds, type CompletionHost, type Reply } from '../providers';
import { callSource, chargeSession, runCost, startRequest, startRunTally, takeRunTally, type CallInfo, type CallSource } from '../providers';
import { logModelId } from '../providers';
import type { RunInfo, RunResult } from '../../shared/history';
import { isNativeAnthropic, thinkingModeOf, type ThinkingMode } from '../providers';
import { CUT_CALL_TEXT, cutWhileWriting, REFUSAL_NOTICE, TurnGuards } from './turn-guards';
import { LearnedStore } from './learned';
import { onMachine, parseArgs, withEnvKept } from '../platform';
import { type ClassifiedAction, type ClassifierTarget } from './classifier';
import { defersGroups, foldedGroupsText, groupLoadText, groupOf, loadableGroups, loadedGroups, loadForCalls, loadGroups, loadToolsResult, pendingCard, syntheticLoad, toolPool, toolsFor } from './tool-pool';
import { madeCall } from './flow-wall';
import { ask, askUser, dropQuestions, hasApproval, hasQuestion, planRefuses, requestApproval, resolveApproval, resolveQuestion, respondPlan, sessionSet, stop, submitPlan, type ApprovalOutcome, type PendingApproval } from './approvals';
import { allowBlocked, autoBlock, autoCheck, autoNotice, autoState, flushAutoNotes, learnAnswer, learnedLines, learnedStore, sandboxOffered, sandboxOn, sessionList, sessionMap } from './auto-mode';
import { addHookNote, endSession, fireHook, hasHooks, hookEngine, notifyHook, promptHooks, startSessionHooks, stopHooks, windowFocused } from './hooks';
import { continueWith, drainQueue, dropQueue, emitUserMessage, enqueue, hasQueued, messageFor, queue, sendNow, startTurn, stopTurnClock, takeBack, takeSendingNow, unqueue } from './queue';
import { SkillUse, type SkillOffer } from './skill-use';
import { openRequest, overLimit, unpricedNote } from './spending';
import { tidyCall } from './tool-args';
import { inLane, outcomeOf, prepareTool, shareable, storedCalls } from './tool-run';
import type { AutoBlock } from '../../shared/auto-mode';
import { concurrencyLimit, runSchedule } from './schedule';
import { RunTimer, setBuiltInToolNames, shortId, TimingLog, timingLogOn, type Finish, type Outcome, type PermissionProbe, type RunRecord, type ToolTimer, type TurnTimer } from './perf';

// The tool names a timing record keeps (agent/perf.ts): the built-in ones
setBuiltInToolNames(builtInToolNames());

// The window size facts live in context-window.ts; re-exported because test/*.js loads them from here.
export { contextLimit, essentialToolsOnly } from '../providers';

/** The user turn that starts the build after a plan is approved. */
export const PLAN_APPROVED_TEXT = 'Plan approved. Implement it now, step by step. When done, summarise what changed.';

const CHANGING_TOOLS = new Set(['write_file', 'edit_file', 'bash', 'terminal_run']);

let versionCache: string | null = null;
/** The app's version (Electron's, else package.json's), for run.start: digits, letters, dots, + and - only. */
function appVersion(): string {
  if (versionCache !== null) return versionCache;
  let v = '';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const e = require('electron') as typeof import('electron') | string;
    if (typeof e === 'object' && e?.app?.getVersion) v = e.app.getVersion();
  } catch {
    /* not in Electron */
  }
  if (!v) {
    try {
      v = String((JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8')) as { version?: unknown }).version ?? '');
    } catch {
      /* unknown */
    }
  }
  versionCache = /^[0-9A-Za-z.+-]{1,40}$/.test(v) ? v : '';
  return versionCache;
}

/** Auto mode's state in one session (in memory: a new app session starts it afresh). */
export interface AutoState {
  /** Blocks since the check last allowed an action, and in all */
  inARow: number;
  total: number;
  /** Too many blocks: actions that need the check show the approval card for the rest of the session */
  paused: boolean;
  /** The check's model answered at least once (so a later failure to reach it blocks instead of falling back) */
  reached: boolean;
  /** The check's model could not be reached before it ever answered: the rule guard decides until the next run */
  unavailable: boolean;
  /** The one-line notices already shown in this session */
  noticed: Set<string>;
}

/** The call an approval belongs to (its id and arguments), when it comes from a tool call, and its timing. */
export interface CallRef {
  id: string;
  args: unknown;
  timing?: ToolTimer;
}

/** A tool call ready to run (Agent.prepareTool): its final arguments, its run, and what it gets when a stop comes first. */
export interface PreparedTool {
  args: unknown;
  finish(): Promise<ToolResult>;
  skip(): ToolResult;
}

/** A call's result as the run loop stores it; `quiet`: a load_tools result or a cut call, stored as it is. */
interface CallResult {
  result: ToolResult;
  quiet?: boolean;
}

/** How a run's user message was sent (Agent.run, Agent.enqueue). */
export interface SendOptions {
  /** Default 'user' for run and 'queue' for enqueue */
  origin?: MessageOrigin;
  /** Who delivered it: the sending session's id, the schedule's or mod's name */
  from?: string;
  /** <file> blocks that go with the text (what was piped into `silo run`): added after the files its @ names */
  blocks?: string;
  /** A call to make in place of the model (a flow's `run:` step): the hooks, rules, sandbox and card are those of any call, and the run ends after it */
  call?: { name: string; args: Record<string, unknown> };
  /** Part of the request before it, for what it may cost (spending.ts); else a message is a new one */
  goesOn?: true;
}

/** The final, optional constructor argument; the runtime passes all of it, bare tests none. */
export interface AgentOptions {
  /** The session this agent is bound to (default: a new one from the store) */
  session?: Session;
  /** The app's seams, handed to tools as ToolContext.app */
  app?: App;
  /** True while this agent's session is on screen (default: always) */
  foreground?: () => boolean;
  /** Extra tools offered next to the built-in and MCP ones (app.tools) */
  tools?: () => Tool[];
  /** Tools made for this session alone (SessionRuntime.handTool) */
  handed?: () => Tool[];
  /** Extra system-prompt text (app.prompt sections, already joined): those every session shares, or (part 'session') this session's own */
  prompt?: (info: { cwd: string; mode: PermissionMode; sessionId: string; essential?: boolean; restricted?: boolean; part?: 'shared' | 'session'; groups?: readonly string[]; onlyGroup?: string }) => string;
  /** The hook engine (default: the app's 'hooks' service; none in bare tests) */
  hooks?: HookEngine | null;
  /** The clock for the cache bookkeeping (default Date.now; tests pass their own) */
  now?: () => number;
  /** Where Auto mode keeps what it learns from the user's answers (default: the app's 'auto-learned' service; none in bare tests) */
  learned?: LearnedStore | null;
  /** Nobody is there (`silo run`): what would show a card is refused and told here, and the tools that need the window go */
  unattended?: (refused: RefusedAction, callId?: string) => void;
  /** In an editor's panel (`silo acp`): no window, and somebody there. `questions`: the editor can show ask_user's */
  editor?: { questions: boolean };
  /** The app quits: no run starts any more */
  closing?: () => boolean;
}

export class Agent {
  session: Session;
  abortController: AbortController | null = null;
  pendingApprovals = new Map<string, PendingApproval>();
  readonly skillUse = new SkillUse();
  /** The session's goal (/goal): checked when the agent ends a turn */
  readonly goal = new GoalKeeper(this);
  /** The session's context window: its figures, pruning and compaction */
  private readonly context = new ContextKeeper(this);
  /** The model's thinking of the call in flight, kept with its reply */
  private readonly thoughts = new Thoughts(() => this.now());
  /** ask_user cards waiting for the user's answers */
  pendingQuestions = new Map<string, { resolve: (answers: QuestionAnswer[] | null) => void; questions: UserQuestion[] }>();
  /** Per session: programs ("git", "npm") the user allowed for the rest of the session. */
  allowedPrograms = new Map<string, Set<string>>();
  /** Per session: guard reasons ("uses sudo") the user allowed for the rest of the session. */
  allowedReasons = new Map<string, Set<string>>();
  /** Set by submit_plan during a run so the loop ends with reason 'plan'. */
  planSubmitted = false;
  /** Sessions whose title generation has started: one attempt per session, never two at once. */
  readonly titleAttempts = new Set<string>();
  /** base URL + model pairs that rejected stream_options; they stream without usage. */
  private noStreamUsage = new Set<string>();
  /** Ollama base URL + model → whether the model accepts tools (vision-only models do not); unknown until checked */
  private toolSupport = new Map<string, boolean>();
  /** max_tokens for the provider in use, when its entry sets maxOutput (set as each run starts) */
  private maxOutput: number | undefined;
  /** Per session: MCP servers the user allowed for the rest of the session. */
  mcpAllowed = new Map<string, Set<string>>();
  /** Per session: browser sites (policy.ts Site.key) the user allowed for the rest of the session, or always. */
  allowedSites = new Map<string, Set<string>>();
  /** Per session: sign-in pages (signInPageKey) the user allowed an act on; their password field asks no more. */
  signInPages = new Map<string, Set<string>>();
  /** Per session: custom actions (ApproveOptions.sessionKey, e.g. messages to one session) the user allowed for the rest of the session. */
  allowedCustom = new Map<string, Set<string>>();
  /** Per session: Auto mode's counters and pause (see AutoState) */
  autoStates = new Map<string, AutoState>();
  /** Per session: the actions Auto mode blocked in this app session, by call id, with the key Allow lets through once */
  autoBlocks = new Map<string, Map<string, { block: AutoBlock; key: string; learn: { tool: string; key: string; line: string } }>>();
  /** Per session: blocked actions the user allowed (actionKey); each runs once without the check */
  autoAllowed = new Map<string, Set<string>>();
  /** Per session: notes for the model (an allowed block) waiting for the run's next model call */
  autoNotes = new Map<string, string[]>();
  /** Sessions whose shell sandbox profile failed (sandbox-exec refused it): their commands are decided as without it */
  sandboxOff = new Set<string>();
  /** Per session and profile: what the login profile prints in the sandbox with no command (ignored when looking for a block) */
  sandboxBaselines = new Map<string, Promise<string[]>>();
  /** bash calls a sandbox block's question allowed, by call id: by the check or by the user on a card (the row says which) */
  sandboxBy = new Map<string, 'check' | 'user'>();
  /** The last action refused because nobody is there to allow it, and its call (a goal's command says which rule it lacks) */
  refusedLast: { callId?: string; action: RefusedAction } | null = null;
  /** What the run's tool calls work with */
  private callContext: ToolContext | null = null;
  /** The model and API of the run's own calls, which their usage is charged to (cost.ts) */
  private costSource: CallSource | null = null;
  /** The checkpoint that file changes are recorded on during a run (the latest user message) */
  currentTurn: Turn | null = null;
  /** When this run began, and the turn whose working time is being counted (its key in Session.turnTimes) */
  runStartedAt = 0;
  turnClock: { at: number; startedAt: number } | null = null;
  running = false;
  /** True while /compact runs outside a run (stop() cancels it). */
  compacting = false;
  /** SessionStart fired for this session in this app session (SessionEnd fires only then) */
  sessionStarted = false;
  /** The models without a price the user was told of, once each (spending.ts) */
  private readonly toldUnpriced = new Set<string>();
  /** A hook said continue: false; the run stops after the current step */
  hookStop: string | null = null;
  /** Calls whose arguments hold a secret, by call id: the arguments as stored and shown (see Tool.shownArgs) */
  shownArgs = new Map<string, Record<string, unknown>>();
  /** Timing (agent/perf.ts): this session's short random id, the run being timed, its current turn, the last run's record */
  private readonly timingId = shortId();
  private runTimer: RunTimer | null = null;
  private turnTimer: TurnTimer | null = null;
  private lastRun: RunRecord | null = null;
  private static timingLogs = new Map<string, TimingLog>();
  /** One approval card or safety check at a time (inLane) */
  lane: Promise<void> = Promise.resolve();

  constructor(
    readonly getConfig: () => AppConfig,
    private readonly browser: BrowserController,
    readonly store: SessionStore,
    private readonly getSkills: (cwd: string) => Skill[],
    readonly emit: (ev: AgentEvent) => void,
    terminal?: TerminalManager,
    artifacts?: ArtifactStore,
    mcp?: McpTools,
    opts: AgentOptions = {},
  ) {
    this.session = opts.session ?? store.create();
    this.opts = opts;
    this.mcp = mcp ?? null;
    this.terminal = terminal ?? new TerminalManager({ dataDir: path.join(os.tmpdir(), 'silo-harness'), cwd: () => this.getConfig().workingDirectory });
    this.artifacts = artifacts ?? new ArtifactStore({ root: path.join(os.tmpdir(), 'silo-harness', 'artifacts'), rendererDir: path.join(__dirname, '..', '..', 'renderer') });
  }

  /** The Terminal pane's tabs, shared with the window's IPC handlers */
  readonly terminal: TerminalManager;
  /** Artifact files per session, shared with the window's IPC handlers and the artifact:// protocol */
  readonly artifacts: ArtifactStore;
  /** MCP servers whose tools join the built-in ones (null in tests without any) */
  readonly mcp: McpTools | null;
  /** Messages sent while a run was in progress; delivered before the model's next turn */
  queued: QueuedMessage[] = [];
  /** A queued message the user chose to send now (sendNow): the run is being cut, and this message starts the next */
  sendingNow: QueuedMessage | null = null;
  readonly opts: AgentOptions;
  /** The folder of the run in progress: a folder change while it runs applies from the next run on */
  private runCwd: string | null = null;

  /** The folder this agent works in: the run's, else the session's, else the app's (a session without one adopts it when it runs). */
  cwd(): string {
    return this.runCwd ?? this.session.cwd ?? this.getConfig().workingDirectory;
  }

  /** The app's config with the session's folder as the working directory, which is all the agent reads it for, and its other folders. */
  sessionConfig(): AppConfig {
    const cfg = this.getConfig();
    const cwd = this.cwd();
    return cwd === cfg.workingDirectory && !this.session.folders ? cfg : { ...cfg, workingDirectory: cwd, folders: this.session.folders };
  }

  now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private isForeground(): boolean {
    return this.opts.foreground ? this.opts.foreground() : true;
  }

  /** The tool names this session is limited to (Session.tools), or undefined for the usual tools. */
  ownTools(): string[] | undefined {
    const own = this.session.tools;
    return Array.isArray(own) ? own.filter((n) => typeof n === 'string') : undefined;
  }

  /**
   * The app's prompt sections: those every session shares, and this session's own (its name, its parent), which go at
   * the end of the prompt so that its start stays the same from session to session.
   */
  private promptExtra(cfg: AppConfig): PromptExtra {
    if (!this.opts.prompt) return { shared: '', session: '' };
    try {
      const base = { cwd: cfg.workingDirectory, mode: cfg.permissionMode, sessionId: this.session.id };
      const restricted = Boolean(this.ownTools());
      const essential = !restricted && essentialToolsOnly(cfg);
      // A tool group's sections come with its load, not in the system prompt (unless every group is offered up front)
      const groups = allGroupsUpFront(cfg) ? {} : { groups: [] };
      const info = restricted ? { ...base, restricted } : { ...base, essential, ...groups };
      const text = this.opts.prompt({ ...info, part: 'shared' });
      const session = this.opts.prompt({ ...info, part: 'session' });
      const shared = essential ? `${text}${text ? '\n\n' : ''}${ESSENTIAL_NOTE}` : text;
      // A prompt function that does not know parts returns everything both times: keep it once
      return { shared, session: session === text ? '' : session };
    } catch (err) {
      console.warn('[agent] a prompt section failed:', errorMessage(err));
      return { shared: '', session: '' };
    }
  }

  private prompt(cfg: AppConfig, skills: Skill[]): string {
    return systemPrompt(cfg, skills, this.mcp, this.promptExtra(cfg), this.ownToolNames(cfg), this.promptGroups(cfg), placeOf(this.opts), this.session.agent);
  }

  /** The system prompt in its parts, for the context figures. */
  promptParts(cfg: AppConfig): PromptParts {
    return systemPromptParts(cfg, this.getSkills(cfg.workingDirectory), this.mcp, this.promptExtra(cfg), this.ownToolNames(cfg), this.promptGroups(cfg), placeOf(this.opts), this.session.agent);
  }

  /** What this session's context note says now (agent/prompt.ts sessionContext). */
  contextState(cfg: AppConfig): string {
    return sessionContext(cfg, this.promptExtra(cfg), Boolean(this.ownTools()));
  }

  /**
   * Before a model call: appends a context note when what it says (the mode, folder, date, the session's name and
   * parent) differs from the newest one in the conversation, which is the case on the first call, after a change, and
   * after a compaction or a rewind took the last one away. Earlier notes stay as they are, so the prefix does too.
   */
  private addContextNote(cfg: AppConfig): void {
    const note = contextNote(this.contextState(cfg), lastContextNote(this.session.messages));
    if (note) this.store.append(this.session, { role: 'user', content: note });
  }

  /** The groups the prompt names as loadable (undefined: every group is offered up front, or none is a group here). */
  private promptGroups(cfg: AppConfig): GroupId[] | undefined {
    if (this.ownTools() || allGroupsUpFront(cfg)) return undefined;
    return this.loadableGroups(cfg);
  }

  /** The names of the tools a session with a tool set of its own really has (those it names that exist). */
  private ownToolNames(cfg: AppConfig): string[] | undefined {
    return this.ownTools() ? this.toolsFor(cfg).map((t) => t.name) : undefined;
  }

  toolPool(cfg: AppConfig): Tool[] {
    return toolPool(this, cfg);
  }

  private pendingCard(): { recap: string; replied: boolean } | null {
    return pendingCard(this);
  }

  loadedGroups(): GroupId[] {
    return loadedGroups(this);
  }

  groupOf(t: Tool): GroupId | undefined {
    return groupOf(this, t);
  }

  loadableGroups(cfg: AppConfig, pool: Tool[] = this.toolPool(cfg)): GroupId[] {
    return loadableGroups(this, cfg, pool);
  }

  private toolsFor(cfg: AppConfig): Tool[] {
    return toolsFor(this, cfg);
  }

  /** The tools whose definitions take room in a request now: none for a model known to take none. */
  sentTools(cfg: AppConfig): Tool[] {
    if (isOllama(cfg) && this.toolSupport.get(`${ollamaOf(cfg).baseURL}|${ollamaOf(cfg).model}`) === false) return [];
    // The groups' tools the native path sends deferred take no room until a load brings them in
    const loaded = new Set(this.loadedGroups());
    return this.toolsFor(cfg).filter((t) => !t.group || loaded.has(t.group) || allGroupsUpFront(cfg) || !!this.ownTools());
  }

  defersGroups(cfg: AppConfig): boolean {
    return defersGroups(this, cfg);
  }

  loadGroups(cfg: AppConfig, groups: readonly GroupId[], pool: Tool[] = this.toolPool(cfg)): GroupId[] {
    return loadGroups(this, cfg, groups, pool);
  }

  groupLoadText(cfg: AppConfig, group: GroupId, pool: Tool[]): string {
    return groupLoadText(this, cfg, group, pool);
  }

  private syntheticLoad(groups: GroupId[]): ToolCall {
    return syntheticLoad(this, groups);
  }

  private loadForCalls(calls: ToolCall[], cfg: AppConfig): { results: Map<string, string>; implied: GroupId[] } {
    return loadForCalls(this, calls, cfg);
  }

  loadToolsResult(cfg: AppConfig, pool: Tool[], asked: string[]): string {
    return loadToolsResult(this, cfg, pool, asked);
  }

  foldedGroupsText(cfg: AppConfig, kept: Msg[]): string {
    return foldedGroupsText(this, cfg, kept);
  }

  hasApproval(id: string): boolean {
    return hasApproval(this, id);
  }

  hasQueued(id: string): boolean {
    return hasQueued(this, id);
  }

  /** The user's Stop: the run ends, and nothing follows it (a message on its way with "Send now" included). */
  stop(): void {
    takeBack(this);
    this.cut();
  }

  /** Ends the step in progress and with it the run; what comes after it is the caller's to say (sendNow). */
  cut(): void {
    stop(this);
  }

  resolveApproval(id: string, ok: boolean, always = false, scope: ApprovalScope = 'session'): ApprovalOutcome {
    return resolveApproval(this, id, ok, always, scope);
  }

  hasQuestion(id: string): boolean {
    return hasQuestion(this, id);
  }

  resolveQuestion(id: string, answers: unknown): boolean {
    return resolveQuestion(this, id, answers);
  }

  private askUser(questions: UserQuestion[]): Promise<QuestionAnswer[] | null> {
    return askUser(this, questions);
  }

  dropQuestions(): void {
    dropQuestions(this);
  }

  sessionSet(map: Map<string, Set<string>>): Set<string> {
    return sessionSet(this, map);
  }

  planRefuses(name: string, args: unknown): boolean {
    return planRefuses(this, name, args);
  }

  requestApproval(name: string, detail: string, target?: string, opts: ApproveOptions = {}, hookAllowed: boolean | 'rule' = false, call?: CallRef): Promise<ApprovalResult> {
    return requestApproval(this, name, detail, target, opts, hookAllowed, call);
  }

  sandboxOffered(cfg: AppConfig): ReturnType<typeof sandboxOffered> {
    return sandboxOffered(this, cfg);
  }

  sandboxOn(cfg: AppConfig): boolean {
    return sandboxOn(this, cfg);
  }

  sandboxPlan(cfg: AppConfig, readOnly: boolean): Promise<SandboxPlan | null> {
    return sandboxPlan(this, cfg, readOnly);
  }

  autoState(): AutoState {
    return autoState(this);
  }

  autoNotice(kind: string, message: string): void {
    autoNotice(this, kind, message);
  }

  autoCheck(checker: ClassifierTarget, cfg: AppConfig, action: ClassifiedAction, fallback: () => Promise<ApprovalResult>, on: { key: string; browser?: BrowserApproval }, probe?: PermissionProbe): Promise<ApprovalResult> {
    return autoCheck(this, checker, cfg, action, fallback, on, probe);
  }

  learnedStore(): LearnedStore | null {
    return learnedStore(this);
  }

  learnAnswer(learn: { tool: string; key: string; line: string } | undefined, decision: 'allow' | 'deny'): void {
    learnAnswer(this, learn, decision);
  }

  learnedLines(cfg: AppConfig): string[] {
    return learnedLines(this, cfg);
  }

  autoBlock(action: ClassifiedAction, reason: string, key = actionKey(action.name, action.detail)): ApprovalResult {
    return autoBlock(this, action, reason, key);
  }

  allowBlocked(id: string): { ok: boolean; error?: string } {
    return allowBlocked(this, id);
  }

  private flushAutoNotes(): void {
    flushAutoNotes(this);
  }

  sessionMap<V>(map: Map<string, Map<string, V>>): Map<string, V> {
    return sessionMap(this, map);
  }

  sessionList<V>(map: Map<string, V[]>): V[] {
    return sessionList(this, map);
  }

  ask(name: string, detail: string, mode: PermissionMode, reason: string | null, programs: string[], custom = false, browser?: BrowserApproval, session?: { key: string; label: string }, probe?: PermissionProbe, callId?: string, sandboxLine?: string, skill?: SkillOffer, folder?: string): Promise<ApprovalResult> {
    return ask(this, name, detail, mode, reason, programs, custom, browser, session, probe, callId, sandboxLine, skill, folder);
  }

  private submitPlan(title: string, markdown: string): PlanInfo {
    return submitPlan(this, title, markdown);
  }

  respondPlan(id: string, decision: 'build-ask' | 'build-acceptEdits' | 'keep'): PlanInfo {
    return respondPlan(this, id, decision);
  }

  /** Recomputes the changed-file count in the background and tells the renderer. */
  notifyChanges(): void {
    const session = this.session;
    listChanges(session, this.cwd())
      .then((list) => this.emit({ type: 'changes_updated', count: list.length }))
      .catch((err: unknown) => console.warn('[changes] listing failed:', errorMessage(err)));
  }

  hookEngine(): HookEngine | null {
    return hookEngine(this);
  }

  private hasHooks(event: HookEvent): boolean {
    return hasHooks(this, event);
  }

  fireHook(event: HookEvent, fields: Record<string, unknown>, opts: Pick<FireContext, 'match' | 'tool' | 'signal' | 'budgetMs'> & { sessionId?: string; transcriptPath?: string } = {}): Promise<HookOutcome | null> {
    return fireHook(this, event, fields, opts);
  }

  private windowFocused(): boolean {
    return windowFocused(this);
  }

  private stopHooks(last: string, continues: number): Promise<string | null> {
    return stopHooks(this, last, continues);
  }

  notifyHook(type: 'permission_prompt' | 'idle_prompt', message: string): void {
    notifyHook(this, type, message);
  }

  addHookNote(event: HookEvent, lines: string[], what = 'context'): void {
    addHookNote(this, event, lines, what);
  }

  private startSessionHooks(): Promise<void> {
    return startSessionHooks(this);
  }

  endSession(reason: 'deleted' | 'quit'): Promise<void> {
    return endSession(this, reason);
  }

  promptHooks(text: string, origin: MessageOrigin, from?: string): Promise<{ ok: boolean; context: string[] }> {
    return promptHooks(this, text, origin, from);
  }

  async run(userText: string, attachments: ImageAttachment[] = [], opts: SendOptions = {}): Promise<void> {
    if (this.running) throw new Error('A run is already in progress.');
    return this.startRun(userText, attachments, opts);
  }

  /**
   * The run itself. `queuedId`: the run starts from the queued message of that id (sendNow), which leaves the queue
   * on screen through queue_delivered once its hooks accepted it, or goes back to the composer (queue_dropped). Such a
   * run keeps the rest of the queue until after its first model call.
   */
  async startRun(userText: string, attachments: ImageAttachment[], opts: SendOptions, queuedId?: string): Promise<void> {
    let cfg = this.getConfig();
    this.running = true;
    this.planSubmitted = false;
    this.hookStop = null;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    const origin = opts.origin ?? 'user';
    const runSession = this.session;
    let reason: RunEndReason = 'done';
    let lastText = '';
    /** Where the run's time goes (agent/perf.ts): always kept in memory, written to a file only when asked for */
    let timer: RunTimer | null = null;
    /** The message is in the conversation: until then a hook may drop it, and nothing of the run is kept */
    let entered = false;
    // Whatever goes wrong from here on, the run ends: what it needs before the message is stored included
    try {
      // A session from before folders were per session adopts the app's folder the first time it runs.
      if (!this.session.cwd) this.session.cwd = cfg.workingDirectory;
      this.runCwd = this.session.cwd;
      this.context.beforeRun();
      cfg = withEnvKept(this.sessionConfig());
      // The thinking setting holds for the whole run, so one tool loop never switches between thinking and not
      this.runThinking = thinkingModeOf(cfg);
      // How many read-only calls of one reply may run together (AppConfig.toolConcurrency; 1: one at a time)
      const limit = concurrencyLimit(cfg.toolConcurrency);
      timer = new RunTimer({ session: this.timingId, mode: cfg.permissionMode, limit });
      const { id: timing } = timer;
      this.runTimer = timer;
      this.turnTimer = null;
      // Every counted call of the run, checks included, for run.end's result (cost.ts)
      startRunTally(runSession);
      openRequest(runSession, opts, this.store, (id) => this.opts.app?.runtime.isRunning(id) === true);
      const info = this.runInfo(cfg);

      const skills = this.getSkills(cfg.workingDirectory);
      this.skillUse.begin();
      const content = messageFor(this, userText, cfg.workingDirectory, skills) + (opts.blocks ? `\n\n${opts.blocks}` : '');
      this.repairTail(); // a session saved mid-run (rename, generated title) and then quit may end in unanswered tool calls
      // Hooks: SessionStart the first time this session runs, then UserPromptSubmit, which may drop the message. Without
      // any, nothing here waits, so the message is in the conversation by the time send() returns.
      const early = (!this.sessionStarted && this.hasHooks('SessionStart')) || this.hasHooks('UserPromptSubmit');
      let accepted: { ok: boolean; context: string[] } = { ok: true, context: [] };
      this.runStartedAt = Date.now();
      this.turnClock = null;
      if (early) {
        this.emit({ type: 'run_start', timing, info });
        await this.startSessionHooks();
        accepted = await this.promptHooks(userText, origin, opts.from);
        if (signal.aborted) reason = 'aborted';
        if (!accepted.ok || signal.aborted) return;
      } else this.sessionStarted = true;
      this.startTurn(userText, origin, opts.from);
      this.store.append(this.session, userMessage(content, attachments));
      entered = true;
      this.addHookNote('UserPromptSubmit', accepted.context);
      this.context.runStarted();
      // Auto mode's check gets another chance to reach its model with each run
      this.autoState().unavailable = false;
      if (!early) this.emit({ type: 'run_start', timing, info });
      // The queued row leaves the queue and becomes the message's bubble, as a delivered queued message does
      if (queuedId) this.emit({ type: 'queue_delivered', id: queuedId });
      this.emitUserMessage(userText, attachments.length, origin, opts.from);
      // Saved now, not only at the end: the session gets its title from this message at once, so a sidebar with
      // several running sessions does not show several "New session" rows.
      this.store.save(this.session);
      this.emit({ type: 'session_changed', session: toMeta(this.session) });

      // On another machine: connected first (one that cannot be reached ends the run here), with the instructions kept there
      if (onMachine(cfg.workingDirectory)) await readInstructionsThere(cfg.workingDirectory);
      const { client, model, maxOutput, native } = opts.call ? { client: null, model: 'none', maxOutput: undefined, native: undefined } : isOllama(cfg) ? { client: null, model: ollamaOf(cfg).model, maxOutput: undefined, native: undefined } : makeClient(cfg);
      this.maxOutput = maxOutput;
      if (!model) throw new Error('No model selected. Open Settings and pick one.');
      this.costSource = callSource(cfg, model);
      const unpriced = this.toldUnpriced.has(model) ? null : unpricedNote(cfg, this.costSource);
      if (unpriced) {
        this.toldUnpriced.add(model);
        this.emit({ type: 'error', kind: 'notice', message: unpriced });
      }
      timer.setModel(this.providerType(cfg), model);
      const starting = opts.call ? undefined : this.mcp?.ready?.(signal); // without one, the first request goes out as send() returns
      if (starting) await starting;
      // A message that clearly needs a tool group loads it now, with a load_tools call of the agent's own right after it
      const wanted: GroupId[] = opts.call ? [] : groupsForMessage(userText);
      // …one that names an MCP server (a whole word) its tools, and one from another session the session tools
      if (this.mcp && !opts.call && !this.ownTools() && !allGroupsUpFront(cfg)) wanted.push(...mcpGroupsForMessage(userText, this.mcp.loadable()));
      if (origin === 'session' && !wanted.includes('sessions')) wanted.push('sessions');
      const needed = this.ownTools() ? [] : this.loadGroups(cfg, wanted);
      if (needed.length) {
        // The note first, so it sits with the message (the model gets it before the message) and not after the load
        this.addContextNote(cfg);
        const load = this.syntheticLoad(needed);
        const pool = this.toolPool(cfg);
        this.store.append(this.session, { role: 'assistant', content: '', tool_calls: [load] });
        this.store.append(this.session, { role: 'tool', tool_call_id: load.id, content: needed.map((g) => this.groupLoadText(cfg, g, pool)).join('\n\n') });
      }
      let tools = this.toolsFor(cfg);
      let specs = tools.map(toSpec);
      this.context.toolsSet(specs);
      this.emitContext();
      const groupsKey = () => (this.session.toolGroups ?? []).join(',');
      // A model that cannot take tools (e.g. a vision-only Ollama model) still works as a plain chat.
      let toolless = false;
      if (!client && !opts.call) {
        const key = `${ollamaOf(cfg).baseURL}|${model}`;
        if (!this.toolSupport.has(key)) {
          const caps = await modelCapabilities(cfg).catch(() => null);
          if (caps && caps.tools !== null) this.toolSupport.set(key, caps.tools);
        }
        if (this.toolSupport.get(key) === false) {
          toolless = true;
          this.emit({ type: 'error', kind: 'notice', message: noToolsNotice(model) });
        }
      }
      let changed = '';
      const ctx: ToolContext = {
        cwd: cfg.workingDirectory,
        sessionId: this.session.id,
        app: this.opts.app,
        foreground: () => this.isForeground(),
        config: cfg,
        mode: cfg.permissionMode,
        browser: this.browser,
        skills,
        skillLoaded: (skill) => this.skillUse.loaded(skill),
        terminal: this.terminal,
        approve: (name, detail, target, approveOpts) => this.requestApproval(name, detail, target, approveOpts),
        sitesAllowed: () => this.sessionSet(this.allowedSites),
        signInPagesAllowed: () => this.sessionSet(this.signInPages),
        beforeChange: (abs, next) => noteChange(this.session, this.currentTurn, (changed = abs), next, this.store),
        afterHooks: async (ran) => {
          const file = changed;
          changed = '';
          if (file && ran) await noteHooks(this.session, file, this.store);
        },
        setTasks: (tasks) => this.setTasks(tasks),
        submitPlan: (title, markdown) => this.submitPlan(title, markdown),
        saveArtifact: (input) => this.saveArtifact(input),
        askUser: (questions) => this.askUser(questions),
        signal,
      };
      this.callContext = ctx;

      /** What the model is told after a cut, an empty or a repeated reply, and how often */
      const guards = new TurnGuards(cfg.guards);
      /** Times a Stop hook sent this run back to work */
      let stopContinues = 0;
      let lastTurn = cfg.maxTurns;
      for (let turn = 0; ; turn++) {
        const over = overLimit(this.session, cfg);
        if (over) {
          // A message of the user's that waits is a request of its own; any other is there for the next one
          if ((await this.deliver(signal, skills)) !== 'request') {
            reason = signal.aborted ? 'aborted' : 'max_spend';
            if (!signal.aborted) this.emit({ type: 'error', kind: 'notice', message: this.opts.unattended ? over : `${over} Write again to go on, or raise "limits" in settings.json.` });
            break;
          }
          guards.newMessage();
          stopContinues = 0;
          lastTurn = turn + cfg.maxTurns;
        }
        if (turn >= lastTurn) {
          // A goal that does not hold yet gets as many turns again, and so does a message that waits
          const next = await this.afterTurn(signal, skills);
          if (next === 'met' || next === 'end') {
            reason = signal.aborted ? 'aborted' : next === 'met' ? 'done' : 'max_turns';
            break;
          }
          guards.newMessage();
          stopContinues = 0;
          lastTurn = turn + cfg.maxTurns;
        }
        if (signal.aborted) {
          reason = 'aborted';
          break;
        }
        // The harness's work before the request, step by step (agent/perf.ts PreStep)
        const tt = timer.turn();
        this.turnTimer = tt;
        this.flushAutoNotes();
        tt.step('notes');
        // A run started by "Send now" leaves the rest of the queue for after its first model call
        if (this.queued.length && (turn > 0 || !queuedId) && (await this.drainQueue(skills))) guards.newMessage();
        tt.step('queue');
        if (!opts.call) {
          await this.context.noteSmallWindow(cfg, signal);
          await this.context.autoCompactIfNeeded(cfg, signal);
        }
        tt.step('prune_compact');
        if (signal.aborted) {
          reason = 'aborted';
          break;
        }
        // (a folder the user added meanwhile: the note and the instructions say so from here on)
        if (cfg.folders !== this.session.folders) cfg = { ...cfg, folders: this.session.folders };
        this.addContextNote(cfg);
        tt.step('context_note');
        this.skillUse.nextTurn();
        const history: Msg[] = [{ role: 'system', content: this.prompt(cfg, skills) }, ...this.modelView()];
        const activeSpecs = toolless ? [] : specs;
        this.context.requestSent();
        tt.step('build');
        let reply: Reply;
        try {
          try {
            reply = opts.call ? madeCall(opts.call) : await complete(this.completionHost(), cfg, client, model, history, activeSpecs, signal, turn, native);
          } catch (err) {
            // The provider says the request does not fit: compact and try this call once more instead of ending the run.
            if (signal.aborted || cfg.autoCompact === false || !isContextLengthError(err)) throw err;
            tt.fallback('compacted');
            await this.context.compact('auto', undefined, signal, cfg, { force: true });
            if (signal.aborted) {
              tt.end('aborted');
              reason = 'aborted';
              break;
            }
            this.context.requestSent();
            this.addContextNote(cfg);
            reply = await complete(this.completionHost(), cfg, client, model, [{ role: 'system', content: this.prompt(cfg, skills) }, ...this.modelView()], activeSpecs, signal, turn, native);
          }
        } catch (err) {
          tt.end(signal.aborted ? 'aborted' : 'error');
          throw err;
        }
        tt.end(this.finishOf(reply), reply.toolCalls.length);
        // (some clients end a stopped stream quietly: what came of the reply is not all of it)
        if (signal.aborted) {
          reason = 'aborted';
          break;
        }
        this.context.replied();
        let { text } = reply;
        // Ids unique within the session, so each result stays with its own call (Ollama reuses them across runs)
        // and each named and shaped as the tool it means takes it (tool-args.ts)
        const pool = this.toolPool(cfg);
        const toolCalls = uniqueCallIds(reply.toolCalls, this.session.messages).map((c) => tidyCall(c, pool));
        this.emit({ type: 'thinking_done' });

        // The model declined (Anthropic stop_reason "refusal"): what it wrote stays, one notice, and the run ends
        if (reply.refused) {
          if (text.trim()) {
            this.store.append(this.session, this.thoughts.mark({ role: 'assistant', content: text }, reply));
            lastText = text;
            this.context.markPrompt();
            this.emit({ type: 'text_done' });
          }
          this.emit({ type: 'assistant_message', text, toolCalls: 0 });
          this.emit({ type: 'error', kind: 'notice', message: REFUSAL_NOTICE });
          break;
        }

        const instead = !text.trim() && !toolCalls.length && !reply.cut ? guards.afterEmpty(this.pendingCard()) : null;
        if (instead && 'ask' in instead) {
          this.store.append(this.session, { role: 'user', content: instead.ask });
          continue;
        }
        if (instead) {
          text = instead.reply;
          tt.fallback('recap_reply');
          this.emit({ type: 'text_delta', text });
        }
        // Tool groups the calls load (load_tools) or need (a tool of a group not loaded yet): offered from here on
        const groupsBefore = groupsKey();
        const loads = this.loadForCalls(toolCalls, cfg);
        if (groupsKey() !== groupsBefore) {
          tools = this.toolsFor(cfg);
          specs = tools.map(toSpec);
          this.context.toolsSet(specs);
        }
        // A group loaded for a call by name gets a load_tools call of the agent's own, first in the reply
        const implied = loads.implied.length ? this.syntheticLoad(loads.implied) : null;
        if (implied) {
          loads.results.set(implied.id, loads.implied.map((g) => this.groupLoadText(cfg, g, pool)).join('\n\n'));
        }
        const assistant = this.thoughts.mark({ role: 'assistant', content: text }, reply) as Extract<Msg, { role: 'assistant' }>;
        if (toolCalls.length) assistant.tool_calls = [...(implied ? [implied] : []), ...(await this.storedCalls(toolCalls, tools, ctx))];
        this.store.append(this.session, assistant);
        if (implied) this.store.append(this.session, { role: 'tool', tool_call_id: implied.id, content: loads.results.get(implied.id)! });
        if (text.trim()) lastText = text;
        this.context.markPrompt();
        if (text) this.emit({ type: 'text_done' });
        this.emit({ type: 'assistant_message', text, toolCalls: toolCalls.length });
        const goOn = !toolCalls.length && reply.cut && !signal.aborted && !this.hookStop ? guards.afterCut() : null;
        if (goOn) {
          this.store.append(this.session, { role: 'user', content: goOn });
          continue;
        }
        if (!toolCalls.length) {
          const next = await this.afterTurn(signal, skills, { last: lastText, continues: stopContinues });
          if (next === 'met' || next === 'end') {
            if (signal.aborted) reason = 'aborted';
            break;
          }
          guards.newMessage();
          if (next === 'hook') stopContinues++;
          else {
            stopContinues = 0;
            lastTurn = turn + 1 + cfg.maxTurns;
          }
          continue;
        }

        /** A tool said that the run is over with this reply's calls (ToolResult.last), or there was only the one call to make */
        let last = opts.call !== undefined;
        // The reply's calls (agent/schedule.ts): read-only ones together, up to toolConcurrency at a time, every other
        // one alone; each prepared in call order and judged on its final arguments; results stored in call order.
        const timers = new Map<number, ToolTimer>();
        /** The screenshots the calls returned: nothing may come between the results of one reply, so they go in after them */
        const images: Msg[] = [];
        await runSchedule<ToolCall, PreparedTool, CallResult>(toolCalls, limit, {
          candidate: (call) => loads.results.has(call.id) || cutWhileWriting(reply, call.function.arguments) || this.shareable(call.function.name, parseArgs(call.function.arguments), tools, ctx.cwd),
          prepare: async (call, i) => {
            // load_tools was run above: its result goes in quietly, without a tool row, an approval or hooks
            const loaded = loads.results.get(call.id);
            if (loaded !== undefined) return { done: { result: { content: loaded }, quiet: true } };
            // Arguments cut off at the output limit: not run; the result says how to send it instead
            if (cutWhileWriting(reply, call.function.arguments)) {
              this.emit({ type: 'tool_start', id: call.id, name: call.function.name, args: call.function.arguments });
              this.emit({ type: 'tool_end', id: call.id, name: call.function.name, result: CUT_CALL_TEXT, ok: false, durationMs: 0 });
              return { done: { result: { content: CUT_CALL_TEXT }, quiet: true } };
            }
            const timing = tt.tool(call.function.name, 0);
            timers.set(i, timing);
            const p = await this.prepareTool(call, tools, ctx, timing);
            if ('result' in p) return { done: { result: p.result } };
            return { ready: p, share: this.shareable(call.function.name, p.args, tools, ctx.cwd) };
          },
          run: async (p, _call, i, group) => {
            timers.get(i)?.setGroup(group);
            return { result: await p.finish() };
          },
          skip: (p) => ({ result: p.skip() }),
          failed: (call, i, err) => {
            const content = `Error: ${errorMessage(err)}`;
            this.emit({ type: 'tool_end', id: call.id, name: call.function.name, result: content, ok: false, durationMs: 0 });
            timers.get(i)?.done('failed');
            return { result: { content } };
          },
          commit: (call, i, { result, quiet }) => {
            if (quiet) {
              this.store.append(this.session, { role: 'tool', tool_call_id: call.id, content: result.content });
              return;
            }
            if (result.last) last = true;
            result.content = guards.resultOf(call.function.name, call.function.arguments, result.content);
            const storeAt = performance.now();
            this.store.append(this.session, { role: 'tool', tool_call_id: call.id, content: result.content });
            timers.get(i)?.stored(performance.now() - storeAt);
            const used = tools.find((t) => t.name === call.function.name);
            if (CHANGING_TOOLS.has(call.function.name) || (used?.mcp && !used.mcp.readOnly)) this.notifyChanges();
            if (result.image && cfg.sendScreenshotsToModel) {
              images.push({
                role: 'user',
                content: [
                  { type: 'text', text: `[Screenshot returned by ${call.function.name}]` },
                  { type: 'image_url', image_url: { url: result.image } },
                ],
              });
            }
          },
          stopped: () => signal.aborted || !!this.hookStop || guards.looping,
          group: (g, size, wallMs) => tt.group(g, size, wallMs),
        });
        for (const image of images) this.store.append(this.session, image);
        if (guards.looping) {
          reason = 'loop';
          this.emit({ type: 'error', kind: 'notice', message: guards.loopNotice() });
          break;
        }
        if (this.planSubmitted) {
          reason = 'plan';
          break;
        }
        if (this.hookStop || last) break;
      }
      if (this.hookStop) this.emit({ type: 'error', kind: 'notice', message: `Stopped by a hook: ${this.hookStop}` });
    } catch (err) {
      if (signal.aborted) reason = 'aborted';
      else {
        reason = 'error';
        this.emit({ type: 'error', message: providerErrorMessage(err, cfg) });
      }
    } finally {
      try {
        this.stopTurnClock();
        this.currentTurn = this.callContext = null;
        this.shownArgs.clear();
        this.repairTail();
        // Stopped while the model wrote: the text the user has read stays, and the model reads why it ends there
        const cut = signal.aborted ? this.thoughts.cut() : null;
        if (cut) for (const m of [cut, { role: 'user', content: STOPPED_NOTE } as const]) this.store.append(this.session, m);
        this.goal.runEnded(reason);
        if (entered) this.store.save(this.session);
      } catch (err) {
        // Nothing here decides whether the run ends: without its run_end the session would stay running for good
        console.error('[agent] the end of a run failed:', err);
        this.emit({ type: 'error', message: errorMessage(err) });
      }
      // The user's message is neither in the conversation nor refused by a hook: it goes back to the composer
      if (!entered && !queuedId && origin === 'user' && reason !== 'done') this.emit({ type: 'message_returned', text: userText, attachments });
      this.runEnded(reason, { entered, lastText, queuedId, ...this.runResult(this.finishTiming(timer, reason), runSession) });
    }
  }

  /**
   * The one place that says whether a run ends with its turn, asked when the agent ended the turn (`said`) and when the
   * model calls are used up. A message that waits keeps the run going; then a Stop hook may send the agent back (`hook`),
   * and a goal that does not hold yet (`goal`). Those take their time, so the queue is looked at once more after them:
   * nothing that came in meanwhile is left behind.
   */
  private async afterTurn(signal: AbortSignal, skills: Skill[], said?: { last: string; continues: number }): Promise<'message' | 'hook' | 'goal' | 'met' | 'end'> {
    const stopped = () => signal.aborted || !!this.hookStop;
    if (await this.deliver(signal, skills)) return 'message';
    if (said && !stopped()) {
      const more = await this.stopHooks(said.last, said.continues);
      if (more && !stopped()) {
        this.addHookNote(this.session.parentId ? 'SubagentStop' : 'Stop', [more], 'feedback');
        return 'hook';
      }
    }
    const goal = stopped() ? 'end' : await this.goal.turnEnded(signal, skills);
    if (goal === 'go') return 'goal';
    return (await this.deliver(signal, skills)) ? 'message' : goal;
  }

  /** Delivers what waits in the queue where the run would end. `request`: the user wrote some of it, which is a new request (spending.ts). */
  private async deliver(signal: AbortSignal, skills: Skill[]): Promise<'request' | 'more' | null> {
    if (signal.aborted || this.hookStop || !this.queued.length) return null;
    const asked = this.queued.some((m) => m.origin !== 'session' && m.origin !== 'goal');
    if (!(await this.drainQueue(skills))) return null;
    if (!asked) return 'more';
    startRequest(this.session);
    return 'request';
  }

  /** The run is over: the session is free again, or goes straight on with the message of "Send now". */
  private runEnded(reason: RunEndReason, run: { entered: boolean; lastText: string; queuedId?: string; result?: RunResult }): void {
    const { entered, lastText: text, queuedId, result } = run;
    // A message sent from the queue goes back to the composer as a refused queued one does
    if (!entered && queuedId) this.emit({ type: 'queue_dropped', id: queuedId });
    // "Send now": the session stays running (no other send can start a run, the queue stays) into the next run
    const next = this.takeSendingNow();
    this.abortController = null;
    this.runCwd = null;
    this.runThinking = null;
    if (!next) {
      this.running = false;
      this.dropQueue();
    }
    if (entered) this.emit({ type: 'session_changed', session: toMeta(this.session) });
    this.emit({ type: 'run_end', reason, ...(text ? { text } : {}), ...(next ? { continued: true } : {}), ...(this.hookStop ? { hook: this.hookStop } : {}), ...(result ? { result } : {}) });
    if (next) return this.continueWith(next);
    if (!entered) return;
    if (reason !== 'aborted' && !this.windowFocused()) this.notifyHook('idle_prompt', 'Silo Harness is waiting for your input');
    if (reason === 'done' || reason === 'max_turns' || reason === 'plan' || reason === 'loop' || reason === 'max_spend') {
      this.generateSessionTitle(this.session).catch((err: unknown) => console.warn('[agent] title generation failed:', errorMessage(err)));
    }
  }

  // ---------- Context window (agent/context.ts) ----------

  contextInfo(): ContextInfo {
    return this.context.info();
  }

  emitContext(): void {
    this.context.emitInfo();
  }

  contextBreakdown(): ContextBreakdown {
    return this.context.breakdown();
  }

  modelView(): Msg[] {
    return this.context.modelView();
  }

  /** Whether the provider caches a request's prefix (test/prune-batches.js asks). */
  cachesPrefix(cfg: AppConfig): boolean {
    return this.context.cachesPrefix(cfg);
  }

  compactNow(focus?: string): Promise<{ ok: boolean; error?: string }> {
    return this.context.compactNow(focus);
  }

  private reportUsage(usage: Usage): void {
    this.context.usageReported(usage);
    this.turnTimer?.usage(usage);
    this.emit({ type: 'usage', ...usage });
    this.charge(this.costSource, usage, { for: 'turn', ms: this.turnTimer?.sinceRequest() });
  }

  /**
   * Counts one model call toward the session's cost (cost.ts) and tells the window the new total. Every kind of call
   * the session makes comes here: its turns, Auto mode's checks, the title, a compaction summary.
   */
  charge(src: CallSource | null, usage: Usage, info: CallInfo): void {
    if (!src) return;
    const s = this.session;
    const ev = chargeSession(s, src, usage, this.getConfig(), info);
    if (this.store.get(s.id) === s) this.emit(ev);
  }

  /** What a model call (providers/complete.ts) may use of this agent. */
  private completionHost(): CompletionHost {
    const tt = this.turnTimer;
    this.thoughts.reset();
    return {
      emit: (ev) => {
        tt?.observe(ev.type);
        this.thoughts.observe(ev);
        this.emit(ev);
      },
      reportUsage: (usage) => this.reportUsage(usage),
      noStreamUsage: this.noStreamUsage,
      toolSupport: this.toolSupport,
      maxOutput: () => this.maxOutput,
      thinking: this.sessionThinking(),
      cacheKey: this.session.id,
      ...(tt ? { timing: tt } : {}),
      // Read at each request, so a change during a run applies from the next one
      effort: (provider) => effortOf(this.getConfig(), provider),
      // Read when the run starts (startRun): a change applies from the next message
      thinkingMode: () => this.runThinking ?? thinkingModeOf(this.sessionConfig()),
    };
  }

  // ---------- Timing (agent/perf.ts) ----------

  /** The last finished run's timing record in this session (in memory; /timing reads it). */
  lastTiming(): RunRecord | null {
    return this.lastRun;
  }

  /** The provider's type for a timing record (never its name, URL or key). */
  private providerType(cfg: AppConfig): string {
    if (isOllama(cfg)) return 'ollama';
    try {
      return resolveProvider(cfg).type;
    } catch {
      return 'other';
    }
  }

  /** How a reply ended, for its turn's record. */
  private finishOf(reply: Reply): Finish {
    if (reply.refused) return 'refusal';
    if (reply.cut) return 'length';
    return reply.toolCalls.length ? 'tool_use' : 'stop';
  }

  /** Sums the run up, keeps it for /timing and, when the log is on, appends it to the profile's timing log. */
  private finishTiming(timer: RunTimer | null, reason: string): RunRecord | null {
    if (!timer) return null;
    try {
      const record = timer.finish(reason);
      this.lastRun = record;
      const dir = this.opts.app?.userData;
      if (dir && timingLogOn(this.getConfig())) {
        const at = path.join(dir, 'timing');
        let log = Agent.timingLogs.get(at);
        if (!log) Agent.timingLogs.set(at, (log = new TimingLog(at)));
        void log.append(record);
      }
      return record;
    } catch (err) {
      console.warn('[timing] could not record the run:', errorMessage(err));
      return null;
    } finally {
      if (this.runTimer === timer) this.runTimer = null;
      this.turnTimer = null;
    }
  }

  /**
   * run.end's result: the timing summary's times and counts (agent/perf.ts) and the run's counted calls (cost.ts),
   * which ends the session's run tally. Nothing when the run could not be summed up.
   */
  private runResult(record: RunRecord | null, session: Session): { result: RunResult } | {} {
    const tally = takeRunTally(session);
    if (!record) return {};
    try {
      const s = record.summary;
      const perms = record.tools.flatMap((t) => t.permission);
      return {
        result: {
          wallMs: s.wallMs,
          modelMs: s.modelMs,
          toolMs: s.toolsMs,
          checkMs: s.checksMs,
          waitMs: s.approvalsMs + s.questionsMs,
          modelCalls: s.turns,
          toolCalls: s.calls,
          checks: perms.filter((p) => p.checkMs !== undefined).length,
          blocked: record.tools.filter((t) => t.outcome === 'blocked' || t.outcome === 'denied').length,
          retries: s.retries,
          ...runCost(tally, this.getConfig().prices),
        },
      };
    } catch (err) {
      console.warn('[timing] could not sum up the run:', errorMessage(err));
      return {};
    }
  }

  /** run.start's info: the model, the provider's label, the permission mode, the shell sandbox, the app's version. */
  private runInfo(cfg: AppConfig): RunInfo {
    let model = '';
    let provider = '';
    try {
      const p = resolveProvider(cfg);
      model = p.model;
      provider = p.label;
    } catch {
      /* no usable provider: the run ends with its error */
    }
    // True only when this run's shell commands will run sandboxed (sandboxOn); while the probe has not answered and
    // nothing else rules the sandbox out, that is not known yet, and the field is left out rather than guessed
    const unknown = sandboxSettings(cfg.sandbox).enabled && process.platform === 'darwin' && sandboxHostNow() === undefined && !this.sandboxOff.has(this.session.id) && sandboxableFolder(realish(cfg.workingDirectory));
    const sandbox = process.platform === 'darwin' && this.sandboxOn(cfg);
    const app = appVersion();
    // The thinking setting, where it applies: the native Anthropic path (providers/anthropic.ts thinkingFor)
    let native = false;
    try {
      native = isNativeAnthropic(resolveProvider(cfg));
    } catch {
      /* as above */
    }
    return { ...(model ? { model: logModelId(model) } : {}), ...(provider ? { provider } : {}), mode: cfg.permissionMode, ...(unknown ? {} : { sandbox }), ...(native ? { thinking: thinkingModeOf(cfg) } : {}), ...(app ? { app } : {}) };
  }

  /** The thinking setting of the run in progress (AppConfig.thinking, read when it started); null between runs */
  private runThinking: ThinkingMode | null = null;

  /** Per session: where the native path stopped sending kept thinking (providers/anthropic.ts completeAnthropic). */
  private nativeThinking = new Map<string, { stripBefore: number }>();
  sessionThinking(): { stripBefore: number } {
    let t = this.nativeThinking.get(this.session.id);
    if (!t) this.nativeThinking.set(this.session.id, (t = { stripBefore: 0 }));
    return t;
  }

  enqueue(text: string, attachments: ImageAttachment[] = [], opts: SendOptions = {}): QueuedMessage {
    return enqueue(this, text, attachments, opts);
  }

  unqueue(id: string): boolean {
    return unqueue(this, id);
  }

  queue(): QueuedMessage[] {
    return queue(this);
  }

  drainQueue(skills: Skill[]): Promise<boolean> {
    return drainQueue(this, skills);
  }

  sendNow(id: string): boolean {
    return sendNow(this, id);
  }

  private takeSendingNow(): QueuedMessage | null {
    return takeSendingNow(this);
  }

  private continueWith(m: QueuedMessage): void {
    continueWith(this, m);
  }

  private dropQueue(): void {
    dropQueue(this);
  }

  emitUserMessage(text: string, images: number, origin: MessageOrigin, from?: string): void {
    emitUserMessage(this, text, images, origin, from);
  }

  stopTurnClock(): void {
    stopTurnClock(this);
  }

  startTurn(text: string, origin: MessageOrigin = 'user', from?: string): void {
    startTurn(this, text, origin, from);
    this.goal.turnStarted(origin);
  }

  /** update_tasks: keep the list on the session and show it. */
  private setTasks(tasks: TaskItem[]): void {
    this.session.tasks = tasks.length ? tasks : undefined;
    this.store.save(this.session, false);
    this.emit({ type: 'tasks_updated', tasks });
  }

  /** create_artifact: store it, tell the renderer, and show it in the browser pane. */
  private saveArtifact(input: ArtifactInput): { info: ArtifactInfo; action: 'created' | 'updated' } {
    const r = this.artifacts.save(this.session, input);
    this.store.save(this.session, false);
    this.emit({ type: 'artifact', artifact: r.info, action: r.action });
    // The pane belongs to the session on screen: a background session's artifact is stored and waits for its card.
    if (!this.isForeground()) return r;
    const b = this.browser as { navigate?: (url: string) => Promise<string> };
    if (typeof b.navigate === 'function') b.navigate(r.info.url).catch((err: unknown) => console.warn('[artifact] could not open in the browser pane:', errorMessage(err)));
    return r;
  }

  /**
   * Make sure every tool call of the last assistant turn has a tool result, so the next request is well-formed.
   * A stop between two calls of the same turn leaves the later ones unanswered.
   */
  private repairTail(): void {
    const msgs = this.session.messages;
    let i = msgs.length - 1;
    while (i >= 0 && msgs[i].role !== 'assistant') i--;
    const last = msgs[i];
    if (!last || last.role !== 'assistant' || !last.tool_calls?.length) return;
    const answered = new Set(msgs.slice(i + 1).flatMap((m) => (m.role === 'tool' ? [m.tool_call_id] : [])));
    for (const call of last.tool_calls) {
      if (!answered.has(call.id)) this.store.append(this.session, { role: 'tool', tool_call_id: call.id, content: 'Tool call was interrupted before it produced a result.' });
    }
  }

  private generateSessionTitle(session: Session): Promise<void> {
    return generateSessionTitle(this, session);
  }

  private storedCalls(calls: ToolCall[], tools: Tool[], ctx: ToolContext): Promise<ToolCall[]> {
    return storedCalls(this, calls, tools, ctx);
  }

  private shareable(name: string, args: unknown, tools: Tool[], cwd: string): boolean {
    return shareable(this, name, args, tools, cwd);
  }

  private prepareTool(call: ToolCall, tools: Tool[], ctx: ToolContext, timing?: ToolTimer): Promise<{ result: ToolResult } | PreparedTool> {
    return prepareTool(this, call, tools, ctx, timing);
  }

  /** The goal's command (/goal --check), run as a bash call of the agent's own */
  goalCommand(goal: SessionGoal): Promise<CommandVerdict> {
    return runGoalCommand(this, goal, this.toolsFor(this.sessionConfig()), this.callContext!);
  }

  inLane<T>(fn: () => Promise<T>): Promise<T> {
    return inLane(this, fn);
  }

  outcomeOf(ok: boolean, interrupted: boolean, content: string, timing?: ToolTimer): Outcome {
    return outcomeOf(this, ok, interrupted, content, timing);
  }
}
