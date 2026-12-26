// What is different in a flow from the one somebody agreed to, or from the file a change is written over. What decides
// comes first, a line each: who signs, what a step may do, which commands run and where it stops. Then the lines of the
// file that changed. A yes to a changed flow is a yes to that. Pure.

import type { FlowChange, FlowInfo, FlowStep } from '../../shared/flows';
import { plain, textDiff } from '../platform';
import { stepLine } from './describe';
import type { FlowText } from './files';
import { limitsText } from './limits';
import { allSteps, parseFlow } from './parse';

/** Nothing of a flow's file is left out of what somebody says yes to (a file has 200 KB at most) */
const MAX_LINES = 20_000;
const MAX_WIDE = 200_000;

const MAY: Record<FlowStep['may'], string> = { look: 'only reads', commands: 'may run commands', files: 'may change files', outside: 'may act outside' };
const and = (names: string[]): string => names.join(', ').replace(/, ([^,]*)$/, ' and $1');
const key = (name: string): string => name.trim().toLowerCase();
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The steps that act outside without a person's signature before them */
function unsigned(flow: FlowInfo): string[] {
  let signed = false;
  return flow.steps.flatMap((s) => {
    const open = signed ? [] : allSteps([s]).filter((x) => x.may === 'outside').map((x) => x.name);
    signed ||= s.kind === 'person';
    return open;
  });
}

const signer = (s: FlowStep): string => `${s.person || 'you'}${s.signers ? ` (${s.signers.join(', ')})` : ''}`;
const othersText = (s: FlowStep): string => (s.otherThan ? `not who signed ${and(s.otherThan)}` : 'also who signed before');
const backText = (b: FlowStep['back']): string => (b ? `back to ${b.to}${b.max ? `, at most ${b.max} ${b.max === 1 ? 'time' : 'times'}` : ''}` : 'it goes nowhere');
const getsText = (s: FlowStep): string => (s.gets ? and(s.gets) : 'the step before it');
const givesText = (g: FlowStep['gives']): string => (!g ? 'its text' : 'list' in g ? `a list of ${g.list.join(', ')}` : `one of ${g.oneOf.join(', ')}`);
const onlyText = (s: FlowStep): string => (s.onlyIf ? `only if ${s.onlyIf.step} is ${s.onlyIf.is}` : 'always');

/** Everything about signatures, whichever step it stands in */
function signatures(was: FlowInfo, now: FlowInfo): string[] {
  const [a, b] = [was, now].map((f) => new Map(allSteps(f.steps).map((s) => [key(s.name), s])));
  const out: string[] = [];
  for (const [name, old] of a) {
    if (old.kind !== 'person') continue;
    const next = b.get(name);
    if (!next) out.push(`A signature is gone: "${old.name}" (${signer(old)})`);
    else if (next.kind !== 'person') out.push(`"${old.name}" is no signature any more: ${stepLine(next, now).slice(next.name.length + 2)}`);
    else {
      if (signer(old) !== signer(next)) out.push(`"${next.name}": ${signer(next)} signs now, not ${signer(old)}`);
      if (!same(old.otherThan, next.otherThan)) out.push(`"${next.name}" may be signed by ${othersText(next)} now; before: ${othersText(old)}`);
      if (!same(old.onlyIf, next.onlyIf)) out.push(`"${next.name}" is asked ${onlyText(next)} now; before: ${onlyText(old)}`);
      if (!same(old.gets, next.gets)) out.push(`"${next.name}" is shown ${getsText(next)} now; before: ${getsText(old)}`);
      if (!same(old.back, next.back)) out.push(`"${next.name}", sent back: ${backText(next.back)}; before: ${backText(old.back)}`);
    }
  }
  for (const [name, next] of b) if (next.kind === 'person' && a.get(name)?.kind !== 'person') out.push(`A new signature: "${next.name}" (${signer(next)})${next.otherThan ? `, ${othersText(next)}` : ''}${next.onlyIf ? `, ${onlyText(next)}` : ''}`);
  const before = unsigned(was);
  const open = unsigned(now).filter((name) => !before.some((n) => key(n) === key(name)));
  if (open.length) out.push(`${and(open.map((n) => `"${n}"`))} ${open.length > 1 ? 'act' : 'acts'} outside, and no person signs before ${open.length > 1 ? 'them' : 'it'}`);
  return out;
}

/** What one step does otherwise, but for signatures: what it may do first */
function stepChanges(old: FlowStep, next: FlowStep, was: FlowInfo, now: FlowInfo): { rights: string[]; rest: string[] } {
  const name = `"${next.name}"`;
  const rights: string[] = [];
  const rest: string[] = [];
  if (old.kind !== next.kind) rights.push(`${name} is another kind of step now: ${stepLine(next, now).slice(next.name.length + 2)}`);
  if (old.may !== next.may && next.kind !== 'group' && next.kind !== 'person') rights.push(`${name} ${MAY[next.may]} now; before: ${MAY[old.may]}`);
  if (old.kind === 'command' && next.kind === 'command' && old.command !== next.command) rights.push(`${name} runs \`${next.command}\` now, not \`${old.command}\``);
  if (old.kind !== 'agent' || next.kind !== 'agent') return { rights, rest: old.kind === next.kind ? flowOf(old, next, name) : rest };
  if (old.agent !== next.agent) rest.push(`${name} is done by ${next.agent ? `the agent ${next.agent}` : 'a plain agent'} now, not by ${old.agent ? `the agent ${old.agent}` : 'a plain one'}`);
  const [m, n] = [old.model ?? was.model, next.model ?? now.model];
  if (m !== n) rest.push(`${name} works on ${n ?? 'the model of the session'} now, not on ${m ?? 'the model of the session'}`);
  if (!same(old.each, next.each)) rest.push(`${name} ${next.each ? `is done once for each ${next.each.word} in ${next.each.in}, at most ${next.each.max}` : 'is done once'}; before: ${old.each ? `once for each ${old.each.word} in ${old.each.in}, at most ${old.each.max}` : 'once'}`);
  if (!same(old.gives, next.gives)) rest.push(`${name} gives ${givesText(next.gives)} now; before: ${givesText(old.gives)}`);
  return { rights, rest: [...rest, ...flowOf(old, next, name)] };
}

/** When a step runs, what it gets and where it goes from there */
function flowOf(old: FlowStep, next: FlowStep, name: string): string[] {
  if (next.kind === 'person') return [];
  return [
    ...(same(old.onlyIf, next.onlyIf) ? [] : [`${name} runs ${onlyText(next)} now; before: ${onlyText(old)}`]),
    ...(same(old.back, next.back) ? [] : [`${name}, not approved: ${backText(next.back)}; before: ${backText(old.back)}`]),
    ...(same(old.gets, next.gets) ? [] : [`${name} gets ${getsText(next)} now; before: ${getsText(old)}`]),
  ];
}

/** Those of both flows, in the order each has them */
const shared = (flow: FlowInfo, other: FlowInfo): string[] => {
  const there = new Set(allSteps(other.steps).map((s) => key(s.name)));
  return allSteps(flow.steps).filter((s) => there.has(key(s.name))).map((s) => key(s.name));
};

/** A line for each thing that decides, signatures first, and last where only words changed. `agents`: what is to be said of those it names */
export function whatDecides(was: FlowInfo, now: FlowInfo, agents: string[] = []): string[] {
  const [olds, news] = [allSteps(was.steps), allSteps(now.steps)];
  const old = new Map(olds.map((s) => [key(s.name), s]));
  const names = new Set(news.map((s) => key(s.name)));
  const steps = news.flatMap((s) => (old.has(key(s.name)) ? [stepChanges(old.get(key(s.name))!, s, was, now)] : []));
  const [asked, asks] = [was.asks, now.asks].map((list) => new Map(list.map((a) => [a.name, a])));
  const answers = [...new Set([...asked.keys(), ...asks.keys()])].filter((n) => !same(asked.get(n), asks.get(n)));
  const limits = (f: FlowInfo): string => limitsText(f.limits) || 'none of its own';
  const out = [
    ...signatures(was, now),
    // (a step that becomes a signature, or was one, is told of there)
    ...steps.flatMap((s) => s.rights).filter((l) => !news.some((s) => l.startsWith(`"${s.name}" is another kind`) && (s.kind === 'person' || old.get(key(s.name))?.kind === 'person'))),
    ...news.filter((s) => s.kind !== 'person' && !old.has(key(s.name))).map((s) => `A new step: ${stepLine(s, now)}`),
    ...olds.filter((s) => s.kind !== 'person' && !names.has(key(s.name))).map((s) => `A step is gone: ${stepLine(s, was)}`),
    ...(same(shared(was, now), shared(now, was)) ? [] : [`The steps go in another order: ${now.steps.map((s) => s.name).join(', ')}`]),
    ...(same(was.limits, now.limits) ? [] : [`Its limits: ${limits(now)}; before: ${limits(was)}`]),
    ...(was.copy === now.copy ? [] : [now.copy ? 'It works in a copy of the project now (a git worktree)' : 'It works in this folder now, not in a copy of the project']),
    ...steps.flatMap((s) => s.rest),
    ...(answers.length ? [`What it asks for: ${answers.map((n) => (!asks.has(n) ? `no longer {${n}}` : !asked.has(n) ? `{${n}} too` : `{${n}} otherwise`)).join(', ')}`] : []),
    ...agents,
  ];
  const words = [...(was.description === now.description ? [] : ['its description']), ...news.filter((s) => old.has(key(s.name)) && old.get(key(s.name))!.brief !== s.brief).map((s) => s.name), ...(was.background === now.background ? [] : ['the text above the steps'])];
  if (!out.length && !words.length) return [];
  return [...out, ...(words.length ? [`${out.length ? '' : 'No signature, limit, command or right changed. '}Words changed, in: ${words.join(', ')}`] : [])];
}

/** That line of whatDecides which says no more than that words are others */
export const onlyWords = (line: string): boolean => /^(No signature, limit, command or right changed\. )?Words changed, in: /.test(line);

/** The same for two texts of a file, whoever's it is: a plugin's before it is installed */
export function decidesIn(was: string, now: string, file: string): string[] {
  const [a, b] = [was, now].map((raw) => parseFlow(raw, { file, source: 'plugin' }));
  return whatDecides(a, b).map(plain);
}

/** What is different between the two; null when nothing is */
export function changeOf(was: FlowText, now: FlowText, file: string): FlowChange | null {
  const before = new Map(was.agents.map((a) => [a.name, a.raw]));
  const after = new Map(now.agents.map((a) => [a.name, a.raw]));
  const others = [...new Set([...after.keys(), ...before.keys()])].filter((n) => before.has(n) && after.has(n) && before.get(n) !== after.get(n));
  const diff = (a: string, b: string): string => plain(textDiff(a, b, MAX_LINES, MAX_WIDE));
  const lines = [
    ...(was.raw === now.raw ? [] : [{ file, diff: diff(was.raw, now.raw) }]),
    // (an agent it did not name before is somebody else's text that nobody was shown)
    ...others.map((n) => ({ file: `the agent ${n}`, diff: diff(before.get(n)!, after.get(n)!) })),
    ...[...after.keys()].filter((n) => !before.has(n)).map((n) => ({ file: `the agent ${n}`, diff: diff('', after.get(n)!) })),
  ];
  const yours = [...before.keys()].filter((n) => !after.has(n) && allSteps(now.info.steps).some((s) => s.agent && key(s.agent) === key(n)));
  if (!lines.length && !yours.length) return null;
  const decides = whatDecides(was.info, now.info, [...others.map((n) => `The agent ${n} changed`), ...yours.map((n) => `The agent ${n} is one of your own now`)]).map(plain);
  return { decides: decides.length ? decides : ['Nothing that it does changed'], lines };
}

/** The same as text: a phone's card, the terminal's */
export const changeLines = (c: FlowChange): string[] => ['What is different:', ...c.decides.map((l) => `- ${l}`), ...c.lines.flatMap((l) => ['', `${l.file}:`, ...l.diff.split('\n')])];
