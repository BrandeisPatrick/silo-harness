// A flow without a window (`silo run --flow`): starts it, or goes on with a run, says each step as it goes, and returns
// when the run is over or a person is needed. These runs are kept apart from the app's own: an app that is open must
// not take one up while the command works on it, nor the other way round.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowBatch, FlowRun } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import type { App } from '../app';
import { agentSession, shellWord, siloCommand } from '../platform';
import { changeLines } from './change';
import { agreed, cameWith, changedSince } from './consent';
import { problemLines, standingText } from './describe';
import { type FlowFile, flowAt } from './files';
import { newRunId, readJournal, runIds } from './journal';
import { limitsTyped } from './limits';
import { FlowError } from './lock';
import { clip, lastResult } from './material';
import { heldLimits } from './models';
import { startedBy } from './elsewhere';
import { mayStart, readLimits } from './parse';
import { laterText } from './patience';
import type { Flows } from './service';
import { answersFor } from './runs';
import { localUser } from './signature';
import { replay, runOf } from './state';

/** How many runs of flows are kept, beside those that wait and those somebody signed (kept.ts) */
export const KEEP_FLOW_RUNS = 50;

/** A name for a new run, with its folder */
export function newCommandRun(root: string): string {
  const id = newRunId(Date.now());
  fs.mkdirSync(path.join(root, id), { recursive: true, mode: 0o700 });
  return id;
}

/** The run a name stands for; `last`: the newest of this folder that is not over. `taken`: whether the app has that one now */
export function findCommandRun(root: string, name: string, cwd: string, taken: (run: string) => boolean = () => false): string {
  const state = (id: string) => replay(readJournal(path.join(root, id)));
  const found = name === 'last' ? runIds(root).find((id) => ((s) => s !== null && s.over === undefined && s.cwd === cwd)(state(id))) : runIds(root).find((id) => id === name);
  const s = found && state(found);
  if (!s && taken(name)) throw new FlowError(`The run ${name} is in the app: answer it and go on with it there.`);
  if (!found || !s) throw new FlowError(name === 'last' ? `No run of a flow in ${cwd} waits to go on.` : `There is no run ${name} of a flow to go on with. (One the app started goes on in the app.)`);
  if (s.over) throw new FlowError(`The run ${found} of "${s.flow.name}" is over (${s.over}). Start the flow again. To keep what did not change: ${siloCommand(`run --flow ${shellWord(s.flow.name)} --keep ${found}`)}`);
  if (s.cwd !== cwd) throw new FlowError(`The run ${found} works in ${s.cwd}. Go on with it there, or give that folder with --cwd.`);
  return found;
}

/** The run `--keep` names, for a start of this flow; `last`: its newest in this folder, over or not */
function runToKeep(root: string, name: string, cwd: string, flow: string): string {
  if (name !== 'last') return name;
  const found = runIds(root).find((id) => ((s) => s?.cwd === cwd && s.flow.name === flow)(replay(readJournal(path.join(root, id)))));
  if (!found) throw new FlowError(`There is no run of "${flow}" in ${cwd} to go on from.`);
  return found;
}

/** The permission mode the run `name` stands for works in; none: there is no such run, which is said once it is taken up */
export function modeOfRun(root: string, name: string, cwd: string): PermissionMode | undefined {
  try {
    return replay(readJournal(path.join(root, findCommandRun(root, name, cwd))))?.mode;
  } catch {
    return undefined;
  }
}

/** The flow `--flow` names: a file when it looks like one, else a name */
export function flowNamed(app: App, flows: Flows, cwd: string, name: string): FlowFile {
  if (!/[/\\]|\.md$/i.test(name)) {
    const f = flows.find(cwd, name);
    if (!f) throw new FlowError(flows.unknown(cwd, name));
    return f;
  }
  const file = path.resolve(cwd, name);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new FlowError(`${name} could not be read (${(err as NodeJS.ErrnoException).code ?? String(err)}).`);
  }
  const f = flowAt(app, cwd, file, raw);
  // (one that is off is off by its name, however it is called)
  if (flows.off(cwd, f.info.name)) throw new FlowError(flows.unknown(cwd, f.info.name));
  return f;
}

/** Who runs this command, for the run's record: a command an agent typed says so */
export function commandUser(): string {
  return startedBy(localUser(), agentSession());
}

/** What somebody has to agree to who names a project's flow on the command line, or '' */
export async function toAgree(app: App, flows: Flows, cwd: string, f: FlowFile, mode: PermissionMode): Promise<string> {
  if (!mayStart(f.info) || agreed(app, cwd, f)) return '';
  const { changed, unknown } = changedSince(app, cwd, f);
  const since = changed ? `, and it changed since you agreed to it.\n${changeLines(changed).map((l) => (l ? `  ${l}` : '')).join('\n')}\n\n` : unknown ? '. It changed since you agreed to it, and what it was then is not there any more. ' : '. ';
  return `"${f.info.name}" ${cameWith(f)}${since}This is what it runs${changed ? ' now' : ''}:\n${(await flows.runsOf(cwd, f.info, mode)).map((l) => `  ${l}`).join('\n')}\nThe file: ${f.info.file}\nAdd --yes to agree and start it.`;
}

export interface Drive {
  app: App;
  flows: Flows;
  /** The run's name (newCommandRun, findCommandRun) */
  id: string;
  cwd: string;
  /** `keep`: the run it goes on from, with the flow as it is now */
  start?: { file: FlowFile; answers: Record<string, string>; batch?: FlowBatch; keep?: string };
  /** What a person has to sign is approved as it comes, and the run goes on: a case that says so (docs/cases.md) */
  signs?: boolean;
  resume?: { sign?: { approve: boolean; note?: string; leaveOut?: string[] }; limits?: string; end?: boolean };
  /** The permission mode of the run; one that is resumed goes on in it */
  mode: PermissionMode;
  /** It starts, after everything that could keep it from it was looked at */
  begun(): void;
  /** A step began, ended or goes round again */
  step(s: FlowRun['steps'][number]): void;
  notice(text: string): void;
  /** A limit that was asked for does not hold: said before the money is spent */
  warn(text: string): void;
  /** Resolves when the caller ends it */
  halt: Promise<void>;
}

/** Works on the run until it comes to rest; gives how it stands then, and its text: the result, or what a person has to look at */
export async function drive(d: Drive): Promise<{ run: FlowRun; text: string }> {
  const { flows, id } = d;
  const { runs } = flows;
  let rest = (): void => {};
  const rested = new Promise<void>((resolve) => (rest = resolve));
  const stood = d.start ? null : replay(readJournal(runs.folderOf(id)));
  // What a step was like when it was last told of; what was cut off is told of again
  const seen = new Map((stood ? runOf(stood).steps : []).filter((s) => s.state !== 'running' && s.state !== 'todo').map((s) => [s.step, `${s.state} ${s.round}`]));
  let begun = false;
  let later = 0;
  let { signs } = d;
  let unheld = '';
  const begin = (): void => {
    if (begun) return;
    begun = true;
    d.begun();
    if (unheld) d.warn(unheld);
  };
  const off = [
    runs.onChange((r) => {
      if (r.id !== id) return;
      begin();
      const run = r.run();
      // (steps side by side end before the heading they are under)
      const over = (s: FlowRun['steps'][number]): boolean => s.state === 'done' && run.flow.steps.some((x) => x.name === s.step && x.kind === 'group');
      for (const s of [...run.steps.filter((x) => !over(x)), ...run.steps.filter(over)]) {
        const key = `${s.state} ${s.round}`;
        // (what has not begun says nothing; a round is told when it begins)
        if (seen.get(s.step) === key || (s.state === 'todo' && !seen.has(s.step))) continue;
        seen.set(s.step, key);
        if (s.state !== 'todo') d.step(s);
      }
      if (run.later && run.later.until !== later) d.notice(`${sentence(laterText(run.later))}. ${run.later.why}`);
      later = run.later?.until ?? 0;
    }),
    runs.onRest((r) => {
      if (r.id !== id) return;
      const { state, signoff } = r.run();
      if (!signs || state !== 'waiting' || !signoff) return rest();
      void runs.sign(id, { step: signoff.step, hash: signoff.hash, approve: true, via: 'case' }).then((a) => {
        if (a.ok) return;
        // (something else writes into what is signed, and might for ever)
        signs = false;
        d.notice(a.error ?? '');
        rest();
      });
    }),
  ];
  try {
    if (d.start) {
      const { file, batch } = d.start;
      let { answers } = d.start;
      if (!mayStart(file.info)) throw new FlowError(`${file.info.file} has mistakes:\n${problemLines(file.info).map((l) => `  ${l}`).join('\n')}`);
      let keep: { run: string; hash?: string } | undefined;
      if (d.start.keep !== undefined) {
        const run = runToKeep(runs.root, d.start.keep, d.cwd, file.info.name);
        const on = await flows.goOn(run, answers, { as: file });
        // (as --end does)
        if (on?.ends && agentSession()) throw new FlowError(`The run ${run} is not over, and would end with this. A person ends a run: run this in a terminal of your own.`);
        if (on) ({ answers } = on);
        for (const line of on?.lines ?? []) d.notice(line);
        keep = { run, ...(on ? { hash: on.hash } : {}) };
      }
      const said = answersFor(file.info, answers);
      if ('error' in said) throw new FlowError(`${said.error}${said.missing ? ` Answer with ${said.missing.map((a) => `--answer ${a.name}="…"`).join(' ')}` : ''}`);
      runs.open(null);
      const r = await flows.startFile(file, { cwd: d.cwd, answers, agreed: file.hash, id, mode: d.mode, from: 'silo run', ...(batch ? { batch } : {}), ...(keep ? { keep } : {}) });
      if (!r.ok) throw new FlowError(r.error, false);
      if (r.unheld) d.warn(r.unheld);
      for (const n of r.notes) d.notice(n);
    } else if (await goOn({ ...d, warn: (text) => (unheld = text) })) rest();
    await Promise.race([rested, d.halt]);
  } finally {
    for (const f of off) f();
  }
  begin();
  const state = replay(readJournal(runs.folderOf(id)))!;
  const run = runs.run(id)!;
  const shown = run.signoff?.shows.map((s) => (run.signoff!.shows.length > 1 ? `## ${s.title}\n\n${s.markdown}` : s.markdown)).join('\n\n');
  return { run, text: shown ?? (run.state === 'done' ? (lastResult(state)?.text ?? '') : '') };
}

/** Takes up a run. true: it is at rest already, so nothing more comes of it. */
async function goOn({ app, flows: { runs }, id, cwd, resume = {}, mode, notice, warn }: Drive): Promise<boolean> {
  const { limits, bad } = readLimits(resume.limits ?? '');
  if (bad.length || resume.limits?.trim() === '') throw new FlowError(`--limits: "${bad[0] ?? ''}" does not do. Write '$10, 2 h' or '500k tokens', in single quotes: between others a shell takes the $ away.`);
  const before = replay(readJournal(runs.folderOf(id)))!;
  if (resume.sign && !before.ask) throw new FlowError('Nothing in this run waits for an answer. Go on with it without --approve, --send-back or --again.');
  if (resume.end) {
    runs.open(id);
    check(runs.stop(id));
    return true;
  }
  runs.changeMode(id, mode);
  runs.open(id);
  const raise = Object.keys(limits).length ? limits : undefined;
  const { unheld } = await heldLimits(app, before.flow, { ...before.limits, ...limits }, { cwd });
  if (unheld) warn(unheld);
  if (resume.sign) {
    const { step, hash, out = [] } = before.ask!;
    const { leaveOut, ...answer } = resume.sign;
    if (raise) check(runs.resume(id, raise));
    let r = leaveOut?.length ? await runs.leaveOut(id, { step, hash, files: [...out.map((x) => x.name), ...leaveOut] }) : { ok: true };
    const now = (): string | undefined => runs.run(id)?.signoff?.hash;
    // (what else they were shown is as it was, or that call would have said so)
    if (r.ok) r = await runs.sign(id, { step, hash: now() ?? hash, ...answer });
    // (a file changed since it was shown: it is shown again, for another answer)
    if (!r.ok && now() === hash) check(r);
    if (!r.ok) notice(r.error ?? 'Look at it again.');
    return !r.ok;
  }
  if (before.ask && !raise) {
    // (another version of its plugin may be installed than when it was asked)
    await runs.look(id);
    return true;
  }
  const { state: standing, later } = runs.run(id)!;
  // What was cut off goes on by itself; what stood still before, or waits for its provider, goes on because the user says so
  if (raise || before.paused || later || standing === 'failed' || standing === 'stuck') check(runs.resume(id, raise));
  return before.ask !== undefined || runs.run(id)!.state === 'paused';
}

function check(r: { ok: boolean; error?: string }): void {
  if (!r.ok) throw new FlowError(r.error ?? 'It cannot go on.', false);
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const leaveOut = ({ signoff }: FlowRun, again: string): string => (signoff?.mayLeave ? `\nTo sign without what a program keeps writing: ${again} --approve ${signoff.mayLeave.map((f) => `--leave-out ${shellWord(f)}`).join(' ')}` : '');

/** What to do next, for a run that is not done */
export function nextStep(run: FlowRun): string {
  const again = siloCommand(`run --resume ${run.id}`);
  const { signoff } = run;
  if (signoff) {
    // (the reason a run is stuck is the question itself; what could not be done, and with which entry, is among what is shown)
    const asks = run.state === 'waiting' ? `${standingText(run)} ${signoff.text}` : run.reason && run.reason !== signoff.text ? `${run.reason} ${signoff.text}` : signoff.text;
    const why = signoff.why === 'stuck' ? signoff.shows.map((x) => `  ${x.title}: ${clip(x.markdown.replace(/\s+/g, ' ').trim(), 300)}`) : [];
    const more = [signoff.flowNow, signoff.mayNot, signoff.twice].filter((x) => x !== undefined);
    const them = signoff.shows.length > 1;
    const answers =
      signoff.why === 'stuck'
        ? [`To try ${them ? 'these ' : ''}again: ${again} --again`, `… with what ${them ? 'they need' : 'it needs'} to know: ${again} --send-back "…"`, `To go on without ${them ? 'them' : 'it'}: ${again} --approve${leaveOut(run, again)}`, `To end the run: ${again} --end`]
        : [...(signoff.mayNot ? [] : [`To go on: ${again} --approve${leaveOut(run, again)}`]), `To send it back: ${again} --send-back "what is wrong"`];
    return [asks, ...why, ...more, ...answers].join('\n');
  }
  if (run.state === 'paused') return `${run.reason}\nTo go on: ${again}${run.raise ? ` --limits ${shellWord(limitsTyped(run.raise))}` : ''}`;
  if (run.state === 'stopped') return standingText(run);
  return `${standingText(run)}\nTo try again: ${again}`;
}
