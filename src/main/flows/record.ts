// The record of a run: one file that a person can read and keep, worked out from the run's folder alone. As Markdown,
// or as JSON with the same content. It says what the app knows, and what that is worth: a name in it is the name of a
// user account. Pure.

import { createHash } from 'node:crypto';
import type { FlowLimits, FlowMaySign, FlowOthers, FlowRelease, FlowRunState, FlowStep, FlowStepState } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import { BASH_TOOLS, modeWords } from '../permissions';
import { scrub } from '../platform';
import type { FileRead } from '../tools';
import { limitsText } from './limits';
import type { AskWhy, DoneBy, Entry } from './journal';
import { exitOf, shownFor, throughLines, toldFiles } from './material';
import { type Base, named, type Shown } from './signature';
import { signedBy } from './signers';
import { apply, firstOf, replay, runOf, type RunState, signedBefore } from './state';

/** One session's work on a step in one round. With `each` there is one for every entry. */
export interface RecordPart {
  round: number;
  /** each: which entry, from 1, and a few words of it */
  entry?: number;
  of?: string;
  /** The session it was done in: its whole conversation is there as long as nobody deletes it */
  session: string;
  agent?: string;
  model?: string;
  provider?: string;
  mode?: PermissionMode;
  /** The version of the run's plugin that was installed by then, where the run goes by another: its agents, skills and scripts were of this one */
  installed?: string;
  startedAt: string;
  endedAt?: string;
  /** Seconds the run worked in between: the time it waited for a person or was closed is not in it */
  seconds?: number;
  tokens?: number;
  /** Not there when the price of the model is unknown */
  usd?: number;
  outcome: 'done' | 'approved' | 'not approved' | 'stuck' | 'failed' | 'not finished';
  /** It was done in this run, before the one the record is of, which kept the result: its times are of then */
  keptFrom?: string;
  /** A person let the run go on without what it gave, or though it did not approve */
  letThrough?: { at: string; by?: string };
  /** A command */
  exit?: number;
  result?: string;
  problems?: string[];
  /** The files its agent opened with read_file or was given, each as it was then, in the run `keptFrom` if there is one. What a search showed, and what a command read, is not among them */
  read?: RecordRead[];
}

export interface RecordRead {
  /** From the run's folder; whole when it lies outside of it */
  file: string;
  /** Of the whole file, also when only `parts` of it were read. Not there for one that may hold keys (`secret`) */
  sha256?: string;
  secret?: true;
  bytes: number;
  /** "lines 1 to 400 of 5200"; none: all of it */
  parts?: string[];
  /** The text of the step carried it, or it is the file of its agent, or of a skill */
  as?: 'attached' | 'agent' | 'skill';
}

/** Where the folder's repository was when the run began */
export interface RecordCommit {
  /** false: the folder is in no repository */
  git: boolean;
  /** None: no commit yet */
  id?: string;
  /** Files that were not as in it, from the run's folder: changed, new or gone */
  uncommitted?: string[];
  /** … and so many more */
  more?: number;
  /** It is how it was when the run began that this one goes on from: what that one changed is signed for here */
  before?: true;
}

export interface RecordStep {
  step: string;
  /** The ## heading it is under, side by side with others */
  under?: string;
  what: 'agent' | 'command' | 'signature' | 'side by side';
  command?: string;
  state: FlowStepState;
  note?: string;
  tokens?: number;
  usd?: number;
  parts: RecordPart[];
  /** It sent the run back */
  back: { at: string; to: string; round: number; problems: string[]; note?: string }[];
}

/** What a person was asked, and what they answered */
export interface RecordAnswer {
  step: string;
  /** signature: a step that asks for one. decision: a check did not approve after its last round, or a step was stuck */
  what: 'signature' | 'decision';
  /** Who it is for, as the file says */
  person?: string;
  question: string;
  askedAt: string;
  /** What was on the screen, by its title; `round`: of that step */
  shown: { title: string; round?: number }[];
  /** The changed files as the page told of them: these by name (`how`: the ones that were new or deleted) … */
  files: string[];
  how?: Record<string, 'new' | 'deleted'>;
  /** … of these folders, which git ignores, how many, and so many `more` that the page only counted */
  folders?: { folder: string; files: number }[];
  more?: number;
  /** Folders that were not looked at, when `uncovered` does not name all of them */
  left?: number;
  /** Files git ignores that whoever signed left out: what is in them is not signed for */
  leftOut?: { file: string; at: string; by?: string; via?: 'phone' }[];
  /** Files that another run of a flow, or another session, wrote meanwhile, by whose they are: not signed for either */
  others?: FlowOthers[];
  /** They had said yes to this step in the run before, and were told so; `done`: the steps after it that were done then, and are not done again */
  before?: { by?: string; at: string; done?: string[] };
  /** What the run had gone on without by then: it stood above the buttons, and the hash covers it */
  letThrough?: string[];
  /** Which changes to files it does not cover, and why; not there when it covers all of them (but see `proves`) */
  uncovered?: string;
  /** What they were told when another version of the plugin was installed than the run goes by, or its flow's file had changed */
  flowNow?: string;
  /** Of the results and changed files that were shown, of the names in `leftOut`, of `uncovered` and of `flowNow` */
  hash: string;
  answer: 'approved' | 'sent back' | 'not answered';
  at?: string;
  by?: string;
  via?: 'phone' | 'case';
  /** A signature: the accounts that might have given it, and who said so; 'any': nobody had said. Not there in a run from before this was written down */
  may?: FlowMaySign | 'any';
  /** Its step wants another account than the one that signed these */
  otherThan?: string[];
  /** Earlier signatures of this run that the same account gave */
  sameAs?: string[];
  note?: string;
  /** Sent back: only these entries, from 1 */
  entries?: number[];
}

export interface RecordAction {
  at: string;
  step: string;
  /** each: which entry, from 1 */
  entry?: number;
  session: string;
  tool: string;
  what: string;
  given?: string;
}

export interface FlowRecord {
  /** The form of this file, for programs that read it */
  record: 1;
  flow: string;
  /** What it was started with, in a few words: beside the flow's name it tells the run from the others */
  about?: string;
  description?: string;
  /** The plugin its flow is from; a run from before this was written down has the name alone */
  plugin?: { name: string } & Partial<FlowRelease>;
  run: string;
  state: FlowRunState;
  reason?: string;
  /** What a person let through, a line each: "Let through without a result: Rules: C-050, by ada" */
  letThrough?: string[];
  startedAt: string;
  startedBy?: string;
  startedFrom?: string;
  endedAt?: string;
  folder: string;
  /** Its flow was changed after another run, and it went on from that: what it kept of it, by step */
  goesOnFrom?: { run: string; startedAt: string; /** The plugin that one went by, where it is another or another version */ plugin?: { name: string } & Partial<FlowRelease>; kept: { step: string; entries?: { kept: number; of: number } }[] };
  /** The run that went on from this one, with a changed flow */
  wentOnAs?: string;
  /** Not there in a run from before this was written down */
  commit?: RecordCommit;
  /** Which files the steps read was written down (RecordPart.read). Not for a part that was kept from a run before this was: it has `keptFrom` and no `read` */
  reads?: true;
  /** It worked in a copy of the project: the worktree and its branch */
  copy?: { path: string; branch: string };
  mode?: PermissionMode;
  answers: Record<string, string>;
  limits: FlowLimits;
  spent: { usd?: number; tokens: number; minutes: number };
  proves: string[];
  steps: RecordStep[];
  signatures: RecordAnswer[];
  refused: (RecordAction & { why: string })[];
  /**
   * What reached past this computer. maybe: a command, which may have: only one whose step says `may: act outside` did for
   * sure. how: ok, failed, running: it had not ended when this was written, or cut: it was stopped, and how far it got is
   * not known. exit: a command's exit code
   */
  outside: (RecordAction & { how: 'ok' | 'failed' | 'cut' | 'running'; exit?: number; maybe?: true })[];
  /** Steps whose agents may run commands and not act outside: which they ran is in their sessions, and not in `outside` */
  unlisted: string[];
  /** Pauses, raised limits, a restart in the middle of a step, … */
  events: { at: string; what: string }[];
  file: { path: string; sha256: string; text: string };
  written: { at: string; by: string };
}

const PROVES = [
  'Silo Harness wrote this from the journal the run kept on the computer it ran on.',
  'A name here is that of the user account of that computer. That the person at the keyboard was its owner is not checked.',
  'The silo command takes no signature from a command of an agent, which it knows by the variable SILO_AGENT_SESSION. A program that takes the variable away is not noticed, nor is a script that an agent starts in a terminal the person opened on another machine or in a shell other than zsh, bash or sh.',
  'An answer on a phone came over the link of the phone page. It has the same name, whoever had the link.',
  'A signature is for what its hash stands for: the results and changed files that were on the screen. Had one of them changed before the answer, it would have been asked again.',
  'Files that another run of a flow, or another session of the app, wrote meanwhile are named beside it and are not part of it. That they are another\'s is told from what each session wrote with its own file tools. A file this run touched as well, or a program did, is part of it.',
  'It does not cover what a command changed outside the project, or in folders of installed packages and of caches (node_modules, .venv, .cache and the like). What else it does not cover stands beside it.',
  'Where a … stands in place of a key or a password, the app knew it and left it out.',
  'The file is not sealed. Whoever has it can change it, so keep it where that would be noticed.',
];

const pad = (n: number): string => String(n).padStart(2, '0');

/** "2026-12-25T19:57:46+01:00": the time on the wall there, and which that was */
export function stamp(ms: number): string {
  const d = new Date(ms);
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

const cents = (usd: number): number => Math.round(usd * 10_000) / 10_000;

const kindOf = (s: FlowStep): RecordStep['what'] => (s.kind === 'group' ? 'side by side' : s.kind === 'person' ? 'signature' : s.kind);

/** null: the journal does not say how the run began */
export function recordOf(entries: readonly Entry[], raw: string, made: { now: number; by: string }): FlowRecord | null {
  const first = entries[0];
  if (first?.t !== 'start' || !replay(entries)) return null;
  const state = firstOf(first);
  const steps = new Map<string, RecordStep>();
  for (const [name, { step, top }] of state.steps) {
    const above = state.flow.steps[top];
    steps.set(name, { step: name, ...(above.name === name ? {} : { under: above.name }), what: kindOf(step), ...(step.command ? { command: step.command } : {}), state: 'todo', parts: [], back: [] });
  }
  const signatures: RecordAnswer[] = [];
  const refused: FlowRecord['refused'] = [];
  const outside: FlowRecord['outside'] = [];
  const events: FlowRecord['events'] = [];
  /** By session: the part it works on, when that began, and what the session had cost before */
  const at = new Map<string, { part: RecordPart; ms: number; before: { tokens: number; usd?: number } }>();
  /** The commands of `run:` steps that began, by session: no entry says yet how they ended. waits: one nobody has allowed yet, so nothing ran */
  const begun = new Map<string, { did: { at: string; step: string; session: string; tool: string; what: string }; waits?: boolean }>();
  const reached = (step: string, x: Omit<FlowRecord['outside'][number], 'maybe'>): void => {
    const of = state.steps.get(step)!.step;
    outside.push({ ...x, ...(BASH_TOOLS.has(x.tool) && !(of.kind === 'command' && of.may === 'outside') ? { maybe: true as const } : {}) });
  };
  const happened = (e: Entry, what: string): void => void events.push({ at: stamp(e.at), what });
  const action = (e: Entry & { t: 'refused' | 'acted' }) => ({ at: stamp(e.at), step: e.step, ...(e.entry === undefined ? {} : { entry: e.entry + 1 }), session: e.session, tool: e.tool, what: e.what, ...(e.given ? { given: e.given } : {}) });

  for (const e of entries.slice(1)) {
    const s = 'step' in e ? state.steps.get(e.step) : undefined;
    if ('step' in e && !s) continue;
    const unit = s?.units.find((u) => u.entry === ('entry' in e ? e.entry : undefined));
    switch (e.t) {
      case 'copy':
        happened(e, `A copy of the project was made: ${e.path}, branch ${e.branch}.`);
        break;
      case 'begin': {
        const known = at.get(e.session);
        if (s!.step.kind === 'command') {
          const before = begun.get(e.session);
          if (before && !before.waits) reached(e.step, { ...before.did, how: 'cut' });
          begun.set(e.session, { did: { at: stamp(e.at), step: e.step, session: e.session, tool: 'bash', what: s!.step.command ?? '' } });
        }
        // Cut off in the middle, and it goes on: the same work
        if (known && known.part.outcome === 'not finished' && known.part.round === s!.round) break;
        const part: RecordPart = { round: s!.round, ...(e.entry === undefined ? {} : { entry: e.entry + 1, ...(unit?.label ? { of: unit.label } : {}) }), session: e.session, ...whoOf(e.with), startedAt: stamp(e.at), outcome: 'not finished' };
        steps.get(e.step)!.parts.push(part);
        at.set(e.session, { part, ms: e.ms, before: { ...(state.spent.get(e.session) ?? { tokens: 0, usd: 0 }) } });
        break;
      }
      case 'wait': {
        const its = unit?.session ? begun.get(unit.session) : undefined;
        if (its) its.waits = e.on !== null;
        break;
      }
      case 'spent': {
        const now = at.get(e.session);
        if (!now) break;
        now.part.tokens = e.tokens - now.before.tokens;
        if (e.usd === undefined || now.before.usd === undefined) delete now.part.usd;
        else now.part.usd = cents(e.usd - now.before.usd);
        break;
      }
      case 'done':
      case 'fail': {
        const now = unit?.session ? at.get(unit.session) : undefined;
        if (!now) break;
        const ran = begun.get(unit!.session!);
        begun.delete(unit!.session!);
        const end = e.t === 'done' ? (e.out.exit?.toString() ?? exitOf(e.out.text)) : undefined;
        // (a journal of before these were noted, and one that ran: a command that did not run has no code)
        if (ran && e.t === 'done' && end !== undefined) reached(e.step, { ...ran.did, at: stamp(e.at), how: e.out.exit === undefined ? 'cut' : e.out.exit ? 'failed' : 'ok', ...(e.out.exit === undefined ? {} : { exit: e.out.exit }) });
        Object.assign(now.part, { endedAt: stamp(e.at), seconds: Math.round((e.ms - now.ms) / 1000) });
        if (e.t === 'fail') Object.assign(now.part, { outcome: 'failed', result: e.why });
        else {
          const { stuck, approved, text, problems, exit } = e.out;
          Object.assign(now.part, { outcome: stuck ? 'stuck' : approved === undefined ? 'done' : approved ? 'approved' : 'not approved', ...(exit === undefined ? {} : { exit }), result: text, ...(problems?.length ? { problems } : {}) });
        }
        break;
      }
      case 'later':
        happened(e, `"${e.step}"${e.entry === undefined ? '' : `, entry ${e.entry + 1},`} got no answer from its provider, and was to try again at ${stamp(e.until)}: ${e.why}`);
        break;
      case 'cut':
        happened(e, `The app was closed in the middle of "${e.step}"${e.entry === undefined ? '' : `, entry ${e.entry + 1}`}. It went on in its session.`);
        break;
      case 'again':
        happened(e, `"${e.step}" was tried again${e.note ? `, with the note: ${e.note}` : '.'}`);
        break;
      case 'accept':
        happened(e, `The run went on without what "${e.step}" could not do${state.verdict?.by ? `, ${state.verdict.by} said so` : ''}.`);
        break;
      case 'go':
        if (e.back) steps.get(e.from)?.back.push({ at: stamp(e.at), to: e.back.to, round: state.steps.get(e.from)?.round ?? 0, problems: e.back.problems.flat(), ...(e.back.note ? { note: e.back.note } : {}) });
        break;
      case 'ask': {
        const last = signatures.at(-1);
        // A file changed while they looked: they were asked again, and only what they answered counts
        if (last?.step === e.step && last.answer === 'not answered') signatures.pop();
        signatures.push(asked(state, e.step, e.why, e));
        break;
      }
      case 'signed': {
        const last = signatures.at(-1);
        if (last?.step !== e.step || last.answer !== 'not answered') break;
        if (e.others) last.others = e.others;
        if (!last.others?.length) delete last.others;
        if (last.what === 'signature') {
          const [before, { otherThan }] = [e.approve && e.by ? signedBy(state, e.step, e.by) : [], state.steps.get(e.step)!.step];
          Object.assign(last, { ...(e.may ? { may: e.may } : {}), ...(otherThan ? { otherThan } : {}), ...(before.length ? { sameAs: before } : {}) });
        }
        Object.assign(last, { answer: e.approve ? 'approved' : 'sent back', at: stamp(e.at), ...(e.by ? { by: e.by } : {}), ...(e.via ? { via: e.via } : {}), ...(e.note ? { note: e.note } : {}), ...(e.entries ? { entries: e.entries.map((n) => n + 1) } : {}) });
        break;
      }
      case 'refused':
        begun.delete(e.session);
        refused.push({ ...action(e), why: e.why });
        break;
      case 'acted':
        begun.delete(e.session);
        reached(e.step, { ...action(e), how: e.how, ...(e.exit === undefined ? {} : { exit: e.exit }) });
        break;
      case 'read': {
        const part = at.get(e.session)?.part;
        if (part) reading(part, e, named(state.cwd, e.file));
        break;
      }
      case 'held':
        happened(e, `A hook did not let the result of "${e.step}"${e.entry === undefined ? '' : `, entry ${e.entry + 1},`} pass: ${e.why}`);
        break;
      case 'pause':
        happened(e, e.hand ? `It was paused${e.by ? `, ${e.by} said so` : ''}.` : `It paused. ${e.reason}`);
        break;
      case 'resume':
        happened(e, `It went on${e.by ? `, ${e.by} said so` : ''}${e.limits && Object.keys(e.limits).length ? `. Its limits from then on: ${limitsText({ ...state.limits, ...e.limits })}` : ''}.`);
        break;
      case 'mode':
        happened(e, `From here on its steps worked in the permission mode ${modeWords(e.mode).name}.`);
        break;
      case 'taken':
        happened(e, `It was a run of the command line until here, and went on in the app${e.by ? `, ${e.by} said so` : ''}.`);
        break;
      case 'stop':
        happened(e, 'It was stopped.');
        break;
      case 'next':
        happened(e, `It went on as the run ${e.run}, with the changed flow${e.by ? `, ${e.by} said so` : ''}.`);
        break;
    }
    apply(state, e);
    if (e.t === 'open') {
      const { round, units, step } = state.steps.get(e.step)!;
      for (const { kept, entry, label, out } of units) {
        if (!kept || !out) continue;
        const cost = step.kind === 'command' && out.exit !== undefined ? { exit: out.exit } : {};
        const part: RecordPart = { round, ...(entry === undefined ? {} : { entry: entry + 1, ...(label ? { of: label } : {}) }), session: kept.session, keptFrom: kept.run, ...whoOf(kept.with), startedAt: stamp(kept.began), endedAt: stamp(kept.at), outcome: out.approved === undefined ? 'done' : 'approved', ...cost, result: out.text, ...(out.problems?.length ? { problems: out.problems } : {}), ...(kept.read ? { read: [] } : {}) };
        for (const r of kept.read ?? []) reading(part, r, named(first.cwd, r.file));
        steps.get(e.step)!.parts.push(part);
      }
    }
    if (e.t === 'accept' || e.t === 'go')
      for (const { units } of state.steps.values())
        for (const u of units) {
          const part = u.through && u.session ? at.get(u.session)?.part : undefined;
          if (part) part.letThrough ??= { at: stamp(e.at), ...(u.through!.by ? { by: u.through!.by } : {}) };
        }
  }

  const run = runOf(state);
  const base = first.base ?? state.base;
  for (const { did, waits } of begun.values()) {
    const works = !state.over && state.steps.get(did.step)!.units.some((u) => u.session === did.session && u.state === 'running');
    if (!waits) reached(did.step, { ...did, how: works ? 'running' : 'cut' });
  }
  for (const r of run.steps) {
    const to = steps.get(r.step)!;
    Object.assign(to, { state: r.state, ...(r.note ? { note: r.note } : {}), ...(r.tokens === undefined ? {} : { tokens: r.tokens }), ...(r.usd === undefined ? {} : { usd: cents(r.usd) }) });
  }
  return hidden({
    record: 1,
    flow: run.flow.name,
    ...(run.about ? { about: run.about } : {}),
    ...(run.flow.description ? { description: run.flow.description } : {}),
    ...(run.flow.plugin ? { plugin: { name: run.flow.plugin, ...run.flow.release } } : {}),
    run: run.id,
    state: run.state,
    ...(run.reason ? { reason: run.reason } : {}),
    ...(run.through ? { letThrough: run.through } : {}),
    startedAt: stamp(run.startedAt),
    ...(first.by ? { startedBy: first.by } : {}),
    ...(first.from ? { startedFrom: first.from } : {}),
    ...(run.endedAt === undefined ? {} : { endedAt: stamp(run.endedAt) }),
    folder: first.cwd,
    ...(run.after ? { goesOnFrom: { run: run.after.run, startedAt: stamp(run.after.startedAt), ...(first.after?.plugin ? { plugin: first.after.plugin } : {}), kept: run.after.kept } } : {}),
    ...(run.next ? { wentOnAs: run.next } : {}),
    ...(base ? { commit: { ...commitOf(base, base === first.base ? first.cwd : state.cwd), ...(first.baseAt === undefined ? {} : { before: true as const }) } } : {}),
    ...(first.reads ? { reads: true as const } : {}),
    ...(run.worktree ? { copy: run.worktree } : {}),
    ...(first.mode ? { mode: first.mode } : {}),
    answers: first.answers,
    limits: run.limits,
    spent: { ...(run.spent.usd === undefined ? {} : { usd: cents(run.spent.usd) }), tokens: run.spent.tokens, minutes: run.spent.minutes },
    proves: PROVES,
    steps: [...steps.values()],
    signatures,
    refused,
    outside,
    unlisted: [...state.steps.values()].filter(({ step: s }) => s.kind === 'agent' && (s.may === 'commands' || s.may === 'files') && steps.get(s.name)!.parts.length).map(({ step: s }) => s.name),
    events,
    file: { path: run.flow.file, sha256: createHash('sha256').update(raw).digest('hex'), text: raw },
    written: { at: stamp(made.now), by: made.by },
  });
}

/** One line for each file and state of it, with the parts that were read; once all of it was, no part is said */
function reading(part: RecordPart, r: FileRead, file: string): void {
  part.read ??= [];
  const known = part.read.find((x) => x.file === file && x.sha256 === r.sha256 && x.bytes === r.bytes && x.as === r.as);
  if (!known) part.read.push({ file, ...(r.sha256 ? { sha256: r.sha256 } : {}), ...(r.secret ? { secret: r.secret } : {}), bytes: r.bytes, ...(r.part ? { parts: [r.part] } : {}), ...(r.as ? { as: r.as } : {}) });
  else if (!r.part) delete known.parts;
  else if (known.parts && !known.parts.includes(r.part)) known.parts.push(r.part);
}

/** So many files are named that were not as in the commit */
const NAMED_UNCOMMITTED = 100;
function commitOf({ top, head, dirty }: Base, cwd: string): RecordCommit {
  const files = Object.keys(dirty).map((f) => named(cwd, f)).sort();
  return { git: top !== undefined, ...(head ? { id: head } : {}), ...(files.length ? { uncommitted: files.slice(0, NAMED_UNCOMMITTED) } : {}), ...(files.length > NAMED_UNCOMMITTED ? { more: files.length - NAMED_UNCOMMITTED } : {}) };
}

const whoOf = (w: DoneBy | undefined): Partial<RecordPart> => (w ? { ...(w.agent ? { agent: w.agent } : {}), ...(w.model ? { model: w.model } : {}), ...(w.provider ? { provider: w.provider } : {}), mode: w.mode, ...(w.installed ? { installed: w.installed } : {}) } : {});

function asked(state: RunState, step: string, why: AskWhy, e: { at: number } & Shown): RecordAnswer {
  const { text, person, shows } = shownFor(state, step, why);
  const { out, mayLeave: _, ...told } = toldFiles(e);
  const letThrough = throughLines(state);
  const before = why === 'sign' ? signedBefore(state, step) : undefined;
  return {
    step,
    what: why === 'sign' ? 'signature' : 'decision',
    ...(person ? { person } : {}),
    question: text,
    askedAt: stamp(e.at),
    shown: shows.map(({ title }) => ({ title, ...(state.steps.has(title) ? { round: state.steps.get(title)!.round } : {}) })),
    files: [],
    ...told,
    ...(out ? { leftOut: out.map((x) => ({ file: x.name, at: stamp(x.at), ...(x.by ? { by: x.by } : {}), ...(x.via ? { via: x.via } : {}) })) } : {}),
    ...(letThrough.length ? { letThrough } : {}),
    ...(before ? { before: { ...before, at: stamp(before.at) } } : {}),
    ...(e.uncovered ? { uncovered: e.uncovered } : {}),
    ...(e.flowNow ? { flowNow: e.flowNow } : {}),
    hash: e.hash,
    answer: 'not answered',
  };
}

/** Every text without the secrets the app knows, and the shapes they take in text */
function hidden<T>(v: T): T {
  if (typeof v === 'string') return scrub(v) as T;
  if (Array.isArray(v)) return v.map(hidden) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hidden(x)])) as T;
  return v;
}
