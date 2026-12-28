// /flow: what flows there are, start one with its answers, stop a run.

import type { FlowAsk } from '../../shared/flows';
import type { CommandResult } from '../../shared/types';
import type { Command } from '../app';
import { titleOf } from './about';
import { cameWith } from './consent';
import { problemLines, runLine } from './describe';
import { bareName, type FlowFile } from './files';
import { mayStart } from './parse';
import type { Flows } from './service';

const USAGE = 'Usage: /flow, /flow <name> [answer=value …], /flow pause [run], /flow end [run]';

/** 'week="the last one" side=buyer' and what is left over. A word with = that is no answer's name stays text. */
export function splitAnswers(text: string, asks: readonly FlowAsk[]): { answers: Record<string, string>; rest: string } {
  const answers: Record<string, string> = {};
  const rest = text.replace(/(^|\s)([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S*))/g, (all, before: string, key: string, a?: string, b?: string, c?: string) => {
    if (!asks.some((x) => x.name === key)) return all;
    answers[key] = a ?? b ?? c ?? '';
    return before;
  });
  return { answers, rest: rest.replace(/\s+/g, ' ').trim() };
}

/** A difference as a block of code that no line of it ends */
function fenced(diff: string): string[] {
  const marks = '`'.repeat(Math.max(3, ...[...diff.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return [`${marks}diff`, diff, marks];
}

/** The answers as they would be typed */
const typed = (answers: Record<string, string>): string => Object.entries(answers).map(([k, v]) => ` ${k}=${/^[^\s"']+$/.test(v) ? v : `"${v.replace(/"/g, "'")}"`}`).join('');

export function flowCommand(flows: Flows): Command {
  const list = (cwd: string): CommandResult => {
    const all = flows.files(cwd);
    const runs = flows.runs.list().filter((r) => r.state !== 'done' && r.state !== 'stopped');
    if (!all.length && !runs.length) return { notice: 'No flows here yet. A flow is a Markdown file in .silo-harness/flows/ of the project. Ask the agent to write one, or see docs/flows.md.' };
    const row = ({ info }: FlowFile): string => {
      const bad = info.problems.filter((p) => !p.warning);
      return `- **${info.name}**: ${info.description || 'no description'}${info.asks.length ? ` Asks for: ${info.asks.map((a) => a.name).join(', ')}.` : ''}${info.instead ? ` (${info.instead})` : info.source === 'project' ? '' : info.source === 'user' ? ' (yours)' : ` (from the plugin ${info.plugin})`}${bad.length ? `\n  - Cannot start. ${problemLines({ ...info, problems: bad.slice(0, 3) }).join('\n  - ')}` : ''}`;
    };
    return { card: [...(all.length ? ['**Flows**', '', ...all.map(row)] : []), ...(runs.length ? ['', '**Runs**', '', ...runs.map((r) => `- ${runLine(r)}`)] : []), '', '`/flow <name>` starts one, `/flow pause` pauses a run, `/flow end` ends it.'].join('\n').trim() };
  };

  async function start(name: string, text: string, sessionId: string): Promise<CommandResult> {
    const cwd = flows.cwdOf(sessionId);
    const f = flows.find(cwd, name);
    if (!f) return { error: `${flows.unknown(cwd, name)} ${USAGE}` };
    if (!mayStart(f.info)) return { card: [`**${f.info.name} cannot start**`, '', ...problemLines(f.info).map((l) => `- ${l}`), '', `The file: \`${f.info.file}\``].join('\n') };
    const agreed = /(?:^|\s)agreed:(\w+)/.exec(text)?.[1];
    const { answers, rest } = splitAnswers(text.replace(/(^|\s)agreed:\w+/, '$1'), f.info.asks);
    // Words without a name are the answer when only one is open
    const open = f.info.asks.filter((a) => answers[a.name] === undefined);
    const one = open.filter((a) => a.default === undefined).length === 1 ? open.find((a) => a.default === undefined) : open.length === 1 ? open[0] : undefined;
    if (rest && !one) return { error: `"${rest}" answers nothing here. ${f.info.asks.length ? `Write ${f.info.asks.map((a) => `${a.name}=…`).join(' ')}.` : `"${f.info.name}" asks for nothing.`}` };
    if (rest && one) answers[one.name] = rest;
    const r = await flows.start({ sessionId, cwd, name: f.info.name, answers, ...(agreed ? { agreed } : {}) });
    if (r.ok) return { notice: `Started the flow "${f.info.name}"${f.info.instead ? ` (${f.info.instead})` : ''}. ${r.notes.length ? `${r.notes.join('. ')}. ` : ''}${r.unheld ? `${r.unheld} ` : ''}It goes on by itself, and asks when it needs you.` };
    if (r.asks) return { notice: r.asks.map((a) => `${a.question}${a.example ? ` (${a.example})` : ''}`).join('\n'), insert: `/flow ${f.info.name}${typed(answers)} ${r.asks[0].name}=` };
    if (!r.consent) return { error: r.error };
    // The user reads what it runs, or what is different since they last did, and agrees by sending the line that is put into the composer
    const { changed, unknown } = r.consent;
    const runs = r.consent.runs.map((l) => `- ${l.trim().replace(/^- /, '')}`);
    const shown = changed
      ? [`**"${f.info.name}" ${cameWith(f)}, and it changed since you agreed to it. What is different:**`, '', ...changed.decides.map((l) => `- ${l}`), ...changed.lines.flatMap((l) => ['', `${l.file}:`, '', ...fenced(l.diff)])]
      : [`**"${f.info.name}" ${cameWith(f)}.${unknown ? ' It changed since you agreed to it, and what it was then is not there any more.' : ''} This is what it runs:**`, '', ...runs];
    return {
      card: [...shown, '', `The file: \`${f.info.file}\`. To agree, send the line that is in the message box now. You are asked again when the file changes.`].join('\n'),
      ...(changed ? { fold: { label: 'All that it runs', card: runs.join('\n') } } : {}),
      insert: `/flow ${f.info.name}${typed(answers)} agreed:${r.consent.hash.slice(0, 16)}`,
    };
  }

  /** `end`: for good; else what is at work stops, to go on later */
  function stop(which: string, end: boolean): CommandResult {
    const going = flows.runs.list().filter((r) => (end ? r.state !== 'done' && r.state !== 'stopped' : r.state === 'running'));
    const hits = which ? going.filter((r) => r.id === which || [r.name, bareName(r.name)].some((n) => n.toLowerCase() === which.toLowerCase())) : going;
    if (!hits.length) return { notice: which ? `No run of "${which}" is ${end ? 'going' : 'at work'}.` : end ? 'No flow is running.' : 'No flow is at work.' };
    if (hits.length > 1) return { card: ['Which one?', '', ...hits.map((r) => `- ${runLine(r)}`), '', `\`/flow ${end ? 'end' : 'pause'} ${hits[0].id}\` ${end ? 'ends' : 'pauses'} the first.`].join('\n') };
    if (!end) {
      const r = flows.runs.pause(hits[0].id);
      return r.ok ? { notice: `Paused "${titleOf(hits[0])}"${hits[0].at ? ` at "${hits[0].at}"` : ''}. Go on with it in the Flow tab.` } : { error: r.error };
    }
    const r = flows.runs.stop(hits[0].id);
    return r.ok ? { notice: `Ended "${titleOf(hits[0])}"${hits[0].at ? ` at "${hits[0].at}"` : ''}. What its steps gave is in ${flows.runs.folderOf(hits[0].id)}/results.` } : { error: r.error };
  }

  return {
    name: 'flow',
    description: 'Start a flow (several agents working after a file), list them, or pause or end a run',
    source: 'app',
    argsHint: '[name [answer=value …] | pause [run] | end [run]]',
    run: async (args, { sessionId }) => {
      const [, verb = '', rest = ''] = /^\s*(\S*)\s*([\s\S]*)$/.exec(args) ?? [];
      if (!verb || verb === 'list') return list(flows.cwdOf(sessionId));
      if (verb === 'pause') return stop(rest.trim(), false);
      if (verb === 'end' || verb === 'stop') return stop(rest.trim(), true);
      if (verb === 'start') {
        const [, name = '', more = ''] = /^(\S*)\s*([\s\S]*)$/.exec(rest) ?? [];
        return name ? start(name, more, sessionId) : { error: USAGE };
      }
      return start(verb, rest, sessionId);
    },
  };
}
