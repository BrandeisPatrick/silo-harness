// The journal of a run: one line of JSON for each thing that happened, only ever added to, in
// <userData>/flows/<run>/journal.jsonl. Beside it are the flow file as it was at the start (flow.md) and every result as
// a file for people to read (results/). Nothing else is kept: how a run stands is worked out from these lines alone
// (state.ts), so the window, a restart and the tests all see the same run.
//
// A line is on the disk before the runner acts on it. The app may die while it writes one: a half line says nothing,
// and the run goes on from the lines before it.

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FlowBatch, FlowInfo, FlowLimits, FlowMaySign, FlowOthers, FlowRelease, FlowSigned } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import { isRecord } from '../platform';
import type { FileRead } from '../tools';
import type { Base, Shown } from './signature';

/** What a step handed over */
export interface Out {
  text: string;
  /** With `gives`: the list or the word */
  value?: unknown;
  /** A check's verdict; a command is approved when it ends with 0 */
  approved?: boolean;
  problems?: string[];
  /** The agent said it cannot do it: `text` says why */
  stuck?: true;
  /** A command: its exit code */
  exit?: number;
}

/** One session's part of a step: the step, and the entry of its `each` */
export interface UnitId {
  step: string;
  entry?: number;
}

/** A part of a step that was done in a run before, with all that says who did it, when, and on what (reuse.ts) */
export interface KeptUnit {
  entry?: number;
  label?: string;
  out: Out;
  /** Of all it was given then (material.ts, inputOf): it is kept only if that is the same when this run comes to it */
  input: string;
  /** The run it was done in */
  run: string;
  session: string;
  with?: DoneBy;
  began: number;
  at: number;
  /** What it read there, so that the record of this run has it when that one is gone; none: nobody wrote it down */
  read?: FileRead[];
}

export type Fact =
  /** `by`: the user account it was started in, `from` where. `mode`: the permission mode of whoever started it. `base`: what the project's files were, so that a signature names only what the run changed. `tell`: an agent started it, and hears once how it went. `reads`: the files its steps read are written down (none in a run without it says nothing). `batch`: others were started with it. `after`: it goes on from another run, after its flow was changed, and so many `kept` lines (`parts`) belong to how it began (`plugin`: what that one went by, where this one does not); `baseAt`: when `base`, which is that run's then, had been looked at */
  | { t: 'start'; id: string; flow: FlowInfo; cwd: string; sessionId?: string; answers: Record<string, string>; limits: FlowLimits; by?: string; from?: string; mode?: PermissionMode; base?: Base; tell?: true; reads?: true; batch?: FlowBatch; after?: { run: string; startedAt: number; signed: FlowSigned[]; parts: number; plugin?: { name: string } & Partial<FlowRelease> }; baseAt?: number }
  /** Of the run before, right after the start: what this step has of it already. `of`: how many parts it had there */
  | { t: 'kept'; step: string; of: number; units: KeptUnit[] }
  /** copy: the worktree the run works in */
  | { t: 'copy'; path: string; branch: string; cwd: string; base: Base }
  /** The run came to this step */
  | { t: 'open'; step: string }
  | { t: 'skip'; step: string; why: string }
  | ({ t: 'begin'; session: string; with?: DoneBy } & UnitId)
  /** It waits for the user in its session, or (null) no longer does */
  | ({ t: 'wait'; on: 'approval' | 'question' | null } & UnitId)
  /** All a session has cost so far: the last one of a session counts */
  | { t: 'spent'; session: string; tokens: number; usd?: number }
  | ({ t: 'done'; out: Out } & UnitId)
  /** It ended in an error. `own`: one of this entry alone, so the others go on without it */
  | ({ t: 'fail'; why: string; own?: true } & UnitId)
  /** The provider did not answer. The step tries again at `until`; `nth`: for the how manyth time in a row */
  | ({ t: 'later'; why: string; until: number; nth: number } & UnitId)
  /** It was cut off (the app was closed): it starts again in its session */
  | ({ t: 'cut' } & UnitId)
  /** What is stuck or failed starts again, with what the user says to it. `halted`: only what kept the others from starting */
  | { t: 'again'; step: string; note?: string; halted?: true }
  /** The user goes on without what is stuck or failed */
  | { t: 'accept'; step: string }
  /** The step is over and the run goes on, or back to an earlier step with what is wrong */
  | { t: 'go'; from: string; back?: GoBack }
  /** A person is asked: to sign, or what to do now that a loop ran out or a step is stuck. `since`: what changed after they were shown it before */
  | ({ t: 'ask'; step: string; why: AskWhy; since?: string } & Shown)
  /** `others`: the files that were others' by then, when they are not those that were shown. `may`: who might have signed it; 'any': nobody had said (none in a journal from before that was written down) */
  | { t: 'signed'; step: string; hash: string; approve: boolean; note?: string; entries?: number[]; by?: string; via?: 'phone' | 'case'; others?: FlowOthers[]; may?: FlowMaySign | 'any' }
  /** Something a step was not allowed to do, and something it did outside this computer or may have (every `run:` command): for the record (record.ts) */
  | ({ t: 'refused'; session: string; why: string } & Did & UnitId)
  | ({ t: 'acted'; session: string; how: 'ok' | 'failed' | 'cut'; exit?: number } & Did & UnitId)
  /** A file its agent opened, or was given, with what it held at that moment (tools/reads.ts): for the record */
  | ({ t: 'read'; session: string } & FileRead & UnitId)
  /** A hook of the user's did not let a result pass, and its step had to put that right first */
  | ({ t: 'held'; session: string; why: string } & UnitId)
  /** Nothing runs any more until the user says so. `hand`: it was they who paused it */
  | { t: 'pause'; reason: string; reached?: keyof FlowLimits; hand?: true; by?: string }
  | { t: 'resume'; limits?: FlowLimits; by?: string }
  /** From here on its steps work in another permission mode: the user said so */
  | { t: 'mode'; mode: PermissionMode }
  /** It was a run of `silo run --flow`, and somebody answered it in the app: it is the app's from here on (taken.ts) */
  | { t: 'taken'; by?: string }
  /** The agent that started it has heard */
  | { t: 'told' }
  | { t: 'stop' }
  | { t: 'end' }
  /** Another run went on from it, with the changed flow. After a stop or an end */
  | { t: 'next'; run: string; by?: string };

/** Who does a part of a step, and how; a command has only the mode */
export interface DoneBy {
  agent?: string;
  model?: string;
  provider?: string;
  mode: PermissionMode;
  /** The version of the run's plugin that was installed by then, where it is not the one the run goes by: its agents, skills and scripts are of this one */
  installed?: string;
}

/** One call of a tool: a line for people, and what it was given (cut at some length) */
export interface Did {
  tool: string;
  what: string;
  given?: string;
}

export type AskWhy = 'sign' | 'loop' | 'stuck';

export interface GoBack {
  to: string;
  by: 'check' | 'person';
  /** What is wrong, for the step that does it again; with `entries`, one list for each of them */
  problems: string[][];
  /** Only these entries of its `each` go back */
  entries?: number[];
  note?: string;
}

/** `at`: when. `ms`: how long the run had worked by then; the time it waits for a person or is closed is not in it. */
export type Entry = Fact & { at: number; ms: number };

const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const FACTS = new Set<string>(['start', 'kept', 'copy', 'open', 'skip', 'begin', 'wait', 'spent', 'done', 'fail', 'later', 'cut', 'again', 'accept', 'go', 'ask', 'signed', 'refused', 'acted', 'read', 'held', 'pause', 'resume', 'mode', 'taken', 'told', 'stop', 'end', 'next'] satisfies Fact['t'][]);
/** Written often, and nothing is lost with the last one of them: they do not wait for the disk. (But the end of a wait does: a command that had its yes may have run) */
const LIGHT = new Set<Fact['t']>(['spent', 'wait', 'read']);

export const runsFolder = (userData: string): string => path.join(userData, 'flows');

/** A run's name: when it began (UTC, the last three digits before the random ones are the milliseconds), so that names sort by age */
export function newRunId(now: number): string {
  const [day, time] = new Date(now).toISOString().slice(0, 19).split('T');
  return `${day.replace(/-/g, '')}-${time.replace(/:/g, '')}-${(now % 1000).toString(16).padStart(3, '0')}${randomBytes(2).toString('hex').slice(1)}`;
}

/** The runs in a folder, newest first */
export function runIds(root: string): string[] {
  try {
    return fs.readdirSync(root).filter((n) => RUN_ID.test(n)).sort().reverse();
  } catch {
    return [];
  }
}

/** The flow's text, as it was when the run began ('' when it cannot be read) */
export function flowText(dir: string): string {
  try {
    return fs.readFileSync(path.join(dir, 'flow.md'), 'utf8');
  } catch {
    return '';
  }
}

/** The lines of a journal. A line that cannot be read was cut off while it was written: it never happened. */
export function readJournal(dir: string): Entry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const out: Entry[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const e: unknown = JSON.parse(line);
      if (isRecord(e) && FACTS.has(String(e.t)) && typeof e.at === 'number' && typeof e.ms === 'number') out.push(e as unknown as Entry);
    } catch {
      // a half-written line
    }
  }
  return out;
}

/** A step's name as part of a file's name */
const plain = (name: string): string => name.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'step';

export class Journal {
  private fd: number | null;

  private constructor(readonly dir: string) {
    const file = path.join(dir, 'journal.jsonl');
    this.fd = fs.openSync(file, 'a', 0o600);
    // After a half line the next one starts on a line of its own
    const size = fs.fstatSync(this.fd).size;
    if (size && !endsWithNewline(file, size)) fs.writeSync(this.fd, '\n');
  }

  /** Makes the folder of a new run, with a copy of the flow file */
  static create(root: string, id: string, flowFile: string): Journal {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, 'results'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'flow.md'), flowFile, { mode: 0o600 });
    return new Journal(dir);
  }

  static open(root: string, id: string): Journal {
    return new Journal(path.join(root, id));
  }

  /** Adds a line. It is on the disk when this returns; throws when it cannot be written, and then it did not happen. */
  add(fact: Fact, at: number, ms: number): Entry {
    if (this.fd === null) throw new Error('the journal of this run is closed');
    const entry: Entry = { at, ms: Math.round(ms), ...fact };
    fs.writeSync(this.fd, `${JSON.stringify(entry)}\n`);
    if (!LIGHT.has(fact.t) || (fact.t === 'wait' && fact.on === null)) fs.fsyncSync(this.fd);
    return entry;
  }

  /** A result as a file for people: the journal has it too, so a failure here loses nothing */
  result(name: string, number: number, round: number, entry: number | undefined, text: string): void {
    const file = `${String(number).padStart(2, '0')}-${plain(name)}${entry === undefined ? '' : `-${String(entry + 1).padStart(3, '0')}`}-round-${round}.md`;
    try {
      fs.writeFileSync(path.join(this.dir, 'results', file), text.endsWith('\n') ? text : `${text}\n`, { mode: 0o600 });
    } catch (err) {
      console.warn('[flows] could not write a result file:', err);
    }
  }

  close(): void {
    if (this.fd === null) return;
    fs.closeSync(this.fd);
    this.fd = null;
  }
}

function endsWithNewline(file: string, size: number): boolean {
  const fd = fs.openSync(file, 'r');
  try {
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] === 10;
  } finally {
    fs.closeSync(fd);
  }
}
