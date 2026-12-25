// What the window, /flow, the agent's tools, a schedule and the command line use: the files, consent to a project's,
// and the runs. One way to start a flow, whoever asks.

import type { FlowConsent, FlowInfo, FlowRun } from '../../shared/flows';
import type { App, FlowsService } from '../app';
import { whatItRuns } from './describe';
import { agree, agreed, cameWith, type FlowFile, findFlow, loadFlows, toAgreeTo } from './files';
import { limitsFor } from './limits';
import { didYouMean, mayStart } from './parse';
import { answersFor, mistakesOf, type Runs, type Started } from './runs';

export interface FlowStart {
  name: string;
  cwd: string;
  sessionId?: string;
  answers?: Record<string, unknown>;
  /** The hash of what the user was shown and agreed to (its first letters do) */
  agreed?: string;
  tell?: boolean;
  id?: string;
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

  files(cwd: string): FlowFile[] {
    return loadFlows(this.app, cwd);
  }

  list(cwd: string): FlowInfo[] {
    return this.files(cwd).map((f) => f.info);
  }

  find(cwd: string, name: string): FlowFile | undefined {
    return findFlow(this.files(cwd), name);
  }

  unknown(cwd: string, name: string): string {
    const names = this.list(cwd).map((f) => f.name);
    return `There is no flow "${name}" here.${didYouMean(name, names) || (names.length ? ` There are: ${names.join(', ')}.` : '')}`;
  }

  /** What the user agrees to, when this file still needs it */
  consent(cwd: string, f: FlowFile): FlowConsent | null {
    return agreed(this.app, cwd, f) ? null : { hash: f.hash, runs: this.runsOf(cwd, f.info) };
  }

  runsOf(cwd: string, flow: FlowInfo): string[] {
    return whatItRuns(flow, limitsFor(flow.limits, this.app.configIn(cwd).flows?.limits));
  }

  look({ name, cwd, answers }: { name: string; cwd: string; answers?: Record<string, unknown> }): { runs: string[]; error?: string; agree?: string } {
    const f = this.find(cwd, name);
    if (!f) return { runs: [], error: this.unknown(cwd, name) };
    const said = answersFor(f.info, answers);
    const error = mistakesOf(f.info) || ('error' in said ? said.error : '');
    const agree = toAgreeTo(this.app, cwd, f);
    return { runs: this.runsOf(cwd, f.info), ...(error ? { error } : {}), ...(agree ? { agree } : {}) };
  }

  async start(input: FlowStart): Promise<Started> {
    const { cwd, name } = input;
    const f = this.find(cwd, name);
    if (!f) return { ok: false, error: this.unknown(cwd, name) };
    return this.startFile(f, input);
  }

  async startFile(f: FlowFile, input: Omit<FlowStart, 'name'>): Promise<Started> {
    const { cwd } = input;
    if (mayStart(f.info) && !agreed(this.app, cwd, f)) {
      if (!input.agreed || input.agreed.length < ENOUGH || !f.hash.startsWith(input.agreed)) {
        return { ok: false, error: `"${f.info.name}" came with ${cameWith(f)}${input.agreed ? ' and changed since you were shown what it runs' : ''}. See what it runs and agree before it starts: /flow ${f.info.name}`, consent: { hash: f.hash, runs: this.runsOf(cwd, f.info) } };
      }
      agree(this.app, cwd, f);
    }
    return this.runs.start({
      flow: f.info,
      raw: f.raw,
      cwd,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      answers: input.answers,
      limits: this.app.configIn(cwd).flows?.limits,
      ...(input.tell ? { tell: true } : {}),
      ...(input.id ? { id: input.id } : {}),
    });
  }

  run(id: string): FlowRun | null {
    return this.runs.peek(id);
  }

  stop(id: string): { ok: boolean; error?: string } {
    return this.runs.stop(id);
  }

  onState(cb: (run: FlowRun) => void): () => void {
    const last = new Map<string, string>();
    return this.runs.onChange((r) => {
      const run = r.run();
      const now = JSON.stringify([run.state, run.reason, run.signoff?.hash]);
      if (last.get(run.id) === now) return;
      if (r.over) last.delete(run.id);
      else last.set(run.id, now);
      cb(run);
    });
  }

  onRest(cb: (run: FlowRun) => void): () => void {
    return this.runs.onRest((r) => cb(r.run()));
  }
}
