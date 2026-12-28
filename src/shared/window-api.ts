import type { ApprovalScope, RulesApi } from './permissions';
import type { ModelCapabilities } from './providers';
import type { McpApi } from './mcp';
import type { Bounds, BrowserState } from './browser';
import type { ArtifactsApi, ChangesApi, FilesApi, InstructionsApi, SkillsApi, TerminalApi } from './workspace';
import type { ContextInfo, ImageAttachment, PlanApi, QuestionAnswer, QueuedMessage, SendResult, SessionsApi } from './session';
import type { AgentEvent } from './events';
import type { AppConfig } from './config';
import type { RpcEvents, RpcMethods } from './rpc';

/**
 * The API the preload script exposes to the renderer as window.oc. A call about a conversation names its session, read
 * before anything is waited for: the user may have gone on to another one by the time the call goes out, and the main
 * process never guesses (it refuses a session that is gone).
 */
export interface SiloHarnessApi {
  /** The user's home folder: what "~" stands for in the paths the window shows */
  homeDir: string;
  getConfig(): Promise<AppConfig>;
  setConfig(cfg: AppConfig): Promise<AppConfig>;
  /**
   * Full reset (the app back to its first launch; with settingsJson your settings.json too) or Reset settings (the
   * app's saved settings back to defaults). Everything that goes is moved to the Trash and the app relaunches. Only the
   * main window's own page may ask (Settings → Developer, after a confirmation).
   */
  reset(kind: 'full' | 'settings', opts?: { settingsJson?: boolean }): Promise<{ relaunching: boolean }>;
  chooseDirectory(): Promise<string | null>;
  listOllamaModels(): Promise<string[]>;
  /** Absolute path of a File dropped onto the window (Electron's webUtils) */
  pathForFile(file: File): string;
  /**
   * Starts a run in the session with the message (and images). While a run is in progress the message is queued instead and
   * delivered to the model before its next turn; the result then has queued=true and the queue id.
   */
  send(session: string, text: string, attachments?: ImageAttachment[]): Promise<SendResult>;
  /** Removes a queued message before it is delivered; false when it was already delivered or unknown */
  unqueue(id: string): Promise<boolean>;
  /**
   * "Send now" on a queued message: stops the current step (as Stop does) and sends this message at once as the next
   * user turn; the rest of the queue stays. False when it is no longer queued (delivered, removed, or the run ended).
   */
  sendNow(id: string): Promise<boolean>;
  /** Messages still waiting to be delivered (for restoring the queue after a reload) */
  queue(session: string): Promise<QueuedMessage[]>;
  /** Whether the configured model accepts images and tools (cached per provider+model) */
  modelCapabilities(): Promise<ModelCapabilities>;
  abort(session: string): Promise<void>;
  /**
   * /compact: summarises the conversation so far into a brief and continues from it. `focus` is what the summary
   * should keep in detail. Fails while a run is in progress or when there is nothing to compact.
   */
  compact(session: string, focus?: string): Promise<{ ok: boolean; error?: string }>;
  /** The current context estimate (also arrives as 'context' events) */
  context(session: string): Promise<ContextInfo>;
  mcp: McpApi;
  /**
   * ok=false denies. always=true means "and don't ask again for this kind of action": with scope 'session' (default)
   * for the rest of the session (write/edit cards in ask mode switch the mode to acceptEdits; a command's program,
   * a flagged reason or an MCP server is allow-listed); with scope 'project' the rule is saved for the working
   * directory (see RulesApi) and applies from now on. Returns the config.
   */
  respondApproval(id: string, ok: boolean, always?: boolean, scope?: ApprovalScope): Promise<AppConfig>;
  /** Answers a question card (one answer per question); null skips it. False when no session waits on that card any more. */
  respondQuestion(id: string, answers: QuestionAnswer[] | null): Promise<boolean>;
  files: FilesApi;
  rules: RulesApi;
  instructions: InstructionsApi;
  /** Every agent event of every session, tagged with the session it belongs to */
  onAgentEvent(cb: (ev: AgentEvent, sessionId: string) => void): () => void;
  /** Calls a method registered with app.rpc.handle in the main process (see src/shared/rpc.ts); rejects for unknown names */
  rpc<K extends keyof RpcMethods>(method: K, ...args: Parameters<RpcMethods[K]>): Promise<Awaited<ReturnType<RpcMethods[K]>>>;
  /** Follows a push channel the main process sends with app.push */
  onPush<K extends keyof RpcEvents>(channel: K, cb: (payload: RpcEvents[K]) => void): () => void;
  sessions: SessionsApi;
  skills: SkillsApi;
  changes: ChangesApi;
  plan: PlanApi;
  terminal: TerminalApi;
  artifacts: ArtifactsApi;
  browser: {
    setBounds(b: Bounds): void;
    setVisible(v: boolean): void;
    state(): Promise<BrowserState>;
    onState(cb: (s: BrowserState) => void): () => void;
    /** Open the given URL, or the page currently shown in the pane, in the user's default browser */
    openExternal(url?: string): Promise<void>;
  };
}
