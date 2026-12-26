import type { PermissionMode, SandboxMark } from './permissions';
import type { ImageInfo } from './images';
import type { NextStep } from './next-step';
import type { AutoBlock } from './auto-mode';
import type { ArtifactInfo, FileChange } from './workspace';
import type { EffortLevel } from './providers';
import type { PromptChanges } from './config';

/** Where the conversation stands against the model's context window. */
export interface ContextInfo {
  /** Tokens the next request is expected to take: the last prompt's size plus an estimate of what was added since */
  tokens: number;
  /** The window in tokens: Ollama's num_ctx, or the Portkey model's configured context window */
  limit: number;
  /** Fraction of the window at which a run compacts on its own (when autoCompact is on) */
  threshold: number;
  autoCompact: boolean;
  /** Set when it compacts before the window fills because a request over this many tokens costs more */
  priceStep?: number;
}

/** A session's own model: what it runs on whatever the app's is (providers/session-model.ts) */
export interface SessionModel {
  /** A provider's name (ProviderKind) */
  provider: string;
  model: string;
  /** Unset: the model's default */
  effort?: EffortLevel;
}

/**
 * The custom agent a session runs as (docs/agents.md): a copy made from its file when the session started, so what is
 * edited later changes no session that is there already.
 */
export interface SessionAgent {
  name: string;
  /** Its instructions, with the text of the skills it names */
  prompt: string;
  /** The only tools it is offered (this app's names, or patterns with *); unset: all of them */
  tools?: string[];
  /** …and the ones it goes without */
  disallowedTools?: string[];
  /** The project's and the user's instructions files stay out of its prompt */
  omitInstructions?: boolean;
  /** Model calls one request may make, when that is less than the app's limit */
  maxTurns?: number;
  /** The permission mode its file asked for: a run that is gone on with (`silo run --resume`) gets no looser one, whatever became of the file */
  mode?: PermissionMode;
  /** Its instructions stand in place of what the prompt says of who the agent is and how it works */
  promptReplaced?: boolean;
  /** …and what else its file changes of the prompt, the files it names read */
  promptChanges?: PromptChanges;
}

/** One compaction: the earlier messages were replaced by a summary (shown as a divider in the transcript). */
export interface CompactionInfo {
  id: string;
  createdAt: number;
  /** auto: the run compacted on its own near the limit; manual: /compact */
  reason: 'auto' | 'manual';
  tokensBefore: number;
  tokensAfter: number;
  /** The summary that now stands in for the earlier messages (Markdown) */
  summary: string;
  /** How many messages were folded into the summary */
  messages: number;
  /** Messages after the brief that were kept word for word (older compactions kept none) */
  kept?: number;
  /** Tokens of old tool output cleared by pruning just before this compaction */
  pruned?: number;
  /** summary: the folded part was summarised; dropped: no summary could be produced, so it was dropped */
  stage?: 'summary' | 'dropped';
}

/** One entry of the agent's own task list (the update_tasks tool); shown as a checklist card that updates in place */
export interface TaskItem {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'completed';
}

/** What going back would do to the files of a session, before it is done (sessions.filesBack). Paths relative to its folder */
export interface FilesBack {
  /** They get back what they held */
  restored: string[];
  /** New since then: they go */
  deleted: string[];
  /** Something else may have changed them since: they stay, unless the user says otherwise */
  changed: string[];
  /** Without a copy (too large, or neither text nor a document): they stay */
  skipped: string[];
}

/** What a rewind did: the conversation now ends before the chosen message, whose text goes back into the composer */
export interface RewindResult {
  transcript: TranscriptItem[];
  session: SessionMeta;
  /** The rewound message's text, for the composer */
  text: string;
  /** Working-directory-relative paths restored to their content at that point */
  restored: string[];
  /** Files that did not exist at that point and were removed */
  deleted: string[];
  /** Files changed after that point that could not be restored (too large or not text) */
  skipped: string[];
  /** Files left as they are: something else may have changed them since */
  changed: string[];
  /** Of the restored and removed ones, those whose content went to the Trash first */
  trashed: string[];
}

/** A plan the model proposed in plan mode (via the submit_plan tool). */
export interface PlanInfo {
  id: string;
  title: string;
  /** Markdown body: goals, steps with files, verification, open questions */
  markdown: string;
  status: 'proposed' | 'approved' | 'rejected';
  createdAt: number;
  /** When the user approved it or sent it back */
  decidedAt?: number;
  /** The user changed the text before building: what the model proposed */
  proposed?: string;
  /** dream: a dream gathered its proposals into this plan; approving it applies them (no build run) */
  kind?: 'dream';
}

/** Where a user-role message came from (`checks`: "Keep fixing until green" on a pull request's card; `goal`: the app, for a session's goal; `terminal`: a command that session left running ended; `flow`: the flow the session is a step of). */
export type MessageOrigin = 'user' | 'queue' | 'schedule' | 'session' | 'remote' | 'mod' | 'command' | 'dream' | 'checks' | 'goal' | 'terminal' | 'flow';

/** A session's goal (/goal): it works until this holds (src/main/agent/goal.ts). */
export interface SessionGoal {
  /** In the user's words */
  condition: string;
  /** The command that says whether it holds, by its exit code; without one a model reads the transcript */
  check?: string;
  /**
   * active: checked each time the agent ends a turn; paused: goes on with the user's next message; met, impossible,
   * limit (the goal named one, and it was reached): over, kept until the user's next message so the window can say so.
   */
  state: 'active' | 'paused' | 'met' | 'impossible' | 'limit';
  setAt: number;
  /** When it was met or given up */
  endedAt?: number;
  /** Checks made so far */
  checks: number;
  /** What the last check said */
  reason?: string;
  /** Why it is paused */
  paused?: string;
  /** Active while its session is idle: its sub-sessions still work, or its plan waits for the user */
  waiting?: 'sessions' | 'plan';
}

/** How a session came to be: started by the user, forked from another, spawned by an agent as a sub-session, started by a schedule, or a step of a flow. */
export type SessionOrigin = 'user' | 'fork' | 'spawn' | 'schedule' | 'dream' | 'flow';

/** One question of an ask_user call, as the model asked it (checked by the tool: 1–4 per call, 2–4 options each). */
export interface UserQuestion {
  /** The whole question, e.g. "Which library should the charts use?" */
  question: string;
  /** A short label for it (at most 12 characters), shown as a chip: "Library" */
  header: string;
  options: { label: string; description: string }[];
  /** The user may pick more than one option */
  multiSelect: boolean;
}

/** The user's answer to one question: the labels picked and, under Other, what they typed. */
export interface QuestionAnswer {
  selected: string[];
  other?: string;
}

/** Run-time state of a session (`unread` and how the last run ended are stored). */
export interface SessionStatus {
  running: boolean;
  /** The run is waiting for the user: an approval card, a question card or a proposed plan */
  attention?: 'approval' | 'question' | 'plan';
  /** A run ended while the session was not on screen and it has not been opened since */
  unread?: boolean;
  /** The last run ended in an error: what it said */
  failed?: string;
}

export interface PlanApi {
  /**
   * build-ask / build-acceptEdits: mark the plan approved, switch the permission mode accordingly and start a
   * run that implements it, as the user `edited` it when they did. keep: mark it rejected and stay in plan mode so the user can refine it.
   */
  respond(id: string, decision: 'build-ask' | 'build-acceptEdits' | 'keep', edited?: string): Promise<void>;
}

/** An image attached to a user message (pasted, dropped or picked). The renderer downscales it before sending. */
export interface ImageAttachment {
  /** Renderer-generated id */
  id: string;
  /** File name, or "Pasted image" */
  name: string;
  /** image/png, image/jpeg, image/webp or image/gif */
  mime: string;
  /** data:<mime>;base64,… — at most 1568 px on the long side and 4 MB encoded */
  dataUrl: string;
  width: number;
  height: number;
  /** Bytes of the encoded image */
  size: number;
}

export interface SendResult {
  ok: boolean;
  error?: string;
  /**
   * Why not. busy (the session is compacted or rewound) and full (too many sessions run) pass by themselves; managed:
   * the settings of the organisation that manages this copy let no run start
   */
  reason?: 'empty' | 'gone' | 'busy' | 'full' | 'managed';
  /** A run was in progress, so the message was queued; it reaches the model after the current step (see queue_delivered) */
  queued?: boolean;
  /** The message's id: queue_delivered and queue_dropped name it */
  id?: string;
}

/** A message sent while a run was in progress. It is handed to the model before its next turn. */
export interface QueuedMessage {
  id: string;
  text: string;
  attachments: ImageAttachment[];
  createdAt: number;
  /** Who queued it when it was not typed in the window (a schedule, another session, …); see MessageOrigin */
  origin?: MessageOrigin;
  from?: string;
}

export interface SessionMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  forkedFrom?: string;
  messageCount: number;
  /** The chat bar holds something for it, or a message sent there did not arrive (its title says it while it has no message) */
  draft?: boolean;
  /** True once the user renamed the session or the model generated a title; derived titles no longer overwrite it */
  titleLocked?: boolean;
  /** The most recent plan proposed in this session, if any */
  plan?: PlanInfo;
  /** Number of files changed in this session (snapshot-tracked) */
  changedFiles?: number;
  /** Number of artifacts the model created in this session */
  artifacts?: number;
  /** Number of times the session's context was compacted */
  compactions?: number;
  /** The agent's current task list, if it keeps one */
  tasks?: TaskItem[];
  /** The session's own working directory (absolute); older sessions have none until they are opened or run */
  cwd?: string;
  /** Its own model, once it has replied or the user chose one; unset: it follows the app's */
  model?: SessionModel;
  /** Its own permission mode, once one was chosen for it; unset: the app's */
  mode?: PermissionMode;
  /** The custom agent it runs as (its name) */
  agent?: string;
  /** What it works toward (/goal) */
  goal?: SessionGoal;
  /** The session this one was spawned from */
  parentId?: string;
  origin?: SessionOrigin;
  /** Run-time state; set by the runtime (sessions:list, sessions:changed), not by toMeta */
  status?: SessionStatus;
  /** Set once the session was merged into another (its id) */
  mergedInto?: string;
  /** A dream's session: the dream, and how many of its proposals wait for the user */
  dream?: { id: string; waiting: number };
  /** A flow's session: the run and the step it does (src/shared/flows.ts) */
  flow?: { run: string; step: string };
}

/** What an error that ended a run says beside its words */
export interface ErrorHelp {
  /** What only a support request needs: the HTTP code, the address, the model */
  details?: string;
  /** What puts it right, for its button: the key, Ollama started on this machine, the provider's address, the way to the network, a model chosen */
  fix?: 'key' | 'ollama' | 'address' | 'network' | 'model';
  /**
   * What a service's error means for those who go on by themselves (flows). passing: it is busy or not to be reached,
   * after every try, and may answer later; setup: the key, the account or the model, and the next request ends the same
   * until somebody puts it right. Not there: it is about this one request, or none of a service
   */
  trouble?: 'passing' | 'setup';
  /** passing: the service asked to wait this long (ms) */
  wait?: number;
}

/** A line of the window's own about a turn (an error, why the run stopped, what a hook did); no model is sent it */
export interface SessionNote extends ErrorHelp {
  level: 'error' | 'notice' | 'info';
  text: string;
  /** When it was said, in ms */
  at: number;
}

export type TranscriptItem =
  /**
   * images: data URLs of the attached images, in order; mentions: @-mentioned paths whose contents went to the model;
   * turn: the message's checkpoint index, present when the conversation can be rewound to it (sessions.rewind);
   * origin/from: set when the message was not typed in the window (see MessageOrigin); worked: how long the turn it
   * started worked, in ms, when that was recorded (the "Worked for 53s" line); undone: its file changes were taken back
   */
  | { role: 'user'; text: string; images?: string[]; mentions?: string[]; turn?: number; origin?: MessageOrigin; from?: string; worked?: number; undone?: true }
  /** at: when the reply was written, in ms, when known (a session from before 0.21 has none) */
  | { role: 'assistant'; text: string; at?: number }
  /** The model's thinking before the reply or the calls that follow; ms: how long it took, when known */
  | { role: 'thinking'; text: string; ms?: number }
  | { role: 'tool'; name: string; args: string; result: string; ok: boolean; sandbox?: SandboxMark; change?: FileChange }
  /** A submit_plan call is shown as a plan card instead of a tool row */
  | { role: 'plan'; plan: PlanInfo }
  /** A create_artifact call is shown as an artifact card instead of a tool row */
  | { role: 'artifact'; artifact: ArtifactInfo }
  /** A divider: everything above it was folded into the summary */
  | { role: 'compaction'; compaction: CompactionInfo }
  /** A show_image call is shown as the image itself instead of a tool row */
  | { role: 'image'; image: ImageInfo }
  /** A dream's propose_* call is shown as its proposal's card (the window has the proposal from dreaming.get) */
  | { role: 'proposal'; proposalId: string; name: string; args: string; result: string }
  /** A call Auto mode's safety check blocked is shown as one quiet line instead of a tool row */
  | { role: 'auto_blocked'; block: AutoBlock }
  /**
   * A next_step call is shown as its card: `chosen` is the reply the user's next message was, when it was one of
   * them; `open` when no user message came after it and no card after it (it keeps its buttons), else it is quiet
   */
  | { role: 'next_step'; step: NextStep; chosen?: string; open?: true }
  | ({ role: 'note' } & SessionNote);

export interface SessionsApi {
  list(): Promise<SessionMeta[]>;
  current(): Promise<SessionMeta>;
  create(): Promise<SessionMeta>;
  fork(id?: string): Promise<SessionMeta>;
  switch(id: string): Promise<TranscriptItem[]>;
  delete(id: string): Promise<SessionMeta>;
  rename(id: string, title: string): Promise<SessionMeta>;
  /**
   * Rewinds the session to the checkpoint of a user message (its `turn`): files the agent wrote or edited
   * after it are restored to their content at that point (changes made by commands are not undone), the messages
   * from it on are removed, and its text comes back for the composer. Only between runs. A file that something else may
   * have changed since stays as it is, unless `agreed` names it as sessions.filesBack does.
   * With `talkOnly` every file stays, and the agent is told which it had changed.
   */
  rewind(session: string, turn: number, agreed?: string[], talkOnly?: boolean): Promise<RewindResult>;
}
