// The flow files there are for a folder: the project's (.silo-harness/flows, the nearest folder first), the user's
// (~/.silo-harness/flows) and the plugins'. The first of a name wins. They are read when they are needed, so an edit
// counts from the next start on; a run keeps the file as it was.
//
// A project's flow names commands and agents that somebody else may have written. Before its first start, and after each
// change of it or of an agent it names, the user sees what it runs and agrees (config.flowsTrusted has the hash).

import fs from 'node:fs';
import path from 'node:path';
import type { FlowInfo } from '../../shared/flows';
import type { App } from '../app';
import { contentHash, trustKey } from '../config';
import { configDir, onMachine, projectConfigDir } from '../platform';
import { type AgentFile, agentsOn, findAgent, loadAgents, pluginsOn, projectFolders } from '../workspace';
import { allSteps, parseFlow } from './parse';

/** Bigger than any flow a person would read */
const MAX_BYTES = 200_000;

export interface FlowFile {
  info: FlowInfo;
  raw: string;
  /** Of the file and the project's agents it names: what the user agrees to */
  hash: string;
}

/** Where a project's own flows go */
export const projectFlows = (cwd: string): string => path.join(projectConfigDir(cwd), 'flows');

function folders(cwd: string): { dir: string; source: FlowInfo['source'] }[] {
  const user = path.join(configDir(), 'flows');
  const project = onMachine(cwd) ? [] : [...projectFolders(cwd).dirs].reverse().map((d) => path.join(d, '.silo-harness', 'flows'));
  // (a session in the home folder: that one is the user's)
  return [...project.filter((d) => d !== user).map((dir) => ({ dir, source: 'project' as const })), { dir: user, source: 'user' }];
}

function filesOf(cwd: string): { file: string; source: FlowInfo['source'] }[] {
  const own = folders(cwd).flatMap(({ dir, source }) => {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((n) => /\.md$/i.test(n) && !n.startsWith('.') && !/^readme\.md$/i.test(n)).sort();
    } catch {
      /* no such folder */
    }
    return names.map((n) => ({ file: path.join(dir, n), source }));
  });
  return [...own, ...pluginsOn().flatMap((p) => p.pkg.flows.map(({ file }) => ({ file, source: 'plugin' as const })))];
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
  const named = [...new Set(allSteps(info.steps).flatMap((s) => (s.agent ? [findAgent(agents, s.agent)] : [])))].filter((a) => a?.source === 'project');
  return contentHash([raw, ...named.map((a) => read(a!.path) ?? '')].join('\0'));
}

/** One text as a flow of this folder (a file that is not written yet, too) */
export function readFlow(app: App, cwd: string, raw: string, file: string, source: FlowInfo['source'], agents = agentsFor(app, cwd)): FlowFile {
  const info = parseFlow(raw, { file, source, agents: namesOf(agents) });
  return { info, raw, hash: hashOf(raw, info, agents) };
}

/** The flows of a folder, by name */
export function loadFlows(app: App, cwd: string): FlowFile[] {
  const agents = agentsFor(app, cwd);
  const byName = new Map<string, FlowFile>();
  for (const { file, source } of filesOf(cwd)) {
    const raw = read(file);
    if (raw === null) continue;
    const f = readFlow(app, cwd, raw, file, source, agents);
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

// ---------- What the user agreed to ----------

/** The user has seen what this flow runs, as it is now. Their own files, and a plugin's they installed, are theirs. */
export function agreed(app: App, cwd: string, f: FlowFile): boolean {
  return f.info.source !== 'project' || app.config().flowsTrusted?.[trustKey(cwd)]?.[f.info.name] === f.hash;
}

export function agree(app: App, cwd: string, f: FlowFile): void {
  if (f.info.source !== 'project' || agreed(app, cwd, f)) return;
  const key = trustKey(cwd);
  app.updateConfig((c) => ({ ...c, flowsTrusted: { ...c.flowsTrusted, [key]: { ...c.flowsTrusted?.[key], [f.info.name]: f.hash } } }));
}
