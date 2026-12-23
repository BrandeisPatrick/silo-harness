import { randomUUID } from 'node:crypto';
import type { ContextBreakdown, ContextSlice } from '../../shared/context';
import type { AgentEvent, AppConfig, ApprovalScope, ArtifactInfo, CompactionInfo, ContextInfo, ImageAttachment, MessageOrigin, PermissionMode, PlanInfo, QuestionAnswer, QueuedMessage, RefusedAction, TaskItem, UserQuestion } from '../../shared/types';
import { effortOf, isOllama, makeClient, modelCapabilities, ollamaOf, resolveProvider } from '../providers';
import type { ToolCall, Usage } from '../providers';
import { allGroupsUpFront, type CompactPoint, compactPoint, contextLimit, essentialToolsOnly, windowPoint } from '../providers';
import type { McpTools } from '../mcp';
import {
  PRUNE_HARD,
  PRUNE_NORMAL,
  PRUNE_THRESHOLD,
  TAIL_FRACTION,
  carriedRequest,
  cleanSummary,
  reserveLabel,
  compactedPreamble,
  droppedPreamble,
  estimateMessageTokens,
  estimateSpecTokens,
  estimateTokens,
  filesTouched,
  findCut,
  foldedSkillsText,
  formatTokens,
  isCompactPreamble,
  isContextLengthError,
  isContextNote,
  isSyntheticUser,
  lastContextNote,
  lastUserIndex,
  pruneMessages,
  scaleTo,
  summaryBudgetChars,
  summaryMaxTokens,
  summaryRequest,
  tokensOf,
  type PruneOptions,
} from '../sessions';
import { NEXT_STEP_NUDGE } from '../tools';
import { builtInToolNames } from './tool-set';
import { toSpec, type ApprovalResult, type ApproveOptions, type BrowserApproval, type SandboxPlan, type Tool, type ToolContext, type ToolResult } from '../tools';
import { runShell } from '../tools';
import { deniedPorts, outputLines, profileFor, realish, sandboxableFolder, sandboxHostNow, sandboxSettings } from '../permissions';
import { groupsForMessage, mcpGroupsForMessage, type GroupId } from '../tools';
import type { BrowserController } from '../browser';
import type { Skill } from '../workspace';
import { latestPlan, toMeta, turnSnapshot, type Msg, type Session, type SessionStore, type Turn } from '../sessions';
import { GoalKeeper } from './goal';
import { Thoughts } from './thoughts';
import { generateSessionTitle } from './titles';
import { TerminalManager } from '../tools';
import { ArtifactStore, type ArtifactInput } from '../outputs';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { listChanges, snapshotBeforeChange } from '../workspace';
import type { App } from '../app';
import type { HookEvent } from '../../shared/hooks';
import type { FireContext, HookEngine, HookOutcome } from '../hooks';
import { contextNote, ESSENTIAL_NOTE, placeOf, sessionContext, systemPrompt, systemPromptParts, userMessage, type PromptExtra } from './prompt';
import { batchMarks, CACHE_EXPECT_MIN_TOKENS, CACHE_MISSES_TO_FALLBACK, CACHE_TTL_MS, COLD_BATCH_FROM, modelMessages, PRUNE_BUDGET, pruneSaving, resultsToPrune } from '../sessions';
import { errorMessage, providerErrorMessage } from '../providers';
import { complete, noToolsNotice, uniqueCallIds, type CompletionHost, type Reply } from '../providers';
import { askText } from '../providers';
import { callSource, chargeSession, runCost, startRunTally, takeRunTally, type CallInfo, type CallSource } from '../providers';
import { logModelId } from '../providers';
import type { RunInfo, RunResult } from '../../shared/history';
import { isNativeAnthropic, thinkingModeOf, withoutNative, type ThinkingMode } from '../providers';
import { CONTINUE_TEXT, CUT_CALL_TEXT, isCompleteJson, MAX_CONTINUATIONS, REFUSAL_NOTICE, REPEAT_STOP, REPEAT_STOP_NOTICE, REPEAT_WARN, REPEAT_WARNING, RepeatWatch } from './turn-guards';
import { LearnedStore } from './learned';
import { parseArgs, withEnvKept } from '../platform';
import { type ClassifiedAction, type ClassifierTarget } from './classifier';
import { plainReason } from './approval-keys';
import { defersGroups, foldedGroupsText, groupLoadText, groupOf, loadableGroups, loadedGroups, loadForCalls, loadGroups, loadToolsResult, pendingCard, syntheticLoad, toolPool, toolsFor } from './tool-pool';
import { ask, askUser, dropQuestions, hasApproval, hasQuestion, planRefuses, requestApproval, resolveApproval, resolveQuestion, respondPlan, sessionSet, stop, submitPlan, type ApprovalOutcome, type PendingApproval } from './approvals';
import { allowBlocked, autoBlock, autoCheck, autoNotice, autoState, flushAutoNotes, learnAnswer, learnedLines, learnedStore, sandboxOffered, sandboxOn, sessionList, sessionMap } from './auto-mode';
import { addHookNote, endSession, fireHook, hasHooks, hookEngine, notifyHook, promptHooks, startSessionHooks, stopHooks, windowFocused } from './hooks';
import { continueWith, drainQueue, dropQueue, emitUserMessage, enqueue, hasQueued, messageFor, queue, sendNow, startTurn, stopTurnClock, takeSendingNow, unqueue } from './queue';
import { SkillUse, type SkillOffer } from './skill-use';
import { tidyCall } from './tool-args';
import { smallWindow } from './window';
import { inLane, outcomeOf, prepareTool, shareable, storedCalls } from './tool-run';
import { actionKey } from '../permissions';
import type { AutoBlock } from '../../shared/auto-mode';
import { concurrencyLimit, runSchedule } from './schedule';
import { RunTimer, setBuiltInToolNames, shortId, TimingLog, timingLogOn, type Finish, type Outcome, type PermissionProbe, type RunRecord, type ToolTimer, type TurnTimer } from './perf';

// The tool names a timing record keeps (agent/perf.ts): the built-in ones
setBuiltInToolNames(builtInToolNames());

// The window size facts live in context-window.ts; re-exported because test/*.js loads them from here.
export { contextLimit, essentialToolsOnly } from '../providers';

/** The user turn that starts the build after a plan is approved. */
export const PLAN_APPROVED_TEXT = 'Plan approved. Implement it now, step by step. When done, summarise what changed.';

const SUMMARY_TIMEOUT_MS = 240_000;
const MIN_COMPACT_MESSAGES = 2;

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
}

/**
 * What a session has seen of the provider's prompt cache, in memory only (a reloaded session starts from the provider
 * type's assumption). `lastAt` is when the last main model call answered; `storedAt` the stored session's last activity
 * when this process first ran it.
 */
interface CacheSeen {
  caching: boolean;
  misses: number;
  lastAt?: number;
  storedAt?: number;
}

export class Agent {
  session: Session;
  abortController: AbortController | null = null;
  pendingApprovals = new Map<string, PendingApproval>();
  readonly skillUse = new SkillUse();
  /** The session's goal (/goal): checked when the agent ends a turn */
  readonly goal = new GoalKeeper(this);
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
  /** max_tokens for the provider in use, when its entry sets maxOutput (set as each run or compaction starts) */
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
  private sandboxBaselines = new Map<string, Promise<string[]>>();
  /** bash calls a sandbox block's question allowed, by call id: by the check or by the user on a card (the row says which) */
  sandboxBy = new Map<string, 'check' | 'user'>();
  /** Tokens the tool specs take on every request (measured at the start of each run). */
  private specTokens = 2500;
  /** Usage of the most recent model call, for the context estimate. */
  private lastUsage: Usage | null = null;
  /** The model and API of the run's (or /compact's) own calls, which their usage is charged to (cost.ts) */
  private costSource: CallSource | null = null;
  /** Per session: whether its provider was seen caching (cachesPrefix, noteCache) */
  private cacheSeen = new Map<string, CacheSeen>();
  /** When the current main model call was sent */
  private requestAt = 0;
  /**
   * Reported over estimated size of the last request: models count tool schemas and the like differently than four
   * characters per token, so an estimate (after a prune or a fold, before the next reply) is scaled by it.
   */
  private estimateScale = 1;
  /** Set when an automatic compaction failed during this run, so it is not retried every turn. */
  private autoCompactFailed = false;
  /** Message count right after the last compaction of this run: no second one until the conversation grew again */
  private compactedAt = -1;
  /** Message count when this run was told that nothing could be dropped: not repeated until the conversation grew */
  private stuckAt = -1;
  /** Sessions told that the window is too small for the prompt and tools (once each) */
  private smallWindowNoticed = new Set<string>();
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

  /** What this session's context note says now (agent/prompt.ts sessionContext). */
  private contextState(cfg: AppConfig): string {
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

  private foldedGroupsText(cfg: AppConfig, kept: Msg[]): string {
    return foldedGroupsText(this, cfg, kept);
  }

  hasApproval(id: string): boolean {
    return hasApproval(this, id);
  }

  hasQueued(id: string): boolean {
    return hasQueued(this, id);
  }

  stop(): void {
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

  sandboxOffered(cfg: AppConfig): boolean {
    return sandboxOffered(this, cfg);
  }

  sandboxOn(cfg: AppConfig): boolean {
    return sandboxOn(this, cfg);
  }

  /** How an allowed bash call runs in the sandbox (tools/shell.ts), or null when its profile cannot be built. */
  sandboxPlan(cfg: AppConfig, readOnly: boolean): SandboxPlan | null {
    const host = sandboxHostNow();
    if (!host) return null;
    let live: number | null = null;
    try {
      live = this.opts.app?.service<{ status(): { port: number | null } }>('remote')?.status().port ?? null;
    } catch {
      live = null;
    }
    const cwd = cfg.workingDirectory;
    const profile = profileFor({ cwd, folders: cfg.folders, settings: sandboxSettings(cfg.sandbox), host, readOnly, deniedPorts: deniedPorts(cfg, [cfg.remote?.port, live]) });
    if (!profile) return null;
    const sessionId = this.session.id;
    const key = `${sessionId}\u0000${profile.text}\u0000${JSON.stringify(profile.params)}`;
    return {
      profile,
      readOnly,
      baseline: () => {
        let b = this.sandboxBaselines.get(key);
        if (!b) {
          b = runShell('true', cwd, { timeout: 15_000, sandbox: profile }).then((r) => outputLines(r.stdout, r.stderr));
          this.sandboxBaselines.set(key, b);
        }
        return b;
      },
      broken: () => {
        this.sandboxOff.add(sessionId);
        console.warn('[sandbox] sandbox-exec refused the profile: commands in this session are checked as without the sandbox');
        if (this.session.id === sessionId) this.autoNotice('sandbox', 'The shell sandbox does not work here: commands are checked as without it.');
      },
    };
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
    this.running = true;
    this.planSubmitted = false;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    // A session from before folders were per session adopts the app's folder the first time it runs.
    if (!this.session.cwd) this.session.cwd = this.getConfig().workingDirectory;
    this.runCwd = this.session.cwd;
    this.cacheState(); // before the run touches the session, so a reloaded one keeps its last activity time
    let cfg = withEnvKept(this.sessionConfig());
    // The thinking setting holds for the whole run, so one tool loop never switches between thinking and not
    this.runThinking = thinkingModeOf(cfg);
    let reason: 'done' | 'aborted' | 'max_turns' | 'error' | 'plan' | 'loop' = 'done';
    let lastText = '';
    // Where the run's time goes (agent/perf.ts): always kept in memory, written to a file only when asked for
    // How many read-only calls of one reply may run together (AppConfig.toolConcurrency; 1: one at a time)
    const limit = concurrencyLimit(cfg.toolConcurrency);
    const timer = new RunTimer({ session: this.timingId, mode: cfg.permissionMode, limit });
    this.runTimer = timer;
    this.turnTimer = null;
    // Every counted call of the run, checks included, for run.end's result (cost.ts)
    const runSession = this.session;
    startRunTally(runSession);
    const info = this.runInfo(cfg);

    const skills = this.getSkills(cfg.workingDirectory);
    this.skillUse.begin();
    const content = messageFor(this, userText, cfg.workingDirectory, skills) + (opts.blocks ? `\n\n${opts.blocks}` : '');
    this.repairTail(); // a session saved mid-run (rename, generated title) and then quit may end in unanswered tool calls
    const origin = opts.origin ?? 'user';
    this.hookStop = null;
    // Hooks: SessionStart the first time this session runs, then UserPromptSubmit, which may drop the message. Without
    // any, nothing here waits, so the message is in the conversation by the time send() returns.
    const early = (!this.sessionStarted && this.hasHooks('SessionStart')) || this.hasHooks('UserPromptSubmit');
    let accepted: { ok: boolean; context: string[] } = { ok: true, context: [] };
    this.runStartedAt = Date.now();
    this.turnClock = null;
    if (early) {
      this.emit({ type: 'run_start', timing: timer.id, info });
      await this.startSessionHooks();
      accepted = await this.promptHooks(userText, origin, opts.from);
      if (!accepted.ok || signal.aborted) {
        // A message sent from the queue goes back to the composer as a refused queued one does
        if (queuedId) this.emit({ type: 'queue_dropped', id: queuedId });
        const next = this.takeSendingNow();
        this.abortController = null;
        this.runCwd = null;
        this.runThinking = null;
        this.runTimer = null;
        if (!next) {
          this.running = false;
          this.dropQueue();
        }
        const ended = signal.aborted ? 'aborted' : 'done';
        const result = this.runResult(timer.finish(ended), runSession);
        this.emit(next ? { type: 'run_end', reason: ended, continued: true, ...result } : { type: 'run_end', reason: ended, ...result });
        if (next) this.continueWith(next);
        return;
      }
    } else this.sessionStarted = true;
    this.startTurn(userText, origin, opts.from);
    this.store.append(this.session, userMessage(content, attachments));
    this.addHookNote('UserPromptSubmit', accepted.context);
    this.autoCompactFailed = false;
    this.compactedAt = -1;
    this.stuckAt = -1;
    // Auto mode's check gets another chance to reach its model with each run
    this.autoState().unavailable = false;
    if (!early) this.emit({ type: 'run_start', timing: timer.id, info });
    // The queued row leaves the queue and becomes the message's bubble, as a delivered queued message does
    if (queuedId) this.emit({ type: 'queue_delivered', id: queuedId });
    this.emitUserMessage(userText, attachments.length, origin, opts.from);
    // Saved now, not only at the end: the session gets its title from this message at once, so a sidebar with
    // several running sessions does not show several "New session" rows.
    this.store.save(this.session);
    this.emit({ type: 'session_changed', session: toMeta(this.session) });

    try {
      const { client, model, maxOutput, native } = isOllama(cfg) ? { client: null, model: ollamaOf(cfg).model, maxOutput: undefined, native: undefined } : makeClient(cfg);
      this.maxOutput = maxOutput;
      if (!model) throw new Error('No model selected. Open Settings and pick one.');
      this.costSource = callSource(cfg, model);
      timer.setModel(this.providerType(cfg), model);
      const starting = this.mcp?.ready?.(signal); // without one, the first request goes out as send() returns
      if (starting) await starting;
      // A message that clearly needs a tool group loads it now, with a load_tools call of the agent's own right after it
      const wanted: GroupId[] = groupsForMessage(userText);
      // …one that names an MCP server (a whole word) its tools, and one from another session the session tools
      if (this.mcp && !this.ownTools() && !allGroupsUpFront(cfg)) wanted.push(...mcpGroupsForMessage(userText, this.mcp.loadable()));
      if (origin === 'session' && !wanted.includes('sessions')) wanted.push('sessions');
      const early = this.ownTools() ? [] : this.loadGroups(cfg, wanted);
      if (early.length) {
        // The note first, so it sits with the message (the model gets it before the message) and not after the load
        this.addContextNote(cfg);
        const load = this.syntheticLoad(early);
        const pool = this.toolPool(cfg);
        this.store.append(this.session, { role: 'assistant', content: '', tool_calls: [load] });
        this.store.append(this.session, { role: 'tool', tool_call_id: load.id, content: early.map((g) => this.groupLoadText(cfg, g, pool)).join('\n\n') });
      }
      let tools = this.toolsFor(cfg);
      let specs = tools.map(toSpec);
      this.specTokens = estimateSpecTokens(specs);
      this.emitContext();
      const groupsKey = () => (this.session.toolGroups ?? []).join(',');
      // A model that cannot take tools (e.g. a vision-only Ollama model) still works as a plain chat.
      let toolless = false;
      if (!client) {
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
        beforeChange: (abs) => {
          snapshotBeforeChange(this.session, abs);
          if (this.currentTurn) turnSnapshot(this.currentTurn, abs);
        },
        setTasks: (tasks) => this.setTasks(tasks),
        submitPlan: (title, markdown) => this.submitPlan(title, markdown),
        saveArtifact: (input) => this.saveArtifact(input),
        askUser: (questions) => this.askUser(questions),
        signal,
      };

      let nudged = false;
      /** Times a Stop hook sent this run back to work */
      let stopContinues = 0;
      /** Replies cut at the output limit that the model was asked to continue, since the last user message */
      let continuations = 0;
      /** The newest tool calls, to stop one made again and again with the same result */
      const repeats = new RepeatWatch();
      let lastTurn = cfg.maxTurns;
      for (let turn = 0; ; turn++) {
        if (turn >= lastTurn) {
          // A goal that does not hold yet gets as many turns again
          const goal = await this.goal.turnEnded(signal, skills);
          if (goal !== 'go') {
            reason = signal.aborted ? 'aborted' : goal === 'met' ? 'done' : 'max_turns';
            break;
          }
          lastTurn += cfg.maxTurns;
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
        if (this.queued.length && (turn > 0 || !queuedId) && (await this.drainQueue(skills))) continuations = 0;
        tt.step('queue');
        await this.noteSmallWindow(cfg, signal);
        await this.autoCompactIfNeeded(cfg, signal);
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
        this.lastUsage = null;
        this.requestAt = this.now();
        tt.step('build');
        let reply: Reply;
        try {
          try {
            reply = await complete(this.completionHost(), cfg, client, model, history, activeSpecs, signal, turn, native);
          } catch (err) {
            // The provider says the request does not fit: compact and try this call once more instead of ending the run.
            if (signal.aborted || cfg.autoCompact === false || !isContextLengthError(err)) throw err;
            tt.fallback('compacted');
            await this.compact('auto', undefined, signal, cfg, { force: true });
            if (signal.aborted) {
              tt.end('aborted');
              reason = 'aborted';
              break;
            }
            this.lastUsage = null;
            this.requestAt = this.now();
            this.addContextNote(cfg);
            reply = await complete(this.completionHost(), cfg, client, model, [{ role: 'system', content: this.prompt(cfg, skills) }, ...this.modelView()], activeSpecs, signal, turn, native);
          }
        } catch (err) {
          tt.end(signal.aborted ? 'aborted' : 'error');
          throw err;
        }
        tt.end(this.finishOf(reply), reply.toolCalls.length);
        // Also where the provider reports no usage (noteCache never runs): a pause is measured from this reply
        this.cacheState().lastAt = this.now();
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
            this.markPrompt();
            this.emit({ type: 'text_done' });
          }
          this.emit({ type: 'assistant_message', text, toolCalls: 0 });
          this.emit({ type: 'error', kind: 'notice', message: REFUSAL_NOTICE });
          break;
        }

        if (!text.trim() && !toolCalls.length && !reply.cut) {
          // Small models sometimes return nothing after a tool result. Nudge once, then give up. After a next_step
          // card the reply is still owed (the card sits under it): asked for once; still nothing, the card's recap is
          // the reply, so the user never gets a card alone. A reply written before the call needs nothing more.
          const card = this.pendingCard();
          if (card?.replied) {
            /* the turn ends: the reply came before the call */
          } else if (!nudged) {
            nudged = true;
            this.store.append(this.session, { role: 'user', content: card ? NEXT_STEP_NUDGE : 'You returned an empty response. If the task is complete, summarize the result. If a tool failed, fix the problem and continue.' });
            continue;
          } else if (card) {
            text = card.recap;
            tt.fallback('recap_reply');
            this.emit({ type: 'text_delta', text });
          }
        }
        // Tool groups the calls load (load_tools) or need (a tool of a group not loaded yet): offered from here on
        const groupsBefore = groupsKey();
        const loads = this.loadForCalls(toolCalls, cfg);
        if (groupsKey() !== groupsBefore) {
          tools = this.toolsFor(cfg);
          specs = tools.map(toSpec);
          this.specTokens = estimateSpecTokens(specs);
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
        this.markPrompt();
        if (text) this.emit({ type: 'text_done' });
        this.emit({ type: 'assistant_message', text, toolCalls: toolCalls.length });
        // Cut at the output limit with no call: asked once to go on (twice at most per user message)
        if (!toolCalls.length && reply.cut && continuations < MAX_CONTINUATIONS && !signal.aborted && !this.hookStop) {
          continuations++;
          this.store.append(this.session, { role: 'user', content: CONTINUE_TEXT });
          continue;
        }
        if (!toolCalls.length) {
          // A message queued during the run keeps it going instead of ending it.
          if (this.queued.length && !signal.aborted && (await this.drainQueue(skills))) {
            continuations = 0;
            continue;
          }
          if (this.hookStop || signal.aborted) break;
          // Stop hooks may send the model back to work with a reason.
          const more = await this.stopHooks(lastText, stopContinues);
          if (more && !signal.aborted && !this.hookStop) {
            stopContinues++;
            this.addHookNote(this.session.parentId ? 'SubagentStop' : 'Stop', [more], 'feedback');
            continue;
          }
          // The session's goal: until it holds, what is missing goes to the agent and the run goes on
          if (signal.aborted || this.hookStop) break;
          if ((await this.goal.turnEnded(signal, skills)) !== 'go') {
            if (signal.aborted) reason = 'aborted';
            break;
          }
          continuations = stopContinues = 0;
          lastTurn = turn + 1 + cfg.maxTurns;
          continue;
        }

        let looping = false;
        // The reply's calls (agent/schedule.ts): read-only ones together, up to toolConcurrency at a time, every other
        // one alone; each prepared in call order and judged on its final arguments; results stored in call order.
        const timers = new Map<number, ToolTimer>();
        await runSchedule<ToolCall, PreparedTool, CallResult>(toolCalls, limit, {
          candidate: (call) => loads.results.has(call.id) || (!!reply.cut && !isCompleteJson(call.function.arguments)) || this.shareable(call.function.name, parseArgs(call.function.arguments), tools, ctx.cwd),
          prepare: async (call, i) => {
            // load_tools was run above: its result goes in quietly, without a tool row, an approval or hooks
            const loaded = loads.results.get(call.id);
            if (loaded !== undefined) return { done: { result: { content: loaded }, quiet: true } };
            // Arguments cut off at the output limit: not run; the result says how to send it instead
            if (reply.cut && !isCompleteJson(call.function.arguments)) {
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
            // The same call with the same result again and again: a line on the result, then the run ends
            const same = repeats.add(call.function.name, call.function.arguments, result.content);
            if (same >= REPEAT_WARN) result.content = `${result.content}\n${REPEAT_WARNING}`;
            if (same >= REPEAT_STOP) looping = true;
            const storeAt = performance.now();
            this.store.append(this.session, { role: 'tool', tool_call_id: call.id, content: result.content });
            timers.get(i)?.stored(performance.now() - storeAt);
            const used = tools.find((t) => t.name === call.function.name);
            if (CHANGING_TOOLS.has(call.function.name) || (used?.mcp && !used.mcp.readOnly)) this.notifyChanges();
            if (result.image && cfg.sendScreenshotsToModel) {
              this.store.append(this.session, {
                role: 'user',
                content: [
                  { type: 'text', text: `[Screenshot returned by ${call.function.name}]` },
                  { type: 'image_url', image_url: { url: result.image } },
                ],
              });
            }
          },
          stopped: () => signal.aborted || !!this.hookStop || looping,
          group: (g, size, wallMs) => tt.group(g, size, wallMs),
        });
        if (looping) {
          reason = 'loop';
          this.emit({ type: 'error', kind: 'notice', message: REPEAT_STOP_NOTICE });
          break;
        }
        if (this.planSubmitted) {
          reason = 'plan';
          break;
        }
        if (this.hookStop) break;
      }
      if (this.hookStop) this.emit({ type: 'error', kind: 'notice', message: `Stopped by a hook: ${this.hookStop}` });
    } catch (err) {
      if (signal.aborted) reason = 'aborted';
      else {
        reason = 'error';
        this.emit({ type: 'error', message: providerErrorMessage(err, cfg) });
      }
    } finally {
      this.stopTurnClock();
      this.currentTurn = null;
      this.shownArgs.clear();
      this.repairTail();
      this.goal.runEnded(reason);
      this.store.save(this.session);
      const result = this.runResult(this.finishTiming(timer, reason), runSession);
      // "Send now": the session stays running (no other send can start a run, the queue stays) into the next run
      const next = this.takeSendingNow();
      this.abortController = null;
      this.runCwd = null;
      this.runThinking = null;
      if (!next) {
        this.running = false;
        this.dropQueue();
      }
      this.emit({ type: 'session_changed', session: toMeta(this.session) });
      const end: AgentEvent = { type: 'run_end', reason, ...(lastText ? { text: lastText } : {}), ...(next ? { continued: true } : {}), ...(this.hookStop ? { hook: this.hookStop } : {}), ...result };
      this.emit(end);
      if (next) this.continueWith(next);
      else {
        if (reason !== 'aborted' && !this.windowFocused()) this.notifyHook('idle_prompt', 'Silo Harness is waiting for your input');
        if (reason === 'done' || reason === 'max_turns' || reason === 'plan' || reason === 'loop') {
          this.generateSessionTitle(this.session).catch((err: unknown) => console.warn('[agent] title generation failed:', errorMessage(err)));
        }
      }
    }
  }

  // ---------- Context window ----------

  /** Where the next request stands against the context window. */
  contextInfo(): ContextInfo {
    const cfg = this.sessionConfig();
    const { limit, at, step } = compactPoint(cfg);
    const s = this.session;
    const mark = s.lastPrompt;
    let tokens: number;
    // What the model is sent (sessions/model-view.ts), which can be less than the session keeps
    const sent = this.modelView();
    if (mark && mark.at <= s.messages.length) tokens = mark.tokens + estimateTokens(sent.slice(mark.at));
    else tokens = Math.round((estimateTokens([{ role: 'system', content: this.prompt(cfg, this.getSkills(cfg.workingDirectory)) }, ...sent]) + this.specTokens) * this.estimateScale);
    return { tokens, limit, threshold: at / limit, autoCompact: cfg.autoCompact !== false, ...(step ? { priceStep: step } : {}) };
  }

  emitContext(): void {
    this.emit({ type: 'context', context: this.contextInfo() });
  }

  /**
   * What fills the context window, slice by slice (the slices add up to the window). With a reported token count
   * from the last request the estimates are scaled so their total matches it.
   */
  contextBreakdown(): ContextBreakdown {
    const cfg = this.sessionConfig();
    const s = this.session;
    const { limit, at, room, step } = compactPoint(cfg);
    const parts = systemPromptParts(cfg, this.getSkills(cfg.workingDirectory), this.mcp, this.promptExtra(cfg), this.ownToolNames(cfg), this.promptGroups(cfg), placeOf(this.opts), this.session.agent);
    const noTools = isOllama(cfg) && this.toolSupport.get(`${ollamaOf(cfg).baseURL}|${ollamaOf(cfg).model}`) === false;
    // The groups' tools the native path sends deferred take no room until a load brings them in
    const loaded = new Set(this.loadedGroups());
    const tools = noTools ? [] : this.toolsFor(cfg).filter((t) => !t.group || loaded.has(t.group) || allGroupsUpFront(cfg) || !!this.ownTools());
    const byServer = new Map<string, Tool[]>();
    for (const t of tools) if (t.mcp) byServer.set(t.mcp.server, [...(byServer.get(t.mcp.server) ?? []), t]);
    let summary = 0;
    let said = 0;
    let toolTokens = 0;
    // The context notes carry what used to be the end of the system prompt, and are counted with it
    let notes = 0;
    for (const m of s.messages) {
      if (isContextNote(m)) notes += estimateMessageTokens(m);
      else if (isCompactPreamble(m)) summary += estimateMessageTokens(m);
      else if (m.role === 'tool' || isSyntheticUser(m)) toolTokens += estimateMessageTokens(m);
      else if (m.role === 'assistant' && m.tool_calls?.length) {
        const total = estimateMessageTokens(m);
        const own = estimateMessageTokens({ role: 'assistant', content: m.content ?? '' } as Msg);
        said += own;
        toolTokens += total - own;
      } else said += estimateMessageTokens(m);
    }
    const instr = parts.instructions.map((i) => ({ label: i.label, tokens: tokensOf(i.text) }));
    const mcpItems = [...byServer].map(([server, list]) => ({ label: server, tokens: estimateSpecTokens(list.map(toSpec)) }));
    const skillItems = parts.skills ? [{ label: 'Skills list', tokens: tokensOf(parts.skills) }] : [];
    const used: ContextSlice[] = [
      { key: 'system', label: 'System prompt', tokens: tokensOf(parts.base + parts.sections + parts.mcp + parts.userExtra) + 2 + (notes || tokensOf(this.contextState(cfg))) },
      { key: 'instructions', label: 'Instructions files', tokens: instr.reduce((a, b) => a + b.tokens, 0), items: instr },
      { key: 'skills', label: 'Skills', tokens: tokensOf(parts.skills), items: skillItems },
      { key: 'tools', label: 'Tool definitions', tokens: estimateSpecTokens(tools.filter((t) => !t.mcp).map(toSpec)) },
      { key: 'mcpTools', label: 'MCP tools', tokens: mcpItems.reduce((a, b) => a + b.tokens, 0), items: mcpItems },
      { key: 'summary', label: 'Compaction brief', tokens: summary },
      { key: 'messages', label: 'Messages', tokens: said },
      { key: 'toolResults', label: 'Tool calls and results', tokens: toolTokens },
    ];
    const estimated = used.reduce((a, b) => a + b.tokens, 0);
    const mark = s.lastPrompt;
    const reported = !!mark && mark.at <= s.messages.length && mark.tokens > 0;
    const total = reported ? this.contextInfo().tokens : estimated;
    // The slices fill the window exactly: in use (capped at the window), the reserve above the threshold, and free.
    const fit = Math.min(total, limit);
    const scaled = scaleTo(used.map((x) => x.tokens), fit);
    used.forEach((x, i) => {
      x.tokens = scaled[i];
      if (x.items?.length) {
        const inner = scaleTo(x.items.map((it) => it.tokens), x.tokens);
        x.items = x.items.map((it, k) => ({ ...it, tokens: inner[k] }));
      }
      if (!x.items?.length) delete x.items;
    });
    const reserve = Math.max(0, Math.min(limit - fit, Math.round(limit - at)));
    const slices: ContextSlice[] = [
      ...used.filter((x) => x.tokens > 0 || x.key === 'system' || x.key === 'messages'),
      { key: 'reserve', label: reserveLabel(step), tokens: reserve },
      { key: 'free', label: 'Free', tokens: limit - fit - reserve },
    ];
    const busy = this.running || this.compacting;
    const foldable = findCut(s.messages, room * TAIL_FRACTION) > 0 || pruneMessages(s.messages).results + pruneMessages(s.messages).images > 0;
    const out: ContextBreakdown = {
      tokens: Math.round(total),
      limit,
      threshold: at / limit,
      autoCompact: cfg.autoCompact !== false,
      ...(step ? { priceStep: step } : {}),
      basis: reported ? 'reported' : 'estimated',
      slices,
      messages: s.messages.length,
      compactable: !busy && s.messages.length >= MIN_COMPACT_MESSAGES && foldable,
      compactions: s.compactions?.length ?? 0,
      updatedAt: Date.now(),
    };
    const last = s.compactions?.[s.compactions.length - 1];
    // The share of the last request's input its provider read from the prompt cache, when it said
    if (reported && mark.cacheRead !== undefined && mark.tokens > 0) out.cached = Math.min(1, mark.cacheRead / mark.tokens);
    if (last) out.lastCompaction = { at: last.createdAt, reason: last.reason, tokensBefore: last.tokensBefore, tokensAfter: last.tokensAfter };
    return out;
  }

  /** Records what the last model call cost as the base of the context estimate (the reply is now part of the history). */
  private markPrompt(): void {
    const u = this.lastUsage;
    if (!u || !u.promptTokens) return;
    const s = this.session;
    s.lastPrompt = { tokens: u.promptTokens + u.completionTokens, at: s.messages.length };
    // What the provider read from its prompt cache, for the meter's detail (only when it reports it)
    if (u.cacheReadTokens !== undefined) s.lastPrompt.cacheRead = Math.min(u.cacheReadTokens, u.promptTokens);
    const estimated = this.baseTokens(this.sessionConfig()) + estimateTokens(this.modelView());
    if (estimated > 0) this.estimateScale = Math.min(2, Math.max(0.67, s.lastPrompt.tokens / estimated));
    this.emitContext();
  }

  private reportUsage(usage: Usage): void {
    this.lastUsage = usage;
    this.noteCache(usage);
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
  private finishTiming(timer: RunTimer, reason: string): RunRecord | null {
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
  private sessionThinking(): { stripBefore: number } {
    let t = this.nativeThinking.get(this.session.id);
    if (!t) this.nativeThinking.set(this.session.id, (t = { stripBefore: 0 }));
    return t;
  }

  /** What every request costs before any conversation: the system prompt and the tool definitions. */
  private baseTokens(cfg: AppConfig): number {
    return estimateTokens([{ role: 'system', content: this.prompt(cfg, this.getSkills(cfg.workingDirectory)) }]) + this.specTokens;
  }

  /**
   * Before each model call: prune old tool output past 60% of the window, and compact past the threshold (or before
   * the model's price step) when pruning was not enough.
   */
  private async autoCompactIfNeeded(cfg: AppConfig, signal: AbortSignal): Promise<void> {
    const s = this.session;
    if (cfg.autoCompact === false || s.messages.length < MIN_COMPACT_MESSAGES) return;
    const { room } = compactPoint(cfg);
    const tokens = this.contextInfo().tokens;
    // Where the provider caches the prefix, old output is set aside in batches (a change to it is paid for); elsewhere
    // as before: a little more past PRUNE_BUDGET, and in the stored messages past 60% of the window
    if (cfg.pruneToolResults !== false) {
      if (this.cachesPrefix(cfg)) this.pruneInBatches(room);
      else if (tokens >= room * PRUNE_THRESHOLD) this.prune(PRUNE_NORMAL, true);
      else if (tokens >= PRUNE_BUDGET) this.pruneForModel();
    }
    const { limit, at } = this.pointNow(cfg);
    if (this.contextInfo().tokens < at) return;
    const base = this.baseTokens(cfg);
    if (base >= at) {
      // Folding the conversation cannot help when the prompt and tools alone fill the window.
      if (!this.smallWindowNoticed.has(s.id)) {
        this.smallWindowNoticed.add(s.id);
        this.emit({ type: 'error', kind: 'notice', message: `Can't compact: the prompt and tools fill ${Math.round(base / 1000)}k of the ${Math.round(limit / 1000)}k context. Raise it in Settings or remove MCP servers.` });
      }
      return;
    }
    await this.compact('auto', undefined, signal, cfg);
  }

  /** Learns what window a local model really has, and says once when it leaves too little room (agent/window.ts). */
  private async noteSmallWindow(cfg: AppConfig, signal: AbortSignal): Promise<void> {
    const message = await smallWindow(cfg, () => this.baseTokens(cfg), signal);
    if (message) this.emit({ type: 'error', kind: 'notice', message });
  }

  /** Where to compact now. The window is a must; a price step is not worth it when the prompt and tools take half of it, a summary failed in this run, or one was just made. */
  private pointNow(cfg: AppConfig): CompactPoint {
    const p = compactPoint(cfg);
    const skip = p.step && this.contextInfo().tokens >= p.at && (this.autoCompactFailed || this.justCompacted() || this.baseTokens(cfg) >= p.at / 2);
    return skip ? windowPoint(cfg) : p;
  }

  private justCompacted(): boolean {
    return this.compactedAt >= 0 && this.session.messages.length < this.compactedAt + 4;
  }

  /** /compact between runs. Resolves with ok=false and a reason when nothing happened. */
  async compactNow(focus?: string): Promise<{ ok: boolean; error?: string }> {
    if (this.running || this.compacting) return { ok: false, error: 'Wait for the current run to finish, then compact.' };
    if (this.session.messages.length < MIN_COMPACT_MESSAGES) return { ok: false, error: 'Nothing to compact yet.' };
    const cfg = this.sessionConfig();
    this.compacting = true;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    try {
      const { model, maxOutput } = isOllama(cfg) ? { model: ollamaOf(cfg).model, maxOutput: undefined } : makeClient(cfg);
      this.maxOutput = maxOutput;
      if (!model) throw new Error('No model selected. Open Settings and pick one.');
      this.costSource = callSource(cfg, model);
      const r = await this.compact('manual', focus, signal, cfg);
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? 'The summary could not be produced.' };
    } catch (err) {
      const message = errorMessage(err);
      this.emit({ type: 'compact_end', error: message });
      return { ok: false, error: message };
    } finally {
      this.compacting = false;
      this.abortController = null;
      this.emit({ type: 'session_changed', session: toMeta(this.session) });
    }
  }

  /**
   * Shortens old tool output (and old images) in place, through the store with reason 'prune'. Returns the tokens
   * saved; with `notice` the user sees a quiet note about it.
   */
  private prune(o: PruneOptions, notice: boolean): number {
    const s = this.session;
    const r = pruneMessages(s.messages, o);
    if (!r.results && !r.images) return 0;
    // The reported size of the last request covered the messages that just got shorter.
    const mark = s.lastPrompt;
    if (mark && mark.at <= s.messages.length) mark.tokens = Math.max(0, Math.round(mark.tokens - (estimateTokens(s.messages.slice(0, mark.at)) - estimateTokens(r.messages.slice(0, mark.at))) * this.estimateScale));
    this.store.replaceAll(s, r.messages, 'prune');
    this.store.save(s, false);
    if (notice) {
      const images = r.images ? ` and ${r.images} old image${r.images === 1 ? '' : 's'}` : '';
      this.emit({ type: 'error', kind: 'notice', message: `Cleared ${formatTokens(r.saved)} tokens of old tool output${images} to save context.` });
    }
    this.emitContext();
    return r.saved;
  }

  /** The stored conversation as the model is sent it (sessions/model-view.ts): long output cut, old screenshots left out. */
  modelView(): Msg[] {
    return modelMessages(this.session.messages, new Set(this.session.prunedResults ?? []), { batchShots: this.cachesPrefix(this.sessionConfig()) });
  }

  /**
   * Whether the provider in use caches a request's prefix, so that changing an earlier message costs a cache write of
   * everything after it: every provider but Ollama and a local LM Studio (which keep the old way of pruning), unless
   * this session has seen it not cache (noteCache).
   */
  private cachesPrefix(cfg: AppConfig): boolean {
    try {
      const type = resolveProvider(cfg).type;
      return type !== 'ollama' && type !== 'lmstudio' && this.cacheState().caching;
    } catch {
      return false;
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private cacheState(): CacheSeen {
    let st = this.cacheSeen.get(this.session.id);
    if (!st) {
      st = { caching: true, misses: 0, storedAt: this.session.messages.length ? this.session.updatedAt : undefined };
      this.cacheSeen.set(this.session.id, st);
    }
    return st;
  }

  /**
   * After each main model call: a reported cache read or write means the provider caches. A request that should have
   * read the cache (sent within CACHE_TTL_MS of the last reply, a prompt of CACHE_EXPECT_MIN_TOKENS or more) and reports
   * neither is a miss; CACHE_MISSES_TO_FALLBACK in a row and the session prunes the uncached way until a read or write.
   */
  private noteCache(usage: Usage): void {
    const st = this.cacheState();
    const warm = st.lastAt !== undefined && this.requestAt - st.lastAt < CACHE_TTL_MS && usage.promptTokens >= CACHE_EXPECT_MIN_TOKENS;
    if ((usage.cacheReadTokens ?? 0) > 0 || (usage.cacheWriteTokens ?? 0) > 0) {
      st.caching = true;
      st.misses = 0;
    } else if (warm && ++st.misses >= CACHE_MISSES_TO_FALLBACK) st.caching = false;
    st.lastAt = this.now();
  }

  /**
   * Where the prefix is cached: nothing until the view reaches the high-water mark, then old output set aside, oldest
   * first, until it is down to the low-water mark (sessions/model-view.ts batchMarks). Between batches the view, and so the
   * cached prefix, stays the same. After a pause longer than the cache lasts, the next request writes the whole
   * conversation anyway, so a batch then starts at COLD_BATCH_FROM of the way from the low mark to the high one.
   */
  private pruneInBatches(limit: number): void {
    const { high, low } = batchMarks(limit, PRUNE_THRESHOLD);
    let tokens = this.contextInfo().tokens;
    const st = this.cacheState();
    const last = st.lastAt ?? st.storedAt;
    const cold = last !== undefined && this.now() - last > CACHE_TTL_MS;
    if (tokens < (cold ? low + (high - low) * COLD_BATCH_FROM : high)) return;
    const s = this.session;
    const already = new Set(s.prunedResults ?? []);
    // resultsToPrune lists the newest first
    const candidates = resultsToPrune(s.messages, already, (m) => m.role === 'user' && !isSyntheticUser(m)).reverse();
    const byId = new Map<string, Msg>();
    for (const m of s.messages) if (m.role === 'tool') byId.set(m.tool_call_id, m);
    const chosen: string[] = [];
    for (const id of candidates) {
      if (tokens <= low) break;
      chosen.push(id);
      tokens -= pruneSaving(byId.get(id)?.content) * this.estimateScale;
    }
    this.pruneForModel(chosen);
  }

  /**
   * Past PRUNE_BUDGET tokens, long before a large window would prune, old tool output is set aside in what the model is
   * sent (only its start and end go with each later request). The session keeps it whole, so the tool rows still show
   * all of it, and an output once set aside stays so: the requests keep the same prefix until the next time.
   */
  private pruneForModel(chosen?: string[]): void {
    const s = this.session;
    const already = new Set(s.prunedResults ?? []);
    const ids = chosen ?? resultsToPrune(s.messages, already, (m) => m.role === 'user' && !isSyntheticUser(m));
    if (!ids.length) return;
    const before = estimateTokens(this.modelView());
    s.prunedResults = [...already, ...ids];
    const after = estimateTokens(this.modelView());
    // The reported size of the last request covered the output now set aside.
    const mark = s.lastPrompt;
    if (mark) mark.tokens = Math.max(0, Math.round(mark.tokens - (before - after) * this.estimateScale));
    this.store.save(s, false);
    this.emitContext();
  }

  /**
   * The compaction pipeline: prune, then summarise everything before a verbatim tail. When the summary fails or is
   * not smaller, and the session is over the threshold (or `force`: the provider said the request is too long),
   * prune harder, then drop the oldest messages. Emits compact_start / compact_end around a summary attempt.
   * `ok` is true when the conversation was folded or, failing that, made small enough.
   */
  private async compact(
    reason: 'auto' | 'manual',
    focus: string | undefined,
    signal: AbortSignal,
    cfg: AppConfig,
    opts: { force?: boolean } = {},
  ): Promise<{ ok: boolean; info?: CompactionInfo; error?: string }> {
    const s = this.session;
    const { at, room } = compactPoint(cfg);
    const over = () => opts.force === true || this.contextInfo().tokens >= at;
    const before = this.contextInfo().tokens;
    const pruned = cfg.pruneToolResults !== false ? this.prune(PRUNE_NORMAL, true) : 0;
    const tail = room * TAIL_FRACTION;
    let cut = this.cutFor(tail, room);
    // /compact between runs has no request in progress. When nothing precedes the last request (one long turn that
    // has finished), the whole conversation is folded, and the brief carries that request word for word.
    // (With an earlier brief in front there is only that brief to fold, which gains nothing.)
    if (!cut && reason === 'manual' && !this.running && !isCompactPreamble(s.messages[0]) && s.messages.some((m) => m.role === 'assistant')) cut = s.messages.length;
    if (!cut && over()) {
      // The last turn alone is too big. Shortening its older tool output keeps the most (the heads stay) without a
      // model call; only if that is not enough is the start of the turn folded, with the request kept verbatim.
      if (cfg.pruneToolResults !== false) {
        const cleared = this.prune(PRUNE_HARD, false);
        if (cleared > 0 && !over()) {
          this.emit({ type: 'error', kind: 'notice', message: `Cleared ${formatTokens(cleared)} tokens of old tool output in this turn.` });
          return { ok: true };
        }
      }
      cut = findCut(s.messages, tail, { insideTurn: true });
    }
    // A summary failed earlier in this run, or one was just made and the conversation has hardly grown: no new attempt.
    const recent = this.justCompacted();
    const trySummary = cut > 0 && !(reason === 'auto' && (this.autoCompactFailed || recent));
    let error: string | undefined;
    if (trySummary) {
      // PreCompact: a hook may block the summary, and what it prints is instructions for it.
      const pre = await this.fireHook('PreCompact', { trigger: reason, custom_instructions: focus ?? '' }, { match: [reason], signal });
      if (pre?.block) {
        const message = `A PreCompact hook blocked the compaction: ${plainReason(pre.block)}`;
        this.emit({ type: 'error', kind: 'notice', message });
        if (reason === 'auto') this.autoCompactFailed = true;
        return { ok: false, error: message };
      }
      const instructions = [focus?.trim(), ...(pre?.context ?? [])].filter(Boolean).join('\n\n') || undefined;
      this.emit({ type: 'compact_start', reason });
      try {
        const folded = s.messages.slice(0, cut);
        const summary = await this.summarize(cfg, folded, instructions, signal);
        if (signal.aborted) throw new Error('Compaction was stopped.');
        const brief = compactedPreamble(summary, filesTouched(folded), this.requestToCarry(folded), this.foldedLoads(cfg, cut));
        if (estimateMessageTokens({ role: 'user', content: brief }) >= estimateTokens(folded)) throw new Error('The summary was not smaller than the messages.');
        const info = this.fold(cut, brief, summary, { reason, before, pruned, stage: 'summary' });
        await this.fireHook('PostCompact', { trigger: reason, compact_summary: summary }, { match: [reason] });
        return { ok: true, info };
      } catch (err) {
        error = signal.aborted ? 'Compaction was stopped.' : errorMessage(err);
        if (reason === 'auto') this.autoCompactFailed = true;
        if (signal.aborted || !over()) {
          this.emit({ type: 'compact_end', error });
          return { ok: false, error };
        }
        this.emit({ type: 'compact_end' });
      }
    } else if (!cut) error = 'Nothing to compact yet.';
    // (nothing is dropped to stay under a price)
    if (!over() || (!opts.force && this.contextInfo().tokens < windowPoint(cfg).at)) return pruned > 0 ? { ok: true } : { ok: false, error: error ?? 'Nothing to compact yet.' };
    // Never leave the session over the limit: shorten every old tool result, then drop the oldest messages.
    const why = trySummary && error ? `Couldn't summarise: ${error.replace(/\.$/, '')}` : this.autoCompactFailed ? "Couldn't summarise earlier in this run" : 'Nothing to summarise';
    const hard = cfg.pruneToolResults !== false ? this.prune(PRUNE_HARD, false) : 0;
    if (hard > 0 && !over()) {
      this.emit({ type: 'error', kind: 'notice', message: `${why}. Cleared ${formatTokens(hard)} more tokens of old tool output instead.` });
      return { ok: true };
    }
    let dropAt = this.cutFor(tail, room);
    if (!dropAt) dropAt = findCut(s.messages, tail, { insideTurn: true });
    const dropped = s.messages.slice(0, dropAt);
    const count = dropped.filter((m) => !isCompactPreamble(m) && !isContextNote(m)).length;
    const note = droppedPreamble(count, filesTouched(dropped), this.requestToCarry(dropped), this.foldedLoads(cfg, dropAt));
    if (!dropAt || estimateMessageTokens({ role: 'user', content: note }) >= estimateTokens(dropped)) {
      // Told once until the conversation has grown: every turn of the run would end up here again.
      if (this.stuckAt < 0 || s.messages.length >= this.stuckAt + 4) {
        this.stuckAt = s.messages.length;
        this.emit({ type: 'error', kind: 'notice', message: `${why}. The next request may not fit, so raise the context size or start a new session.` });
      }
      return { ok: false, error: error ?? 'Nothing to compact yet.' };
    }
    const info = this.fold(dropAt, note, `${count} earlier message${count === 1 ? ' was' : 's were'} dropped because a summary could not be produced.`, { reason, before, pruned: pruned + hard, stage: 'dropped' });
    this.emit({ type: 'error', kind: 'notice', message: `${why}. Dropped the ${count} oldest message${count === 1 ? '' : 's'}.` });
    return { ok: true, info };
  }

  /** What a brief carries of the loads before `cut`: the tool groups and the skills whose text goes with it */
  private foldedLoads(cfg: AppConfig, cut: number): string {
    const { messages } = this.session;
    const kept = messages.slice(cut);
    return [this.foldedGroupsText(cfg, kept), foldedSkillsText(messages.slice(0, cut), kept, contextLimit(cfg))].filter(Boolean).join('\n\n');
  }

  /**
   * The cut for a tail of about `tail` tokens; when that leaves too little before it to be worth a brief (a long
   * answer just before the last request fills the tail), keep only the last request onward instead.
   */
  private cutFor(tail: number, limit: number): number {
    const msgs = this.session.messages;
    const cut = findCut(msgs, tail);
    const least = findCut(msgs, 0);
    if (least > cut && estimateTokens(msgs.slice(0, cut)) < limit * 0.1) return least;
    return cut;
  }

  /**
   * The user's latest request, when `folded` (the start of the conversation) takes it away from the kept part: its
   * text, or the verbatim copy an earlier brief carried. The new brief keeps it word for word.
   */
  private requestToCarry(folded: Msg[]): string | undefined {
    const all = this.session.messages;
    const latest = lastUserIndex(all);
    if (latest >= folded.length) return undefined; // the request is in the kept part
    if (latest >= 0) {
      const c = all[latest].content;
      if (typeof c === 'string') return c;
      return Array.isArray(c) ? c.map((p) => ('text' in p ? p.text : '')).join('\n') : undefined;
    }
    return carriedRequest(folded.find(isCompactPreamble));
  }

  /**
   * Replaces messages[0..cut) by the brief, keeps the rest word for word, shifts the checkpoints that point into the
   * kept part and records the compaction (with the folded messages, so the transcript still shows them).
   */
  private fold(cut: number, brief: string, summary: string, o: { reason: 'auto' | 'manual'; before: number; pruned: number; stage: 'summary' | 'dropped' }): CompactionInfo {
    const s = this.session;
    const folded = s.messages.slice(0, cut);
    // Kept thinking blocks are bound to the conversation before them, which the brief replaces: the API would refuse
    // them (or drop them), and a fold made here replays none, as the API reference asks of client-side compaction. So
    // they go, and the native path's mark of where it stopped sending thinking starts over with the new history.
    const kept = withoutNative(s.messages.slice(cut));
    this.sessionThinking().stripBefore = 0;
    this.store.replaceAll(s, [{ role: 'user', content: brief }, ...kept], 'compaction');
    s.lastPrompt = undefined;
    // Checkpoints in the kept part move with it (the brief takes index 0); earlier ones cannot be rewound to any more.
    const turns: Turn[] = [];
    for (const t of s.turns ?? []) {
      if (t.at < cut) continue;
      t.at = t.at - cut + 1;
      turns.push(t);
    }
    s.turns = turns;
    if (this.currentTurn && !turns.includes(this.currentTurn)) this.currentTurn = null;
    const info: CompactionInfo = {
      id: randomUUID(),
      createdAt: Date.now(),
      reason: o.reason,
      tokensBefore: o.before,
      tokensAfter: this.contextInfo().tokens,
      summary,
      messages: folded.filter((m) => !isCompactPreamble(m) && !isContextNote(m)).length,
      kept: kept.length,
      stage: o.stage,
    };
    if (o.pruned > 0) info.pruned = o.pruned;
    s.compactions ??= [];
    s.compactions.push({ ...info, folded });
    this.compactedAt = s.messages.length;
    this.store.save(s, false);
    this.emit({ type: 'compact_end', compaction: info });
    this.emitContext();
    return info;
  }

  private async summarize(cfg: AppConfig, folded: Msg[], focus: string | undefined, signal: AbortSignal): Promise<string> {
    const limit = contextLimit(cfg);
    const plan = latestPlan(this.session);
    // Words, not tokens: about three quarters of a token each; the brief has to stay well under what it replaces.
    const maxWords = Math.round(Math.min(summaryMaxTokens(limit), estimateTokens(folded) * 0.5) * 0.75);
    const extras = { focus, maxWords, tasks: this.session.tasks, plan: plan ? { title: plan.title, status: plan.status } : undefined };
    const maxTokens = summaryMaxTokens(limit);
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(SUMMARY_TIMEOUT_MS)]);
    const ask = (budget: number): Promise<string> => {
      const sent = Date.now();
      return askText(cfg, summaryRequest(folded, extras, budget), { maxTokens, signal: timeout, onUsage: (usage) => this.charge(callSource(cfg), usage, { for: 'compaction', ms: Date.now() - sent }) });
    };
    const budget = summaryBudgetChars(limit);
    let raw: string;
    try {
      raw = await ask(budget);
    } catch (err) {
      // The summary request itself did not fit (the estimate was off for this model): once more with half the transcript.
      if (timeout.aborted || !isContextLengthError(err)) throw err;
      raw = await ask(Math.floor(budget / 2));
    }
    const summary = cleanSummary(raw);
    if (summary.length < 40) throw new Error('The model returned no usable summary.');
    return summary;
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

  inLane<T>(fn: () => Promise<T>): Promise<T> {
    return inLane(this, fn);
  }

  outcomeOf(ok: boolean, interrupted: boolean, content: string, timing?: ToolTimer): Outcome {
    return outcomeOf(this, ok, interrupted, content, timing);
  }
}
