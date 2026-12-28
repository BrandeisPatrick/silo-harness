import { randomUUID } from 'node:crypto';
import type { AgentEvent, AppConfig, ImageAttachment, MessageOrigin, QueuedMessage } from '../../shared/types';
import type { HookEvent } from '../../shared/hooks';
import { readRules } from '../permissions';
import { fileShown, wasRead } from '../tools';
import { expandMentions, expandSlashCommand, type Skill } from '../workspace';
import { type Msg, shownUserCount, type Session, type SessionStore, type Turn } from '../sessions';
import { userMessage } from './prompt';
import type { AgentOptions, SendOptions } from './agent';
import type { SkillUse } from './skill-use';

export interface QueueHost {
  session: Session;
  currentTurn: Turn | null;
  runStartedAt: number;
  turnClock: { at: number; startedAt: number } | null;
  running: boolean;
  readonly abortController: AbortController | null;
  readonly store: SessionStore;
  readonly emit: (ev: AgentEvent) => void;
  queued: QueuedMessage[];
  sendingNow: QueuedMessage | null;
  readonly skillUse: SkillUse;
  readonly opts: Pick<AgentOptions, 'closing'>;
  modelView(): Msg[];
  sessionConfig(): AppConfig;
  cwd(): string;
  cut(): void;
  addHookNote(event: HookEvent, lines: string[], what?: string): void;
  promptHooks(text: string, origin: MessageOrigin, from?: string): Promise<{ ok: boolean; context: string[] }>;
  startRun(userText: string, attachments: ImageAttachment[], opts: SendOptions, queuedId?: string): Promise<void>;
  emitUserMessage(text: string, images: number, origin: MessageOrigin, from?: string): void;
  stopTurnClock(): void;
  startTurn(text: string, origin?: MessageOrigin, from?: string): void;
}

/** True while the message `id` waits in this agent's queue. */
export function hasQueued(host: QueueHost, id: string): boolean {
  return host.queued.some((m) => m.id === id);
}

/** Queues a message while a run is in progress; it is handed to the model before its next turn. */
export function enqueue(host: QueueHost, text: string, attachments: ImageAttachment[] = [], opts: SendOptions = {}): QueuedMessage {
  if (!host.running) throw new Error('No run is in progress; send the message normally.');
  const m: QueuedMessage = { id: randomUUID(), text, attachments, createdAt: Date.now() };
  if (opts.origin && opts.origin !== 'queue' && opts.origin !== 'user') m.origin = opts.origin;
  if (opts.from) m.from = opts.from;
  host.queued.push(m);
  return m;
}

export function unqueue(host: QueueHost, id: string): boolean {
  const i = host.queued.findIndex((m) => m.id === id);
  if (i < 0) return false;
  host.queued.splice(i, 1);
  return true;
}

export function queue(host: QueueHost): QueuedMessage[] {
  return host.queued.map((m) => ({ ...m, attachments: [...m.attachments] }));
}

/** A message as the model gets it: the files it mentions with @ and the skill it runs with /, filled in. */
export function messageFor(host: Pick<QueueHost, 'session' | 'skillUse' | 'modelView' | 'sessionConfig'>, text: string, cwd: string, skills: Skill[]): string {
  const { content, whole, mentions, given } = expandMentions(text, cwd, host.session.folders, readRules(host.sessionConfig(), cwd));
  for (const file of whole) void fileShown(host.session.id, file);
  for (const { file, data, part } of given) wasRead(host.session.id, file, data, { as: 'attached', part });
  const run = expandSlashCommand(content, skills);
  if (run.skill) host.skillUse.loaded(run.skill);
  // The skills that are for a file it mentions (`paths`)
  const notes = mentions.map((m) => host.skillUse.noteFor(m, skills, cwd, () => host.modelView())).filter(Boolean);
  return [run.content, ...notes].join('\n\n');
}

/**
 * Moves queued messages into the conversation (in order), each past the UserPromptSubmit hooks. Returns true when
 * any was delivered. A Stop during a hook leaves that message and those behind it in the queue.
 */
export async function drainQueue(host: QueueHost, skills: Skill[]): Promise<boolean> {
  if (!host.queued.length) return false;
  const batch = host.queued.splice(0);
  const cwd = host.cwd();
  let delivered = false;
  for (const m of batch) {
    const accepted = await host.promptHooks(m.text, m.origin ?? 'queue', m.from);
    if (host.abortController?.signal.aborted) {
      host.queued.unshift(...batch.slice(batch.indexOf(m)));
      break;
    }
    if (!accepted.ok) {
      host.emit({ type: 'queue_dropped', id: m.id });
      continue;
    }
    const content = messageFor(host, m.text, cwd, skills);
    const origin = m.origin ?? 'queue';
    host.startTurn(m.text, origin, m.from);
    host.store.append(host.session, userMessage(content, m.attachments));
    host.addHookNote('UserPromptSubmit', accepted.context);
    host.emit({ type: 'queue_delivered', id: m.id });
    host.emitUserMessage(m.text, m.attachments.length, origin, m.from);
    delivered = true;
  }
  return delivered;
}

/**
 * "Send now" on the queued message `id`: cuts the current step short exactly as a Stop does (a running command is
 * stopped, a waiting card closes as interrupted, a retry wait ends) and, when the run has ended (its tail repaired
 * and saved), starts the next run with this message. The rest of the queue stays queued. False when the message is
 * not queued here any more, or another message is already on its way this way. A Stop until then takes it back
 * (takeBack): the run ends and nothing follows.
 */
export function sendNow(host: QueueHost, id: string): boolean {
  if (!host.running || host.sendingNow) return false;
  const i = host.queued.findIndex((m) => m.id === id);
  if (i < 0) return false;
  host.sendingNow = host.queued.splice(i, 1)[0];
  host.cut();
  return true;
}

/** The message "Send now" chose waits again, first in the queue. */
export function takeBack(host: QueueHost): void {
  const m = takeSendingNow(host);
  if (m) host.queued.unshift(m);
}

export function takeSendingNow(host: QueueHost): QueuedMessage | null {
  const m = host.sendingNow;
  host.sendingNow = null;
  // The app quits: no run starts any more, so it goes the way of the rest of the queue
  if (m && host.opts.closing?.()) host.queued.unshift(m);
  else return m;
  return null;
}

/** Starts the run of a message sent with sendNow; called while `running` is still true, so nothing comes between. */
export function continueWith(host: QueueHost, m: QueuedMessage): void {
  host.startRun(m.text, m.attachments, { origin: m.origin ?? 'queue', ...(m.from ? { from: m.from } : {}) }, m.id).catch((err: unknown) => console.error('[agent] run failed', err));
}

/** The run ended with messages still queued: hand them back to the renderer. */
export function dropQueue(host: QueueHost): void {
  const left = host.queued.splice(0);
  for (const m of left) host.emit({ type: 'queue_dropped', id: m.id });
}

/** user_message for the message just added; `turn` is its checkpoint. */
export function emitUserMessage(host: QueueHost, text: string, images: number, origin: MessageOrigin, from?: string): void {
  // The turn before (a message delivered during the run) has ended; this one starts (the run's first: when the run did)
  const first = !host.turnClock;
  host.stopTurnClock();
  host.turnClock = { at: shownUserCount(host.session) - 1, startedAt: first ? host.runStartedAt || Date.now() : Date.now() };
  const turns = host.session.turns ?? [];
  const ev: Extract<AgentEvent, { type: 'user_message' }> = { type: 'user_message', text, images, origin };
  if (turns.length) ev.turn = turns.length - 1;
  if (from) ev.from = from;
  host.emit(ev);
}

/** Records how long the turn being counted worked (Session.turnTimes; the window's "Worked for 53s"). */
export function stopTurnClock(host: QueueHost): void {
  const c = host.turnClock;
  host.turnClock = null;
  if (!c || c.at < 0) return;
  (host.session.turnTimes ??= {})[c.at] = Math.max(0, Date.now() - c.startedAt);
}

/** Opens a checkpoint for the user message about to be pushed; file changes until the next one are recorded on it. */
export function startTurn(host: QueueHost, text: string, origin: MessageOrigin = 'user', from?: string): void {
  const s = host.session;
  s.turns ??= [];
  const turn: Turn = { at: s.messages.length, createdAt: Date.now(), text, files: {} };
  if (origin !== 'user') turn.origin = origin;
  if (from) turn.from = from;
  if (s.tasks?.length) turn.tasks = structuredClone(s.tasks);
  s.turns.push(turn);
  host.currentTurn = turn;
}
