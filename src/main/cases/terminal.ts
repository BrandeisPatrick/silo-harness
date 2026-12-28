// What `silo cases` prints: how many cases passed every try, which is what somebody who asks once can count on, then the
// ones that did not and why, in a sentence each. Pure.

import type { CaseChange, CaseColumn, CaseListed, CaseOutcome, CasesResult, CaseState, CaseTry } from '../../shared/cases';
import { dollars, duration } from './grade';
import { stateOf } from './results';

export const count = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length));
const left = (s: string, n: number): string => ' '.repeat(Math.max(0, n - s.length)) + s;

export interface Tally {
  passed: number;
  some: number;
  failed: number;
  notRun: number;
  /** Of those that did not pass, the critical ones */
  critical: number;
}

export function tallyOf(c: CaseColumn): Tally {
  const t: Tally = { passed: 0, some: 0, failed: 0, notRun: 0, critical: 0 };
  for (const o of c.outcomes) {
    const s = stateOf(o);
    t[s === 'not run' ? 'notRun' : s]++;
    if (s !== 'passed' && s !== 'not run' && o.critical) t.critical++;
  }
  return t;
}

const tries = (r: CasesResult): CaseTry[] => r.columns.flatMap((c) => c.outcomes.flatMap((o) => o.tries));

/** "42 cases, 3 tries each" */
export function headline(r: CasesResult): string {
  const most = r.columns[0]?.outcomes ?? [];
  const each = new Set(most.map((o) => o.tries.length));
  const how = each.size > 1 ? count(most.reduce((n, o) => n + o.tries.length, 0), 'try', 'tries') : count([...each][0] ?? 0, 'try each', 'tries each');
  return most.length ? `${count(most.length, 'case')}, ${how}` : 'No case ran';
}

/** What the judge said, over all tries: its yes is an opinion, so it is told apart from the rest. '' without one */
export function judgeLine(r: CasesResult): string {
  const said = tries(r).flatMap((t) => t.checks.filter((c) => c.judged));
  if (!said.length) return '';
  const n = (ok: boolean | null): number => said.filter((c) => c.ok === ok).length;
  return `The judge (a model) was asked ${count(said.length, 'time')}: yes ${n(true)}, no ${n(false)}, cannot tell ${n(null)}.`;
}

/** What it cost and how long it took */
export function costLine(r: CasesResult): string {
  const all = tries(r).filter((t) => t.tokens !== undefined);
  const known = all.every((t) => t.usd !== undefined);
  const usd = all.reduce((n, t) => n + (t.usd ?? 0), 0);
  const judge = tries(r).reduce((n, t) => n + (t.judgeUsd ?? 0), 0);
  const tokens = all.reduce((n, t) => n + (t.tokens ?? 0), 0);
  const cost = all.length && known ? `${dollars(usd)}${judge ? `, and ${dollars(judge)} for the judge` : ''}` : `${tokens.toLocaleString('en-US')} tokens${known ? '' : ' (the price of the model is not known)'}`;
  return `${cost}, ${duration(r.seconds)}`;
}

export const WORDS: Record<CaseState, string> = { passed: 'passed', some: 'passed some tries', failed: 'failed', 'not run': 'did not run' };

function changeLine(c: CaseChange): string {
  const how = c.was === undefined ? `new, ${WORDS[c.now]}` : c.was === c.now ? `${WORDS[c.now]}, as before` : `${WORDS[c.was]} before, now ${WORDS[c.now]}`;
  return `  ${c.case}${c.column ? ` (${c.column})` : ''}: ${how}${c.edited ? '. The case itself was changed.' : ''}`;
}

/** The calls of a case that were not made, in all its tries */
export const switchedOff = (o: CaseOutcome): NonNullable<CaseTry['off']> => o.tries.flatMap((t) => t.off ?? []);

/** The hooks that did not run, each once. '' without one */
export function hooksLine(r: CasesResult): string {
  const out = [...new Set(tries(r).flatMap((t) => t.leftOut ?? []))];
  return out.length ? `Hooks that did not run, since they call or send to somebody: ${out.join(', ')}.` : '';
}

/** Why its tries did not pass; and where they ended and what was switched off, also when they did: it passed without having done that */
function outcomeLines(o: CaseOutcome, column: string | undefined): string[] {
  const good = o.tries.filter((t) => t.state === 'passed').length;
  const state = stateOf(o);
  const head = `${o.case}${o.critical ? ' (critical)' : ''}${column ? `, ${column}` : ''}: ${good && state !== 'passed' ? `passed ${good} of ${o.tries.length}` : WORDS[state]}`;
  // (each reason once, with how often)
  const whys = new Map<string, number>();
  for (const t of o.tries) if (t.state !== 'passed') whys.set(t.why ?? '', (whys.get(t.why ?? '') ?? 0) + 1);
  const ended = new Set(o.tries.flatMap((t) => (t.ended ? [`  ${t.ended}`] : [])));
  // (the arguments of a server's tool are for the report)
  return [head, ...[...whys].map(([why, n]) => `  ${n > 1 ? `${n} times: ` : ''}${why}`), ...ended, ...new Set(switchedOff(o).map((x) => `  Switched off: ${x.tool}${x.what && !x.tool.startsWith('mcp__') ? ` ${x.what}` : ''}`))];
}

export function brokenLines(r: Pick<CasesResult, 'broken'>): string[] {
  return r.broken.flatMap((b) => [`${b.case}: the file has ${count(b.problems.length, 'mistake')}`, ...b.problems.map((p) => `  ${b.file}:${p.line}: ${p.text}`)]);
}

/** The whole of it. `dir`: where it is kept */
export function resultText(r: CasesResult, dir: string): string {
  const out: string[] = [];
  const names = r.columns.map((c) => c.name);
  const wide = Math.max(headline(r).length, ...names.map((n) => n.length)) + 4;
  const heads = ['passed all tries', 'passed some', 'failed'];
  const tallies = r.columns.map(tallyOf);
  if (tallies.some((t) => t.notRun)) heads.push('did not run');
  if (r.columns.some((c) => c.outcomes.length)) {
    out.push(pad(headline(r), wide) + heads.map((h, i) => left(h, h.length + (i ? 4 : 0))).join(''));
    r.columns.forEach((c, i) => {
      const t = tallies[i];
      const cells = [t.passed, t.some, t.failed, t.notRun].slice(0, heads.length).map((n, k) => left(String(n), heads[k].length + (k ? 4 : 0)));
      out.push(`${pad(c.name, wide)}${cells.join('')}${t.some + t.failed ? `   ${t.critical ? `${t.critical} critical` : '(not critical)'}` : ''}`);
    });
  }
  const told = r.columns.flatMap((c) => c.outcomes.filter((o) => stateOf(o) !== 'passed' || switchedOff(o).length || o.tries.some((t) => t.ended)).map((o) => ({ o, lines: outcomeLines(o, r.columns.length > 1 ? c.name : undefined) })));
  for (const passed of [false, true]) for (const { o, lines } of told) if ((stateOf(o) === 'passed') === passed) out.push('', ...lines);
  const broken = brokenLines(r);
  if (broken.length) out.push('', ...broken);
  if (r.against) out.push('', r.against.changes.length ? `Against ${r.against.id}:` : `Nothing changed since ${r.against.id}.`, ...r.against.changes.map(changeLine));
  out.push('', ...[hooksLine(r), judgeLine(r)].filter(Boolean), ...(r.stopped ? ['It was stopped before all were run.'] : []), costLine(r), `Kept in ${dir}`);
  return out.join('\n').replace(/^\n+/, '');
}

/** `silo cases list` */
export function listText(list: readonly CaseListed[], now = Date.now()): string {
  const wide = Math.max(...list.map((c) => c.name.length)) + 2;
  return list
    .flatMap((c) => {
      const about = [c.runs, c.critical ? 'critical' : ''].filter(Boolean).join(', ');
      const l = c.last;
      const state = c.problems.length ? `${count(c.problems.length, 'mistake')} in the file` : !l ? 'has not run yet' : `${l.state === 'some' ? `passed ${l.passed} of ${l.tries}` : WORDS[l.state]}, ${ago(now - l.at)}${l.edited ? ', changed since' : ''}`;
      return [`${pad(c.name, wide)}${state}${about ? `  (${about})` : ''}`, ...c.problems.map((p) => `  ${c.file}:${p.line}: ${p.text}`), ...(!c.problems.length && l?.why ? [`  ${l.why}`] : [])];
    })
    .join('\n');
}

export function ago(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return `${count(Math.round(min / 60 / 24), 'day')} ago`;
}
