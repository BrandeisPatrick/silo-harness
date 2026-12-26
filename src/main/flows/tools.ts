// The model's side: it can design a flow and have the user start it. flow_write puts a file into the project, flow_start
// runs one; each shows one card with what the flow does. From then on code runs it, and the model hears of it once.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowChangeCard } from '../../shared/flows';
import type { App } from '../app';
import { configDir, onMachine, tilde } from '../platform';
import type { Tool, ToolContext, ToolResult } from '../tools';
import { changeLines } from './change';
import { agree, agreed, cameWith, changedSince, changeOver } from './consent';
import { problemLines } from './describe';
import { placeFor, projectFlows, readFlow } from './files';
import { askModels } from './models';
import { mayStart } from './parse';
import type { Flows } from './service';

/** (in a space its own folder) */
export const elsewhere = (): string => `This project is on another machine, and flows are read on this one only. Put the file in ${tilde(path.join(configDir(), 'flows'))}.`;

export const PROMPT_SECTION = [
  '## Flows',
  'A flow is a Markdown file in .silo-harness/flows: steps that several agents do one after another or side by side, each in a session of its own, with checks that send work back and signatures of people. Code runs it, not you.',
  'It is worth it when the same work comes back (each week, for each ticket), when one agent must check what another made, when a person has to sign before something goes out, or when the work is too much for one conversation. It is not for a question, a small change or work done once: do that yourself, or start a sub-session.',
  'Before you write one, load the create-flow skill: it has the format and examples. Keep it to the steps that matter (three to six), give each only what it needs to do (`may`), and put a signature before the step that acts outside. Write it with flow_write, and offer to start it; flow_start needs the answers to what it asks, so ask the user rather than guess.',
  'After flow_start end your turn, or go on with other work: you get one message when the run is over or needs the user. Do not wait, poll or do its steps yourself.',
].join('\n');

/** More of an answer than this is not on the card */
const SHOWN = 300;

/** The card of a changed flow as text, for a phone and for whoever reads a detail; the window draws `card` (ApproveOptions.flow) */
const changeText = (first: string, card: FlowChangeCard): string => [first, ...card.about, '', ...(card.decides.length ? [...changeLines(card), ''] : []), 'All that it runs:', ...card.runs, '', card.after].join('\n');

const says = (content: string): ToolResult => ({ content });
const why = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function flowTools(app: App, flows: Flows): Tool[] {
  const write: Tool = {
    name: 'flow_write',
    description:
      'Write a flow (a Markdown file of steps that several agents and people do) into this project, or change one it has: `text` is the whole file, and its `name` says which flow it is. ' +
      'The file is checked first: with mistakes nothing is written, and the answer names each by its line. Without any, the user sees its steps, limits and what acts outside, and allows it. It does not start the flow. Load the create-flow skill for the format before you write your first one.',
    parameters: { type: 'object', properties: { text: { type: 'string', description: 'The whole file: front matter (name, description, limits, asks) and a ## heading for each step' } }, required: ['text'] },
    async run(args: { text?: unknown }, ctx: ToolContext): Promise<ToolResult> {
      const text = typeof args?.text === 'string' ? `${args.text.trim()}\n` : '';
      if (!text.trim()) return says('Error: `text` is the whole file of the flow.');
      const cwd = flows.cwdOf(ctx.sessionId);
      if (onMachine(cwd)) return says(`Not written: ${elsewhere()}`);
      // (a model that its provider does not have is a mistake like any other)
      await askModels(app.configIn(cwd), [readFlow(app, cwd, text, path.join(projectFlows(cwd), 'new.md'), 'project').info]);
      const next = readFlow(app, cwd, text, path.join(projectFlows(cwd), 'new.md'), 'project');
      const { info } = next;
      if (!mayStart(info)) return says(`Not written: the file has mistakes.\n${problemLines(info).map((l) => `- ${l}`).join('\n')}\nPut them right and call flow_write again with the whole file.`);
      let place: ReturnType<typeof placeFor>;
      try {
        place = placeFor(cwd, info.name, flows.all(cwd));
      } catch (err) {
        return says(`Not written: ${why(err)}`);
      }
      const { file, old } = place;
      const first = old?.info.source === 'plugin' && old.of?.first;
      const takesPlace = first ? `The plugin ${old.info.plugin}, which your organisation allows only as signed, has a flow of that name, and that one goes first: this one is started as project:${info.name}.` : old && old.info.source !== 'project' ? `In this project it takes the place of ${old.info.source === 'user' ? 'your own flow' : `the flow of the plugin ${old.info.plugin}`} of that name.` : '';
      const title = `${fs.existsSync(file) ? 'Change' : 'Write'} the flow "${info.name}": ${info.description || 'no description'}`;
      const runs = await flows.runsOf(cwd, info, undefined, ctx.sessionId);
      const after = `The file: ${path.relative(cwd, file)}. This does not start it.`;
      // (what is written over the project's own file; one that only takes another's place is new)
      const written = flows.all(cwd).find((f) => f.info.file === file);
      const over = written && changeOver(app, cwd, written, { ...next, info: { ...info, file } });
      const card: FlowChangeCard | undefined = over && { about: [info.description || 'no description', ...(takesPlace ? [takesPlace] : []), ...(over.about ? [over.about] : [])], ...(over.changed ?? { decides: ['Nothing: the file is as it was'], lines: [] }), runs, after, ...(over.open ? { open: true } : {}) };
      const ok = await ctx.approve('flow_write', card ? changeText(title, { ...card, about: card.about.slice(1) }) : `${title}${takesPlace ? `\n${takesPlace}` : ''}\n\n${runs.join('\n')}\n\n${after}`, undefined, { custom: true, ...(card ? { flow: card } : {}) });
      if (!ok.ok) return says(`Not written: ${ok.message}`);
      const made = !fs.existsSync(file);
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await ctx.beforeChange(file, Buffer.from(text));
        fs.writeFileSync(file, text);
      } catch (err) {
        return says(`Error: ${file} could not be written: ${why(err)}`);
      }
      const now = flows.files(cwd).find((f) => f.info.file === file);
      // They have just read what it runs. (In Bypass there was no card: then it is shown before the first start.)
      if (now && now.raw === text && ctx.mode !== 'bypass') agree(app, cwd, now);
      const notes = problemLines(info);
      const run = made ? undefined : await flows.lastToGoOnFrom(ctx.sessionId, info.name);
      return says(`${made ? 'Created' : 'Written'}: ${file}${notes.length ? `\nIt can run, but look at this:\n${notes.map((l) => `- ${l}`).join('\n')}` : ''}\nThe user can start it with /flow ${now?.info.name ?? info.name} or in the Flow tab, or you with flow_start.${info.asks.length ? ` It asks for: ${info.asks.map((a) => `${a.name} (${a.question})`).join(', ')}.` : ''}${run ? `\nThe run ${run} goes by the file as it was. flow_start with keep: "${run}" starts one that keeps what did not change.` : ''}`);
    },
  };

  const start: Tool = {
    name: 'flow_start',
    description:
      'Start a flow of this project, of the user or of a plugin, by its name. The user sees its steps, limits and what acts outside, and allows it. Then it runs by itself, in sessions of its own. For several files or cases give them all in one call (`each`): one card, and a run with its own signature for each. ' +
      'You get one message, when it is over or needs the user: end your turn or do other work meanwhile, and do not wait for it.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The name of the flow' },
        answers: { type: 'object', additionalProperties: { type: 'string' }, description: 'What the flow asks for, by name. Ask the user for what you do not know' },
        each: { type: 'array', items: { type: 'object', additionalProperties: { type: 'string' } }, description: 'Several runs at once, one for each: the answers in which they differ, as [{"claim": "1042"}, {"claim": "1043"}]. What is in `answers` holds for all of them' },
        keep: { type: 'string', description: 'When the flow was changed after a run of it: that run, by its name. The new run keeps the results of the steps whose text, settings and inputs are the same, and its answers. A run that waits ends with that' },
      },
      required: ['name'],
    },
    async run(args: { name?: unknown; answers?: unknown; each?: unknown; keep?: unknown }, ctx: ToolContext): Promise<ToolResult> {
      const cwd = flows.cwdOf(ctx.sessionId);
      const name = String(args?.name ?? '').trim();
      const f = name ? flows.find(cwd, name) : undefined;
      if (!f) return says(`Error: ${name ? flows.unknown(cwd, name) : 'say which flow: `name`.'}`);
      let answers = args.answers && typeof args.answers === 'object' && !Array.isArray(args.answers) ? (args.answers as Record<string, unknown>) : {};
      const each = Array.isArray(args.each) ? (args.each as Record<string, unknown>[]) : [];
      if (args.each && !each.length) return says('Not started: `each` is empty.');
      const from = String(args.keep ?? '').trim();
      if (from && each.length) return says('Not started: `keep` goes on from one run, and `each` starts several. Give one of them.');
      const on = from ? await flows.goOn(from, answers, { as: f, sessionId: ctx.sessionId, tell: true }) : null;
      if (from && !on) return says(`Not started: ${flows.runs.whyNotFrom(from)}`);
      if (on) ({ answers } = on);
      const starts = each.length ? each.map((x) => ({ ...answers, ...x })) : [answers];
      // Nobody is asked about a flow that cannot start
      const not = await flows.runs.whyNotNow(f.info, cwd, ctx.sessionId, starts);
      if (not) return says(`Not started: ${not}`);
      const short = (v: unknown): string => (String(v).length > SHOWN ? `${String(v).slice(0, SHOWN)} … (${String(v).length} characters)` : String(v));
      const said = Object.entries(answers).map(([k, v]) => `${k}: ${short(v)}`);
      const list = each.map((x, i) => `${i + 1}. ${Object.entries(x).map(([k, v]) => `${k}: ${short(v).replace(/\s+/g, ' ')}`).join(', ')}`);
      const many = starts.length > 1;
      const first = !agreed(app, cwd, f);
      const { limits, unheld } = await flows.limits(cwd, f.info, ctx.sessionId);
      const cost = many ? [`Each is a run of its own, with its own signatures and limits${limits.usd === undefined || unheld ? '' : `: $${Math.round(limits.usd * starts.length * 100) / 100} at most for all ${starts.length}`}.`] : [];
      const title = `Start the flow "${f.info.name}"${many ? `, ${starts.length} runs` : ''}: ${f.info.description || 'no description'}`;
      const runs = await flows.runsOf(cwd, f.info, flows.runs.modeFor(ctx.sessionId, cwd), ctx.sessionId);
      const { changed, unknown } = changedSince(app, cwd, f);
      const after = !first ? '' : changed ? `It ${cameWith(f)}, and it changed since you agreed to it: ${f.info.file}` : `It ${cameWith(f)}, and ${unknown ? 'it changed since you agreed to it, but what it was then is not there any more, so read all of it' : 'you have not started it as it is now'}: ${f.info.file}`;
      // (what it is started with, how often, and what it keeps of a run before)
      const begins = [...said, ...list, ...cost];
      const card: FlowChangeCard | undefined = changed && { about: [f.info.description || 'no description', ...begins, ...(on?.lines ?? [])], ...changed, runs, after };
      const top = `${[title, ...begins].join('\n')}${on ? `\n\n${on.lines.join('\n')}` : ''}`;
      const ok = await ctx.approve('flow_start', card ? changeText(top, { ...card, about: [] }) : `${top}\n\n${runs.join('\n')}${after ? `\n\n${after}` : ''}`, undefined, { custom: true, alwaysAsk: first || !!on?.ends, ...(card ? { flow: card } : {}) });
      if (!ok.ok) return says(`Not started: ${ok.message}`);
      // (what they allowed, not what the file has become meanwhile)
      const r = await flows.startEach(f, { cwd, sessionId: ctx.sessionId, agreed: f.hash, tell: true, ...(on ? { keep: { run: from, hash: on.hash } } : {}) }, starts);
      if (!r.ok) return says(`Not started: ${r.error}`);
      const notes = [...(r.missed ? [r.missed] : []), ...r.notes].map((n) => n.replace(/\.$/, ''));
      if (r.runs.length > 1) return says(`Started ${r.runs.length} runs of the flow "${f.info.name}".${notes.length ? ` ${notes.join('. ')}.` : ''} They run by themselves, a few at a time, and the user follows them in the Flow tab. You get one message for all of them, when each is over or needs the user.`);
      return says(`Started the flow "${f.info.name}" (run ${r.runs[0]}).${on ? ` ${on.lines[0]}.` : ''}${notes.length ? ` ${notes.join('. ')}.` : ''} It runs by itself, and the user follows it in the Flow tab. You get one message when it is over or needs the user.`);
    },
  };

  return [write, start];
}
