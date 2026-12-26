// The record of a run (record.ts) as Markdown: everything the JSON says, for people. What a model, a command or a
// person wrote stands in a block of its own or is escaped, so that nothing in it can look like a line of the record.

import type { FlowRunState, FlowStepState } from '../../shared/flows';
import { modeWords } from '../permissions';
import { titleOf } from './about';
import { limitsText } from './limits';
import { keptText } from './material';
import type { FlowRecord, RecordAction, RecordAnswer, RecordCommit, RecordPart, RecordRead, RecordStep } from './record';
import { sameAccount } from './signers';

/** More backticks than the text has in a row, and at least `least` */
function ticksFor(text: string, least: number): string {
  let n = least;
  while (text.includes('`'.repeat(n))) n++;
  return '`'.repeat(n);
}

/** As a block of its own */
function block(text: string): string {
  const ticks = ticksFor(text, 3);
  return `${ticks}\n${text.replace(/\n+$/, '')}\n${ticks}`;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** In a line of the record: no line break, and nothing that Markdown would read as its own */
const line = (text: string): string => oneLine(text).replace(/[\\`*[\]<>|]/g, '\\$&').replace(/^([#+-]|\d+(?=\.))/, '\\$1');

/** Code in a line: a command or a path */
function code(text: string): string {
  const one = oneLine(text);
  const ticks = ticksFor(one, 1);
  return ticks.length > 1 ? `${ticks} ${one} ${ticks}` : `${ticks}${one}${ticks}`;
}

/** Somebody's words: in the line when they are one line, else as a block under it */
const said = (text: string): string => (text.trim().includes('\n') ? `\n\n${block(text)}\n` : ` ${line(text)}`);

const when = (iso: string): string => iso.replace('T', ' ');
const number = (n: number): string => n.toLocaleString('en-US');
const money = (usd: number): string => `$${usd}`;
const cost = (x: { tokens?: number; usd?: number }): string => [x.tokens === undefined ? '' : `${number(x.tokens)} tokens`, x.usd === undefined ? '' : money(x.usd)].filter(Boolean).join(', ');
const list = (texts: string[]): string => texts.map((t, i) => `${i + 1}.${said(t)}`).join('\n');

const STATE: Record<FlowStepState, string> = {
  todo: 'not reached',
  running: 'at work',
  waiting: 'waits for a person',
  done: 'done',
  refused: 'not approved',
  stuck: 'stuck',
  failed: 'failed',
  skipped: 'skipped',
  stopped: 'stopped',
};

/** "contracts-kit 0.1.2, commit 1a2b…, files' hash 3c4d…" */
const pluginText = ({ name, version, commit, hash }: NonNullable<FlowRecord['plugin']>): string =>
  [line([name, version].filter(Boolean).join(' ')), commit && `commit ${commit}`, hash && `SHA-256 of its files ${hash}`].filter(Boolean).join(', ');

const RUN_STATE: Record<FlowRunState, string> = {
  running: 'at work when this was written',
  waiting: 'waits for a signature',
  paused: 'paused',
  stuck: 'stuck: a person has to decide',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped',
};

const HOW = { ok: 'It went through.', failed: 'It failed.', cut: 'It was cut off, and how far it got is not known.', running: 'It had not ended when this was written.' };

/** Of a command the exit code says how it ended; whether it did what it was for, or anything outside, it does not say */
const reachedText = (x: FlowRecord['outside'][number]): string =>
  [x.maybe ? 'It may have reached outside.' : '', x.maybe && x.exit !== undefined ? '' : HOW[x.how], x.exit === undefined ? '' : `Exit code ${x.exit}.`].filter(Boolean).join(' ');

const AS = { attached: 'attached by the text of the step', agent: 'the file of its agent', skill: 'a skill' };
const readText = (r: RecordRead): string =>
  `- ${[code(r.file), r.as && AS[r.as], ...(r.parts ?? []).map(line)].filter(Boolean).join(', ')}. ${number(r.bytes)} bytes${r.secret ? '; it may hold keys, so it has no hash here' : `, SHA-256 ${r.sha256}`}`;

/** What stands before the steps: which files are named under them, and which are not */
const READS = 'Under each step stand the files its agent opened with the file tool or was given, each with the SHA-256 of the whole file as it was at that moment, also where only a part was read. Not among them are the instructions files every session has (AGENTS.md and the like). What a search showed of a file, and what a command or an MCP server read, is not known here. What was kept of a run before was read in that run, and stands here as it was then.';
const NO_READS = 'This run is from before Silo wrote down which files its steps read.';

const commitText = ({ git, id, uncommitted = [], more = 0, before }: RecordCommit): string => {
  if (!git) return 'none: the folder is in no git repository';
  const n = uncommitted.length + more;
  return `${id ?? 'none yet'}, ${n ? `and ${n === 1 ? '1 file that is' : `${number(n)} files that are`} not as in it: ${uncommitted.map(code).join(', ')}${more ? ` and ${number(more)} more` : ''}` : 'nothing uncommitted'}${before ? ', when the run before began' : ''}`;
};

function partText(p: RecordPart): string {
  const by = [p.agent ? `agent "${line(p.agent)}"` : '', p.model ? line(p.model) + (p.provider ? ` (${line(p.provider)})` : '') : '', p.mode ? `mode ${modeWords(p.mode).name}` : ''].filter(Boolean).join(', ');
  const entry = p.entry === undefined ? '' : `, entry ${p.entry}${p.of ? ` (${line(p.of)})` : ''}`;
  const who = p.agent || p.model ? `By: ${by}` : by && `In the ${by}`;
  const facts = [`${when(p.startedAt)}${p.endedAt ? ` to ${when(p.endedAt)}` : ''}${p.seconds === undefined ? '' : `, ${number(p.seconds)} s of work`}`, who, cost(p) && `Used: ${cost(p)}`, p.installed && `Installed by then: ${line(p.installed)}. Its agents, skills and scripts are of that version`, `Session: ${p.session}`];
  const out = [`#### Round ${p.round}${entry}: ${p.outcome}${p.keptFrom ? `, kept from the run ${p.keptFrom}` : ''}${p.exit === undefined ? '' : `, exit code ${p.exit}`}${p.letThrough ? `, let through${p.letThrough.by ? ` by ${line(p.letThrough.by)}` : ''}` : ''}`, facts.filter(Boolean).map((f) => `- ${f}`).join('\n')];
  if (p.read?.length) out.push(p.keptFrom ? `Read, in the run ${p.keptFrom}:` : 'Read:', p.read.map(readText).join('\n'));
  else if (p.keptFrom && !p.read && p.exit === undefined) out.push(`Which files it read, nobody wrote down: the run ${p.keptFrom} is from before Silo did.`);
  if (p.result) out.push(p.outcome === 'failed' || p.outcome === 'stuck' ? 'Why:' : p.exit === undefined ? 'Result:' : 'What it printed:', block(p.result));
  if (p.problems) out.push('Problems:', list(p.problems));
  return out.join('\n\n');
}

function stepText(s: RecordStep, i: number): string {
  const what = s.what === 'agent' ? 'An agent' : s.what === 'command' ? `Runs ${code(s.command ?? '')}` : s.what === 'signature' ? 'A person signs' : 'Steps side by side';
  const out = [`### ${i + 1}. ${line(s.step)}`, `${what}${s.under ? `, under "${line(s.under)}"` : ''}. State: ${STATE[s.state]}${s.note ? ` (${line(s.note)})` : ''}.${cost(s) ? ` In all: ${cost(s)}.` : ''}`, ...s.parts.map(partText)];
  for (const b of s.back) {
    out.push(`Sent back to "${line(b.to)}" after round ${b.round}, ${when(b.at)}${b.problems.length ? ':' : '.'}`);
    if (b.problems.length) out.push(list(b.problems));
    if (b.note) out.push(`Note:${said(b.note)}`);
  }
  return out.join('\n\n');
}

const SAID_BY = { organisation: "as the organisation's settings say", settings: 'as the settings of that account say (flows.signers)', flow: 'as the flow says' };
/** Two words for who signs are two people only where somebody has said whose they are */
const maySignText = ({ may, person }: RecordAnswer): string => (!may ? '' : may !== 'any' ? `May sign: ${may.who.map(line).join(', ')}, ${SAID_BY[may.by]}` : person && person !== 'you' ? `Nobody had said which accounts may sign as ${line(person)}` : '');

function answerText(a: RecordAnswer): string {
  // (what gave nothing, or what a check refused, is not approved by going on)
  const answer = a.what === 'decision' ? { approved: 'let through', 'sent back': 'tried again', 'not answered': 'not answered' }[a.answer] : a.answer;
  const shown = a.shown.map((s) => `${line(s.title)}${s.round === undefined ? '' : ` (round ${s.round})`}`).join(', ');
  const facts = [
    `A ${a.what}${a.person ? `, for ${line(a.person)}` : ''}, asked for at ${when(a.askedAt)}:${said(a.question)}`,
    shown && `Shown: ${shown}`,
    a.files.length ? `Changed files: ${a.files.map((f) => `${code(f)}${a.how?.[f] ? ` (${a.how[f]})` : ''}`).join(', ')}` : '',
    ...(a.folders ?? []).map((x) => `${code(x.folder)}: ${x.files} files git ignores, changed`),
    a.more ? `… and ${a.more} more changed files, which the page only counted. The hash covers them` : '',
    ...(a.leftOut ?? []).map((x) => `Left out${x.by ? ` by ${line(x.by)}` : ''}, ${when(x.at)}${x.via ? `, on a ${x.via}` : ''}: ${code(x.file)}. Git ignores it, and the signature does not cover what is in it`),
    ...(a.others ?? []).map((x) => `Changed meanwhile by ${line(x.by)}, and not signed for: ${x.files.map(code).join(', ')}${x.more ? ` and ${x.more} more` : ''}`),
    ...(a.letThrough ?? []).map(line),
    a.before ? `Signed in the run before too${a.before.by ? `, by ${line(a.before.by)}` : ''}, ${when(a.before.at)}, which does not count here${a.before.done ? `. Done after it then, and not again: ${a.before.done.map(line).join(', ')}` : ''}` : '',
    a.uncovered ? line(a.uncovered) : '',
    a.flowNow ? line(a.flowNow) : '',
    `Hash of what was shown: ${a.hash}`,
    a.at ? `Answer: ${answer}${a.by ? `, by ${line(a.by)}` : ''}, ${when(a.at)}${a.via === 'case' ? ', by a case in its copy of the project and not by a person' : a.via ? `, on a ${a.via}` : ''}` : '',
    maySignText(a),
    a.otherThan ? `Not by who signed ${a.otherThan.map((s) => `"${line(s)}"`).join(' or ')}: the flow wants somebody else` : '',
    a.sameAs ? line(sameAccount(a.sameAs)) : '',
    a.entries ? `Only these entries went back: ${a.entries.join(', ')}` : '',
    a.note ? `Note:${said(a.note)}` : '',
  ];
  return `### ${line(a.step)}: ${answer}\n\n${facts.filter(Boolean).map((f) => `- ${f}`).join('\n')}`;
}

const actionText = (x: RecordAction, how: string): string => `- ${when(x.at)}, "${line(x.step)}"${x.entry === undefined ? '' : `, entry ${x.entry}`}: ${code(x.what)} (${x.tool}, session ${x.session}). ${how}${x.given ? `\n\n${block(x.given)}\n` : ''}`;

/** `text` when there is nothing to list */
const orNone = (items: string[], text: string): string => (items.length ? items.join('\n') : text);

export function recordText(r: FlowRecord): string {
  const { usd, tokens, minutes } = r.spent;
  const rows: [string, string | undefined][] = [
    ['Run', r.run],
    ['Plugin', r.plugin && pluginText(r.plugin)],
    ['State', `${RUN_STATE[r.state]}${r.reason ? `: ${line(r.reason)}` : ''}`],
    ['Let through', r.letThrough?.map((x) => line(x.replace(/^Let through (\w)/, (_, c: string) => c.toUpperCase()))).join('. ')],
    ['Started', `${when(r.startedAt)}${r.startedBy ? `, by ${line(r.startedBy)}` : ''}${r.startedFrom ? `, from ${line(r.startedFrom)}` : ''}`],
    ['Ended', r.endedAt && when(r.endedAt)],
    ['Goes on from', r.goesOnFrom && `the run ${r.goesOnFrom.run} of ${when(r.goesOnFrom.startedAt)}, whose flow was changed since${r.goesOnFrom.plugin ? `. That one went by ${pluginText(r.goesOnFrom.plugin)}` : ''}`],
    ['Kept from it', r.goesOnFrom && (line(keptText(r.goesOnFrom.kept)) || 'nothing')],
    ['Went on as', r.wentOnAs && `the run ${r.wentOnAs}, with the changed flow`],
    ['Folder', code(r.folder)],
    ['Commit', r.commit && commitText(r.commit)],
    ['In a copy', r.copy && `${code(r.copy.path)}, branch ${code(r.copy.branch)}`],
    ['Permission mode', r.mode && modeWords(r.mode).name],
    ...Object.entries(r.answers).map(([k, v]): [string, string] => [`Answer: ${line(k)}`, line(v)]),
    ['Limits', limitsText(r.limits)],
    ['Used', `${number(tokens)} tokens${usd === undefined ? '' : `, ${money(usd)}`}, ${minutes} min of work`],
  ];
  const out = [
    `# ${line(titleOf({ name: r.flow, about: r.about }))}: the record of a run`,
    ...(r.description ? [line(r.description)] : []),
    ['| | |', '| --- | --- |', ...rows.filter(([, v]) => v).map(([k, v]) => `| ${k} | ${v} |`)].join('\n'),
    '## What this record is worth',
    r.proves.map((p) => `- ${p}`).join('\n'),
    '## Steps',
    r.reads ? READS : NO_READS,
    ...r.steps.map(stepText),
    '## Signatures',
    ...(r.signatures.length ? r.signatures.map(answerText) : ['Nobody was asked for one.']),
    '## Refused',
    orNone(r.refused.map((x) => actionText(x, `Refused: ${line(x.why)}.`)), 'Nothing a step wanted to do was refused.'),
    '## Done outside this computer',
    orNone(r.outside.map((x) => actionText(x, reachedText(x))), 'Nothing that the app knows of.'),
    'Listed here: acts on web pages, MCP tools that do more than read, every command of the flow file (`run:`), and the commands of agents whose steps may act outside. What a command reaches the app cannot tell from the command. It may have reached outside, and did for sure only where the flow file says so of it (`may: act outside`).',
    ...(r.unlisted.length ? [`The agents of these steps may run commands too, which can reach outside as well. What they ran is in their sessions and not listed: ${r.unlisted.map(line).join(', ')}.`] : []),
    '## What else happened',
    orNone(r.events.map((e) => `- ${when(e.at)}: ${line(e.what)}`), 'Nothing.'),
    '## The flow file as it was',
    `${code(r.file.path)}, SHA-256 ${r.file.sha256}`,
    block(r.file.text),
    `Written ${when(r.written.at)} by ${line(r.written.by)}.`,
  ];
  return `${out.join('\n\n')}\n`;
}
