// A case held against the project it runs in, before anything is spent on it: whether its flow or agent is there, what
// the flow asks and which answer the case's text is, and whether what it expects is something the work can give. What
// comes of it is the job a try gets (try.ts), or one more mistake by its line.

import fs from 'node:fs';
import path from 'node:path';
import type { CaseInfo, CaseProblem, CaseValue } from '../../shared/cases';
import type { FlowInfo, FlowStep } from '../../shared/flows';
import type { AppConfig } from '../../shared/types';
import type { App, FlowsService } from '../app';
import { didYouMean, isRecord } from '../platform';
import { clip } from '../sessions';
import { agentsOn, findAgent, loadAgents } from '../workspace';
import { agreed, type CaseFile } from './files';
import { sameName, yesOrNo } from './grade';
import { below, scriptOf } from './parse';

/** What a try of the case does */
export interface CaseWork {
  /** The message of a plain run or of an agent */
  prompt?: string;
  agent?: string;
  schema?: unknown;
  flow?: { name: string; answers: Record<string, string> };
}

/** What nobody agreed to yet, and what has to be done for it to run */
export interface CaseAsk {
  /** The script it runs, whole */
  script?: { command: string; text: string };
  /** The flow it runs came with the project or a plugin */
  flow?: { name: string; runs: string[]; how: string };
}

export interface ReadyCase {
  file: CaseFile;
  work: CaseWork;
  asks: CaseAsk | null;
}

/** So much of a script is shown to who agrees to it */
const MAX_SHOWN = 20_000;
const listed = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(', ');

/** The line a setting of the file is in, or a name under it */
function lineIn(file: string, key: string, name?: string): number {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  } catch {
    /* gone meanwhile */
  }
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  const at = lines.findIndex((l, i) => i < end && sameName(/^([\w -]+?)\s*:/.exec(l)?.[1] ?? '', key));
  if (at < 0) return 1;
  const under = name === undefined ? -1 : lines.findIndex((l, i) => i > at && i < end && l.includes(name));
  return (under < 0 ? at : under) + 1;
}

/** The text with the files it does not name itself; `mark` before each: an @ attaches it */
function withFiles(text: string, files: readonly string[], mark: '@' | ''): string {
  const left = files.filter((f) => !text.includes(f));
  if (!left.length) return text;
  return `${text.trim()}\n\n${left.length === 1 ? 'The file' : 'The files'}: ${left.map((f) => (/\s/.test(f) ? `${mark}"${f}"` : `${mark}${f}`)).join(', ')}`;
}

/** What the flow gets for what it asks: the case's `answers`, and its text for the one question they leave open */
export function flowAnswers(flow: FlowInfo, c: CaseInfo): { answers: Record<string, string> } | { problem: string; at: 'answers' | 'files' | 'flow' } {
  const answers = { ...c.answers };
  const text = c.text.trim();
  const open = flow.asks.filter((a) => !Object.hasOwn(answers, a.name));
  const needed = open.filter((a) => !a.default);
  const unnamed = c.files.filter((f) => !text.includes(f) && !Object.values(answers).some((a) => a.includes(f)));
  if (text) {
    const target = needed.length === 1 ? needed[0] : !needed.length && open.length === 1 ? open[0] : undefined;
    if (!target) {
      if (needed.length) return { at: 'flow', problem: `The flow "${flow.name}" asks for ${listed(needed.map((a) => a.name))}. Give each under answers; the text of the case can be one of them.` };
      return { at: 'flow', problem: `The flow "${flow.name}" asks for nothing that the text could answer${flow.asks.length ? `, since the case gives every answer` : ''}. Take the text out (a note goes into "from"), or let the flow ask for it.` };
    }
    answers[target.name] = withFiles(text, unnamed, '');
  } else if (needed.length) return { at: Object.keys(answers).length ? 'answers' : 'flow', problem: `The flow "${flow.name}" asks for ${listed(needed.map((a) => a.name))}. Give ${needed.length > 1 ? 'each' : 'it'} under answers, or in the text of the case.` };
  else if (unnamed.length) return { at: 'files', problem: `Nothing tells the flow about ${unnamed[0]}. Name the file in the text, or in one of the answers.` };
  return { answers };
}

export const stepsOf = (steps: readonly FlowStep[]): FlowStep[] => steps.flatMap((s) => [s, ...stepsOf(s.steps ?? [])]);

/** Whether the flow can give what is expected under this name at all; '': it can */
export function whyNever(flow: FlowInfo, name: string, expected: CaseValue): string {
  const steps = stepsOf(flow.steps);
  const dot = name.lastIndexOf('.');
  const step = steps.find((s) => sameName(s.name, name));
  const of = step ?? (dot > 0 ? steps.find((s) => sameName(s.name, name.slice(0, dot))) : undefined);
  if (!of) return `The flow "${flow.name}" has no step "${name}".${didYouMean(name, steps.map((s) => s.name)) || ` Its steps are ${listed(steps.map((s) => s.name))}.`}`;
  if (!step) {
    const field = name.slice(dot + 1);
    if (!of.gives || !('list' in of.gives)) return `The step "${of.name}" gives no list, so it has no "${field}".`;
    return of.gives.list.some((f) => sameName(f, field)) ? '' : `The entries of "${of.name}" have ${listed(of.gives.list)}, and no "${field}".`;
  }
  if (step.gives && 'oneOf' in step.gives) {
    const { oneOf } = step.gives;
    const said = (Array.isArray(expected) ? expected : [expected]).find((v) => !oneOf.some((w) => sameName(w, String(v))));
    return said === undefined ? '' : `The step "${step.name}" gives one of ${listed(oneOf)}, never "${String(said)}".`;
  }
  if (step.gives) return typeof expected === 'number' ? '' : `The step "${step.name}" gives a list. Expect how many entries it has (a number), or a field of them ("${step.name}.${step.gives.list[0]}").`;
  // (what runs side by side is judged together: "if not approved" is written once, above them)
  if (step.back || step.kind === 'command' || flow.steps.some((s) => s.back && s.steps?.includes(step))) return ['approved', 'not approved'].includes(String(expected)) ? '' : `The step "${step.name}" gives approved or not approved.`;
  return `The step "${step.name}" gives a text and no word that can be expected. Use contains, or let the step give one of a few words (gives: one of …).`;
}

/** What is wrong with the case for this flow, by the line it is in; and the answers it starts with, null when they do not fit */
export function fitsFlow(flow: FlowInfo, c: CaseInfo): { answers: Record<string, string> | null; wrong: CaseProblem[] } {
  const wrong: CaseProblem[] = [];
  const bad = (text: string, key: string, name?: string): void => void wrong.push({ line: lineIn(c.file, key, name), text });
  const strange = Object.keys(c.answers).filter((k) => !flow.asks.some((x) => x.name === k));
  for (const k of strange) bad(`The flow "${flow.name}" does not ask for "${k}".${didYouMean(k, flow.asks.map((x) => x.name)) || (flow.asks.length ? ` It asks for ${listed(flow.asks.map((x) => x.name))}.` : ' It asks for nothing.')}`, 'answers', k);
  const given = strange.length ? null : flowAnswers(flow, c);
  if (given && 'problem' in given) bad(given.problem, given.at);
  const signs = flow.steps.findIndex((s) => s.kind === 'person' && !s.onlyIf);
  if (c.sign && !flow.steps.some((s) => s.kind === 'person')) bad(`The flow "${flow.name}" has no step that a person signs.`, 'sign');
  for (const [name, v] of Object.entries(c.expect ?? {})) {
    const at = flow.steps.findIndex((s) => stepsOf([s]).some((x) => sameName(x.name, name)));
    const text = signs >= 0 && at > signs && !c.sign ? `The step "${name}" comes after "${flow.steps[signs].name}", which a person signs, and there the case ends. With sign: approve it goes on.` : whyNever(flow, name, v);
    if (text) bad(text, 'expect', name);
  }
  return { answers: given && 'answers' in given ? given.answers : null, wrong };
}

const typeOf = (v: CaseValue): Record<string, unknown> => (Array.isArray(v) ? { type: 'array', ...(v.length ? { items: typeOf(v[0]) } : {}) } : { type: yesOrNo(v) === null ? typeof v : 'boolean' });

/** The shape a plain run answers in, when the case expects fields and has no schema of its own: the names, never the values */
export function schemaOf(expect: Record<string, CaseValue>): unknown {
  return { type: 'object', properties: Object.fromEntries(Object.entries(expect).map(([k, v]) => [k, typeOf(v)])), required: Object.keys(expect) };
}

/** The case with what it needs of the project, or what is wrong. `cfg`: the settings in this folder */
export function readyCase(app: App, cwd: string, file: CaseFile, cfg: AppConfig): ReadyCase | { problems: CaseProblem[] } {
  const c = file.info;
  if (c.problems.length) return { problems: c.problems };
  const problems: CaseProblem[] = [];
  const bad = (text: string, key: string, name?: string): void => void problems.push({ line: lineIn(c.file, key, name), text });
  const asks: CaseAsk = {};
  const work: CaseWork = {};
  if (c.flow) {
    const flows = app.service<FlowsService>('flows');
    const list = flows?.list(cwd) ?? [];
    const flow = flows?.named(cwd, c.flow) ?? list.find((f) => sameName(f.name, c.flow!));
    if (!flow) bad(`There is no flow "${c.flow}" here.${didYouMean(c.flow, list.map((f) => f.name)) || (list.length ? ` There are: ${listed(list.map((f) => f.name))}.` : '')}`, 'flow');
    else {
      const { answers, wrong } = fitsFlow(flow, c);
      const looked = flows!.look({ name: flow.name, cwd, answers: answers ?? {} });
      // (that the answers do not fit is among what is wrong)
      if (looked.error && answers) bad(looked.error, 'flow');
      problems.push(...wrong);
      if (looked.agree) asks.flow = { name: flow.name, runs: looked.runs, how: looked.agree };
      work.flow = { name: flow.name, answers: answers ?? {} };
    }
  } else {
    if (c.agent) {
      const agents = agentsOn(loadAgents(cwd), cfg.agentsOff);
      const found = findAgent(agents, c.agent);
      if (!found) bad(`There is no agent "${c.agent}" here.${didYouMean(c.agent, agents.map((a) => a.name)) || (agents.length ? ` There are: ${listed(agents.map((a) => a.name))}.` : '')}`, 'agent');
      else work.agent = found.name;
    }
    work.prompt = withFiles(c.text, c.files, '@');
    if (c.schema) {
      work.schema = JSON.parse(fs.readFileSync(below(path.dirname(c.file), c.schema)!, 'utf8')) as unknown;
      const has = isRecord(work.schema) && isRecord(work.schema.properties) ? Object.keys(work.schema.properties) : null;
      for (const name of Object.keys(c.expect ?? {})) if (has && !has.some((k) => sameName(k, name))) bad(`${c.schema} has no field "${name}".${didYouMean(name, has)}`, 'expect', name);
    } else if (c.expect) work.schema = schemaOf(c.expect);
  }
  if (problems.length) return { problems };
  if (!agreed(cfg, cwd, file)) asks.script = { command: c.command!, text: clip(fs.readFileSync(below(path.dirname(c.file), scriptOf(c.command!).file)!, 'utf8'), MAX_SHOWN) };
  return { file, work, asks: asks.flow || asks.script ? asks : null };
}
