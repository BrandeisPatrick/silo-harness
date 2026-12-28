// What the window, /flow, the agent's tools, a schedule and the command line use: the files, consent to a project's,
// and the runs. One way to start a flow, whoever asks.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowBatch, FlowFileChange, FlowGoOn, FlowInfo, FlowLimits, FlowRun, FlowRunSummary } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import type { App, FlowsService, GoneRun } from '../app';
import { isSkillOff } from '../workspace';
import { agree, agreed, cameWith, changedSince, toAgreeTo } from './consent';
import { whatItRuns } from './describe';
import { bareName, type FlowFile, findFlow, loadFlows } from './files';
import { commandRuns, openRuns, type OpenRun, removeOver } from './kept';
import { limitsFor } from './limits';
import { askModels, type Held, heldLimits } from './models';
import { didYouMean, mayStart } from './parse';
import { goOnLines } from './reuse';
import type { LeaveOut, Signature } from './runner';
import { answersFor, mistakesOf, type Runs, type Started, type StartedEach } from './runs';

export interface FlowStart {
  name: string;
  cwd: string;
  sessionId?: string;
  /** The permission mode its steps work in; default: that of the session that starts it */
  mode?: PermissionMode;
  /** Where it is started from, for its record; default: that session */
  from?: string;
  answers?: Record<string, unknown>;
  /** The hash of what the user was shown and agreed to (its first letters do) */
  agreed?: string;
  tell?: boolean;
  id?: string;
  batch?: FlowBatch;
  /** StartInput.keep */
  keep?: { run: string; hash?: string };
}

/** So many letters of a hash say which one it is */
const ENOUGH = 16;

export class Flows implements FlowsService {
  constructor(
    private readonly app: App,
    readonly runs: Runs,
  ) {}

  cwdOf(sessionId: string): string {
    return this.app.store.get(sessionId)?.cwd || this.app.config().workingDirectory;
  }

  /** Every flow there is, those that are off included */
  all(cwd: string): FlowFile[] {
    return loadFlows(this.app, cwd);
  }

  /** … without those that are off (AppConfig.flowsOff): what can start */
  files(cwd: string): FlowFile[] {
    return this.all(cwd).filter((f) => !this.off(cwd, f.info.name));
  }

  /** (one that is off is off whosever it is: "claim" is claims-kit:claim too) */
  off(cwd: string, name: string): boolean {
    const { flowsOff } = this.app.configIn(cwd);
    return isSkillOff(name, flowsOff) || isSkillOff(bareName(name), flowsOff);
  }

  list(cwd: string): FlowInfo[] {
    return this.files(cwd).map((f) => f.info);
  }

  find(cwd: string, name: string): FlowFile | undefined {
    return findFlow(this.files(cwd), name);
  }

  named(cwd: string, name: string): FlowInfo | undefined {
    return this.find(cwd, name)?.info;
  }

  unknown(cwd: string, name: string): string {
    if (this.off(cwd, name.trim())) return `The flow "${name.trim()}" is turned off (Settings → Flows).`;
    const names = this.list(cwd).map((f) => f.name);
    return `There is no flow "${name}" here.${didYouMean(name, names) || (names.length ? ` There are: ${names.join(', ')}.` : '')}`;
  }

  /** `mode`: of the session it would start from. Without it nothing is said of one: it is not about to start. */
  async runsOf(cwd: string, flow: FlowInfo, mode?: PermissionMode, sessionId?: string): Promise<string[]> {
    return whatItRuns(flow, await this.limits(cwd, flow, sessionId), mode);
  }

  /** Asks the providers which models they have, for the files that name one. true: the files may read otherwise now */
  askModels(cwd: string): Promise<boolean> {
    return askModels(this.app.configIn(cwd), this.list(cwd));
  }

  /** The limits of a run that starts now, those that can hold, with why the one in dollars cannot */
  limits(cwd: string, flow: FlowInfo, sessionId?: string): Promise<Held> {
    return heldLimits(this.app, flow, this.limitsOf(cwd, flow), { cwd, ...(sessionId ? { sessionId } : {}) });
  }

  private limitsOf(cwd: string, flow: FlowInfo): FlowLimits {
    return limitsFor(flow.limits, this.app.configIn(cwd).flows?.limits);
  }

  look({ name, cwd, answers, sessionId }: { name: string; cwd: string; answers?: Record<string, unknown>; sessionId?: string }): ReturnType<FlowsService['look']> {
    const f = this.find(cwd, name);
    if (!f) return { runs: [], error: this.unknown(cwd, name) };
    const said = answersFor(f.info, answers);
    const closed = this.runs.notAllowed(f.info, cwd, sessionId);
    const error = closed || mistakesOf(f.info) || ('error' in said ? said.error : '');
    const agree = toAgreeTo(this.app, cwd, f);
    return { runs: whatItRuns(f.info, { limits: this.limitsOf(cwd, f.info) }, this.runs.modeFor(sessionId, cwd)), ...(error ? { error } : {}), ...(closed ? { closed: true as const } : {}), ...(agree ? { agree } : {}) };
  }

  async start(input: FlowStart): Promise<Started> {
    const { cwd, name } = input;
    const f = this.find(cwd, name);
    if (!f) return { ok: false, error: this.unknown(cwd, name) };
    return this.startFile(f, input);
  }

  async startFile(f: FlowFile, input: Omit<FlowStart, 'name'>): Promise<Started> {
    const r = await this.startEach(f, input, [input.answers ?? {}]);
    return r.ok ? { ok: true, runId: r.runs[0], notes: r.notes, ...(r.unheld ? { unheld: r.unheld } : {}) } : r;
  }

  /** A run for each of these answers (Runs.startEach) */
  async startEach(f: FlowFile, input: Omit<FlowStart, 'name' | 'answers'>, each: Record<string, unknown>[]): Promise<StartedEach> {
    const { cwd } = input;
    const mode = input.mode ?? this.runs.modeFor(input.sessionId, cwd);
    if (mayStart(f.info) && !agreed(this.app, cwd, f)) {
      if (!input.agreed || input.agreed.length < ENOUGH || !f.hash.startsWith(input.agreed)) {
        return { ok: false, error: `"${f.info.name}" ${cameWith(f)}${input.agreed ? ' and changed since you were shown what it runs' : ''}. See what it runs and agree before it starts: /flow ${f.info.name}`, consent: { hash: f.hash, runs: await this.runsOf(cwd, f.info, mode, input.sessionId), ...changedSince(this.app, cwd, f) } };
      }
      agree(this.app, cwd, f);
    }
    const title = this.app.store.get(input.sessionId ?? '')?.title;
    const from = input.from ?? (title ? `the session "${title}"${input.tell ? ', by its agent' : ''}` : undefined);
    const { unheld } = await this.limits(cwd, f.info, input.sessionId);
    const start = {
      flow: f.info,
      raw: f.raw,
      cwd,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      mode,
      ...(from ? { from } : {}),
      limits: this.app.configIn(cwd).flows?.limits,
      ...(input.tell ? { tell: true } : {}),
      ...(input.id ? { id: input.id } : {}),
      ...(input.batch ? { batch: input.batch } : {}),
      ...(input.keep ? { keep: input.keep } : {}),
    };
    const r = await this.runs.startEach(start, each);
    return r.ok && unheld ? { ...r, unheld } : r;
  }

  /** What a run comes to that goes on with its flow as the file is now (FlowsRpc['flows.goOn']). `who` goes on with it; `as`: the file, when it is named by hand */
  async goOn(id: string, answers?: Record<string, unknown>, { as, ...who }: Pick<FlowStart, 'sessionId' | 'tell'> & { as?: FlowFile } = {}): Promise<(FlowGoOn & { file: FlowFile; lines: string[] }) | null> {
    const before = this.runs.before(id);
    const first = before?.entries[0];
    if (!before || first?.t !== 'start') return null;
    const file = as ?? this.find(first.cwd, before.state.flow.name);
    if (!file || !mayStart(file.info)) return null;
    let raw = '';
    try {
      raw = fs.readFileSync(path.join(this.runs.whereIs(id), 'flow.md'), 'utf8');
    } catch {
      /* then nobody can say that it is the same */
    }
    // (an answer it no longer asks for is none; one it asks for since is still to be given)
    const all: Record<string, unknown> = { ...first.answers, ...answers };
    const said = Object.fromEntries(file.info.asks.flatMap((a) => (String(all[a.name] ?? '').trim() || a.default ? [[a.name, String(all[a.name] ?? '').trim() || a.default!]] : [])));
    const { facts: _, sessionId: _of, ...plan } = await this.runs.plan(before, { flow: file.info, answers: said }, who);
    return { ...plan, flow: file.info.name, changed: raw !== file.raw, file, lines: goOnLines(plan) };
  }

  /** The last run of this flow that a session started, when it is at rest and something of it would be kept now */
  async lastToGoOnFrom(sessionId: string, name: string): Promise<string | undefined> {
    const last = this.runs.list().find((r) => r.sessionId === sessionId && r.name === name);
    const on = last && !this.run(last.id)?.next ? await this.goOn(last.id) : null;
    return on?.changed && on.kept.length ? on.run : undefined;
  }

  run(id: string): FlowRun | null {
    return this.runs.peek(id);
  }

  stop(id: string): { ok: boolean; error?: string } {
    return this.runs.stop(id);
  }

  waiting(): FlowRun[] {
    const at = this.runs.list().filter((r) => r.state === 'waiting' || r.state === 'stuck');
    return at.map((r) => this.runs.run(r.id)).filter((r): r is FlowRun => !!r?.signoff);
  }

  opened(id: string): Promise<void> {
    return this.runs.look(id);
  }

  changed(id: string): FlowFileChange[] | null {
    return this.runs.changed(id);
  }

  /** Those that want the user, in the project of this session and started from another one. (A run in a copy of the project belongs to it.) */
  waitingBeside(sessionId: string): FlowRunSummary[] {
    const cwd = this.cwdOf(sessionId);
    const own = new Set(this.runs.list(sessionId).map((r) => r.id));
    const projectOf = (r: FlowRunSummary): string => (r.sessionId && this.app.store.get(r.sessionId) ? this.cwdOf(r.sessionId) : r.cwd);
    return this.runs.list().filter((r) => (r.state === 'waiting' || r.state === 'stuck' || r.state === 'paused') && !own.has(r.id) && projectOf(r) === cwd);
  }

  sign(id: string, answer: Signature): Promise<{ ok: boolean; error?: string }> {
    return this.runs.sign(id, answer);
  }

  startedFrom(sessionId: string): { flow: FlowInfo; answers: Record<string, string> } | null {
    const id = this.app.store.get(sessionId)?.flow?.run ?? this.runs.list(sessionId)[0]?.id;
    return id === undefined ? null : this.runs.begunWith(id);
  }

  leaveOut(id: string, answer: LeaveOut): Promise<{ ok: boolean; error?: string }> {
    return this.runs.leaveOut(id, answer);
  }

  onState(cb: (run: FlowRun) => void): () => void {
    const last = new Map<string, string>();
    return this.runs.onChange((r) => {
      const run = r.run();
      const now = JSON.stringify([run.state, run.reason, run.signoff?.hash, run.later?.until]);
      if (last.get(run.id) === now) return;
      if (r.over) last.delete(run.id);
      else last.set(run.id, now);
      cb(run);
    });
  }

  private readonly commandNews = new Set<() => void>();

  onCommandRuns(cb: () => void): () => void {
    this.commandNews.add(cb);
    return () => this.commandNews.delete(cb);
  }

  /** (setup.ts looks for them) */
  commandRunsChanged(): void {
    for (const cb of this.commandNews) cb();
  }

  onRest(cb: (run: FlowRun) => void): () => void {
    return this.runs.onRest((r) => cb(r.run()));
  }

  unfinished(): OpenRun[] {
    return openRuns(this.runs.root);
  }

  expire(time: number, say: (run: GoneRun) => void): number {
    const commands = commandRuns(this.app.userData);
    return this.runs.expire(time, say) + (commands === this.runs.root ? 0 : removeOver(commands, time, say).length);
  }
}
