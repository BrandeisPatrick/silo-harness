// What steps hand to each other: the results a step gets, the entries of its `each`, and what a person is shown before
// signing. Results go on whole, never retold. Pure.

import { createHash } from 'node:crypto';
import type { FlowFiles, FlowKept, FlowSignoff, FlowStep } from '../../shared/flows';
import { isRecord } from '../platform';
import type { Out } from './journal';
import type { RunState, StepState } from './state';

/** How a command ended: the last such line of what it gave (tools/shell.ts). None: it did not run */
export const exitOf = (text: string): string | undefined => [...text.matchAll(/\[exit code: ([^\]\n]*)\]/g)].pop()?.[1];

export interface Material {
  /** The step it comes from */
  from: string;
  text: string;
}

export const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

export const numbered = (lines: readonly string[]): string => lines.map((l, i) => `${i + 1}. ${l.trim().replace(/\n/g, '\n   ')}`).join('\n');

/** An entry of a list as text: "id: 17", "customer: Ada" on lines of their own */
export function entryText(value: unknown): string {
  if (!isRecord(value)) return typeof value === 'string' ? value : JSON.stringify(value);
  return Object.entries(value).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
}

/** A few words that tell an entry from the others: its first fields, or its first line */
function entryLabel(value: unknown): string {
  if (isRecord(value)) return clip(Object.values(value).slice(0, 2).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(', '), 60);
  return clip(entryText(value).split('\n').find((l) => l.trim()) ?? '', 60);
}

/** The answers to what the flow asks for (and {today}), in place of their {words} */
export function fill(text: string, words: Record<string, string>): string {
  return text.replace(/\{([\w-]+)\}/g, (all, word: string) => (Object.hasOwn(words, word) ? words[word] : all));
}

/** What was handed over as one text, a check's problems with it */
export const outText = (out: Out | undefined): string => {
  if (!out) return '';
  return out.problems?.length ? `${out.text.trim()}\n\nProblems:\n${numbered(out.problems)}`.trim() : out.text;
};

/** What a step or an entry gave; what a person let through gave nothing, and whoever gets it is told */
const givenBy = (out: Out | undefined): string => (out?.stuck ? `(Not done: ${outText(out)})` : outText(out));

/** One step's whole result; with `each`, the entries' results in the entries' order */
export function resultOf(s: StepState): string {
  if (s.phase === 'skipped') return `(This step was skipped: ${s.why}.)`;
  if (s.signed) return s.signed;
  if (!s.step.each) return givenBy(s.units[0]?.out);
  if (!s.units.length) return `(There was nothing to work on: ${s.none ? `"${s.none}" gave no list` : 'the list was empty'}.)`;
  const parts = s.units.map((u, i) => `### ${i + 1}. ${u.label ?? ''}\n${givenBy(u.out)}`);
  if (s.left) parts.push(`(${s.left} more ${s.left === 1 ? 'entry was' : 'entries were'} not worked on: the flow says at most ${s.step.each.max}.)`);
  return parts.join('\n\n');
}

/** A step, or the steps side by side under it */
export function membersOf(state: RunState, name: string): StepState[] {
  const s = state.steps.get(name);
  if (!s) return [];
  return s.step.steps ? s.step.steps.map((k) => state.steps.get(k.name)!) : [s];
}

/** The results a step gets: those it names, else the step before it that was not skipped */
export function handed(state: RunState, step: FlowStep): Material[] {
  const at = state.steps.get(step.name)!.top;
  const before = state.flow.steps.slice(0, at).filter((s) => state.steps.get(s.name)!.phase !== 'skipped');
  const names = step.gets ?? (step.each || !before.length ? [] : [before[before.length - 1].name]);
  return names.flatMap((n) => membersOf(state, n)).map((s) => ({ from: s.step.name, text: resultOf(s) }));
}

/** All that a part of a step works from, as a hash: the text every step gets, its own, the results it gets and its entry */
export function inputOf(state: RunState, step: FlowStep, given?: string): string {
  const all = [fill(state.flow.background, state.words), fill(step.brief, state.words), step.command ?? null, handed(state, step), given ?? null];
  return createHash('sha256').update(JSON.stringify(all)).digest('hex');
}

/** What an `each` step works through: the other step's list, or the results of its own entries */
export function entriesOf(state: RunState, step: FlowStep): { entries: { label: string; text: string }[]; left: number; none?: string } {
  if (!step.each) return { entries: [], left: 0 };
  const values = membersOf(state, step.each.in).flatMap((s): unknown[] => {
    if (s.phase === 'skipped') return [];
    if (s.step.each) return s.units.map((u) => u.out?.value ?? givenBy(u.out));
    const v = s.units[0]?.out?.value;
    return Array.isArray(v) ? v : [];
  });
  const entries = values.slice(0, step.each.max).map((v) => ({ label: entryLabel(v), text: entryText(v) }));
  // (what an entry of another `each` step was about says more than the first words of its result)
  const from = membersOf(state, step.each.in);
  if (from.length === 1 && from[0].step.each) entries.forEach((e, i) => (e.label = from[0].units[i].label ?? e.label));
  const none = from.find((s) => !s.step.each && s.units[0]?.through)?.step.name;
  return { entries, left: values.length - entries.length, ...(none ? { none } : {}) };
}

/** The word a step gave, for `only if` */
export const wordOf = (s: StepState | undefined): unknown => (s && s.phase !== 'skipped' ? s.units[0]?.out?.value : undefined);

/** A command that did not end well, with what it printed: whoever puts it right sees the failing test itself */
function commandProblem(step: FlowStep, out: Out): string {
  const printed = out.text.replace(/\n?\[exit code: [^\]\n]*\]\s*$/, '').trim();
  return `\`${step.command}\` ${out.exit === undefined ? 'did not end by itself' : `ended with exit code ${out.exit}`}. ${printed ? `What it printed:\n${printed}` : 'It printed nothing.'}`;
}

/** What is wrong, one list for each unit of a check (a group: one list for all its steps together) */
export function openProblems(state: RunState, name: string): { entry?: number; problems: string[] }[] {
  const s = state.steps.get(name)!;
  const members = membersOf(state, name);
  const of = (m: StepState, out: Out | undefined): string[] => {
    if (!out || out.approved !== false) return [];
    const said = m.step.kind === 'command' ? [commandProblem(m.step, out)] : out.problems?.length ? out.problems : [out.text.trim() || 'It did not say why.'];
    return members.length > 1 ? said.map((p) => `${m.step.name}: ${p}`) : said;
  };
  if (s.step.each) return s.units.flatMap((u) => (u.out?.approved === false ? [{ entry: u.entry, problems: of(s, u.out) }] : []));
  const all = members.flatMap((m) => m.units.flatMap((u) => of(m, u.out)));
  return all.length ? [{ problems: all }] : [];
}

/** What a person is told of the changed files, without the rest of what it is taken from */
export const toldFiles = ({ files, how, folders, more, left, out, mayLeave, others }: FlowFiles): FlowFiles => ({ ...(files ? { files } : {}), ...(how ? { how } : {}), ...(folders ? { folders } : {}), ...(more ? { more } : {}), ...(left ? { left } : {}), ...(out ? { out } : {}), ...(mayLeave ? { mayLeave } : {}), ...(others ? { others } : {}) });

/**
 * What the run went on without, because a person said so: a line for each of them, and for what gave nothing and what a
 * check did not approve. It stands above every signature after that, and is part of what is signed.
 */
export function throughLines(state: RunState): string[] {
  const lines = new Map<string, string[]>();
  for (const s of state.steps.values()) {
    for (const { through, label } of s.units) {
      if (!through) continue;
      const key = JSON.stringify([through.why, through.by ?? '']);
      lines.set(key, [...(lines.get(key) ?? []), label ? `${s.step.name}: ${label}` : s.step.name]);
    }
  }
  return [...lines].map(([key, what]) => {
    const [why, by] = JSON.parse(key) as [string, string];
    return `Let through ${why === 'loop' ? 'though a check did not approve' : 'without a result'}: ${what.join('; ')}${by ? `, by ${by}` : ''}`;
  });
}

/** What a person sees before deciding */
export function shownFor(state: RunState, name: string, why: 'sign' | 'loop' | 'stuck'): Pick<FlowSignoff, 'person' | 'text' | 'why' | 'shows'> {
  const s = state.steps.get(name)!;
  if (why === 'sign') {
    return {
      person: s.step.person ?? 'you',
      text: fill(s.step.brief, state.words),
      shows: handed(state, s.step).map((m) => ({ title: m.from, markdown: m.text })),
    };
  }
  if (why === 'stuck') {
    const units = membersOf(state, name).flatMap((m) => m.units.map((u) => ({ m, u })));
    const open = units.filter(({ u }) => u.state === 'stuck' || u.state === 'failed');
    const what = units.length > 1 ? `${open.length} of ${units.length} in "${name}" could not be done.` : s.step.kind === 'command' ? `"${name}" did not end well.` : `"${name}" could not be done.`;
    const next = s.step.kind === 'command' ? 'Put it right and try again: it runs once more. Or go on as it is.' : open.length > 1 ? 'Try these again, with a note if there is something they need to know. Or go on without them.' : 'Try again, with a note if there is something it needs to know. Or go on without it.';
    return {
      person: 'you',
      why,
      text: `${what} ${next}`,
      shows: open.map(({ m, u }) => ({ title: u.label ? `${m.step.name}: ${u.label}` : m.step.name, markdown: u.state === 'failed' ? `It ended in an error: ${u.why}` : outText(u.out) })),
    };
  }
  const back = s.step.back!;
  const problems = openProblems(state, name);
  return {
    person: 'you',
    why,
    text: `"${name}" still does not approve after ${back.max} ${back.max === 1 ? 'try' : 'tries'}. Approve it as it is, and the flow goes on. Or send it back with a note: "${back.to}" is done again, and the count starts anew.`,
    shows: [
      { title: 'Still open', markdown: problems.map((p) => (p.entry === undefined ? '' : `**${s.units[p.entry].label}**\n`) + numbered(p.problems)).join('\n\n') },
      ...membersOf(state, back.to).map((m) => ({ title: m.step.name, markdown: resultOf(m) })),
    ],
  };
}

/** "Read (118 of 120), Sort" */
export const keptText = (kept: readonly FlowKept[]): string => kept.map(({ step, entries }) => (entries && entries.kept < entries.of ? `${step} (${entries.kept} of ${entries.of})` : step)).join(', ');

/** What came out of the run: the result of the last step that made something. A check says that it is good, not what it is. */
export function lastResult(state: RunState): { name: string; text: string } | null {
  const done = [...state.steps.values()].filter((s) => s.phase === 'over' && s.step.kind !== 'person' && s.step.kind !== 'group' && s.units.some((u) => u.out));
  const last = done.filter((s) => !state.flow.steps[s.top].back).pop() ?? done.pop();
  return last ? { name: last.step.name, text: resultOf(last) } : null;
}
