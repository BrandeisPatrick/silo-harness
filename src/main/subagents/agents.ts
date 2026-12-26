// Custom agents (docs/agents.md) as sub-sessions: which ones a session can start, and what one starts with. Its file is
// read once, here: the session keeps a copy of the instructions and tool limits, and has a model of its own.

import path from 'node:path';
import type { PermissionMode, SessionAgent, SessionModel } from '../../shared/types';
import { agentPrompt } from '../agent';
import { type App, makeWorktree } from '../app';
import { agentModel, modelOf } from '../providers';
import { type AgentFile, agentsOn, allowsTool, findAgent, loadAgents, loadSkills, skillFor, skillsOn, skillText, whyNoWorktree } from '../workspace';
import { decideMode, type FileMode, needsWord } from './mode';

/** What a sub-session starts with when it runs as a custom agent */
export interface AgentStart {
  agent: SessionAgent;
  model: SessionModel;
  /** In place of the model's name where the user reads it: "sonnet not found, uses mock-model" */
  modelNote?: string;
  /** The permission mode its file asks for */
  mode?: FileMode;
  /** Its file asks for a git worktree of its own */
  worktree: boolean;
  /** What is not as its file asks, a clause each (its model, a skill that is not there) */
  notes: string[];
  /** What its instructions were read from: its own file, and those of the skills it names */
  files: { file: string; as: 'agent' | 'skill' }[];
}

/** A sub-session's start: its brief, and the custom agent it runs as */
export interface SpawnInput {
  title: string;
  prompt: string;
  as?: AgentStart;
  /** The permission mode it works in; default: the usual one (mode.ts), whatever the agent's file asks for */
  mode?: PermissionMode;
  /** What SubagentStart hooks add to its conversation */
  context?: string[];
}

/** The agents of a folder that are on */
export function agentsIn(app: App, cwd: string): AgentFile[] {
  return agentsOn(loadAgents(cwd), app.configIn(cwd).agentsOff);
}

/** Why an agent cannot start at all, or null */
export function whyNotAgent(a: AgentFile): string | null {
  if (!a.body) return `The agent "${a.name}" has no instructions (${a.path}).`;
  // Fewer tools than it was written for is one thing; none at all, or all of them instead, would be another agent
  if (a.tools && !a.tools.length) return `None of the tools the agent "${a.name}" lists exist here (${a.path}). Correct its tools, or remove them to give it all.`;
  return null;
}

/** The file of the agent `name` in a folder. Throws an Error that says why it cannot start: not there, turned off, not usable */
export function agentNamed(cwd: string, off: unknown, name: string): AgentFile {
  const all = loadAgents(cwd);
  const on = agentsOn(all, off);
  const a = findAgent(on, name);
  if (!a) {
    if (findAgent(all, name)) throw new Error(`The agent "${name}" is turned off (Settings → Agents).`);
    throw new Error(`There is no agent named "${name}". ${on.length ? `Available: ${on.map((x) => x.name).join(', ')}.` : 'All of them are turned off (Settings → Agents).'}`);
  }
  const why = whyNotAgent(a);
  if (why) throw new Error(why);
  return a;
}

/** The agent `name` made ready to start from the session `parentId`, whose folder is `cwd`. Throws an Error that says why it cannot. */
export async function prepareAgent(app: App, parentId: string, cwd: string, name: string): Promise<AgentStart> {
  const a = agentNamed(cwd, app.configIn(cwd).agentsOff, name);
  const cfg = app.configFor(parentId);
  const { model, note, missing } = await modelFor(app, parentId, a);
  const notes = note ? [note] : [];
  // The skills it names go in whole; those only the user may use, or turned off, stay out as everywhere else
  const skills = a.skills.length ? skillsOn(loadSkills(cwd, app.appRoot), cfg.skillsOff).filter((s) => s.modelInvocable) : [];
  const texts: string[] = [];
  const files: AgentStart['files'] = [{ file: a.path, as: 'agent' }];
  for (const n of a.skills) {
    const s = skillFor(skills, n, a.name);
    if (s) {
      texts.push(skillText(s));
      files.push({ file: s.path, as: 'skill' });
    } else notes.push(`the skill ${n} it names is not available`);
  }
  const prompt = a.promptChanges ? agentPrompt(a.promptChanges, path.dirname(a.path)) : null;
  if (prompt) notes.push(...prompt.notes);
  return {
    agent: {
      name: a.name,
      prompt: [a.body, ...texts].join('\n\n'),
      ...(a.tools ? { tools: a.tools } : {}),
      ...(a.disallowedTools ? { disallowedTools: a.disallowedTools } : {}),
      ...(a.omitInstructions ? { omitInstructions: true } : {}),
      ...(a.maxTurns ? { maxTurns: a.maxTurns } : {}),
      ...(a.mode ? { mode: a.mode } : {}),
      ...(a.promptReplaced ? { promptReplaced: true } : {}),
      ...(prompt ? { promptChanges: prompt.changes } : {}),
    },
    model,
    ...(missing ? { modelNote: `${missing}, uses ${modelWords(model)}` } : {}),
    ...(a.mode ? { mode: { mode: a.mode, source: a.source } } : {}),
    worktree: a.worktree,
    notes,
    files,
  };
}

/** The model an agent runs on when the session `parentId` starts it */
function modelFor(app: App, parentId: string, a: AgentFile) {
  const cfg = app.configFor(parentId);
  return agentModel(cfg, app.store.get(parentId)?.model ?? modelOf(cfg), { picked: pickedModel(app, a.name), model: a.model, effort: a.effort, own: a.source === 'user' });
}

/** The agents of the folder on screen whose model is not to be had, each with what it uses in its place */
export async function missingModels(app: App): Promise<Record<string, string>> {
  const all = await Promise.all(
    loadAgents(app.config().workingDirectory).map(async (a) => {
      const { model, missing } = await modelFor(app, app.runtime.foregroundId(), a);
      return missing ? [[a.name, `${missing}, uses ${model.model}`]] : [];
    }),
  );
  return Object.fromEntries(all.flat());
}

/**
 * A new session of the user's that runs as an agent, to try it: in the folder on screen, or in a worktree when its file
 * asks for one. Its file may loosen the mode only when it is the user's own, as with /agent, since no card asks here.
 */
export async function tryAgent(app: App, name: string, cwd = app.config().workingDirectory): Promise<string> {
  const as = await prepareAgent(app, app.runtime.foregroundId(), cwd, name);
  const why = as.worktree ? await whyNoAgentWorktree(as, cwd) : null;
  if (why) throw new Error(why);
  const works = decideMode({ parent: app.config().permissionMode, file: as.mode });
  const dir = as.worktree ? (await makeWorktree(app, cwd, as.agent.name)).dir : cwd;
  return app.runtime.create({ cwd: dir, origin: 'user', agent: as.agent, model: as.model, ...(as.mode ? { mode: needsWord(works) ? works.usual : works.mode } : {}) }).id;
}

/** The model the user picked for an agent in Settings → Agents, its name compared without case */
function pickedModel(app: App, name: string): string | undefined {
  const all = app.config().agentModels ?? {};
  const key = Object.keys(all).find((k) => k.toLowerCase() === name.toLowerCase());
  const picked = key === undefined ? undefined : all[key];
  return typeof picked === 'string' ? picked : undefined;
}

/** Why an agent whose file asks for a worktree cannot have one in `cwd`, or null */
export async function whyNoAgentWorktree(start: AgentStart, cwd: string): Promise<string | null> {
  const why = await whyNoWorktree(cwd);
  return why && `The agent "${start.agent.name}" works in a git worktree of its own (isolation in its file). ${why}`;
}

/** Whether a session may start sub-sessions with the tools it has */
export function maySpawn(agent: SessionAgent | undefined): boolean {
  return allowsTool(agent, 'session_spawn');
}

/** "claude-haiku-4-5 (high effort)" */
export function modelWords(m: SessionModel): string {
  return m.effort ? `${m.model} (${m.effort} effort)` : m.model;
}

/** ' Not as its file asks: …' for the model and the user, or '' */
export function notesText(notes: string[]): string {
  return notes.length ? ` Not as its file asks: ${notes.join('; ')}.` : '';
}

/** The agent's lines on the approval card, under its first line */
export function cardLines(start: AgentStart): string[] {
  const { agent, model } = start;
  return [
    `Agent: ${agent.name}`,
    `Model: ${start.modelNote ?? modelWords(model)}`,
    ...(agent.tools ? [`Tools: ${agent.tools.join(', ')}`] : []),
    ...(agent.disallowedTools ? [`Not these tools: ${agent.disallowedTools.join(', ')}`] : []),
  ];
}
