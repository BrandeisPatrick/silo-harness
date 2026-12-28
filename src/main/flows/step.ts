// One step at work: its session, what is said to it, and how it ends. An agent's step ends when it called finish_step
// and its run is over; a turn that ends without it is reminded twice, then the step is stuck. A command's step is one
// call of the shell tool, made without a model, under the same rules, card and sandbox as any command.

import type { FlowAccess, FlowStep } from '../../shared/flows';
import type { AgentEvent, PermissionMode, SessionAgent, SessionModel } from '../../shared/types';
import { accessOf, actsOutside, completedHooks, type OverLimit, overLimit, whyNot } from '../agent';
import type { App, Disposer, SubagentsService } from '../app';
import type { McpManager } from '../mcp';
import { actionDetails, actionLine, BASH_TOOLS, narrower } from '../permissions';
import { isRecord, parseArgs, scrub } from '../platform';
import { errorLine, resolveProvider, summarize } from '../providers';
import { type FileRead, hearReads, readFor } from '../tools';
import { titleIn } from './about';
import { firstMessage, type Message, nextMessage, reminder } from './brief';
import { FINISH, finishTool } from './finish';
import type { Did, DoneBy, Out } from './journal';
import { clip, exitOf } from './material';
import { pluginOf } from './release';
import { briefOf, type RunState, type StepState, type Unit } from './state';

/** A turn that ends without a result is reminded this often */
const REMINDERS = 2;
/** The user's hooks may send a result back this often; then a person decides */
const SENT_BACK = 8;
/** The longest the shell tool lets a command run */
const COMMAND_MS = 600_000;

export interface StepHost {
  /** Writes down what was handed over; throws when it cannot */
  hand(out: Out): void;
  /** It was refused something, or did something outside this computer */
  did(fact: Noted): void;
  /** Its session is done with it */
  over(end: Ending): void;
  /** The user stopped it, in its session */
  stopped(): void;
  /** It used up what the user lets a request cost (`limits` in settings.json). `spent`: how much that was */
  dear(over: OverLimit | null): void;
  /** Whether it may go on: at a limit it is not reminded */
  mayGoOn(): boolean;
}

/** `why`: it ended in an error, `at` one that passes, or that stops every other step as well, or of its own request alone */
export interface Ending {
  why?: string;
  at?: 'passing' | 'setup' | 'own';
  /** passing: the service asked to wait this long (ms) */
  wait?: number;
}

/** For the record of the run */
export type Noted = { t: 'held'; why: string } | ({ t: 'read' } & FileRead) | (Did & { t: 'refused'; why: string }) | (Did & { t: 'acted'; how: 'ok' | 'failed' | 'cut'; exit?: number });

/** What a session for a step is made with, worked out before it is made (an agent's model is looked up) */
export interface Made {
  agent?: SessionAgent;
  model?: SessionModel;
  /** The permission mode its agent's file asks for */
  asks?: PermissionMode;
  /** The files its agent's instructions were read from */
  files?: FileRead[];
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
    return { agent: ready.agent, model: own ?? ready.model, ...(ready.mode ? { asks: ready.mode.mode } : {}), files: ready.files.flatMap(({ file, as }) => readFor(file, as) ?? []), notes: own ? [] : ready.notes };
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

/** Who does this part, for the record: read when it begins, since the user may change a session's model or mode by hand */
export function doneBy(app: App, session: string, command: boolean): DoneBy | undefined {
  const cfg = app.configFor(session);
  const mode = cfg.permissionMode;
  if (command) return { mode };
  const agent = app.store.get(session)?.agent?.name;
  try {
    const { model, label } = resolveProvider(cfg);
    return { ...(agent ? { agent } : {}), model, provider: label, mode };
  } catch {
    // (no provider that works: the request says why)
    return { ...(agent ? { agent } : {}), mode };
  }
}

/** The most of a call's arguments the record keeps */
const MAX_GIVEN = 2000;

/** A call for people to read, without the secrets the app knows */
function told(name: string, args: unknown): Did {
  const shown = scrub(actionDetails(name, args).full ?? actionLine(name, args)) || name;
  const given = BASH_TOOLS.has(name) || !isRecord(args) || !Object.keys(args).length ? '' : scrub(JSON.stringify(args));
  return { tool: name, what: shown.length > MAX_GIVEN ? `${shown.slice(0, MAX_GIVEN)}…` : shown, ...(given ? { given: given.length > MAX_GIVEN ? `${given.slice(0, MAX_GIVEN)}…` : given } : {}) };
}

/** Why it was refused, without what the model is told to do about it */
const whyRefused = (result: string): string => whyNot(scrub(result));

function titleOf(state: RunState, s: StepState, unit: Unit): string {
  const of = [unit.label ? clip(unit.label, 40) : '', s.round > 1 ? `round ${s.round}` : ''].filter(Boolean).join(', ');
  // (a title has room for 80 letters, and the step is what tells it from its neighbours)
  return `${clip(titleIn(state), 40)}: ${s.step.name}${of ? ` (${of})` : ''}`;
}

/** The session this part of the step goes on in, if there is one still */
export const sessionFor = (app: App, unit: Unit): string | undefined => (unit.session && app.store.get(unit.session)?.messages.length ? unit.session : undefined);

export class StepAtWork {
  /** It has handed over; its session is still ending */
  handed = false;
  private reminded = 0;
  private error: Ending = {};
  private dropped = false;
  private takeBack: Disposer | null = null;
  private deaf: Disposer | null = null;
  /** What was noted of its files already: one read once more, as it was, is no news */
  private readonly read = new Set<string>();
  private sentBack = 0;
  /** How the command of a `run:` step ended: a code, or a word when it did not end by itself */
  private exit: string | undefined;
  private readonly forgotten: { tokens: number; usd: number };
  /** Its calls that have not ended; asks: a card is up for it, so it has not run */
  private readonly calls = new Map<string, { name: string; args: unknown; asks?: string }>();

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
    const plugin = pluginOf(state.flow);
    return app.runtime.create({
      cwd: state.cwd,
      origin: 'flow',
      title: titleOf(state, s, unit),
      flow: { run: state.id, step: step.name, may, ...(plugin ? { plugin } : {}) },
      mode,
      ...(state.sessionId && app.store.get(state.sessionId) ? { parentId: state.sessionId } : {}),
      ...(made.agent ? { agent: made.agent } : {}),
      ...(made.model ? { model: made.model } : {}),
    }).id;
  }

  /** Sends it to work. An error: it did not start. */
  start(): string | null {
    const { step } = this.step;
    const session = this.app.store.get(this.session);
    if (session?.flow) Object.assign(session.flow, { name: this.state.flow.name, round: this.step.round });
    if (step.kind === 'command') {
      return this.say({ text: `[Flow "${this.state.flow.name}", step "${step.name}"]\n\nRuns \`${step.command}\`` }, { call: { name: 'bash', args: { command: step.command, description: clip(`${this.state.flow.name}: ${step.name}`, 80), timeout_ms: COMMAND_MS } } });
    }
    this.deaf = hearReads(this.session, (r) => this.noteRead(r));
    const check = isCheck(this.state, this.step);
    this.takeBack = this.app.runtime.handTool(this.session, finishTool(step, check, (out) => {
      if (this.dropped) throw new Error('The run was stopped.');
      this.host.hand(out);
      this.handed = true;
    }, (out, signal) => this.seen(out, signal)));
    return this.say(this.goesOn ? nextMessage(this.state, this.step, this.unit, check) : firstMessage(this.state, this.step, this.unit, check));
  }

  /** The user's TaskCompleted hooks look at a result before it counts */
  private async seen(out: Out, signal?: AbortSignal): Promise<{ wrong: string } | Out> {
    const { step } = this.step;
    const entry = this.unit.entry === undefined ? '' : `/${this.unit.entry + 1}`;
    const { block, broke, stop } = await completedHooks(
      this.app.runtime.agentFor(this.session),
      {
        task_id: `${this.state.id}/${step.name}${entry}`,
        task_subject: step.name,
        task_description: briefOf(this.state, step),
        silo_result: out.text,
        ...(out.approved === undefined ? {} : { silo_approved: out.approved, silo_problems: out.problems ?? [] }),
      },
      signal,
    );
    if (this.dropped || signal?.aborted) throw new Error('The run was stopped.');
    if (stop !== undefined) return { text: `A hook stopped it: ${stop}`, stuck: true };
    if (block === undefined) return out;
    this.host.did({ t: 'held', why: scrub(block) });
    if (!broke && ++this.sentBack <= SENT_BACK) return { wrong: block };
    const why = broke ? `A hook that has to look at its result did not work: ${block}` : `A hook did not let its result pass, ${this.sentBack} times. The last time: ${block}`;
    return { text: `${why}\n\nThe result:\n${out.text}`, stuck: true };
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
    this.note(ev);
    if (ev.type === 'error' && ev.kind !== 'notice') this.error = { why: errorLine(ev), at: ev.trouble ?? 'own', ...(ev.wait === undefined ? {} : { wait: ev.wait }) };
    if (ev.type === 'run_start') this.error = {};
    if (ev.type !== 'run_end' || ev.continued) return;
    if (this.step.step.kind === 'command') return this.commandOver(ev.reason);
    if (this.handed) return this.over({});
    if (ev.reason === 'aborted') return this.host.stopped();
    if (ev.reason === 'error') return this.over({ why: 'It gave no reason.', ...this.error });
    // (a reminder would be stopped at once, and a new request would have as much again: that is for the user to say)
    if (ev.reason === 'max_spend') return this.host.dear(overLimit(this.app.store.get(this.session)!, this.app.configIn(this.state.cwd)));
    // (nor does a reminder go around a hook of the user's)
    if (ev.hook) return this.giveUp(`A hook stopped it: ${ev.hook}`);
    if (!this.host.mayGoOn()) return;
    if (this.reminded >= REMINDERS) {
      const last = clip(ev.text ?? '', 400);
      return this.giveUp(`It ended its turn ${REMINDERS + 1} times without handing over a result.${last ? ` Its last words: ${last}` : ''}`);
    }
    this.reminded++;
    // (after everybody has heard that the run is over)
    setImmediate(() => {
      if (this.dropped || !this.host.mayGoOn()) return;
      const bad = this.say(reminder(this.state, this.step, this.unit, isCheck(this.state, this.step)), { goesOn: true });
      if (bad) this.over({ why: bad });
    });
  }

  /** The record names each file once for each state it was read in, and each part of it */
  noteRead(r: FileRead): void {
    const key = JSON.stringify(r);
    if (this.dropped || this.read.has(key)) return;
    this.read.add(key);
    this.host.did({ t: 'read', ...r });
  }

  /** What the record keeps of its calls */
  private note(ev: AgentEvent): void {
    if (ev.type === 'tool_start') this.calls.set(ev.id, { name: ev.name, args: ev.args });
    else if (ev.type === 'approval_request') Object.assign(this.calls.get(ev.callId ?? '') ?? {}, { asks: ev.id });
    else if (ev.type === 'approval_resolved') for (const c of this.calls.values()) if (c.asks === ev.id) c.asks = undefined;
    if (ev.type !== 'tool_end') return;
    const call = this.calls.get(ev.id);
    this.calls.delete(ev.id);
    if (!call || call.name === FINISH || ev.halted === 'skipped') return;
    // (as the session keeps it: a secret that was found while it ran is hidden there)
    const kept = this.app.store.get(this.session)?.messages.flatMap((m) => (m.role === 'assistant' ? (m.tool_calls ?? []) : [])).filter((c) => c.id === ev.id).pop();
    const did = told(call.name, kept?.type === 'function' ? parseArgs(kept.function.arguments) : call.args);
    if (ev.halted === 'refused') this.host.did({ t: 'refused', ...did, why: whyRefused(ev.result) });
    else if (this.isOutside(call)) {
      // (a command that did not end by itself has a word there, not a number)
      const code = BASH_TOOLS.has(call.name) ? (ev.exit?.toString() ?? exitOf(ev.result)) : undefined;
      const exit = code !== undefined && /^\d+$/.test(code) ? Number(code) : undefined;
      if (this.step.step.kind === 'command') {
        this.exit = code;
        // (it is no command that can end here, such as a sign-in: nothing ran)
        if (code === undefined && ev.halted !== 'stopped') return;
      }
      const how = ev.halted === 'stopped' || (code !== undefined && exit === undefined) ? 'cut' : ev.ok && !exit ? 'ok' : 'failed';
      this.host.did({ t: 'acted', ...did, how, ...(exit === undefined ? {} : { exit }) });
    }
  }

  /** It reaches past this computer, or may: what the command of a `run:` line reaches nobody can tell from it */
  private isOutside({ name, args }: { name: string; args: unknown }): boolean {
    if (this.step.step.kind === 'command') return true;
    const session = this.app.store.get(this.session);
    return actsOutside((session && accessOf(session)) ?? 'look', name, args, this.app.service<McpManager>('mcp')?.view(this.state.cwd).lookup(name));
  }

  private commandOver(reason: string): void {
    const { command } = this.step.step;
    const said = this.app.store.get(this.session)?.messages.filter((m) => m.role === 'tool').pop()?.content;
    const text = typeof said === 'string' ? said : '';
    const code = this.exit ?? exitOf(text);
    if (reason === 'aborted' || code?.startsWith('stopped')) return this.host.stopped();
    if (reason === 'error' && code === undefined) return this.over({ why: this.error.why ?? 'It gave no reason.' });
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

  private over(end: Ending): void {
    this.leave();
    this.host.over(end);
  }

  private leave(): void {
    this.dropped = true;
    this.takeBack?.();
    this.deaf?.();
    this.takeBack = this.deaf = null;
  }

  /** The run no longer wants it: it is stopped, and nothing more is heard from it */
  drop(stop: boolean): void {
    // (what it was in the middle of: nobody knows how far that got)
    if (!this.dropped) {
      for (const c of this.calls.values()) {
        if (!c.asks && this.isOutside(c)) this.host.did({ t: 'acted', ...told(c.name, c.args), how: 'cut' });
        else if (c.asks && this.step.step.kind === 'command') this.host.did({ t: 'refused', ...told(c.name, c.args), why: 'The run was stopped before anybody allowed it' });
      }
    }
    this.leave();
    if (stop) this.app.runtime.stop(this.session);
  }
}

/** The one call that may still go through at a limit: the result is worth more than the few tokens */
export const handsOver = (ev: AgentEvent): boolean => ev.type === 'tool_start' && ev.name === FINISH;
