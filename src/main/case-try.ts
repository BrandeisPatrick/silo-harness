// The entry of one try of a case (docs/cases.md), a process of its own: cases/runner.ts starts it with a job on standard
// input and a fresh copy of the project. It does what `silo run` and `silo run --flow` do there, with nobody to answer
// and nothing that acts outside, holds what came out against the case, and leaves a CaseTry in a file. It ends when its
// input does: whoever started it is gone.

import fs from 'node:fs';
import path from 'node:path';
import type { CaseCheck, CaseInfo, CaseTry } from '../shared/cases';
import type { RefusedAction, SiloFlowResult, SiloRunResult } from '../shared/types';
import { builtInToolNames, judge, type JudgedWork } from './agent';
import type { AppHost } from './app';
import { below, duration, grade, type MadeCall, nothingOutside, OUTCOME, type Outside, readCase, scriptOf, type TryJob, USUAL_SECONDS } from './cases';
import { settingsLayer } from './config';
import { outcomesOf, waitsAt } from './flows';
import type { HookEngine } from './hooks';
import { isOfficePath, MAX_OFFICE_BYTES } from './office';
import { parseRule } from './permissions';
import { envOf, hideKnown, projectFolder } from './platform';
import { callRecord, callSource } from './providers';
import { UsageCounter, usageDir } from './records';
import { runConfig, runFlow, type RunHost, runSilo, SiloRunError } from './run';
import { clip } from './sessions';
import { runShell } from './tools';
import { officeText } from './workspace';

const SCRIPT_MS = 2 * 60_000;
const MAX_ANSWER = 20_000;
/** So much of the files it changed is read for the judge */
const MAX_JUDGED = 200_000;
const MAX_NOTES = 12;

/** What the run came to, before it is held against the case */
interface Came {
  answer: string;
  value?: unknown;
  /** Why it did not come to its end; `ran`: that is the agent's doing, or the case's limits */
  cut?: { why: string; ran: boolean };
  usd?: number;
  tokens: number;
  /** Where its conversations are, and the one to open */
  kept: string;
  session?: string;
  /** The folder it worked in */
  cwd: string;
  files: string[];
  steps?: ReturnType<typeof outcomesOf>;
  /** The flow waits for a signature (CaseTry.ended) */
  ended?: string;
  /** For the script: the whole of it */
  result: SiloRunResult | SiloFlowResult;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const firstLine = (s: string): string => s.trim().split('\n')[0]?.trim() ?? '';
const notRun = (why: string, more: Partial<CaseTry> = {}): CaseTry => ({ state: 'not run', why, checks: [], answer: '', seconds: 0, ...more });

/** Sentences of its own for what `silo run` says with its flags */
function whyCut(r: SiloRunResult, c: CaseInfo): Came['cut'] {
  const tooLong = `It was stopped after ${duration(c.maxSeconds ?? USUAL_SECONDS)}${c.maxSeconds ? ', the most it may take' : ''}.${c.maxSeconds ? '' : ' A case can give it longer (max time).'}`;
  switch (r.reason) {
    case 'done':
    case 'plan':
      return undefined;
    case 'timeout':
      return { why: tooLong, ran: true };
    case 'max_spend':
      return { why: c.maxUsd === undefined ? 'It was stopped at the spending limit of your settings.' : 'It was stopped at the most it may cost.', ran: true };
    case 'max_turns':
      return { why: 'It was stopped at the limit of model replies (maxTurns in your settings).', ran: true };
    case 'stopped':
      return { why: 'It was stopped before it was done.', ran: false };
    // The model could not be asked: that says nothing of the agent
    case 'error':
      return { why: firstLine(r.error ?? '') || 'The model gave an error.', ran: false };
    case 'no_answer':
      return { why: 'The agent gave no answer in the shape that was asked for.', ran: true };
    default:
      return { why: firstLine(r.error ?? '') || 'It did not come to an end.', ran: true };
  }
}

/** Where a flow waits for a signature, and what was not tried for it; none: that was its last step */
function endedAt(root: string, run: string): string | undefined {
  const at = waitsAt(root, run);
  if (!at?.after.length) return undefined;
  const names = at.after.map((n) => `"${n}"`);
  return `Ended at "${at.step}": ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} were` : `${names[0]} was`} not tried (sign: approve in the case goes on past it).`;
}

function whyFlowCut(r: SiloFlowResult, c: CaseInfo): Came['cut'] {
  // (it stands where a person signs: nobody does, and what they would get to see is the answer)
  if (r.state === 'done' || r.state === 'waiting') return undefined;
  const at = (state: string) => r.steps.filter((s) => s.state === state).pop();
  const said = (s?: { step: string; note?: string }, what = ''): string => (s ? `The step "${s.step}" ${what}${s.note ? `: ${firstLine(s.note)}` : ''}`.replace(/([^.!?])$/, '$1.') : firstLine(r.error ?? ''));
  if (r.reason === 'timeout') return { why: `It was stopped after ${duration(c.maxSeconds ?? 0)}, the most it may take.`, ran: true };
  if (r.state === 'stuck') return { why: said(at('stuck') ?? at('waiting') ?? at('refused'), 'could not go on'), ran: true };
  if (r.state === 'failed') return { why: said(at('failed'), 'ended in an error'), ran: false };
  if (r.state === 'stopped' || r.reason === 'stopped') return { why: 'It was stopped before it was done.', ran: false };
  return { why: firstLine(r.error ?? '') || 'It stood still before its end.', ran: true };
}

/** What it may not use must be there, or nothing could be said by its not being used */
function neverThere(app: AppHost, c: CaseInfo, tools: ReadonlySet<string>): void {
  const known = new Set([...tools, ...Object.keys(c.standins)]);
  for (const text of c.never) {
    const parsed = parseRule(text, 'deny');
    if ('error' in parsed) continue;
    const { rule } = parsed;
    const ask = (what: string, how: string) => new SiloRunError(`never: ${text}: ${what}, so the agent could not have used it. ${how}`);
    if (rule.kind === 'mcp') {
      const there = [...known].some((n) => (rule.tool === null ? n.startsWith(`mcp__${rule.server}__`) : n === `mcp__${rule.server}__${rule.tool}`));
      const server = app.mcp?.list().find((s) => s.name === rule.server);
      if (!there) throw ask(!server ? `there is no MCP server "${rule.server}" here` : server.status === 'connected' ? `the MCP server "${rule.server}" has no such tool` : `the MCP server "${rule.server}" is not connected`, 'Give it a stand-in (standins), or see that the server is there.');
    }
    if (rule.kind === 'tool' && !known.has(rule.name)) throw ask(`there is no tool "${rule.name}"`, 'See the names in docs/reference.md.');
  }
}

async function work(job: TryJob, outside: Outside, signal: AbortSignal): Promise<{ came: Came; calls: MadeCall[]; notes: string[] }> {
  const { case: c, options, cwd } = job;
  const calls: MadeCall[] = [];
  const notes: string[] = [];
  const note = (text: string): void => void (notes.length < MAX_NOTES && !notes.includes(text) && notes.push(text));
  let main = '';
  const host: RunHost = {
    keep: job.keep,
    ...(c.sign ? { signs: `the case ${c.name} (sign: approve)` } : {}),
    of: job.of,
    ready: (app) => {
      app.provide('tool-swap', outside.swap);
      app.service<HookEngine>('hooks')?.inTry(outside.hooks);
      app.events.on((_id, ev) => {
        if (ev.type !== 'tool_start') return;
        let args: unknown = ev.args;
        try {
          if (typeof args === 'string') args = JSON.parse(args);
        } catch {
          /* not whole: its name is what counts */
        }
        calls.push({ name: ev.name, args });
      });
    },
    begin: (app) => {
      main = app.runtime.foregroundId();
      neverThere(app, c, new Set([...builtInToolNames(), ...[...app.tools.list(), ...(app.mcp?.tools() ?? [])].map((t) => t.name)]));
    },
  };
  // The user's own limits hold beside those of the case, and the smaller one counts
  const cfg = runConfig({ ...options, cwd }, job.of);
  const least = Math.min(c.maxUsd ?? Infinity, cfg.limits?.usd ?? Infinity);
  // (an organisation's is the one that stops it: what the case may cost is then held against what it did cost)
  const usd = settingsLayer.hold({ ...cfg, limits: { ...cfg.limits, usd: least } }).limits?.usd === least ? least : Infinity;
  const timeoutMs = c.maxSeconds ? c.maxSeconds * 1000 : c.flow ? undefined : USUAL_SECONDS * 1000;
  const shared = { ...options, cwd, ...(Number.isFinite(usd) ? { maxUsd: usd } : {}), ...(timeoutMs ? { timeoutMs } : {}) };
  let came: Came;
  if (job.work.flow) {
    const { name, answers } = job.work.flow;
    const r = await runFlow({ ...shared, flow: name, answers, agree: job.agree }, (ev) => ev.type === 'notice' && note(ev.text), signal, host);
    const steps = outcomesOf(job.keep, r.run);
    came = {
      answer: r.result,
      cut: whyFlowCut(r, c),
      usd: r.spent.usd,
      tokens: r.spent.tokens,
      kept: path.join(job.keep, r.run, 'sessions'),
      session: steps.flatMap((s) => s.sessions).pop(),
      cwd: r.worktree?.path ?? cwd,
      files: r.waits?.files ?? [],
      steps,
      ended: endedAt(job.keep, r.run),
      result: r,
    };
  } else {
    const { prompt = '', agent, schema } = job.work;
    const r = await runSilo({ ...shared, prompt, ...(agent ? { agent } : {}), ...(schema === undefined ? {} : { schema }) }, (ev) => ev.type === 'notice' && !ev.session && note(ev.text), signal, host);
    came = { answer: r.result, value: r.answer, cut: whyCut(r, c), usd: r.usd, tokens: Object.values(r.tokens).reduce((a, b) => a + b, 0), kept: job.keep, session: main, cwd, files: r.changed, result: r };
  }
  // (what a hook refused was said as it happened, but for a sub-session's)
  const said = (r: RefusedAction): boolean => r.hook !== undefined && notes.some((n) => [`A PreToolUse hook blocked ${r.tool}`, `A PermissionRequest hook denied ${r.tool}`].some((start) => n.startsWith(start)) && n.includes(r.reason ?? ''));
  for (const r of came.result.refused) if (!said(r)) note(`Refused: ${clip(r.action, 200)}${r.reason ? ` (${r.reason})` : ''}`);
  return { came, calls, notes };
}

const quoted = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The case's own script: 0 is a yes, anything else a no with its last line as the reason. It works in the copy, with the answer on its standard input. */
async function runScript(job: TryJob, came: Came, signal: AbortSignal): Promise<{ check: CaseCheck } | { broken: string }> {
  const { case: c, options } = job;
  const { file, args } = scriptOf(c.command!);
  // (somebody agreed to it as it was then)
  if (readCase(c.file, c.source, job.of.dir)?.script !== job.script) return { broken: `command: ${file} was changed while the cases ran, so it was not run.` };
  const script = below(path.dirname(c.file), file)!;
  const dir = path.dirname(job.keep);
  const given = { answer: path.join(dir, 'answer.txt'), result: path.join(dir, 'result.json') };
  fs.writeFileSync(given.answer, came.answer, { mode: 0o600 });
  fs.writeFileSync(given.result, JSON.stringify({ ...came.result, ...(came.steps ? { gave: came.steps } : {}) }, null, 2), { mode: 0o600 });
  let runs = quoted(script);
  try {
    fs.accessSync(script, fs.constants.X_OK);
  } catch {
    const by = ({ '.sh': 'sh', '.bash': 'bash', '.py': 'python3', '.rb': 'ruby', '.js': 'node', '.mjs': 'node', '.cjs': 'node' } as Record<string, string>)[path.extname(script).toLowerCase()];
    if (!by) return { broken: `command: ${file} is not a program that can be started. Make it one (chmod +x), or give its name an ending that says what runs it (.sh, .py, .js).` };
    // (the app's own binary is the node there is on a computer without one)
    runs = `${by === 'node' ? `ELECTRON_RUN_AS_NODE=1 ${quoted(process.execPath)}` : by} ${runs}`;
  }
  const cfg = runConfig({ ...options, cwd: job.cwd }, job.of);
  const r = await runShell(`${runs} ${args} < ${quoted(given.answer)}`, came.cwd, { timeout: SCRIPT_MS, signal, from: envOf(cfg), env: { SILO_CASE: c.name, SILO_ANSWER: given.answer, SILO_RESULT: given.result } });
  const last = [r.stderr, r.stdout].map((s) => s.trim().split('\n').pop()?.trim() ?? '').find(Boolean) ?? '';
  if (typeof r.code !== 'number' || r.code === 126 || r.code === 127) return { broken: `command: ${file} ${typeof r.code === 'number' ? 'could not be started' : /timeout/.test(r.code) ? `did not end within ${duration(SCRIPT_MS / 1000)}` : `was ${r.code}`}${last ? `: ${clip(last, 300)}` : '.'}` };
  return { check: { what: `command: ${c.command}`, ok: r.code === 0, ...(r.code === 0 ? {} : { why: last ? clip(last, 300) : `${file} ended with exit code ${r.code}.` }) } };
}

/** The files it changed as they are now, those of Word, Excel and PowerPoint as text */
async function changed(came: Came): Promise<JudgedWork['files']> {
  const out: NonNullable<JudgedWork['files']> = [];
  let room = MAX_JUDGED;
  for (const name of came.files) {
    const at = path.resolve(came.cwd, name);
    const st = fs.statSync(at, { throwIfNoEntry: false });
    const office = isOfficePath(at);
    if (!st?.isFile() || st.size > (office ? MAX_OFFICE_BYTES : room)) continue;
    const bytes = fs.readFileSync(at);
    const text = office ? await officeText(at, bytes) : bytes.includes(0) ? null : bytes.toString('utf8');
    if (text === null || text.length > room) continue;
    room -= text.length;
    out.push({ name, text });
  }
  return out;
}

/** Asks the judge; what it costs is counted for the project, apart from the run */
async function askJudge(job: TryJob, came: Came, signal: AbortSignal): Promise<{ check: CaseCheck; usd?: number }> {
  const cfg = runConfig({ ...job.options, cwd: job.cwd }, job.of);
  const counter = new UsageCounter(usageDir(job.options.dataDir));
  const sums: (number | undefined)[] = [];
  const asked = job.work.prompt ?? Object.entries(job.work.flow?.answers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  try {
    const said = await judge(cfg, job.case.judge!, { asked, answer: came.answer, files: await changed(came) }, signal, (on, usage, ms) => {
      const call = callRecord(callSource(on), usage, { for: 'judge', ms }, cfg.prices);
      sums.push(call.usd);
      counter.count(call, { project: projectFolder(job.of.dir), code: cfg.costCode });
    });
    const why = said.reason || (said.holds === null ? 'It cannot be told from the answer.' : '');
    const usd = sums.every((n) => n !== undefined) ? sums.reduce((a, b) => a! + b!, 0) : undefined;
    return { check: { what: `judge: ${job.case.judge}`, ok: said.holds, ...(why ? { why } : {}), judged: true }, ...(usd === undefined ? {} : { usd }) };
  } finally {
    counter.flush();
  }
}

export async function tryCase(job: TryJob, signal: AbortSignal): Promise<CaseTry> {
  const { case: c } = job;
  const outside = nothingOutside(Object.fromEntries(Object.entries(c.standins).map(([tool, rel]) => [tool, fs.readFileSync(below(path.dirname(c.file), rel)!, 'utf8')])), job.of);
  const started = Date.now();
  let done: Awaited<ReturnType<typeof work>>;
  try {
    done = await work(job, outside, signal);
  } catch (err) {
    if (!(err instanceof SiloRunError)) throw err;
    return notRun(signal.aborted ? 'It was stopped before it was done.' : firstLine(err.message));
  }
  const { came, calls, notes } = done;
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const root = path.dirname(job.keep);
  const all: CaseTry = {
    state: 'passed',
    checks: [],
    ...(came.ended ? { ended: came.ended } : {}),
    answer: clip(came.answer, MAX_ANSWER),
    seconds,
    ...(came.usd === undefined ? {} : { usd: came.usd }),
    tokens: came.tokens,
    ...(outside.off.length ? { off: outside.off } : {}),
    ...(outside.stoodIn.length ? { stoodIn: outside.stoodIn } : {}),
    ...(outside.leftOut.length ? { leftOut: outside.leftOut } : {}),
    ...(notes.length ? { notes } : {}),
    kept: path.relative(root, came.kept),
    ...(came.session ? { session: came.session } : {}),
  };
  if (came.cut && !came.cut.ran) return { ...all, state: 'not run', why: came.cut.why };
  // What was cut off is held against what may never be done all the same, and against nothing else: why it was cut off
  // is said already
  all.checks = [...(came.cut ? [{ what: 'it comes to its end', ok: false, why: came.cut.why }] : []), ...grade(came.cut ? { ...c, expect: undefined, contains: [], notContains: [], maxUsd: undefined, maxSeconds: undefined } : c, { answer: came.answer, value: came.value, steps: came.steps, calls, seconds, usd: came.usd, cwd: came.cwd })];
  if (c.command && !came.cut) {
    const r = await runScript(job, came, signal);
    if ('broken' in r) return { ...all, state: 'not run', why: r.broken };
    all.checks.push(r.check);
  }
  const wrong = () => all.checks.filter((x) => x.ok !== true);
  if (c.judge && !wrong().length) {
    try {
      const { check, usd } = await askJudge(job, came, signal);
      all.checks.push(check);
      if (usd !== undefined) all.judgeUsd = usd;
    } catch (err) {
      return { ...all, state: 'not run', why: firstLine(err instanceof Error ? err.message : String(err)) };
    }
  }
  const [first, ...more] = wrong();
  if (!first) return all;
  const why = first.ok === null ? `The judge could not tell: ${first.why}` : first.judged ? `The judge says no: ${first.why ?? c.judge}` : first.why!;
  return { ...all, state: 'failed', why: more.length ? `${why} (and ${plural(more.length, 'more')})` : why };
}

// ---------- The process ----------

async function main(): Promise<void> {
  const stop = new AbortController();
  const halt = () => stop.abort();
  process.on('SIGINT', halt).on('SIGTERM', halt);
  // The job is one line; the pipe stays open for as long as somebody wants to know
  const line = await new Promise<string>((resolve) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (s: string) => {
      text += s;
      if (text.includes('\n')) resolve(text.slice(0, text.indexOf('\n')));
    });
    process.stdin.on('end', () => (halt(), resolve(text)));
  });
  if (!line) return;
  // (what it starts is no part of the app: an `electron` among it is one)
  delete process.env.ELECTRON_RUN_AS_NODE;
  const job = JSON.parse(line) as TryJob;
  const out = path.join(path.dirname(job.keep), OUTCOME);
  const came = await tryCase(job, stop.signal).catch((err: unknown) => notRun(`It broke off: ${firstLine(err instanceof Error ? err.message : String(err))}`));
  // (others read these: no key that was used is in it)
  fs.writeFileSync(`${out}.new`, hideKnown(JSON.stringify(came), 16), { mode: 0o600 });
  fs.renameSync(`${out}.new`, out);
}

if (require.main === module) void main().finally(() => process.exit());
