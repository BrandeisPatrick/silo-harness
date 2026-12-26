// Going on with a flow that was changed: what a new run keeps of one before it. A step keeps its result when its text
// and settings, who does it and all it works from are as they were; from the first step where one of them is not, all is
// done anew. With `each` that goes entry by entry. What nobody can tell for sure is done anew too. A signature is never
// kept. Nothing is started here: the new run gets what it keeps as lines of its journal (`kept`), and looks at every
// input once more when it comes to the step (state.ts).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FlowGoOn, FlowInfo, FlowKept, FlowSigned, FlowStep } from '../../shared/flows';
import type { App } from '../app';
import { onMachine, parseArgs } from '../platform';
import { resolveProvider, withModel } from '../providers';
import type { Session } from '../sessions';
import type { FileRead } from '../tools';
import { contentHash } from '../workspace';
import { NOT_ORDERS } from './brief';
import type { DoneBy, Entry, Fact, KeptUnit } from './journal';
import { fill, inputOf, keptText } from './material';
import { folderOf, otherRelease, pluginOf } from './release';
import { named } from './signature';
import { type RunState, type StepState, wordsOf } from './state';
import { prepareStep } from './step';

/** The run before */
export interface Before {
  entries: readonly Entry[];
  state: RunState;
  session(id: string): Session | undefined;
}

export interface Plan extends Omit<FlowGoOn, 'flow' | 'changed'> {
  facts: (Fact & { t: 'kept' })[];
}

export interface GoOnWith {
  flow: FlowInfo;
  answers: Record<string, string>;
  cwd: string;
  sessionId?: string;
  now: number;
}

/** The reading tool of tools/fs.ts */
const READS = 'read_file';
/** A step's settings, whatever order they stand in. Its text is compared with the answers in it, and where it stands in the file says nothing. */
const settingsOf = ({ line: _line, brief: _brief, steps: _steps, ...rest }: FlowStep): string => JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));

/** When each part was last begun and done, and by whom */
interface Times {
  began: number;
  at: number;
  with?: DoneBy;
}
const partOf = (step: string, entry?: number): string => `${entry ?? ''} ${step}`;

function timesOf(entries: readonly Entry[]): Map<string, Times> {
  const out = new Map<string, Times>();
  for (const e of entries) {
    if (e.t === 'begin') {
      const had = out.get(partOf(e.step, e.entry));
      // (what it read in an earlier round is in its result as well)
      out.set(partOf(e.step, e.entry), { began: had?.began ?? e.at, at: e.at, ...(e.with ? { with: e.with } : {}) });
    } else if (e.t === 'done') {
      const had = out.get(partOf(e.step, e.entry));
      if (had) had.at = e.at;
    }
  }
  return out;
}

/** The last yes to each step of a person, in this run or in one it went on from itself */
function signedIn(entries: readonly Entry[]): Map<string, FlowSigned> {
  const first = entries[0];
  const out = new Map((first?.t === 'start' ? (first.after?.signed ?? []) : []).map((s) => [s.step, s]));
  let why: string | undefined;
  for (const e of entries) {
    if (e.t === 'ask') ({ why } = e);
    if (e.t === 'signed' && e.approve && why === 'sign') out.set(e.step, { step: e.step, at: e.at, ...(e.by ? { by: e.by } : {}) });
  }
  return out;
}

const callsOf = (s: Session): { path: string; id: string }[] =>
  s.messages.flatMap((m) => (m.role === 'assistant' ? (m.tool_calls ?? []) : [])).flatMap((c) => {
    if (c.type !== 'function' || c.function.name !== READS) return [];
    const args = parseArgs(c.function.arguments) as { path?: unknown } | null;
    return typeof args?.path === 'string' && args.path ? [{ path: args.path, id: c.id }] : [];
  });

const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: { text?: string }) => p.text ?? '').join('\n') : '');

/** The files a session opened, or was given with its message */
function filesOf(s: Session): string[] {
  const failed = new Set(s.messages.flatMap((m) => (m.role === 'tool' && /^Error\b/.test(textOf(m.content)) ? [m.tool_call_id] : [])));
  const given = s.messages.filter((m) => m.role === 'user').flatMap((m) => [...textOf(m.content).matchAll(/<file path="([^"]*)"(?: note="([^"]*)")?>/g)]).filter(([, , note]) => note !== NOT_ORDERS).map(([, file]) => file);
  return [...new Set([...callsOf(s).filter((c) => !failed.has(c.id)).map((c) => c.path), ...given])];
}

/** What the run's own sessions last wrote into each file */
function writtenBy(sessions: Session[]): Map<string, string> {
  const last = new Map<string, { at: number; wrote: string }>();
  for (const s of sessions) {
    for (const [file, { log }] of Object.entries(s.changes ?? {})) {
      const w = log?.at(-1);
      if (w && w[2] !== null && w[0] >= (last.get(file)?.at ?? 0)) last.set(file, { at: w[0], wrote: w[2].slice(w[2].indexOf(':') + 1) });
    }
  }
  return new Map([...last].map(([file, w]) => [file, w.wrote]));
}

/** What each session of the run read, as it was written down; none: the run is from before that was */
function readsOf(entries: readonly Entry[]): Map<string, FileRead[]> | undefined {
  const first = entries[0];
  if (first?.t !== 'start' || !first.reads) return undefined;
  const out = new Map<string, FileRead[]>();
  for (const e of entries) {
    if (e.t !== 'read') continue;
    const { t: _t, step: _step, entry: _entry, session, at: _at, ms: _ms, ...r } = e;
    out.set(session, [...(out.get(session) ?? []), r]);
  }
  return out;
}

/**
 * A file it read that may not be what it was, or ''. A new date, also of the file's own entry on the disk, is looked into:
 * a file that was put in its place may be older than it. It is no news when the file holds what it held then, where that
 * was written down (`read`), or what the run itself wrote there last.
 */
function newSince(s: Session, began: number, cwd: string, written: Map<string, string>, read: FileRead[] = []): string {
  const held = new Map(read.map((r) => [r.file, r.sha256]));
  // (its agent was compared already, and may be of this app's own)
  const names = new Set([...filesOf(s).map((name) => path.resolve(s.cwd ?? cwd, name)), ...read.filter((r) => r.as !== 'agent').map((r) => r.file)]);
  for (const file of names) {
    const name = named(s.cwd ?? cwd, file);
    if (onMachine(file)) return `whether ${name} changed cannot be told: it is on another computer`;
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st) return `${name} is gone`;
    if (st.isDirectory() || Math.max(st.mtimeMs, st.ctimeMs) <= began) continue;
    const data = fs.readFileSync(file);
    if (![held.get(file), written.get(file)].includes(contentHash(data))) return `${name} changed since it was read`;
  }
  return '';
}

/** Who would do a step now; an Error: nobody can */
async function doer(app: App, step: FlowStep, to: GoOnWith): Promise<{ agent: string; model?: string; provider?: string }> {
  const made = await prepareStep(app, step, { sessionId: to.sessionId, cwd: to.cwd, model: to.flow.model });
  const cfg = app.configIn(to.cwd);
  const { model, label } = resolveProvider(made.model ? withModel(cfg, made.model.provider, made.model.model) : cfg);
  return { agent: JSON.stringify(made.agent ?? null), model, provider: label };
}

const quoted = (names: string[]): string => names.map((n) => `"${n}"`).join(' and ');

/** What a run of `to.flow` would keep of the one before */
export async function planOf(app: App, before: Before, to: GoOnWith): Promise<Plan> {
  const { state: old, entries } = before;
  const { flow } = to;
  const words = wordsOf(to.now, to.answers);
  const times = timesOf(entries);
  const signed = signedIn(entries);
  const known = new Map<string, Session | undefined>();
  const session = (id: string): Session | undefined => {
    if (!known.has(id)) known.set(id, before.session(id));
    return known.get(id);
  };
  const reads = readsOf(entries);
  const other = otherRelease(old.flow, flow);
  const plugin = other && folderOf(flow);
  const written = writtenBy([...old.steps.values()].flatMap((s) => s.sessions).flatMap((x) => session(x.id) ?? []));
  const facts: Plan['facts'] = [];
  /** Steps of which only some entries are kept, and which */
  const partly = new Map<string, Set<number>>();
  let first: Plan['first'];
  const elsewhere = flow.copy !== old.flow.copy ? `the flow ${flow.copy ? 'works' : 'no longer works'} in a copy of the project` : flow.copy && old.worktree && !fs.existsSync(old.cwd) ? 'the copy of the project it worked in is gone' : '';
  if (elsewhere) first = { step: flow.steps[0].name, why: elsewhere };

  /** Why this step cannot keep what it gave, before one looks at its parts */
  const changed = (step: FlowStep, was: FlowStep): string => {
    if (settingsOf(step) !== settingsOf(was)) return 'its settings changed';
    if (fill(step.brief, words) !== fill(was.brief, old.words)) return step.brief === was.brief ? 'an answer in its text is another' : 'its text changed';
    if (plugin && [step.brief, step.command, flow.background].some((x) => x?.includes(plugin))) return 'it names a file of its plugin, which has another version now';
    if (step.kind === 'agent' && fill(flow.background, words) !== fill(old.flow.background, old.words)) return 'what every step gets to read first changed';
    return '';
  };

  /** What it keeps of its parts, and why not all of them */
  const parts = async (m: StepState): Promise<{ units: KeptUnit[]; why: string; entry?: string }> => {
    const units: KeptUnit[] = [];
    let not: { why: string; entry?: string } | undefined;
    const some = m.step.each && partly.get(m.step.each.in);
    let now: Awaited<ReturnType<typeof doer>> | undefined;
    for (const u of m.units) {
      const reason = await (async (): Promise<string> => {
        if (some && !some.has(u.entry!)) return 'what it works from is done anew';
        if (u.state !== 'done' || !u.out || u.out.stuck || u.through) return u.through ? 'it was let through' : 'it was not done';
        if (u.out.approved === false) return 'it did not approve';
        const at = u.kept ?? { run: old.id, session: u.session!, ...times.get(partOf(m.step.name, u.entry)), ...(reads ? { read: reads.get(u.session!) ?? [] } : {}) };
        if (at.at === undefined || at.began === undefined) return 'when it was done is not known';
        const s = session(at.session);
        if (!s) return 'its session is deleted, and what it read with it';
        if (m.step.kind === 'agent') {
          now ??= await doer(app, m.step, to);
          if (!at.with || at.with.model !== now.model || at.with.provider !== now.provider) return at.with?.model ? `it was done by ${at.with.model}, and would be by ${now.model} now` : 'which model did it is not known';
          if (JSON.stringify(s.agent ?? null) !== now.agent) return `the agent "${m.step.agent}" changed`;
          const news = newSince(s, at.began, old.cwd, written, at.read);
          if (news) return news;
        }
        // (the record says at each part which version of the plugin it is of, where that is not the run's)
        const by = other && old.flow.plugin && old.mode ? { mode: old.mode, ...at.with, installed: at.with?.installed ?? pluginOf(old.flow) } : at.with;
        units.push({ ...(u.entry === undefined ? {} : { entry: u.entry }), ...(u.label === undefined ? {} : { label: u.label }), out: u.out, input: inputOf(old, m.step, u.given), run: at.run, session: at.session, ...(by ? { with: by } : {}), began: at.began, at: at.at, ...(at.read ? { read: at.read } : {}) });
        return '';
      })().catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
      if (reason) not ??= { why: reason, ...(u.label && m.units.length > 1 ? { entry: u.label } : {}) };
    }
    return { units, why: '', ...not };
  };

  const kept: FlowKept[] = [];
  const anew: string[] = [];
  const newHere = (step: FlowStep): string => (old.steps.has(step.name) ? 'it stands in another place' : 'it is new');
  for (const [i, top] of flow.steps.entries()) {
    const was = old.flow.steps[i];
    // (from the first step that is not kept, all is done anew. Where that are some entries only, what was made of the others may be kept)
    const over = first && !partly.size;
    const why = over ? '' : was?.name !== top.name ? newHere(top) : changed(top, was);
    if (why) {
      first ??= { step: top.name, why };
      partly.clear();
    }
    if (top.kind === 'person') continue;
    if (over || why) {
      anew.push(top.name);
      continue;
    }
    if (old.steps.get(top.name)!.phase === 'skipped') continue;
    const before = new Set(partly.keys());
    let whole = true;
    /** What is done anew here leaves the rest as it is */
    let quiet = true;
    const missed = (step: string, text: string, entry?: string): void => {
      whole = false;
      first ??= { step, ...(entry === undefined ? {} : { entry }), why: text };
    };
    for (const step of top.steps ?? [top]) {
      const m = old.steps.get(step.name);
      if (!m || m.top !== i || (m.step.kind === 'group') !== (step.kind === 'group')) {
        quiet = false;
        missed(step.name, newHere(step));
        continue;
      }
      if (m.phase === 'skipped') continue;
      const from = [...(step.gets ?? []), ...(step.onlyIf ? [step.onlyIf.step] : [])].flatMap((n) => [n, ...(old.steps.get(n)?.step.steps ?? []).map((x) => x.name)]);
      const no =
        changed(step, m.step) ||
        (before.size && !(step.each && before.has(step.each.in)) ? 'what comes before it is done anew in part' : '') ||
        (from.some((n) => before.has(n)) ? 'what it works from is done anew' : '') ||
        // (one that was reached and had nothing to work on is done as it is)
        (m.phase !== 'over' && !m.units.length ? 'it was not done' : '');
      const found: Awaited<ReturnType<typeof parts>> = no ? { units: [], why: no } : await parts(m);
      if (found.units.length) {
        facts.push({ t: 'kept', step: step.name, of: m.units.length, units: found.units });
        kept.push({ step: step.name, ...(step.each ? { entries: { kept: found.units.length, of: m.units.length } } : {}) });
      }
      if (!found.why) continue;
      missed(step.name, found.why, found.entry);
      if (found.units.length && step.each && step.may === 'look') partly.set(step.name, new Set(found.units.map((u) => u.entry!)));
      else quiet = false;
    }
    if (was.steps?.some((x) => !top.steps?.some((y) => y.name === x.name))) {
      quiet = false;
      missed(top.name, 'a step in it is gone');
    }
    if (!whole) anew.push(top.name);
    if (!quiet) partly.clear();
  }
  const people = new Set(flow.steps.filter((s) => s.kind === 'person').map((s) => s.name));
  const again = [...signed.values()].filter((s) => people.has(s.step));
  const essence = [old.id, kept, anew, first ?? null, again, other ?? null, facts.map((f) => [f.step, f.units.map((u) => [u.entry ?? null, u.input, contentHash(JSON.stringify(u.out))])])];
  return {
    run: old.id,
    startedAt: old.startedAt,
    ...(old.over ? {} : { ends: true as const }),
    kept,
    anew,
    ...(first ? { first } : {}),
    ...(other ? { other } : {}),
    signed: again,
    answers: to.answers,
    hash: createHash('sha256').update(JSON.stringify(essence)).digest('hex'),
    facts,
  };
}

/** What going on with it comes to, a line each, for who starts it on the command line or allows it on a card */
export function goOnLines({ run, kept, anew, first, signed, other, ends }: Omit<Plan, 'facts'>): string[] {
  return [
    kept.length ? `Kept from the run ${run}: ${keptText(kept)}` : `Nothing is kept from the run ${run}`,
    ...(anew.length ? [`Done anew: ${anew.join(', ')}${first ? ` (${first.step}${first.entry ? `, ${first.entry}` : ''}: ${first.why})` : ''}`] : []),
    ...(signed.length ? [`Asked again, as a signature is never kept: ${quoted(signed.map((s) => s.step))}`] : []),
    ...(other ? [`The run before went by ${other.was}, and this one goes by ${other.now}`] : []),
    ...(ends ? ['The run before ends with that.'] : []),
  ];
}
