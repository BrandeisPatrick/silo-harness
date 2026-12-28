// A session's goal (/goal): "keep working until this holds". Each time the agent ends a turn, a check reads the
// transcript (goal-check.ts), or the command the user named says it with its exit code (goal-command.ts). Not met yet: what is missing goes to the agent as a message and the same run goes on, so
// a Stop ends all of it and nothing counts as finished in between. It never changes what the agent may do: the
// permission mode, the approval cards and the hooks stay as they are.
//
// The run goes on for the goal until the goal is met, cannot be met or its own limit is reached; until only the user
// can say how to go on; or until the brakes below pause it. A paused goal goes on with the user's next message.

import type { AgentEvent, AppConfig, MessageOrigin, QueuedMessage, SessionGoal } from '../../shared/types';
import type { SubagentsService } from '../app';
import { callSource, type CallInfo, type CallSource, errorMessage, type Usage } from '../providers';
import { type Session, type SessionStore, toMeta } from '../sessions';
import type { Skill } from '../workspace';
import type { AgentOptions, SendOptions } from './agent';
import { type DecisionHost, goalHooks } from './decision-hooks';
import { checkGoal } from './goal-check';
import type { CommandVerdict } from './goal-command';

export const MAX_GOAL_CHARS = 4000;
/** goalMaxChecks: how many checks may send the agent back to work before the user has to say so again */
export const DEFAULT_GOAL_CHECKS = 25;
/** This many turns in a row without a tool call and without the goal met: the agent only talks, so it is paused */
const MAX_IDLE_TURNS = 3;
/** The goal is repeated in each message for the agent up to here (all of it is in the session's context note) */
const MESSAGE_GOAL_CHARS = 1000;

/** Messages that are the user's: they resume a paused goal and put away one that is over. */
const FROM_USER: ReadonlySet<MessageOrigin> = new Set(['user', 'queue', 'remote', 'command', 'goal']);

export interface GoalHost extends Pick<DecisionHost, 'hasHooks' | 'fireHook'> {
  session: Session;
  sendingNow: QueuedMessage | null;
  hookStop: string | null;
  queued: QueuedMessage[];
  readonly store: SessionStore;
  readonly emit: (ev: AgentEvent) => void;
  readonly opts: AgentOptions;
  readonly getConfig: () => AppConfig;
  sessionConfig(): AppConfig;
  enqueue(text: string, attachments?: [], opts?: SendOptions): QueuedMessage;
  drainQueue(skills: Skill[]): Promise<boolean>;
  charge(src: CallSource | null, usage: Usage, info: CallInfo): void;
  /** Runs the goal's command, when it has one */
  goalCommand(goal: SessionGoal): Promise<CommandVerdict>;
}

/** A new goal. It begins as its message reaches the agent, so until then it is paused with nothing said about why. */
export function newGoal(condition: string, now = Date.now(), check?: string): SessionGoal {
  return { condition, ...(check ? { check } : {}), state: 'paused', setAt: now, checks: 0 };
}

export function goalOver(goal: SessionGoal): boolean {
  return goal.state === 'met' || goal.state === 'impossible' || goal.state === 'limit';
}

/** The session's context note while its goal is worked on: what is in the note stays through a compaction. */
export function goalPrompt(goal: SessionGoal | undefined): string {
  if (goal?.state !== 'active') return '';
  const inert = (s: string) => s.replace(/<\/(goal|check)>/gi, '<\\/$1>');
  if (goal.check) {
    return [
      '## Goal',
      "The user gave this session a goal, and a command that says whether it holds. When you end a turn, the app runs the command in the session's folder: with exit code 0 the goal is met, else it sends you back to work with the end of what the command printed.",
      `<goal>\n${inert(goal.condition)}\n</goal>`,
      `<check>\n${inert(goal.check)}\n</check>`,
      'Work until it holds: do not stop to report progress or to ask whether to go on. Make the command pass by doing what the goal asks, never by changing what the command checks. ' +
        'It gives you no more permission than you had. When it cannot be met, or only the user can decide how to go on, say so plainly and end the turn.',
    ].join('\n');
  }
  return [
    '## Goal',
    'The user gave this session a goal. When you end a turn, the app reads the transcript and, until the goal holds, sends you back to work with what is missing.',
    `<goal>\n${inert(goal.condition)}\n</goal>`,
    'Work until it holds: do not stop to report progress or to ask whether to go on. Before you end a turn, run what shows that it holds (the tests, the command, a look at the file) after your last change, since the app counts what your tools returned and not what you say. ' +
      'It gives you no more permission than you had. When it cannot be met, or only the user can decide how to go on, say so plainly and end the turn.',
  ].join('\n');
}

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max).trimEnd()}… (the rest is in the session context)` : s);

/** What the agent reads when a check says "not yet" (the window shows its second line: renderer/transcript/origin.ts). */
export function goalMessage(goal: SessionGoal, reason: string): string {
  return [
    `[Goal check ${goal.checks}. Sent by the app, not typed by the user.]\nNot met yet: ${reason || 'the transcript does not show that it holds.'}`,
    `Keep working until the goal holds. In the user's words it is:\n${clip(goal.condition, MESSAGE_GOAL_CHARS)}`,
  ].join('\n\n');
}

/** What the agent reads when the user resumes a paused goal without a message of their own. */
export function resumeMessage(goal: SessionGoal): string {
  return `[Goal resumed. The user pressed Resume; the text is the app's.]\nGo on with the goal.\n\nKeep working until the goal holds. In the user's words it is:\n${clip(goal.condition, MESSAGE_GOAL_CHARS)}`;
}

/** Whether the agent called a tool since the newest user message. */
function usedTools(s: Session): boolean {
  const at = s.turns?.at(-1)?.at ?? 0;
  return s.messages.slice(at).some((m) => m.role === 'tool');
}

/** What the agent said last */
function lastWords(s: Session): string {
  const last = s.messages.filter((m) => m.role === 'assistant').at(-1)?.content;
  return typeof last === 'string' ? last : '';
}

/** The goal of a session changed: kept with the session, and the window and the phone are told. */
export function goalChanged(store: SessionStore, session: Session, emit: (ev: AgentEvent) => void): void {
  // (a session is on disk from its first message on)
  if (session.messages.length) store.save(session, false);
  emit({ type: 'session_changed', session: toMeta(session) });
}

/** Pauses the goal of an idle session: what it waited for will not come. */
export function pauseGoal(store: SessionStore, session: Session, why: string, emit: (ev: AgentEvent) => void): void {
  if (session.goal?.state !== 'active') return;
  Object.assign(session.goal, { state: 'paused', paused: why, waiting: undefined });
  goalChanged(store, session, emit);
}

/** One per agent: the goal of its session across runs. */
export class GoalKeeper {
  /** Checks that sent the agent back to work since the user last wrote */
  private sentBack = 0;
  /** Turns in a row that ended without a tool call */
  private idle = 0;
  /** The check's own message is on its way into the conversation */
  private sending = false;

  constructor(private readonly host: GoalHost) {}

  /** A user-role message enters the conversation, at the start of a run or during one. */
  turnStarted(origin: MessageOrigin): void {
    const { session } = this.host;
    const goal = session.goal;
    if (!goal || this.sending) return;
    if (FROM_USER.has(origin)) {
      this.sentBack = 0;
      this.idle = 0;
      if (goalOver(goal)) delete session.goal;
      else {
        goal.state = 'active';
        delete goal.paused;
      }
    } else if (!goal.waiting) return;
    delete goal.waiting;
    this.changed();
  }

  /**
   * The agent ended a turn (or used up its model calls): what comes of it. `go`: the run goes on, with a message in the
   * conversation; `met`: it holds; `end`: there is no goal at work here, or the run ends without it. A message that came
   * in during the check is the caller's to deliver.
   */
  async turnEnded(signal: AbortSignal, skills: Skill[]): Promise<'go' | 'met' | 'end'> {
    const { host } = this;
    const { session } = host;
    const goal = session.goal;
    if (goal?.state !== 'active') return 'end';
    const cfg = host.sessionConfig();
    // Nothing gets done in Plan mode, and what its sub-sessions do comes in as a message that starts the next run
    if (host.getConfig().permissionMode === 'plan') return this.wait(goal, 'plan');
    if (this.childrenRunning()) return this.wait(goal, 'sessions');
    const idle = usedTools(session) ? 0 : this.idle + 1;

    host.emit({ type: 'hook_status', text: goal.check ? `Checking the goal: ${goal.check.replace(/\s+/g, ' ').slice(0, 80)}` : 'Checking the goal…' });
    let verdict: CommandVerdict;
    try {
      const progress = { turns: goal.checks + 1, minutes: Math.floor((Date.now() - goal.setAt) / 60_000) };
      const read = () => checkGoal(cfg, goal, progress, session.messages, signal, (on, usage, ms) => host.charge(callSource(on), usage, { for: 'goal', ms }));
      // The hooks (GoalCheck) decide in the model's place; a command that failed has said it, one that passed they may still overrule
      const ran = goal.check ? await host.goalCommand(goal) : null;
      const open = !ran || ('decision' in ran && ran.decision === 'met');
      verdict = (open && !signal.aborted && (await goalHooks(host, goal, lastWords(session), signal))) || ran || (await read());
    } catch (err) {
      if (signal.aborted) return 'end';
      return this.pause(goal, `The goal could not be checked. ${errorMessage(err)}`);
    } finally {
      host.emit({ type: 'hook_status', text: null });
    }
    if (signal.aborted || host.hookStop) return 'end';
    // Cleared or replaced while the check ran: its answer is about a goal that is gone
    if (session.goal !== goal) return 'end';
    if ('pause' in verdict) return this.pause(goal, verdict.pause);
    goal.checks++;
    goal.reason = verdict.reason;
    if (verdict.decision === 'met' || verdict.decision === 'impossible' || verdict.decision === 'limit') {
      goal.state = verdict.decision;
      goal.endedAt = Date.now();
      this.changed();
      return verdict.decision === 'met' ? 'met' : 'end';
    }
    // What came in during the check goes first; the goal is checked again after it
    if (host.queued.length) {
      this.changed();
      return 'end';
    }
    if (verdict.decision === 'user') return this.pause(goal, 'It needs you.');
    this.idle = idle;
    if (idle >= MAX_IDLE_TURNS) return this.pause(goal, `The agent ended ${MAX_IDLE_TURNS} turns in a row without doing anything.`);
    const most = cfg.goalMaxChecks ?? DEFAULT_GOAL_CHECKS;
    if (this.sentBack >= most) return this.pause(goal, `It was sent back to work ${most} time${most === 1 ? '' : 's'} since your last message.`);
    this.sentBack++;
    this.changed();
    this.sending = true;
    try {
      host.enqueue(goalMessage(goal, 'output' in verdict && verdict.output ? verdict.output : verdict.reason), [], { origin: 'goal' });
      const sent = await host.drainQueue(skills);
      if (signal.aborted) return 'end';
      if (!sent) return this.pause(goal, 'A hook held back the message that sends the agent on.');
    } finally {
      this.sending = false;
    }
    return host.hookStop ? 'end' : 'go';
  }

  /** The run is over: a goal still at work is paused, unless something it waits for starts the next run. */
  runEnded(reason: Extract<AgentEvent, { type: 'run_end' }>['reason']): void {
    const goal = this.host.session.goal;
    if (goal?.state !== 'active' || goal.waiting || this.host.sendingNow) return;
    if (reason === 'plan') return void this.wait(goal, 'plan');
    const why: Partial<Record<typeof reason, string>> = {
      aborted: 'Stopped.',
      error: 'The run ended with an error.',
      loop: 'The agent made the same call again and again.',
      max_spend: 'The spending limit was reached.',
    };
    this.pause(goal, why[reason] ?? (this.host.hookStop ? 'A hook stopped the run.' : 'The run ended.'));
  }

  private pause(goal: SessionGoal, why: string): 'end' {
    goal.state = 'paused';
    goal.paused = why;
    this.changed();
    return 'end';
  }

  private wait(goal: SessionGoal, on: NonNullable<SessionGoal['waiting']>): 'end' {
    goal.waiting = on;
    this.changed();
    return 'end';
  }

  private childrenRunning(): boolean {
    const app = this.host.opts.app;
    try {
      return !!app?.service<SubagentsService>('subagents')?.related(this.host.session.id).children.some((c) => c.status?.running);
    } catch {
      return false;
    }
  }

  private changed(): void {
    goalChanged(this.host.store, this.host.session, this.host.emit);
  }
}
