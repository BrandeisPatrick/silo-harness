import type { ApprovalScope, BrowserCardInfo, PermissionMode, SandboxMark } from './permissions';
import type { McpCallNames } from './mcp';
import type { ImageInfo } from './images';
import type { AutoBlock } from './auto-mode';
import type { FlowChangeCard } from './flows';
import type { ArtifactInfo, FileChange } from './workspace';
import type { CompactionInfo, ContextInfo, ErrorHelp, MessageOrigin, PlanInfo, QuestionAnswer, QueuedMessage, SessionMeta, TaskItem, UserQuestion } from './session';
import type { CallRecord, RunInfo, RunResult } from './history';
import type { ToolDecision } from './records';

/** One of the things a card asks about at once: its name, what is said of it line by line, and its text (a sub-session's brief) */
export interface ApprovalItem {
  title: string;
  about: string[];
  text: string;
}

export type AgentEvent =
  /**
   * A run began. `timing`: the run's id in the timing log (agent/perf.ts), which the history log's run.start keeps,
   * with `info`: the model, the provider's label, the mode, the shell sandbox and the app's version.
   */
  | { type: 'run_start'; timing?: string; info?: RunInfo }
  | { type: 'text_delta'; text: string }
  | { type: 'text_done' }
  | { type: 'thinking_delta'; text: string }
  | { type: 'thinking_done' }
  | { type: 'tool_start'; id: string; name: string; args: unknown; mcp?: McpCallNames }
  /**
   * What a command prints while it runs: the last lines so far, in place of those of the event before; a few times a
   * second, and none in the first. `background`: the user can let it go on in the background now (sessions.toBackground).
   */
  | { type: 'tool_output'; id: string; text: string; background?: true }
  /** `halted`, when it was not its own doing that it did not go through. refused: the user, a rule, a hook, Auto mode's check or a flow's `may` said no. stopped: a stop ended it on its way. skipped: a stop came before it ran */
  /**
   * `decided`: what let it run or kept it from running; none when it never came to that (bad arguments, an unknown tool).
   * `exit`: how a shell command ended, whatever a hook made of what it printed; none when it did not run.
   * `change`: what write_file or edit_file did to the file, the same as its card showed
   */
  | { type: 'tool_end'; id: string; name: string; result: string; ok: boolean; exit?: number | string; halted?: 'refused' | 'stopped' | 'skipped'; image?: string; durationMs?: number; sandbox?: SandboxMark; change?: FileChange; decided?: ToolDecision }
  /** A call of the app's own that is in no conversation (a goal's command): no row, but the audit log has it */
  | { type: 'call_unseen'; name: string; args: unknown; ok: boolean; decided?: ToolDecision }
  /**
   * Token usage of one model call (prompt = input incl. history and cached tokens, completion = generated). Emitted
   * after each call. The cache counts, of the prompt, only when the provider reports them.
   */
  | { type: 'usage'; promptTokens: number; completionTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  /**
   * What the session has cost so far, after each model call it counts (src/main/providers/cost.ts): the estimate in dollars and
   * its short label ("$0.04", "<$0.01"); neither when a call of the session has no known price. `call`: the call
   * just counted, which the history log writes as a usage record (numbers, its model and what it was for).
   */
  | { type: 'cost'; usd?: number; label?: string; call?: CallRecord }
  /**
   * The agent wants to do something that needs the user's OK. `mode` is the permission mode at the time;
   * `reason` is set when the auto-mode guard paused an action (e.g. "uses sudo"); `alwaysLabel` is the text
   * for the "allow … for this session" button (e.g. "Allow git for this session", "Allow edits for this session").
   * `note` is an amber line on it ("Open in Word: saving it there would undo this change.").
   * A browser tool's card names its kind and the site in `browser` (its note: "This looks like a sign-in site"); its detail is the action ("Click "Pay now" on shop.example"), then on a second line the
   * model's reason when it gave one, then for browser_eval a blank line and the code. `skill`: a skill in use whose
   * `allowed-tools` cover the action; the card can agree to all of them (scope 'skill'). `once`: why the card has no
   * lasting answer, where an organisation lets only its own rules count. `list`: the card is about this many things at
   * once, which `detail` has as text. `change`: what a write or an edit does to the file as it is on the disk; the write
   * goes by it, or is refused when the file has changed by then.
   */
  | { type: 'approval_request'; id: string; name: string; detail: string; mode: PermissionMode; reason?: string; alwaysLabel: string; projectLabel: string; note?: string; browser?: BrowserCardInfo; mcp?: McpCallNames; callId?: string; sandboxLine?: string; skill?: { name: string; tools: string[] }; once?: string; list?: ApprovalItem[]; change?: FileChange; flow?: FlowChangeCard }
  /** The model submitted a plan (plan mode). The run ends right after this with reason 'plan'. */
  | { type: 'plan_proposed'; plan: PlanInfo }
  /** Files changed in this session (snapshot or git) may have changed; `count` is the current number of changed files. */
  | { type: 'changes_updated'; count: number }
  /** A message queued during the run was handed to the model (in queue order); the renderer moves it from the queue into the transcript */
  | { type: 'queue_delivered'; id: string }
  /** The run ended without this message (queued, or refused by a hook); the renderer puts it back into the composer (sessions/drafts.ts keeps it) */
  | { type: 'queue_dropped'; id: string }
  /** The model created or updated an artifact; the main process has already navigated the Browser pane to it */
  | { type: 'artifact'; artifact: ArtifactInfo; action: 'created' | 'updated' }
  /** The agent replaced its task list (update_tasks); an empty list clears the card */
  | { type: 'tasks_updated'; tasks: TaskItem[] }
  /** The context estimate changed: after each model call, after a compaction, and when the session or model changes */
  | { type: 'context'; context: ContextInfo }
  /** The conversation is being summarised; the renderer shows "Compacting…" until compact_end */
  | { type: 'compact_start'; reason: 'auto' | 'manual' }
  /** With `compaction` the summary replaced the earlier messages; with `error` nothing changed */
  | { type: 'compact_end'; compaction?: CompactionInfo; error?: string }
  /** kind 'notice' is informational (shown as a note, not an error), e.g. a model that runs without tools */
  /** details, fix: with the error that ended a run (its card offers what puts it right) */
  | ({ type: 'error'; message: string; kind?: 'error' | 'notice' } & ErrorHelp)
  | { type: 'session_changed'; session: SessionMeta }
  /** A user-role message entered the conversation (typed, queued, or delivered by a schedule, another session, the remote or a mod) */
  | { type: 'user_message'; text: string; images: number; origin: MessageOrigin; turn?: number; from?: string }
  /** The assistant finished one message: its full text (tool calls follow as tool_start events) */
  | { type: 'assistant_message'; text: string; toolCalls: number }
  /** An approval card was answered (here, on the phone) or, with `interrupted`, ended by a stop */
  | { type: 'approval_resolved'; id: string; ok: boolean; scope: 'once' | ApprovalScope; interrupted?: boolean }
  /** ask_user: the model asks the user one to four questions and the run waits for the answers (question:response) */
  | { type: 'question_request'; id: string; questions: UserQuestion[] }
  /** The question card was answered (`answers`, one per question) or skipped; also sent when a stop ends it unanswered */
  | { type: 'question_resolved'; id: string; answers?: QuestionAnswer[]; skipped?: boolean }
  /** The model showed an image with show_image; it appears inline in the reply */
  | { type: 'image'; image: ImageInfo }
  /** A hook with a statusMessage is running (text), or it finished (null): the status line says so meanwhile */
  | { type: 'hook_status'; text: string | null }
  /**
   * A model call failed and waits to be tried again (text: "Connection lost. Retrying in 4 s (2 of 6)."), or the wait
   * is over (null: the reply started, or the call ended). One status line that replaces itself, like hook_status.
   */
  | { type: 'retry_status'; text: string | null; retry?: RetryInfo }
  /**
   * The model is writing a tool call's input and the reply is not complete yet: the tool's name and how many characters
   * of input it has written so far. Sent when the name is known, then at most about once a second (providers/progress.ts).
   */
  | { type: 'input_progress'; name: string; chars: number }
  /**
   * No content (thinking, text or a tool call's input) has come from the model for `ms` (30 s or more); null: content
   * came again, or the attempt ended. `dropMs`: after that long with no data at all the connection is dropped and the
   * request tried again, when that applies; `pings`: keep-alive data is arriving, so that drop is not coming.
   */
  | { type: 'stream_idle'; ms: number | null; dropMs?: number; pings?: boolean }
  /**
   * Auto mode's safety check of the call `id` began (running) or ended: how long it took, what it said and whether it
   * ran out of time. The window shows the call as being checked meanwhile; the history log keeps the end.
   */
  | { type: 'check_status'; id?: string; running: boolean; ms?: number; verdict?: CheckVerdictWord; timedOut?: boolean }
  /**
   * The model call that streamed the text and thinking since the last thinking_done failed and is tried again: what it
   * showed is not the answer and goes (the window, the phone and the history log drop it).
   */
  | { type: 'reply_discarded' }
  /**
   * Auto mode's safety check blocked the call `block.id` (sent before its tool_end): the agent got the reason as the
   * call's result and goes on; the window shows one quiet line with Allow instead of the call's row.
   */
  | { type: 'auto_blocked'; block: AutoBlock }
  /** The user allowed the blocked call `id` (here, in Settings or on the phone): it runs once when the agent retries it */
  | { type: 'auto_allowed'; id: string }
  /**
   * `text` is the last assistant text of the run, when it had any. `loop`: the model repeated one call 5 times.
   * `continued`: the user chose "Send now" on a queued message, so the run was cut (reason usually `aborted`) and the
   * next one, with that message, starts right after this event; the session never counts as idle in between.
   * `result`: the run's times, counts, tokens and dollars, for the history log's run.end. `hook`: a hook stopped it, and why.
   * `message`: why, in words (the runtime adds it): the error an `error` event has told already, or for `aborted` and
   * `max_turns` the line that is still to be shown. `loop` and `max_spend` have none: a notice before the end says it.
   */
  | { type: 'run_end'; reason: RunEndReason; message?: string; text?: string; continued?: boolean; hook?: string; result?: RunResult };

/** Why an attempt at a model request failed, in the words the records keep (agent/perf.ts FailKind) */
export type FailKindWord = 'idle' | 'connection' | 'rate_limited' | 'busy' | 'too_long' | 'other';

/** What Auto mode's safety check said, in the words the records keep (agent/perf.ts CheckVerdict) */
export type CheckVerdictWord = 'allow' | 'block' | 'ask' | 'error' | 'stopped';

/** A retry of a model request, in numbers: the attempt coming (2 to 6), the wait before it, how long the failed one ran and why it failed */
export interface RetryInfo {
  attempt: number;
  waitMs: number;
  ranMs?: number;
  kind: FailKindWord;
}

/** Why a run ended */
export type RunEndReason = 'done' | 'aborted' | 'max_turns' | 'error' | 'plan' | 'loop' | 'max_spend';

/** What is in flight in a running session, so a window that switches to it can show what one that watched from the start would. */
export interface LiveState {
  running: boolean;
  startedAt?: number;
  /** When the turn going on now began: a message delivered during the run starts a turn of its own */
  turnStartedAt?: number;
  /** Text of the assistant message being streamed (not yet in the transcript) */
  text: string;
  thinking: string;
  /** Tool calls that have started and not finished */
  /** `output`: what a command has printed so far (tool_output) */
  tools: { id: string; name: string; args: unknown; mcp?: McpCallNames; output?: { text: string; background?: true } }[];
  /** Approval cards waiting for an answer */
  approvals: Extract<AgentEvent, { type: 'approval_request' }>[];
  /** Question cards (ask_user) waiting for an answer; missing from an older main process */
  questions?: Extract<AgentEvent, { type: 'question_request' }>[];
  queue: QueuedMessage[];
  /** The conversation is being summarised, in a run or (/compact) without one */
  compacting?: { reason: 'auto' | 'manual'; startedAt: number };
}
