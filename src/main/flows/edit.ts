// A flow's file from Settings → Flows: read, changed, and written anew. A file with mistakes is saved too, as it can be
// written by hand: its row says what is wrong, and it does not start.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowProblem } from '../../shared/flows';
import type { PartTarget } from '../../shared/part-files';
import type { App } from '../app';
import { configDir, onMachine, parseFrontmatter } from '../platform';
import { saveOwn } from '../workspace';
import { whoLine } from './describe';
import { bareName, type FlowFile, findFlow, placeFor, projectFlows, readFlow } from './files';
import type { Flows } from './service';
import { elsewhere } from './tools';

function named(flows: Flows, cwd: string, name: string): FlowFile {
  const f = findFlow(flows.all(cwd), name);
  if (!f) throw new Error(`The flow ${name} is not there any more.`);
  return f;
}

export const flowText = (flows: Flows, cwd: string, name: string): string => named(flows, cwd, name).raw;

/** What a text says while it is written */
export function lookAt(app: App, cwd: string, raw: string, file?: string): { who: string; problems: FlowProblem[] } {
  const { info } = readFlow(app, cwd, raw, file ?? path.join(projectFlows(cwd), 'new.md'), 'project');
  return { who: whoLine(info), problems: info.problems };
}

/** Saves the text; throws, in words for the user, when it cannot. The name it has. */
export async function saveFlow(app: App, flows: Flows, cwd: string, raw: string, to: PartTarget): Promise<string> {
  const text = `${raw.replace(/\r\n?/g, '\n').trim()}\n`;
  const old = 'edit' in to ? named(flows, cwd, to.edit) : undefined;
  if (old?.info.source === 'plugin') throw new Error(`${old.info.name} is not yours to change. Copy it.`);
  const scope = old ? old.info.source : (to as { scope: 'user' | 'project' }).scope;
  if (!old && scope === 'project' && onMachine(cwd)) throw new Error(elsewhere());

  const given = parseFrontmatter(text).data.name;
  if (!old && !given) throw new Error('Give it a name in the header, as in "name: weekly-report".');
  const { info } = readFlow(app, cwd, text, old?.info.file ?? path.join(projectFlows(cwd), 'new.md'), scope);
  const bad = info.problems.find((p) => !p.warning && /^name:/.test(p.text));
  if (bad) throw new Error(bad.text);
  const all = flows.all(cwd);
  // (one that keeps its name may stand behind another of that name, as it did)
  if (!old || bareName(old.info.name) !== info.name) {
    const others = all.filter((f) => bareName(f.info.name).toLowerCase() === info.name.toLowerCase() && f.info.file !== old?.info.file).map((f) => f.info.source);
    if (others.includes(scope)) throw new Error(`There is a flow named ${info.name} already.`);
    if (others.includes('project')) throw new Error(`This project has a flow named ${info.name}, which goes before yours. Choose another name.`);
  }
  const file = old ? old.info.file : scope === 'project' ? placeFor(cwd, info.name, all).file : path.join(configDir(), 'flows', `${info.name.toLowerCase()}.md`);
  if (!old && fs.existsSync(file)) throw new Error(`There is a file ${path.basename(file)} already. Choose another name.`);
  await saveOwn(file, text, old ? (to as { was: string }).was : null, scope === 'project' ? path.resolve(file, '../../..') : undefined);
  return flows.all(cwd).find((f) => f.info.file === file)?.info.name ?? info.name;
}
