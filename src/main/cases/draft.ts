// "Save as a case": a session in which the answer was wrong (or right) becomes a file that says so. What was asked, its
// files and the agent or flow come from the session; what the answer should have been is one text in the user's words. A
// model holds an answer against that text, since nobody can tell from it which words must be there; the file says how to ask
// for them without a model.

import fs from 'node:fs';
import path from 'node:path';
import type { CaseDraft, CaseSave } from '../../shared/cases';
import type { FlowInfo } from '../../shared/flows';
import type { App, FlowsService } from '../app';
import { onMachine, yamlText } from '../platform';
import { clip, type Session, toTranscript } from '../sessions';
import { placeFor, projectCases, userCases } from './files';
import { stepsOf } from './here';
import { parseCase } from './parse';

const MAX_NAME = 60;
const SHOULD = 'The answer comes to this: ';

/** A title as the name of a file, which is the name of the case */
export function nameFor(title: string): string {
  const name = clip(title.replace(/[\\/:*?"<>|#\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim(), MAX_NAME).replace(/…$/, '').replace(/^[.\s]+|[.\s]+$/g, '');
  return /^(readme)?$/i.test(name) ? 'case' : name;
}

/** The session's first message as the user typed it, with the files of the project that went along */
function firstMessage(s: Session, cwd: string): { asked: string; files: string[]; pictures: number } {
  const m = toTranscript(s).find((i) => i.role === 'user' && (!i.origin || i.origin === 'user' || i.origin === 'queue'));
  if (m?.role !== 'user') return { asked: '', files: [], pictures: 0 };
  const inside = (f: string): boolean => {
    const rel = path.relative(cwd, path.resolve(cwd, f));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(path.join(cwd, rel));
  };
  return { asked: m.text.trim(), files: (m.mentions ?? []).filter(inside), pictures: m.images?.length ?? 0 };
}

export function draftOf(app: App, sessionId: string): CaseDraft {
  const s = app.store.get(sessionId);
  if (!s) throw new Error('That session is gone.');
  const cwd = s.cwd ?? app.config().workingDirectory;
  const flow = app.service<FlowsService>('flows')?.startedFrom(sessionId);
  return {
    name: nameFor(s.title),
    ...firstMessage(s, cwd),
    ...(s.agent?.name ? { agent: s.agent.name } : {}),
    ...(flow ? { flow: { name: flow.flow.name, answers: flow.answers } } : {}),
    ...(onMachine(cwd) ? {} : { project: path.basename(cwd) }),
  };
}

/** A value on one line, for a header */
const inline = (v: string): string => ((t) => (t.includes('\n') ? JSON.stringify(t) : t))(yamlText(v));
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The steps whose word can be expected without a model */
const wordsOf = (flow: FlowInfo): string[] => stepsOf(flow.steps).flatMap((s) => (s.gives && 'oneOf' in s.gives ? [`#   ${s.name}: ${s.gives.oneOf[0]}`] : []));

/** The file */
export function caseText(c: Pick<CaseSave, 'asked' | 'files' | 'should'>, from: { title: string; agent?: string; flow?: { flow: FlowInfo; answers: Record<string, string> } }): string {
  const { flow, agent } = from;
  const words = flow ? wordsOf(flow.flow) : [];
  const top = [
    ...(flow ? [`flow: ${inline(flow.flow.name)}`] : agent ? [`agent: ${inline(agent)}`] : []),
    ...(flow && Object.keys(flow.answers).length ? ['answers:', ...Object.entries(flow.answers).map(([k, v]) => `  ${k}: ${inline(v)}`)] : []),
    ...(c.files.length && !flow ? ['files:', ...c.files.map((f) => `  - ${inline(f)}`)] : []),
    `judge: ${inline(SHOULD + oneLine(c.should))}`,
    '# A model judges that. Words the answer must have are surer: take away the # and write them here.',
    '# contains: [words the answer must have]',
    ...(words.length ? ['# expect:', ...words] : []),
    ...(flow?.flow.steps.some((s) => s.kind === 'person') ? ['# It ends where a person signs. To go on past it, in its copy of the project:', '# sign: approve'] : []),
    `from: ${inline(`the session "${oneLine(from.title)}", ${new Date().toISOString().slice(0, 10)}`)}`,
  ];
  return `---\n${top.join('\n')}\n---\n${flow ? '' : `${c.asked.trim()}\n`}`;
}

/** Writes it, and says where. Throws an Error for the user when it cannot be a case. */
export function saveCase(app: App, sessionId: string, c: CaseSave): { file: string; name: string } {
  const s = app.store.get(sessionId);
  if (!s) throw new Error('That session is gone.');
  const cwd = s.cwd ?? app.config().workingDirectory;
  const mine = c.where === 'user' || onMachine(cwd);
  if (!oneLine(c.should)) throw new Error('Say what the answer should have been.');
  const flow = c.flow ? app.service<FlowsService>('flows')?.startedFrom(sessionId) : undefined;
  if (!flow && !c.asked.trim()) throw new Error('Say what is asked.');
  const dir = mine ? userCases() : projectCases(cwd);
  const file = placeFor(dir, mine ? path.dirname(dir) : cwd, nameFor(c.name));
  const text = caseText(c, { title: s.title, agent: s.agent?.name, ...(flow ? { flow } : {}) });
  const wrong = parseCase(text, { file, source: mine ? 'user' : 'project', cwd }).problems[0];
  if (wrong) throw new Error(wrong.text);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, text, { flag: 'wx' });
  return { file, name: path.basename(file, '.md') };
}
