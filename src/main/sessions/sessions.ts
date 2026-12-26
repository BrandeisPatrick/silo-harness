import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type OpenAI from 'openai';
import type { CompactionInfo, FileChange, MessageOrigin, PermissionMode, PlanInfo, RunEndReason, SandboxMark, SessionAgent, SessionGoal, SessionMeta, SessionModel, SessionOrigin, TaskItem, TranscriptItem, ArtifactInfo } from '../../shared/types';
import type { FlowAccess } from '../../shared/flows';
import type { ImageInfo } from '../../shared/images';
import type { SessionCost } from '../providers';
import { policy } from '../config';
import { writeJsonAtomic } from '../platform';
import { type StoredNote, withNotes } from './notes';
import { FAILED_RESULT, isSyntheticUser } from './compact';
import { imagesByCall } from '../outputs';
import { FILE_BLOCK_RE, forked, mentionedPaths, SKILL_NOTE_RE, type Snapshot } from '../workspace';
import { PROPOSAL_ID_RE, PROPOSAL_TOOLS } from '../tools';
import { actionDetails, actionLine, blockedReason } from '../permissions';
import { LOAD_TOOLS } from '../tools';
import { nextStepOrNull } from '../tools';
import { countSeed } from './split';
import { type SavedListener, Unsaved } from './unsaved';

export type Msg = OpenAI.Chat.Completions.ChatCompletionMessageParam;

/** When a reply was written (ms), kept on its stored message under this key for the window; never sent to a model */
export const WRITTEN_AT = 'written_at';
/** A reply's thinking as the window showed it, { text, ms } (agent/thoughts.ts); never sent to a model */
export const THOUGHT = 'thought';
/** The thinking blocks of Anthropic's own API, which go back to it with the reply (providers/anthropic.ts) */
export const THINKING_KEY = 'anthropic_thinking';

/** What the transcript shows of a reply's thinking, if there was any. */
function thinkingItem(m: Msg): Extract<TranscriptItem, { role: 'thinking' }> | null {
  const { [THOUGHT]: kept, [THINKING_KEY]: blocks } = m as unknown as Record<string, unknown>;
  const { text: own, ms } = (kept ?? {}) as { text?: unknown; ms?: unknown };
  const text = typeof own === 'string' ? own : Array.isArray(blocks) ? blocks.map((b: { thinking?: unknown }) => (typeof b?.thinking === 'string' ? b.thinking : '')).filter(Boolean).join('\n\n') : '';
  return text.trim() ? { role: 'thinking', text, ...(typeof ms === 'number' && ms >= 0 ? { ms } : {}) } : null;
}

/**
 * What a session was sent by something other than its user and not handed yet (agent/handover.ts), and what it waits for.
 * 'plan': the user's decision on the receiver's plan (a run now would leave the plan card stale); 'run': the receiver's
 * next run, which it joins rather than start one the user did not ask for (its run ended before it was delivered, or
 * the app was closed meanwhile); 'user': the user to write in either session, since the exchange with the sender is
 * paused (it then becomes 'run'); 'room': the receiver to be free (it compacts) or a run slot (all are busy).
 */
export interface HeldMessage {
  text: string;
  from?: string;
  /** Unset: another session's message or report. 'terminal': a command of its own that ended */
  origin?: MessageOrigin;
  until: 'plan' | 'run' | 'user' | 'room';
}

export interface Session {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  forkedFrom?: string;
  /** The folder the agent works in for this session (absolute). Missing on sessions stored before folders were per session. */
  cwd?: string;
  /** Other folders it works in as in `cwd` (absolute; workspace/folders.ts); unset: none. Never changed in place */
  folders?: string[];
  /** Its own provider, model and effort, from its first reply or the user's choice on; unset: the app's (providers/session-model.ts) */
  model?: SessionModel;
  /** Its own permission mode, from the user's choice or its start on; unset: the app's, whatever it is at the time */
  mode?: PermissionMode;
  /** The custom agent it runs as: its instructions and tools, as they were when it started */
  agent?: SessionAgent;
  /** The session this one was spawned from (origin 'spawn'), or its flow was started from (origin 'flow') */
  parentId?: string;
  origin?: SessionOrigin;
  /** A run ended while the session was not on screen and it has not been opened since */
  unread?: boolean;
  /** For a fork: how many of `messages` came from its source (split.ts keeps count) */
  seedLength?: number;
  /** Set once this session (a sub-session or fork) was merged into another: that session's id, and when (see subagents) */
  mergedInto?: string;
  mergedAt?: number;
  /** The first words of what the chat bar holds for it, or of a message that did not arrive (drafts.ts); not copied to a fork */
  drafted?: string;
  /** Set once the user renamed the session or a title was generated; save() then stops deriving one. */
  titleLocked?: boolean;
  messages: Msg[];
  /** Plans proposed in plan mode, by id */
  plans?: Record<string, PlanInfo>;
  /** bash calls that ran in the shell sandbox, by call id: how each went (its row's mark) */
  sandboxed?: Record<string, SandboxMark>;
  /** What a write_file or edit_file call did to its file, by call id: the lines of its row and their counts */
  fileChanges?: Record<string, FileChange>;
  /** Artifacts the model created with create_artifact (see artifacts.ts) */
  artifacts?: Record<string, ArtifactInfo>;
  /** Images the model showed with show_image, by id (see outputs/images/store.ts) */
  images?: Record<string, ImageInfo>;
  /** Files the agent changed: content before the first change (see changes.ts) */
  changes?: Record<string, Snapshot>;
  /** Files that something else than its file tools wrote while it worked: its commands, mostly. For the list of its outputs */
  byCommand?: string[];
  /** Compactions in order; each keeps the messages it folded so the transcript can still show them */
  compactions?: StoredCompaction[];
  /** Size of the last request the model saw (prompt + reply), and the message index it covered; drives the context meter */
  lastPrompt?: { tokens: number; at: number; cacheRead?: number };
  /** Tool results set aside to save context: the model gets only their start and end (model-view.ts); kept whole here */
  prunedResults?: string[];
  /** One checkpoint per user message of the live conversation, for rewinding (see checkpoints.ts) */
  turns?: Turn[];
  /** The agent's task list (update_tasks) */
  tasks?: TaskItem[];
  /** What it works toward (/goal, agent/goal.ts); not copied to a fork */
  goal?: SessionGoal;
  /** What it was sent and not given yet, in order (reports, messages, commands that ended): kept here so that it outlasts the app; not copied to a fork */
  held?: HeldMessage[];
  /**
   * The names of the only tools this session's agent is offered, whatever the permission mode (a dream's session:
   * reading and proposing, nothing that changes a file). Unset: the usual tools.
   */
  tools?: string[];
  /**
   * The tool groups this session has loaded (tools/groups.ts): their tools are offered from then on, for the rest of
   * the session, compactions included. Unset: none yet.
   */
  toolGroups?: string[];
  /** Set on a dream's session: the dream, and how many of its proposals wait for the user (see dreaming/) */
  dream?: { id: string; waiting?: number };
  /**
   * Set on a session that does a step of a flow: the run, the step, and what it may do at most (agent/flow-wall.ts); not
   * copied to a fork. For hooks also the flow's name, and the round the step is in; for the audit log the plugin it is from.
   */
  flow?: { run: string; step: string; may: FlowAccess; name?: string; round?: number; plugin?: string };
  /**
   * How long each turn worked, in ms, for the "Worked for 53s" line over its process (the window only; nothing of it
   * reaches a model). Keyed by the place of the turn's user message among the messages the transcript shows as user
   * messages (0 = the first, compactions' folded messages included), which compaction and fork leave as they are.
   */
  turnTimes?: Record<string, number>;
  /** What the window said about its turns, in order (notes.ts), and how its last run ended */
  notes?: StoredNote[];
  lastRun?: { reason: RunEndReason; message?: string; at: number };
  /** The tokens of every model call made for this session, for its cost in dollars (see cost.ts); not copied to a fork */
  cost?: SessionCost;
}

/** A checkpoint: where a user message sits in `messages` and what files looked like when the agent first touched them after it. */
export interface Turn {
  /** Index of the user message in Session.messages */
  at: number;
  createdAt: number;
  /** What the user typed (without inlined skill or file blocks), for the composer */
  text: string;
  /** Absolute path → content before the first write or edit in this turn; null when the file did not exist */
  files: Record<string, string | null>;
  /** Those of `files` that are not UTF-8: one character for each byte */
  latin1?: string[];
  /** Files the turn changed that are not in `files`: too large, or not text */
  skipped?: string[];
  /** Those of `skipped` that have a copy, and where it is (workspace/copies.ts) */
  copies?: Record<string, string>;
  /** Files of this turn that something else changed after it, before the session wrote them again (checkpoints.ts) */
  others?: string[];
  /** Its file changes were taken back (undoTurn) */
  undone?: true;
  /** The agent's task list when the turn started (restored by a rewind) */
  tasks?: TaskItem[];
  /** Set when the message was not typed in the window (a schedule, another session, …) */
  origin?: MessageOrigin;
  from?: string;
}

export interface StoredCompaction extends CompactionInfo {
  folded: Msg[];
  /** In a fork: how many of `folded` came from its source */
  seeded?: number;
}

/** The public part of a stored compaction (without the folded messages and their count). */
export function compactionInfo(c: StoredCompaction): CompactionInfo {
  const { folded: _folded, seeded: _seeded, ...info } = c;
  return info;
}

/** The most recently proposed plan of a session, if any. */
export function latestPlan(s: Session): PlanInfo | undefined {
  let best: PlanInfo | undefined;
  for (const p of Object.values(s.plans ?? {})) if (!best || p.createdAt > best.createdAt) best = p;
  return best;
}

/**
 * Whether the session's last word is a plan the user has not decided on. Read from what is stored, so it holds after a
 * restart, and goes when a rewind takes the plan away: the plan's call, with no message of the user's after it.
 */
export function planWaits(s: Session): boolean {
  const plan = latestPlan(s);
  if (plan?.status !== 'proposed') return false;
  // A dream's plan is put on its session after the run: no call made it
  if (plan.kind === 'dream') return plan.createdAt >= (s.turns?.filter((t) => t.origin !== 'command').at(-1)?.createdAt ?? 0);
  for (const list of [s.messages, ...(s.compactions ?? []).map((c) => c.folded).reverse()]) {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m.role === 'assistant' && m.tool_calls?.some((c) => c.type === 'function' && c.function.name === 'submit_plan' && planForCall(s, c.function.arguments)?.markdown === plan.markdown)) return true;
      // (a note the app left between runs is no answer to it)
      if (shownUserText(m) !== null && !(list === s.messages && s.turns?.find((t) => t.at === i)?.origin === 'command')) return false;
    }
  }
  return false;
}

const NEW_TITLE = 'New session';
const MAX_TITLE = 80;

/** First `max` characters of s, without splitting a surrogate pair (emoji). */
export function clip(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join('');
}

const SKILL_BLOCK = /\n*<skill name="[^"]*">[\s\S]*?<\/skill>\s*$/;

/** Strips the inlined skill body and @-mentioned file blocks from a user message so the transcript shows what the user typed. */
export function displayText(content: unknown): string {
  const strip = (s: string) => s.replace(SKILL_NOTE_RE, '').replace(SKILL_BLOCK, '').replace(FILE_BLOCK_RE, '');
  if (typeof content === 'string') return strip(content);
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? strip(String((part as { text: string }).text)) : ''))
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

/** The raw text of a user message (string content, or its text parts). */
function rawText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: string }).text) : '')).join('\n');
  return '';
}

/** Data URLs of the images in a user message's content parts. */
export function imageUrls(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const part of content) {
    const url = part && typeof part === 'object' && 'image_url' in part ? (part as { image_url?: { url?: string } }).image_url?.url : undefined;
    if (typeof url === 'string' && url.startsWith('data:image/')) out.push(url);
  }
  return out;
}

export function toMeta(s: Session): SessionMeta {
  return {
    id: s.id,
    // (one with only a draft is known by that)
    title: s.messages.length || s.titleLocked ? s.title : (s.drafted ?? s.title),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    forkedFrom: s.forkedFrom,
    messageCount: s.messages.length,
    draft: s.drafted !== undefined || undefined,
    titleLocked: s.titleLocked === true,
    plan: latestPlan(s),
    changedFiles: Object.keys(s.changes ?? {}).length,
    artifacts: Object.keys(s.artifacts ?? {}).length,
    compactions: s.compactions?.length ?? 0,
    tasks: s.tasks?.length ? s.tasks.map((t) => ({ ...t })) : undefined,
    cwd: s.cwd,
    model: s.model,
    mode: s.mode && policy.mode(s.mode),
    agent: s.agent?.name,
    goal: s.goal ? { ...s.goal } : undefined,
    parentId: s.parentId,
    origin: s.origin,
    mergedInto: s.mergedInto,
    dream: s.dream ? { id: s.dream.id, waiting: s.dream.waiting ?? 0 } : undefined,
    flow: s.flow ? { run: s.flow.run, step: s.flow.step } : undefined,
  };
}

/**
 * The whole conversation for the renderer: folded messages, a divider per compaction, then the live messages.
 * With `running` (the session has a run in progress) a tool call that has no result yet is left out instead of shown
 * as a finished "(no result)" row: it is still in flight, and the window shows it from the runtime's LiveState.
 */
export function toTranscript(s: Session, opts: { running?: boolean } = {}): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const shown = s.images ? imagesByCall(s, [...(s.compactions ?? []).flatMap((c) => c.folded), ...s.messages]) : undefined;
  for (const c of s.compactions ?? []) {
    appendTranscript(s, c.folded, items, undefined, false, shown);
    items.push({ role: 'compaction', compaction: compactionInfo(c) });
  }
  // Only the live messages have checkpoints; folded ones cannot be rewound to.
  const turnByAt = new Map<number, number>();
  (s.turns ?? []).forEach((t, i) => turnByAt.set(t.at, i));
  appendTranscript(s, s.messages, items, turnByAt, opts.running === true, shown);
  // Each user message carries how long its turn worked, when that was recorded (a reply, when it was written: WRITTEN_AT)
  let n = 0;
  for (const it of items) {
    if (it.role !== 'user') continue;
    const ms = s.turnTimes?.[n++];
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) it.worked = ms;
    if (it.turn !== undefined && s.turns?.[it.turn]?.undone) it.undone = true;
  }
  return withNotes(items, s.notes);
}

/** A tool call as the stored assistant messages hold it (the object itself is the key of pairToolResults). */
export type StoredToolCall = NonNullable<Extract<Msg, { role: 'assistant' }>['tool_calls']>[number];

/**
 * Each tool result paired with the call it answers, keyed by the call object: the nearest call before it with that
 * id, in order when one reply holds the same id twice. An id alone is not enough: a model (Ollama's numbering, or
 * our own fallback ids in sessions saved before 0.11.1) can reuse one across runs, and a map from id to result would
 * show the last run's result on every call that had it.
 */
export function pairToolResults(messages: Msg[]): Map<StoredToolCall, Extract<Msg, { role: 'tool' }>> {
  const out = new Map<StoredToolCall, Extract<Msg, { role: 'tool' }>>();
  const open = new Map<string, StoredToolCall[]>();
  for (const m of messages) {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const fresh = new Map<string, StoredToolCall[]>();
      for (const call of m.tool_calls) fresh.set(call.id, [...(fresh.get(call.id) ?? []), call]);
      for (const [id, calls] of fresh) open.set(id, calls);
    } else if (m.role === 'tool') {
      const call = open.get(m.tool_call_id)?.shift();
      if (call) out.set(call, m);
    }
  }
  return out;
}

/** What a user message shows as in the transcript, or null for one the app put there for the model alone. */
function shownUserText(m: Msg): string | null {
  return m.role !== 'user' || isSyntheticUser(m) ? null : displayText(m.content);
}

/** How many user messages the transcript shows (compactions' folded ones included): the key of the next turn's time. */
export function shownUserCount(s: Session): number {
  let n = 0;
  for (const c of s.compactions ?? []) for (const m of c.folded) if (shownUserText(m) !== null) n++;
  for (const m of s.messages) if (shownUserText(m) !== null) n++;
  return n;
}

/** Drops the times and notes of turns that are gone (a rewind or a repair cut the conversation). */
export function pruneTurnTimes(s: Session): void {
  if (!s.turnTimes && !s.notes) return;
  const n = shownUserCount(s);
  s.notes = s.notes?.filter((x) => x.turn < n);
  if (!s.notes?.length) delete s.notes;
  if (!s.turnTimes) return;
  for (const k of Object.keys(s.turnTimes)) if (!(Number(k) < n)) delete s.turnTimes[k];
  if (!Object.keys(s.turnTimes).length) delete s.turnTimes;
}

function appendTranscript(s: Session, messages: Msg[], items: TranscriptItem[], turnByAt?: Map<number, number>, inFlight = false, shown?: Map<string, ImageInfo>): void {
  const paired = pairToolResults(messages);
  const results = new Map<StoredToolCall, string>();
  for (const [call, m] of paired) results.set(call, (typeof m.content === 'string' ? m.content : String(m.content)).replace(SKILL_NOTE_RE, ''));
  messages.forEach((m, index) => {
    if (m.role === 'user') {
      const text = shownUserText(m);
      if (text === null) return;
      const images = imageUrls(m.content);
      const mentions = mentionedPaths(rawText(m.content));
      const item: Extract<TranscriptItem, { role: 'user' }> = { role: 'user', text };
      if (images.length) item.images = images;
      if (mentions.length) item.mentions = mentions;
      const turn = turnByAt?.get(index);
      if (turn !== undefined) {
        item.turn = turn;
        const t = s.turns?.[turn];
        if (t?.origin && t.origin !== 'user' && t.origin !== 'queue') {
          item.origin = t.origin;
          if (t.from) item.from = t.from;
        }
      }
      items.push(item);
    } else if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content : '';
      const thinking = thinkingItem(m);
      if (thinking) items.push(thinking);
      const at = (m as unknown as Record<string, unknown>)[WRITTEN_AT];
      if (text) items.push({ role: 'assistant', text, ...(typeof at === 'number' && at > 0 ? { at } : {}) });
      for (const call of m.tool_calls ?? []) {
        if (call.type !== 'function') continue;
        // Loading a tool group is the agent's own business: the tools it loaded show their rows when they are used
        if (call.function.name === LOAD_TOOLS) continue;
        if (inFlight && !results.has(call)) continue;
        const result = results.get(call) ?? '(no result)';
        const ok = !FAILED_RESULT.test(result);
        if (call.function.name === 'submit_plan') {
          const plan = planForCall(s, call.function.arguments);
          if (plan) {
            items.push({ role: 'plan', plan });
            continue;
          }
        }
        if (call.function.name === 'create_artifact' && ok) {
          const id = /\bid: ([\w-]+)/.exec(result)?.[1];
          const artifact = id ? s.artifacts?.[id] : undefined;
          if (artifact) {
            items.push({ role: 'artifact', artifact });
            continue;
          }
        }
        // A dream's proposal is its card (a refused one stays a tool row with the reason)
        const proposal = ok && PROPOSAL_TOOLS.includes(call.function.name) ? PROPOSAL_ID_RE.exec(result)?.[1] : undefined;
        if (proposal) {
          items.push({ role: 'proposal', proposalId: proposal, name: call.function.name, args: call.function.arguments, result });
          continue;
        }
        // A call Auto mode's check blocked is one quiet line (auto-blocked.ts in the window)
        const blocked = blockedReason(result);
        if (blocked !== null) {
          items.push({ role: 'auto_blocked', block: { id: call.id, sessionId: s.id, name: call.function.name, what: actionLine(call.function.name, call.function.arguments), ...actionDetails(call.function.name, call.function.arguments), reason: blocked, at: 0 } });
          continue;
        }
        // A next_step call is its card (one the tool refused stays a tool row with the reason)
        const step = call.function.name === 'next_step' && ok ? nextStepOrNull(call.function.arguments) : null;
        if (step) {
          items.push({ role: 'next_step', step });
          continue;
        }
        // A show_image call is the image itself (a failed one stays a tool row with its error)
        const image = call.function.name === 'show_image' && ok ? shown?.get(call.id) : undefined;
        if (image) {
          items.push({ role: 'image', image });
          continue;
        }
        const sandbox = s.sandboxed?.[call.id];
        const change = s.fileChanges?.[call.id];
        items.push({ role: 'tool', name: call.function.name, args: call.function.arguments, result, ok, ...(sandbox ? { sandbox } : {}), ...(change ? { change } : {}) });
      }
    }
  });
  markChosenReplies(items);
}

/**
 * A next_step card's chosen reply: the user's next message, when it was one of the card's replies. The last card with
 * no user message after it is still open: the window gives it its buttons.
 */
function markChosenReplies(items: TranscriptItem[]): void {
  items.forEach((item, i) => {
    if (item.role !== 'next_step' || !item.step.replies.length) return;
    const next = items.slice(i + 1).find((x) => x.role === 'user');
    if (!next && !items.slice(i + 1).some((x) => x.role === 'next_step')) item.open = true;
    else delete item.open;
    const said = next?.role === 'user' ? next.text.trim().toLowerCase() : '';
    const chosen = said ? item.step.replies.find((r) => r.toLowerCase() === said) : undefined;
    if (chosen) item.chosen = chosen;
    else delete item.chosen;
  });
}

/** The stored plan that a submit_plan call produced (matched by title and body, as the model wrote it), or a synthetic proposed one. */
export function planForCall(s: Session, rawArgs: string): PlanInfo | null {
  let args: { title?: unknown; markdown?: unknown } = {};
  try {
    args = JSON.parse(rawArgs) as typeof args;
  } catch {
    return null;
  }
  const markdown = typeof args.markdown === 'string' ? args.markdown.trim() : '';
  if (!markdown) return null;
  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'Plan';
  const stored = Object.values(s.plans ?? {}).find((p) => (p.proposed ?? p.markdown) === markdown && p.title === clip(title, MAX_TITLE));
  return stored ?? { id: '', title, markdown, status: 'proposed', createdAt: s.updatedAt };
}

/**
 * One event in a session's life. Every change to its messages goes through SessionStore.append / truncate /
 * replaceAll, and the store reports creating, forking, renaming, saving and deleting too, so one listener
 * (onMutation) can keep a complete record of what the model saw.
 */
export type SessionMutation =
  /** `index` is where the message now sits in session.messages */
  | { kind: 'append'; message: Msg; index: number }
  /** Messages from `length` on were removed (a rewind); `removed` holds them */
  | { kind: 'truncate'; length: number; removed: Msg[] }
  /** reason: 'compaction' | 'prune' | 'recovery' | … ; `removed` are the messages that were replaced */
  | { kind: 'replace'; messages: Msg[]; removed: Msg[]; reason: string }
  /** The session file was written with this many messages */
  | { kind: 'save'; messages: number }
  | { kind: 'create' }
  /** Fires on the new session: the source's id and how many messages it was seeded with */
  | { kind: 'fork'; from: string; seedLength: number }
  | { kind: 'rename'; title: string }
  | { kind: 'model'; model: SessionModel }
  | { kind: 'mode'; mode: PermissionMode }
  /** Fires before the session's file is removed */
  | { kind: 'delete' };

export interface CreateSessionOptions {
  cwd?: string;
  folders?: string[];
  parentId?: string;
  origin?: SessionOrigin;
  title?: string;
  /** The model it has from the start (a sub-session's: its parent's) */
  model?: SessionModel;
  /** The permission mode it has from the start (a sub-session's) */
  mode?: PermissionMode;
  agent?: SessionAgent;
  /** The step of a flow it does */
  flow?: Session['flow'];
}

/** What note() keeps, beside <id>.json */
export const NOTES = '.changes.jsonl';

export class SessionStore {
  private sessions = new Map<string, Session>();
  private mutationListeners = new Set<(session: Session, op: SessionMutation) => void>();
  /** Sessions with notes beside their file (note) */
  private noted = new Set<string>();
  /** Those whose last save failed (unsaved.ts) */
  private readonly unsaved: Unsaved;

  /** Where copies of large files go that a session changed (workspace/copies.ts); unset: none are made */
  readonly copies?: string;

  constructor(private readonly dir: string, opts: { saveAgainMs?: number; copies?: boolean } = {}) {
    if (opts.copies) this.copies = path.join(dir, 'copies');
    this.unsaved = new Unsaved((s) => this.save(s, false), opts.saveAgainMs);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of fs.readdirSync(dir)) {
      // What a crash left between a write and its rename never became the session's file
      if (file.includes('.json.tmp-')) fs.rmSync(path.join(dir, file), { force: true });
      if (file.endsWith(NOTES)) this.noted.add(file.slice(0, -NOTES.length));
      if (!file.endsWith('.json')) continue;
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Session;
        if (!s?.id || !Array.isArray(s.messages)) continue;
        countSeed(s);
        this.sessions.set(s.id, s);
      } catch (err) {
        console.warn(`[sessions] could not read ${file}:`, err);
      }
    }
  }

  /** The JSON file a session is saved in (whether or not it has been written yet). */
  file(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  /** Adds a line to what is kept beside the session's file until that is next written: a crash loses the rest of a run, not this. */
  note(id: string, line: object): void {
    if (!this.sessions.has(id)) return;
    fs.appendFileSync(path.join(this.dir, id + NOTES), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    this.noted.add(id);
  }

  /** The lines note() kept, oldest first (a crash can tear the last one) */
  notes(id: string): unknown[] {
    if (!this.noted.has(id)) return [];
    return fs.readFileSync(path.join(this.dir, id + NOTES), 'utf8').split('\n').flatMap((l) => {
      try {
        return l ? [JSON.parse(l) as unknown] : [];
      } catch {
        return [];
      }
    });
  }

  /** The session's file holds what its notes say, or there is no such session */
  private dropNotes(id: string): void {
    if (this.noted.delete(id)) fs.rmSync(path.join(this.dir, id + NOTES), { force: true });
  }

  /** Drops the notes no session came back for */
  dropLostNotes(): void {
    for (const id of [...this.noted]) if (!this.sessions.has(id)) this.dropNotes(id);
  }

  /** The sessions with messages, newest first. `drafts`: those with nothing but a draft too */
  list(drafts = false): SessionMeta[] {
    return [...this.sessions.values()].filter((s) => s.messages.length > 0 || (drafts && s.drafted !== undefined)).sort((a, b) => b.updatedAt - a.updatedAt).map(toMeta);
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  /** Every session held, empty ones too (list() leaves those out), in no order. */
  all(): Session[] {
    return [...this.sessions.values()];
  }

  /** New empty session. It is only written to disk once it has messages or a draft. */
  create(opts: CreateSessionOptions = {}): Session {
    const now = Date.now();
    const s: Session = { id: randomUUID(), title: NEW_TITLE, createdAt: now, updatedAt: now, messages: [] };
    if (opts.cwd) s.cwd = opts.cwd;
    if (opts.folders?.length) s.folders = opts.folders;
    if (opts.parentId) s.parentId = opts.parentId;
    if (opts.origin) s.origin = opts.origin;
    if (opts.model) s.model = { ...opts.model };
    if (opts.mode) s.mode = opts.mode;
    if (opts.agent) s.agent = structuredClone(opts.agent);
    if (opts.flow) s.flow = { ...opts.flow };
    const title = opts.title ? clip(opts.title.replace(/\s+/g, ' ').trim(), MAX_TITLE).trim() : '';
    if (title) {
      s.title = title;
      s.titleLocked = true;
    }
    this.sessions.set(s.id, s);
    this.notify(s, { kind: 'create' });
    return s;
  }

  // ---------- Message mutations: the only way session.messages changes ----------

  /** Adds a message at the end of the conversation. */
  append(s: Session, message: Msg): void {
    // When the user answered a question card: the export says it, as it does for a plan
    if (message.role === 'tool' && typeof message.content === 'string' && message.content.startsWith('The user answered your question')) (message as unknown as Record<string, unknown>)[WRITTEN_AT] = Date.now();
    s.messages.push(message);
    this.notify(s, { kind: 'append', message, index: s.messages.length - 1 });
  }

  /** Drops the messages from `length` on. */
  truncate(s: Session, length: number): void {
    const at = Math.max(0, Math.min(s.messages.length, Math.floor(length)));
    if (at >= s.messages.length) return;
    const removed = s.messages.splice(at);
    if (s.seedLength !== undefined) s.seedLength = Math.min(s.seedLength, at);
    this.notify(s, { kind: 'truncate', length: at, removed });
  }

  /** Replaces the whole conversation; `reason` says why (e.g. 'compaction'). */
  replaceAll(s: Session, messages: Msg[], reason: string): void {
    const removed = s.messages.splice(0, s.messages.length, ...messages);
    this.notify(s, { kind: 'replace', messages: [...messages], removed, reason });
  }

  /** Called for every mutation of any session, right after it happened (a delete: right before the file goes). */
  onMutation(cb: (session: Session, op: SessionMutation) => void): () => void {
    this.mutationListeners.add(cb);
    return () => this.mutationListeners.delete(cb);
  }

  private notify(s: Session, op: SessionMutation): void {
    for (const cb of [...this.mutationListeners]) {
      try {
        cb(s, op);
      } catch (err) {
        console.warn('[sessions] a mutation listener failed:', err);
      }
    }
  }

  /** Copy of a session, including its full history, that continues independently. */
  fork(id: string): Session {
    const src = this.sessions.get(id);
    if (!src) throw new Error(`No session ${id}`);
    const now = Date.now();
    const s: Session = {
      id: randomUUID(),
      title: src.title === NEW_TITLE ? NEW_TITLE : `${src.title} (fork)`,
      createdAt: now,
      updatedAt: now,
      forkedFrom: src.id,
      cwd: src.cwd,
      folders: src.folders,
      model: src.model ? { ...src.model } : undefined,
      mode: src.mode,
      agent: src.agent ? structuredClone(src.agent) : undefined,
      origin: 'fork',
      titleLocked: src.titleLocked,
      messages: structuredClone(src.messages),
      plans: src.plans ? structuredClone(src.plans) : undefined,
      changes: src.changes ? forked(src.changes) : undefined,
      byCommand: src.byCommand && [...src.byCommand],
      fileChanges: src.fileChanges ? { ...src.fileChanges } : undefined,
      compactions: src.compactions?.map((c) => ({ ...structuredClone(c), seeded: c.folded.length })),
      lastPrompt: src.lastPrompt ? { ...src.lastPrompt } : undefined,
      prunedResults: src.prunedResults ? [...src.prunedResults] : undefined,
      turns: src.turns ? structuredClone(src.turns) : undefined,
      tasks: src.tasks ? structuredClone(src.tasks) : undefined,
      toolGroups: src.toolGroups ? [...src.toolGroups] : undefined,
      turnTimes: src.turnTimes ? { ...src.turnTimes } : undefined,
      notes: src.notes ? structuredClone(src.notes) : undefined,
      seedLength: src.messages.length,
    };
    this.sessions.set(s.id, s);
    this.notify(s, { kind: 'fork', from: src.id, seedLength: src.messages.length });
    if (s.messages.length) this.save(s);
    return s;
  }

  /**
   * Takes in a session that was not loaded from this store's folder (brought back from the trash, or rebuilt from
   * its history log) and writes it. Refused when a session with that id exists.
   */
  adopt(s: Session): Session {
    if (!s?.id || !Array.isArray(s.messages)) throw new Error('Not a session.');
    if (this.sessions.has(s.id)) throw new Error(`A session ${s.id} already exists.`);
    countSeed(s);
    this.sessions.set(s.id, s);
    this.save(s, false);
    return s;
  }

  delete(id: string): void {
    const s = this.sessions.get(id);
    if (s) this.notify(s, { kind: 'delete' });
    this.sessions.delete(id);
    this.unsaved.forget(id);
    fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
    this.dropNotes(id);
  }

  /**
   * Sets a user-chosen title and locks it so neither save() nor title generation replaces it.
   * Mutates the stored Session object, which is the same object the agent holds for the current session.
   */
  rename(id: string, title: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`No session ${id}`);
    const clean = clip(String(title ?? '').replace(/\s+/g, ' ').trim(), MAX_TITLE).trim();
    if (!clean) throw new Error('A session title cannot be empty.');
    s.title = clean;
    s.titleLocked = true;
    this.notify(s, { kind: 'rename', title: clean });
    this.save(s, false);
    return s;
  }

  /** Gives a session a model of its own (Session.model); it is on disk with the session's next save. */
  setModel(s: Session, model: SessionModel): void {
    s.model = { ...model };
    this.notify(s, { kind: 'model', model: s.model });
  }

  /** The first words of the session's draft (undefined: it has none). One without messages is kept for as long as it has a draft. */
  setDrafted(s: Session, line: string | undefined): void {
    if (line === undefined) delete s.drafted;
    else s.drafted = line;
    this.keep(s, line !== undefined);
  }

  /** A session without messages has a file only while something of it waits to be sent: a draft, or a message still with a hook. */
  keep(s: Session, waits: boolean): void {
    if (s.messages.length || !this.sessions.has(s.id)) return;
    if (waits) this.save(s, false, true);
    else if (s.drafted === undefined) {
      this.unsaved.forget(s.id);
      fs.rmSync(this.file(s.id), { force: true });
    }
  }

  /** Gives a session a permission mode of its own (Session.mode); it is on disk with the session's next save. */
  setMode(s: Session, mode: PermissionMode): void {
    s.mode = mode;
    this.notify(s, { kind: 'mode', mode });
  }

  /**
   * Writes the session to disk. `touch` bumps updatedAt (the sidebar's sort key); renames pass false. Never throws: one
   * that cannot be written is told (onSaved) and written again later. `empty`: also without a message or a draft (keep).
   */
  save(s: Session, touch = true, empty = false): void {
    // A session deleted while something still held its object (a run that was stopped and is ending) stays deleted.
    if (!this.sessions.has(s.id)) return;
    if (touch) s.updatedAt = Date.now();
    if (!s.titleLocked && s.title === NEW_TITLE) {
      const first = (s.compactions?.[0]?.folded ?? s.messages).find((m) => m.role === 'user' && !isSyntheticUser(m));
      if (first) {
        const text = displayText(first.content).replace(/\s+/g, ' ').trim();
        if (text) s.title = text.length > 48 ? text.slice(0, 47) + '…' : text;
      }
    }
    if (!s.messages.length && s.drafted === undefined && !empty) return;
    try {
      writeJsonAtomic(this.file(s.id), s);
    } catch (err) {
      return this.unsaved.failed(s, err);
    }
    // (what the notes hold is in the file now; a save that failed keeps them)
    this.dropNotes(s.id);
    this.unsaved.written(s);
    if (s.messages.length) this.notify(s, { kind: 'save', messages: s.messages.length });
  }

  /** Called when a session could not be saved (once, with why) and when it is on disk again (null). */
  onSaved(cb: SavedListener): () => void {
    return this.unsaved.on(cb);
  }

  /** Tries the sessions that could not be saved once more, before the app quits. */
  saveUnsaved(): void {
    this.unsaved.saveAll();
  }
}
