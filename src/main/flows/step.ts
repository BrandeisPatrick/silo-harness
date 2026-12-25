// One step at work: its session, what is said to it, and how it ends. An agent's step ends when it called finish_step
// and its run is over; a turn that ends without it is reminded twice, then the step is stuck. A command's step is one
// call of the shell tool, made without a model, under the same rules, card and sandbox as any command.

import type { FlowAccess, FlowStep } from '../../shared/flows';
import type { AgentEvent, PermissionMode, SessionAgent, SessionModel } from '../../shared/types';
import { overLimit } from '../agent';
import type { App, Disposer, SubagentsService } from '../app';
import { narrower } from '../permissions';
import { summarize } from '../providers';
import { firstMessage, type Message, nextMessage, reminder } from './brief';
import { FINISH, finishTool } from './finish';
import type { Out } from './journal';
import { clip } from './material';
import type { RunState, StepState, Unit } from './state';

/** A turn that ends without a result is reminded this often */
const REMINDERS = 2;
/** The longest the shell tool lets a command run */
const COMMAND_MS = 600_000;

export interface StepHost {
  /** Writes down what was handed over; throws when it cannot */
  hand(out: Out): void;
  /** Its session is done with it. `why`: it ended in an error */
  over(end: { why?: string }): void;
  /** The user stopped it, in its session */
  stopped(): void;
  /** It used up what the user lets a request cost (`limits` in settings.json). `spent`: how much that was */
  dear(spent: string): void;
  /** Whether it may go on: at a limit it is not reminded */
  mayGoOn(): boolean;
}

/** What a session for a step is made with, worked out before it is made (an agent's model is looked up) */
export interface Made {
  agent?: SessionAgent;
  model?: SessionModel;
  /** The permission mode its agent's file asks for */
  asks?: PermissionMode;
}

/** '<provider>:<model>' */
export function modelOfSpec(spec: string): SessionModel {
  const at = spec.indexOf(':');
  return { provider: spec.slice(0, at), model: spec.slice(at + 1) };
}

/** Whether it judges another step's work: what it says decides if the run goes on or back */
export const isCheck = (state: RunState, s: StepState): boolean => state.flow.steps[s.top].back !== undefined;

/** The agent and the model of a step. Throws an Error that says why it cannot start. */
export async function prepareStep(app: App, step: FlowStep, from: { sessionId?: string; cwd: string; model?: string }): Promise<Made & { notes?: string[] }> {
  const spec = step.model ?? from.model;
  const own = spec ? modelOfSpec(spec) : undefined;
  if (step.agent) {
    const agents = app.service<SubagentsService>('subagents');
    if (!agents) throw new Error('Custom agents are not available here.');
    const ready = await agents.prepare(from.sessionId ?? '', from.cwd, step.agent);
    return { agent: ready.agent, model: own ?? ready.model, ...(ready.mode ? { asks: ready.mode.mode } : {}), notes: own ? [] : ready.notes };
  }
  const model = own ?? (from.sessionId ? app.store.get(from.sessionId)?.model : undefined);
  return model ? { model } : {};
}

/**
 * What the step's session may do, and in which permission mode: that of the run, which an agent's file can narrow and
 * never widen. A file that says plan is of an agent that only looks. In a step nobody waits for a plan, so there it
 * looks, whatever the step may do, and hands over what it found.
 */
export function worksIn(run: PermissionMode, may: FlowAccess, asks?: PermissionMode): { mode: PermissionMode; may: FlowAccess } {
  return asks === 'plan' ? { mode: narrower(run, 'ask'), may: 'look' } : { mode: asks ? narrower(run, asks) : run, may };
}

function titleOf(state: RunState, s: StepState, unit: Unit): string {
  const of = [unit.label ? clip(unit.label, 40) : '', s.round > 1 ? `round ${s.round}` : ''].filter(Boolean).join(', ');
  return `${state.flow.name}: ${s.step.name}${of ? ` (${of})` : ''}`;
}

/** The session this part of the step goes on in, if there is one still */
export const sessionFor = (app: App, unit: Unit): string | undefined => (unit.session && app.store.get(unit.session)?.messages.length ? unit.session : undefined);

export class StepAtWork {
  /** It has handed over; its session is still ending */
  handed = false;
  private reminded = 0;
  private error = '';
  private dropped = false;
  private takeBack: Disposer | null = null;
  private readonly forgotten: { tokens: number; usd: number };

  /** `session`: the one it goes on in (sessionFor), or a new one */
  constructor(
    private readonly app: App,
    private readonly state: RunState,
    readonly step: StepState,
    readonly unit: Unit,
    readonly session: string,
    private readonly goesOn: boolean,
    private readonly host: StepHost,
  ) {
    // The session's own total is on the disk as of its last save, so an app that was killed forgot some of it; the
    // journal has every call
    const told = state.spent.get(session);
    const has = this.total();
    this.forgotten = { tokens: Math.max(0, (told?.tokens ?? 0) - has.tokens), usd: Math.max(0, (told?.usd ?? 0) - (has.usd ?? 0)) };
  }

  static newSession(app: App, state: RunState, s: StepState, unit: Unit, made: Made, run: PermissionMode): string {
    const { step } = s;
    const { mode, may } = worksIn(run, step.may, made.asks);
    return app.runtime.create({
      cwd: state.cwd,
      origin: 'flow',
      title: titleOf(state, s, unit),
      flow: { run: state.id, step: step.name, may },
      mode,
      ...(state.sessionId && app.store.get(state.sessionId) ? { parentId: state.sessionId } : {}),
      ...(made.agent ? { agent: made.agent } : {}),
      ...(made.model ? { model: made.model } : {}),
    }).id;
  }

  /** Sends it to work. An error: it did not start. */
  start(): string | null {
    const { step } = this.step;
    if (step.kind === 'command') {
      return this.say({ text: `[Flow "${this.state.flow.name}", step "${step.name}"]\n\nRuns \`${step.command}\`` }, { call: { name: 'bash', args: { command: step.command, description: clip(`${this.state.flow.name}: ${step.name}`, 80), timeout_ms: COMMAND_MS } } });
    }
    const check = isCheck(this.state, this.step);
    this.takeBack = this.app.runtime.handTool(this.session, finishTool(step, check, (out) => {
      if (this.dropped) throw new Error('The run was stopped.');
      this.host.hand(out);
      this.handed = true;
    }));
    return this.say(this.goesOn ? nextMessage(this.state, this.step, this.unit, check) : firstMessage(this.state, this.step, this.unit, check));
  }

  /** `goesOn`: it is part of the request before it, and what that cost counts (agent/spending.ts) */
  private say(m: Message, { call, goesOn }: { call?: { name: string; args: Record<string, unknown> }; goesOn?: true } = {}): string | null {
    const r = this.app.runtime.send(this.session, m.text, [], { origin: 'flow', from: `flow ${this.state.flow.name}`, ...(m.blocks ? { blocks: m.blocks } : {}), ...(call ? { call } : {}), ...(goesOn ? { goesOn } : {}) });
    return r.ok ? null : (r.error ?? 'Its session could not start.');
  }

  /** What it has cost so far, its checks and its title included */
  spent(): { tokens: number; usd?: number } {
    const { tokens, usd } = this.total();
    return { tokens: tokens + this.forgotten.tokens, ...(usd === undefined ? {} : { usd: usd + this.forgotten.usd }) };
  }

  private total(): { tokens: number; usd?: number } {
    const c = summarize(this.app.store.get(this.session)?.cost, this.app.config().prices);
    return { tokens: c.input + c.cacheRead + c.cacheWrite + c.output, ...(c.usd === undefined ? {} : { usd: c.usd }) };
  }

  onEvent(ev: AgentEvent): void {
    if (this.dropped) return;
    if (ev.type === 'error' && ev.kind !== 'notice') this.error = ev.message;
    if (ev.type === 'run_start') this.error = '';
    if (ev.type !== 'run_end' || ev.continued) return;
    if (this.step.step.kind === 'command') return this.commandOver(ev.reason);
    if (this.handed) return this.over({});
    if (ev.reason === 'aborted') return this.host.stopped();
    if (ev.reason === 'error') return this.over({ why: this.error || 'It gave no reason.' });
    // (a reminder would be stopped at once, and a new request would have as much again: that is for the user to say)
    if (ev.reason === 'max_spend') return this.host.dear(overLimit(this.app.store.get(this.session)!, this.app.configIn(this.state.cwd)) ?? '');
    if (!this.host.mayGoOn()) return;
    if (this.reminded >= REMINDERS) {
      const last = clip(ev.text ?? '', 400);
      return this.giveUp(`It ended its turn ${REMINDERS + 1} times without handing over a result.${ev.hook ? ` A hook stopped it: ${ev.hook}.` : ''}${last ? ` Its last words: ${last}` : ''}`);
    }
    this.reminded++;
    // (after everybody has heard that the run is over)
    setImmediate(() => {
      if (this.dropped || !this.host.mayGoOn()) return;
      const bad = this.say(reminder(this.state, this.step, this.unit, isCheck(this.state, this.step)), { goesOn: true });
      if (bad) this.over({ why: bad });
    });
  }

  private commandOver(reason: string): void {
    const { command } = this.step.step;
    const said = this.app.store.get(this.session)?.messages.filter((m) => m.role === 'tool').pop()?.content;
    const text = typeof said === 'string' ? said : '';
    const code = [...text.matchAll(/\[exit code: ([^\]\n]*)\]/g)].pop()?.[1];
    if (reason === 'aborted' || code === 'stopped by the user') return this.host.stopped();
    if (reason === 'error' && code === undefined) return this.over({ why: this.error || 'It gave no reason.' });
    // Not allowed, or it is a sign-in that waits for the user: nothing was tried, so nothing goes back to be put right
    if (code === undefined) return this.giveUp(`\`${command}\` did not run. ${text}`.trim());
    // (one that ran out of time has a word there, not a number)
    const exit = /^\d+$/.test(code) ? Number(code) : undefined;
    const good = exit === 0;
    this.handOver({ text, ...(exit === undefined ? {} : { exit }), ...(isCheck(this.state, this.step) ? { approved: good } : good ? {} : { stuck: true as const }) });
  }

  private giveUp(text: string): void {
    this.handOver({ text, stuck: true });
  }

  private handOver(out: Out): void {
    try {
      this.host.hand(out);
    } catch {
      return; // the run has said so, and stands still
    }
    this.over({});
  }

  private over(end: { why?: string }): void {
    this.leave();
    this.host.over(end);
  }

  private leave(): void {
    this.dropped = true;
    this.takeBack?.();
    this.takeBack = null;
  }

  /** The run no longer wants it: it is stopped, and nothing more is heard from it */
  drop(stop: boolean): void {
    this.leave();
    if (stop) this.app.runtime.stop(this.session);
  }
}

/** The one call that may still go through at a limit: the result is worth more than the few tokens */
export const handsOver = (ev: AgentEvent): boolean => ev.type === 'tool_start' && ev.name === FINISH;
