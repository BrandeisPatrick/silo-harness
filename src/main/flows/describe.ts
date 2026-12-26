// A flow and a run in words, for cards, /flow and the command line. Pure.

import type { FlowInfo, FlowLimits, FlowRun, FlowRunSummary, FlowStep } from '../../shared/flows';
import type { PermissionMode } from '../../shared/types';
import { modeWords } from '../permissions';
import { titleOf } from './about';
import { whoseText } from './files';
import { limitsText } from './limits';
import { clip } from './material';
import { allSteps } from './parse';

const MAY: Record<FlowStep['may'], string> = { look: '', commands: 'runs commands', files: 'changes files', outside: 'acts outside' };

/** Who may sign a step, and who not */
const onlyWho = (s: FlowStep): string[] => [...(s.signers ? [`only ${s.signers.join(' or ')}`] : []), ...(s.otherThan ? [`not who signed ${s.otherThan.join(' or ')}`] : [])];

/** "Write: an agent, changes files; back to Draft, at most 3 times" */
export function stepLine(s: FlowStep, flow: FlowInfo): string {
  const who = s.kind === 'person' ? `${s.person || 'you'} sign${s.person && s.person !== 'you' ? 's' : ''}` : s.kind === 'command' ? `runs \`${s.command}\`` : s.kind === 'group' ? 'side by side' : s.agent ? `agent ${s.agent}` : 'an agent';
  const model = s.kind === 'agent' ? (s.model ?? flow.model) : undefined;
  const parts = [
    who,
    ...onlyWho(s),
    ...((s.kind === 'agent' || s.may === 'outside') && MAY[s.may] ? [MAY[s.may]] : []),
    ...(model ? [`on ${model}`] : []),
    ...(s.each ? [`one for each ${s.each.word} in ${s.each.in}, at most ${s.each.max}`] : []),
    ...(s.onlyIf ? [`only if ${s.onlyIf.step} is ${s.onlyIf.is}`] : []),
    ...(s.back ? [`if not approved back to ${s.back.to}${s.back.max ? `, at most ${s.back.max} ${s.back.max === 1 ? 'time' : 'times'}` : ''}`] : []),
  ];
  return `${s.name}: ${parts.join('; ')}`;
}

/** "Fix: agent · Review: reviewer · Sign: a person", for under the text while it is written: a setting that is not read shows there */
export function whoLine(flow: FlowInfo): string {
  // (which accounts may sign, and which not: brackets that are none do not show)
  const held = (s: FlowStep): string => [...(s.person && !/^(you|me)$/i.test(s.person) ? [s.person] : []), ...onlyWho(s)].join(', ');
  const who = (s: FlowStep): string => (s.kind === 'person' ? `a person${held(s) && ` (${held(s)})`}` : s.kind === 'command' ? 'a command' : (s.agent ?? 'agent'));
  return flow.steps.map((s) => (s.steps ? `${s.name}: ${s.steps.map((k) => `${k.name}: ${who(k)}`).join(', ')}` : `${s.name}: ${who(s)}`)).join(' · ');
}

export function stepLines(flow: FlowInfo): string[] {
  return flow.steps.flatMap((s, i) => [`${i + 1}. ${stepLine(s, flow)}`, ...(s.steps ?? []).map((k) => `   - ${stepLine(k, flow)}`)]);
}

/** "the mode Ask: commands and edits ask first" */
const modeText = (mode: PermissionMode): string => {
  const { name, description } = modeWords(mode);
  return `the mode ${name}: ${description.charAt(0).toLowerCase()}${description.slice(1)}`;
};

/**
 * What the flow does that the user should know before it starts, a line each. `mode`: what it would work in if it started
 * now; `unheld`: why its limit in dollars cannot hold
 */
export function whatItRuns(flow: FlowInfo, { limits, unheld }: { limits: FlowLimits; unheld?: string }, mode?: PermissionMode): string[] {
  const steps = allSteps(flow.steps);
  const names = (of: FlowStep[]): string => of.map((s) => s.name).join(', ');
  const outside = steps.filter((s) => s.may === 'outside');
  const files = steps.filter((s) => s.may === 'files');
  // What a command does is not known before it runs, so nothing here may say that such a step stays in the folder
  const commands = steps.some((s) => s.may !== 'look');
  const models = [...new Set(steps.flatMap((s) => (s.kind === 'agent' && (s.model ?? flow.model) ? [s.model ?? flow.model!] : [])))];
  return [
    ...(whoseText(flow) ? [whoseText(flow)] : []),
    ...stepLines(flow),
    `Stops and asks at: ${limitsText(limits)}`,
    ...(unheld ? [unheld] : []),
    flow.copy ? 'Works in a copy of the project (a git worktree)' : 'Works in this folder',
    ...(mode ? [`Works in ${modeText(mode)}`] : []),
    ...(files.length ? [`Changes files: ${names(files)}`] : []),
    ...(outside.length ? [`Acts outside (sends, pushes, uses the browser): ${names(outside)}`] : []),
    ...(commands ? ['Commands can reach outside this folder: they meet your usual rules and cards'] : outside.length ? [] : ['Its agents only read']),
    ...(models.length ? [`Sends its work to these models: ${models.join(', ')}`] : []),
  ];
}

/** "Line 12: Nothing fills in {wek}. …" */
export const problemLines = (flow: FlowInfo): string[] => flow.problems.map((p) => `Line ${p.line}${p.warning ? ' (it can run, but look at this)' : ''}: ${p.text}`);

export const STATE: Record<FlowRun['state'], string> = { running: 'at work', waiting: 'waits for you', paused: 'paused', done: 'done', stuck: 'stuck: you decide', failed: 'ended in an error', stopped: 'stopped' };

export const runLine = (r: FlowRunSummary): string => `${titleOf(r)} (${r.id}): ${STATE[r.state]}${r.at && r.state !== 'done' ? `, at "${r.at}"` : ''}`;

export function spentText(run: FlowRun): string {
  const { usd, tokens, minutes } = run.spent;
  return [usd === undefined ? '' : `$${usd.toFixed(2)}`, `${tokens.toLocaleString('en-US')} tokens`, `${Math.max(minutes < 1 ? 0 : 1, Math.round(minutes))} min`].filter(Boolean).join(', ');
}

/** How a run stands, in a sentence or two */
export function standingText(run: FlowRun): string {
  const title = titleOf({ name: run.flow.name, about: run.about });
  if (run.signoff && run.state === 'waiting') return `"${title}" waits for a signature on "${run.signoff.step}" (${run.signoff.person}).`;
  if (run.state === 'done') return `"${title}" is done (${spentText(run)}).${run.worktree ? ` What it made is on the branch ${run.worktree.branch}, in ${run.worktree.path}.` : ''}`;
  return `"${title}" ${STATE[run.state].replace(': you decide', '')}. ${run.reason ? clip(run.reason, 600) : ''}`.trim();
}
