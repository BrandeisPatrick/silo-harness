// The flow files there are for a folder: the project's (.silo-harness/flows, the nearest folder first), the user's
// (~/.silo-harness/flows) and the plugins' (a plugin before the ones it builds on). The first of a name wins. They are
// read when they are needed, so an edit counts from the next start on; a run keeps the file as it was.
//
// The flow of a project or a plugin names commands and agents that somebody else may have written. Before its first
// start, and after each change of it or of an agent it names, the user sees what it runs and agrees
// (config.flowsTrusted has the hash).

import fs from 'node:fs';
import path from 'node:path';
import type { FlowInfo } from '../../shared/flows';
import type { App } from '../app';
import { contentHash, trustKey } from '../config';
import { configDir, onMachine } from '../platform';
import { wrongModel } from '../providers';
import { type AgentFile, agentsOn, byNeeds, fillPluginText, findAgent, loadAgents, pluginsOn, pluginText, type PluginText, projectFolders } from '../workspace';
import { allSteps, parseFlow } from './parse';

/** Bigger than any flow a person would read */
const MAX_BYTES = 200_000;

export interface FlowFile {
  info: FlowInfo;
  raw: string;
  /** Of the file and the agents it names that are not the user's own: what the user agrees to */
  hash: string;
  /** Named by its path, and neither of this project nor the user's own nor a plugin's */
  elsewhere?: true;
}

/** Where a project's own flows go */
export const projectFlows = (cwd: string): string => path.join(cwd, '.silo-harness', 'flows');

const userFlows = (): string => path.join(configDir(), 'flows');

/** Where a path really is: a link followed, /tmp as macOS has it (/private/tmp), and its letters as the disk has them */
function real(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

const under = (dir: string, file: string): boolean => real(file).startsWith(real(dir) + path.sep);

function folders(cwd: string): { dir: string; source: FlowInfo['source'] }[] {
  const user = userFlows();
  const project = onMachine(cwd) ? [] : [...projectFolders(cwd).dirs].reverse().map((d) => path.join(d, '.silo-harness', 'flows'));
  // (a session in the home folder: that one is the user's)
  return [...project.filter((d) => real(d) !== real(user)).map((dir) => ({ dir, source: 'project' as const })), { dir: user, source: 'user' }];
}

function filesOf(cwd: string): { file: string; source: FlowInfo['source']; plugin?: PluginText }[] {
  const own = folders(cwd).flatMap(({ dir, source }) => {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((n) => /\.md$/i.test(n) && !n.startsWith('.') && !/^readme\.md$/i.test(n)).sort();
    } catch {
      /* no such folder */
    }
    return names.map((n) => ({ file: path.join(dir, n), source }));
  });
  return [...own, ...byNeeds(pluginsOn()).reverse().flatMap((p) => p.pkg.flows.map(({ file }) => ({ file, source: 'plugin' as const, plugin: pluginText(p) })))];
}

function read(file: string): string | null {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size <= MAX_BYTES ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

const agentsFor = (app: App, cwd: string): AgentFile[] => agentsOn(loadAgents(cwd), app.configIn(cwd).agentsOff);

/** What the parser takes for a name that is there: a plugin's agent goes by its own name too (findAgent) */
const namesOf = (agents: AgentFile[]): string[] => agents.flatMap((a) => [a.name, ...(a.source === 'plugin' ? [a.name.split(':').pop()!] : [])]);

function hashOf(raw: string, info: FlowInfo, agents: AgentFile[]): string {
  const named = [...new Set(allSteps(info.steps).flatMap((s) => (s.agent ? [findAgent(agents, s.agent)] : [])))].filter((a) => a && a.source !== 'user');
  return contentHash([raw, ...named.map((a) => read(a!.path) ?? '')].join('\0'));
}

/** One text as a flow of this folder (a file that is not written yet, too) */
export function readFlow(app: App, cwd: string, raw: string, file: string, source: FlowInfo['source'], agents = agentsFor(app, cwd)): FlowFile {
  const info = parseFlow(raw, { file, source, agents: namesOf(agents), model: (spec) => wrongModel(app.configIn(cwd), spec) });
  return { info, raw, hash: hashOf(raw, info, agents) };
}

/**
 * The flow in this file, for somebody who names it by its path. The user's own is what lies in their flows folder; a file
 * of anywhere else, in a repository they fetched or in their downloads, may be somebody else's, and they see what it runs.
 */
export function flowAt(app: App, cwd: string, file: string, raw: string): FlowFile {
  const known = filesOf(cwd).find((f) => real(f.file) === real(file));
  const source = under(userFlows(), file) ? 'user' : (known?.source ?? 'project');
  const f = readFlow(app, cwd, raw, file, source);
  const root = onMachine(cwd) ? cwd : projectFolders(cwd).root;
  return source === 'project' && !known && !under(root, file) ? { ...f, elsewhere: true } : f;
}

/** The flows of a folder, by name */
export function loadFlows(app: App, cwd: string): FlowFile[] {
  const agents = agentsFor(app, cwd);
  const byName = new Map<string, FlowFile>();
  for (const { file, source, plugin } of filesOf(cwd)) {
    const raw = read(file);
    if (raw === null) continue;
    // (a plugin's flow may run a script of the plugin's)
    const f = readFlow(app, cwd, plugin ? fillPluginText(raw, plugin) : raw, file, source, agents);
    const key = f.info.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, f);
  }
  return [...byName.values()].sort((a, b) => a.info.name.localeCompare(b.info.name));
}

export const findFlow = (flows: readonly FlowFile[], name: string): FlowFile | undefined => flows.find((f) => f.info.name.toLowerCase() === name.trim().toLowerCase());

/** Changes when a file of these folders does */
export function stampOfFlows(cwd: string): string {
  return filesOf(cwd)
    .map(({ file }) => {
      const st = fs.statSync(file, { throwIfNoEntry: false });
      return `${file}:${st?.mtimeMs}:${st?.size}`;
    })
    .join('\n');
}

/**
 * Where a flow of this name goes in the project: the file that has it, or a new one. Throws an Error for a folder that is
 * a link to somewhere else: a project somebody else wrote must not say where the app writes.
 */
export function placeFor(cwd: string, name: string, flows: readonly FlowFile[]): { file: string; old: FlowFile | undefined } {
  const old = findFlow(flows, name);
  const file = old?.info.source === 'project' ? old.info.file : path.join(projectFlows(cwd), `${name.toLowerCase()}.md`);
  const root = fs.realpathSync(cwd);
  for (let dir = path.dirname(file); dir.startsWith(cwd) && dir !== cwd; dir = path.dirname(dir)) {
    if (fs.existsSync(dir) && !fs.realpathSync(dir).startsWith(root + path.sep)) throw new Error(`${dir} is a link to a folder outside the project.`);
  }
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${file} is a link.`);
  return { file, old };
}

// ---------- What the user agreed to ----------

/** Where the answer is kept: by project, and for a plugin's flow once for all of them */
const keyOf = (cwd: string, f: FlowFile): string => (f.info.source === 'plugin' ? 'plugins' : trustKey(cwd));

/** Who brought it, for the sentence that asks */
export const cameWith = (f: FlowFile): string => (f.elsewhere ? 'is a file of another folder' : `came with ${f.info.source === 'plugin' ? 'a plugin' : 'this project'}`);

/** The user has seen what this flow runs, as it is now. Their own files need no question. */
export function agreed(app: App, cwd: string, f: FlowFile): boolean {
  return f.info.source === 'user' || app.config().flowsTrusted?.[keyOf(cwd, f)]?.[f.info.name] === f.hash;
}

/** For those who start flows while nobody looks: why this one does not start, and how to agree to it. '': it may. */
export function toAgreeTo(app: App, cwd: string, f: FlowFile): string {
  if (agreed(app, cwd, f)) return '';
  const { name } = f.info;
  const before = app.config().flowsTrusted?.[keyOf(cwd, f)]?.[name];
  return `"${name}" ${cameWith(f)}, and ${before ? 'it changed since you agreed to what it runs' : 'you have not agreed yet to what it runs'}. Start it once yourself in this project: /flow ${name} shows what it runs, and asks.`;
}

export function agree(app: App, cwd: string, f: FlowFile): void {
  if (agreed(app, cwd, f)) return;
  const key = keyOf(cwd, f);
  app.updateConfig((c) => ({ ...c, flowsTrusted: { ...c.flowsTrusted, [key]: { ...c.flowsTrusted?.[key], [f.info.name]: f.hash } } }));
}
