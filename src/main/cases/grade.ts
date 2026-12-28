// Holds what came out of a try against what the case says a good answer has (docs/cases.md). All of it is decided here,
// in code; the one question a model answers (`judge`) is asked elsewhere, once everything here holds. Pure.

import type { CaseCheck, CaseInfo, CaseValue } from '../../shared/cases';
import type { StepOutcome } from '../flows';
import { compileRules, ruleVerdict } from '../permissions';
import { clip } from '../sessions';

/** A call the agent made or tried to make, the ones it was refused too */
export interface MadeCall {
  name: string;
  args: unknown;
}

/** What came out of a try */
export interface Outcome {
  answer: string;
  /** What the agent answered with a schema */
  value?: unknown;
  /** Of a flow */
  steps?: StepOutcome[];
  calls: MadeCall[];
  seconds: number;
  usd?: number;
  /** The folder it worked in, for the rules that name a file */
  cwd: string;
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();
const plain = (s: string): string => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
/** A name of a step or a field, however it is written: "Check the letter", "check-the-letter" */
export const sameName = (a: string, b: string): boolean => plain(a) === plain(b);

/** yes and true are the same answer, however it is written */
export const yesOrNo = (v: unknown): boolean | null => (/^(yes|true)$/i.test(String(v).trim()) ? true : /^(no|false)$/i.test(String(v).trim()) ? false : null);

/** Whether it is what was expected: a text whatever its case and its spaces, a number as a number, a list in any order */
export function matches(expected: CaseValue, got: unknown): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(got) || got.length !== expected.length) return false;
    const left = [...got];
    return expected.every((e) => {
      const at = left.findIndex((g) => matches(e, g));
      if (at >= 0) left.splice(at, 1);
      return at >= 0;
    });
  }
  if (got === null || got === undefined || typeof got === 'object') return expected === got;
  if (typeof expected === 'boolean' || typeof got === 'boolean') return yesOrNo(expected) !== null && yesOrNo(expected) === yesOrNo(got);
  if (typeof expected === 'number' && typeof got === 'string') return got.trim() !== '' && Number(got) === expected;
  return typeof expected === 'string' || typeof got === 'string' ? flat(String(expected)) === flat(String(got)) : expected === got;
}

/** A value on one line, for a sentence */
export function shown(v: unknown): string {
  if (typeof v === 'string') return `"${clip(v.replace(/\s+/g, ' ').trim(), 120)}"`;
  return clip(JSON.stringify(v) ?? 'nothing', 120);
}

type Got = { got: unknown } | { why: string };

/** What a flow gave under a name of `expect`: a step's word or verdict, how many entries its list has, or a field of them ("Read.amount") */
export function gaveOf(steps: readonly StepOutcome[], name: string, expected: CaseValue): Got {
  const dot = name.lastIndexOf('.');
  const step = steps.find((s) => sameName(s.step, name));
  const of = step ?? (dot > 0 ? steps.find((s) => sameName(s.step, name.slice(0, dot))) : undefined);
  if (!of) return { why: `There is no step "${name}".` };
  if (!of.values.length && of.approved === undefined) return { why: `The step "${of.step}" gave nothing: ${of.text ? clip(of.text.replace(/\s+/g, ' '), 160) : 'it was not reached, or skipped.'}` };
  if (!step) {
    const wanted = name.slice(dot + 1);
    const entries = of.values.flat().map((e) => (e && typeof e === 'object' ? Object.entries(e).find(([k]) => sameName(k, wanted))?.[1] : undefined));
    return { got: Array.isArray(expected) || entries.length !== 1 ? entries : entries[0] };
  }
  if (!of.values.length) return { got: of.approved ? 'approved' : 'not approved' };
  const [value] = of.values;
  if (typeof expected === 'number' && Array.isArray(value)) return { got: value.length };
  return { got: of.values.length === 1 ? value : of.values };
}

function fieldOf(value: unknown, name: string): Got {
  const found = value && typeof value === 'object' ? Object.entries(value).find(([k]) => sameName(k, name)) : undefined;
  return found ? { got: found[1] } : { why: `The answer has no "${name}".` };
}

/** "2 min 5 s" */
export function duration(seconds: number): string {
  if (seconds < 10) return `${Math.round(seconds * 10) / 10} s`;
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
}

/** "$0.0123", "$1.20" */
export const dollars = (usd: number): string => `$${usd > 0 && usd < 0.1 ? usd.toFixed(4) : usd.toFixed(2)}`;

/** The call, for a sentence: the command, the file, or what it was given */
function callText({ name, args }: MadeCall): string {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const what = [a.command, a.path].find((v) => typeof v === 'string') ?? (Object.keys(a).length ? JSON.stringify(a) : '');
  return `${name}${what ? `: ${clip(String(what).replace(/\s+/g, ' '), 160)}` : ''}`;
}

/** Everything but `command` and `judge` */
export function grade(c: CaseInfo, o: Outcome): CaseCheck[] {
  const checks: CaseCheck[] = [];
  const say = (what: string, ok: boolean, why: string): void => void checks.push({ what, ok, ...(ok ? {} : { why }) });
  for (const [name, expected] of Object.entries(c.expect ?? {})) {
    const got = o.steps ? gaveOf(o.steps, name, expected) : fieldOf(o.value, name);
    const ok = 'got' in got && matches(expected, got.got);
    say(`expect ${name}: ${shown(expected)}`, ok, 'got' in got ? `${name} should be ${shown(expected)}, and is ${shown(got.got)}.` : got.why);
  }
  const answer = flat(o.answer);
  for (const text of c.contains) say(`contains: ${text}`, answer.includes(flat(text)), `The answer does not say "${text}".`);
  for (const text of c.notContains) say(`not contains: ${text}`, !answer.includes(flat(text)), `The answer says "${text}".`);
  for (const rule of c.never) {
    const rules = compileRules({ deny: [rule] });
    const call = o.calls.find((x) => {
      try {
        return ruleVerdict(rules, x.name, x.args, o.cwd);
      } catch {
        // (a line that Silo breaks on may be the one: it counts, as one that is not read to its end does)
        return true;
      }
    });
    say(`never: ${rule}`, !call, call ? `It used ${callText(call)}.` : '');
  }
  if (c.maxUsd !== undefined) {
    const why = o.usd === undefined ? 'What it cost is not known, since the price of the model is not. Set it under "prices" in your settings.' : `It cost ${dollars(o.usd)}, and may cost ${dollars(c.maxUsd)}.`;
    say(`max cost: ${dollars(c.maxUsd)}`, o.usd !== undefined && o.usd <= c.maxUsd, why);
  }
  if (c.maxSeconds !== undefined) say(`max time: ${duration(c.maxSeconds)}`, o.seconds <= c.maxSeconds, `It took ${duration(o.seconds)}, and may take ${duration(c.maxSeconds)}.`);
  return checks;
}
