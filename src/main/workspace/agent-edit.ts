// Writing an agent's file from a form (Settings → Agents): what the form knows of it, a new one, a copy, and a change to
// one that is there. Only what changed is written, so what the form does not know in a file stays as somebody wrote it.

import fs from 'node:fs';
import path from 'node:path';
import type { AgentDraft, AgentOpened, AgentTarget } from '../../shared/agents';
import { diskOf } from '../machines';
import { modeNamed } from '../permissions';
import { configDir, editFrontmatter, type FmValue, onMachine, parseFrontmatter, readOnlyHere, textLike, textOf } from '../platform';
import { readTools } from './agent-tools';
import { type AgentFile, agentSources, loadAgents, parseAgent } from './agents';
import { BUILTIN_AGENTS } from './builtin-agents';
import { projectFolders } from './instructions';
import { refuseLinkOut } from './own-file';
import { entriesOf } from './skill-rules';
import { readOwn } from './skills';

const MAX_DESCRIPTION = 1024;
/** The header's keys the form shows */
const KNOWN = new Set(['name', 'description', 'tools', 'model', 'mode', 'permissionMode', 'isolation']);
/** Which of two agents of one name counts, the first first */
const ORDER: AgentFile['source'][] = ['project', 'user', 'plugin', 'builtin'];

const text = (v: FmValue | undefined): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A file as the form has it */
function draftOf(raw: string): AgentDraft {
  const { data: d, body } = parseFrontmatter(raw);
  const tools = (entriesOf(d.tools, /[\s,]/) ?? []).join(', ');
  const model = text(d.model);
  return {
    name: text(d.name),
    description: text(d.description),
    instructions: body.trim(),
    tools: tools === '*' ? '' : tools,
    model: same(model, 'inherit') ? '' : model,
    mode: modeNamed(text(d.mode) || text(d.permissionMode)) ?? '',
    worktree: d.isolation === 'worktree',
  };
}

const alsoIn = (raw: string): string[] => Object.keys(parseFrontmatter(raw).data).filter((k) => !KNOWN.has(k));

/** The text an agent was read from */
function rawOf(a: AgentFile): string {
  const raw = a.source === 'builtin' ? BUILTIN_AGENTS.find((b) => parseAgent(b, '', 'builtin')?.name === a.name) : readOwn(a.path);
  if (!raw) throw new Error(`${a.path || a.name} cannot be read.`);
  // (one in UTF-16 is refused)
  return a.path ? textOf(Buffer.from(raw), path.basename(a.path)) : raw;
}

function named(cwd: string, name: string): AgentFile {
  const a = loadAgents(cwd).find((x) => same(x.name, name));
  if (!a) throw new Error(`The agent ${name} is not there any more.`);
  return a;
}

export function openAgent(cwd: string, name: string): AgentOpened {
  const a = named(cwd, name);
  const raw = rawOf(a);
  // (a plugin's: with its name before it, and its folder in its text)
  return { ...draftOf(raw), name: a.name, instructions: a.body, also: alsoIn(raw), raw };
}

/** The text of a file from elsewhere, for the form of a new one; a file that names no agent has its own name */
export function readAgentText(raw: string, file: string): AgentOpened {
  const d = draftOf(raw);
  return { ...d, name: d.name || path.basename(file, path.extname(file)), also: alsoIn(raw), raw };
}

/** What stops this name, new for this file, or null */
function whyNotName(cwd: string, name: string, source: 'user' | 'project', but?: AgentFile): string | null {
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(name) || name.length > 64) return 'The name is typed in a message, so it takes letters, numbers and dashes only, as in code-reviewer.';
  const other = loadAgents(cwd).find((a) => same(a.name, name));
  if (!other || other.path === but?.path || ORDER.indexOf(other.source) > ORDER.indexOf(source)) return null;
  return other.source === source ? `There is an agent named ${other.name} already.` : `This project has an agent named ${other.name}, which goes before yours. Choose another name.`;
}

/** The header's keys that say something else than before */
function changes(now: AgentDraft, was: AgentDraft, data: Record<string, FmValue>): Record<string, string | null> {
  const set: Record<string, string | null> = {};
  for (const key of ['name', 'description', 'tools', 'model'] as const) if (now[key] !== was[key]) set[key] = now[key] || null;
  if (now.mode !== was.mode) {
    // In the words of the app the file was written for
    if (data.permissionMode !== undefined && data.mode === undefined) set.permissionMode = now.mode ? ({ ask: 'default', bypass: 'bypassPermissions' } as Record<string, string>)[now.mode] ?? now.mode : null;
    else {
      set.mode = now.mode || null;
      if (data.permissionMode !== undefined) set.permissionMode = null;
    }
  }
  if (now.worktree !== was.worktree) set.isolation = now.worktree ? 'worktree' : null;
  return set;
}

/** Where a new one goes: the project's nearest agents folder, or yours */
function folderFor(cwd: string, scope: 'user' | 'project'): string {
  if (scope === 'user') return path.join(configDir(), 'agents');
  const there = agentSources(cwd).find((s) => s.source === 'project' && fs.existsSync(s.dir));
  return there?.dir ?? path.join(projectFolders(cwd).root, '.silo-harness', 'agents');
}

function freeFile(dir: string, name: string): string {
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${name.toLowerCase()}${n > 1 ? `-${n}` : ''}.md`);
    if (!fs.existsSync(file)) return file;
  }
}

const normal = (d: AgentDraft): AgentDraft => ({
  name: String(d.name ?? '').trim(),
  description: String(d.description ?? '').replace(/\r\n?/g, '\n').trim(),
  instructions: String(d.instructions ?? '').replace(/\r\n?/g, '\n').trim(),
  tools: (entriesOf(String(d.tools ?? ''), /[\s,]/) ?? []).join(', '),
  model: String(d.model ?? '').trim(),
  mode: modeNamed(d.mode) ?? '',
  worktree: d.worktree === true,
});

/** Writes what the form holds; throws, in words for the user, when it cannot. The agent as it is read from then on. */
export async function saveAgent(cwd: string, draft: AgentDraft, to: AgentTarget): Promise<AgentFile> {
  const now = normal(draft);
  const old = 'edit' in to ? named(cwd, to.edit) : undefined;
  const source = old ? old.source : (to as { scope: 'user' | 'project' }).scope;
  if (source !== 'user' && source !== 'project') throw new Error(`${old!.name} is not yours to change. Copy it.`);
  if (old && source === 'user' && readOnlyHere(old.path)) throw new Error(`${old.name} is yours in every space. Copy it, or change it outside this space.`);
  if (source === 'project' && onMachine(cwd)) throw new Error('Agents of a project on another machine are not read. Save it for you instead.');
  const like = 'scope' in to && to.like ? named(cwd, to.like) : old;
  const raw = like ? rawOf(like) : 'scope' in to && to.raw ? to.raw : '';
  const was = draftOf(raw);

  if (!now.name) throw new Error('Give it a name.');
  if (!old || now.name !== was.name) {
    const why = whyNotName(cwd, now.name, source, old);
    if (why) throw new Error(why);
  }
  if (!now.instructions) throw new Error('Write its instructions: without them it cannot start.');
  if (now.description !== was.description && now.description.length > MAX_DESCRIPTION) throw new Error(`Shorten when to use it: the model reads the first ${MAX_DESCRIPTION.toLocaleString('en-US')} characters, and this is ${now.description.length.toLocaleString('en-US')}.`);
  if (now.tools !== was.tools && now.tools) {
    const problems: string[] = [];
    const tools = readTools('tools', now.tools, problems);
    const unknown = /no such tool here: (.*)/.exec(problems.join('\n'))?.[1];
    if (unknown) throw new Error(`There is no tool named ${unknown}. Settings → Tools has the names.`);
    if (tools && !tools.length) throw new Error('Name one tool at least, or give it all of them.');
  }

  const next = editFrontmatter(raw, changes(now, was, parseFrontmatter(raw).data), now.instructions);
  const file = old ? old.path : freeFile(folderFor(cwd, source), now.name);
  const { disk, at } = diskOf(file);
  if (source === 'project') await refuseLinkOut(disk, projectFolders(cwd).root, at, path.basename(file));
  const bytes = old ? await disk.read(at) : null;
  const name = path.basename(file);
  if ((bytes && textOf(bytes, name) !== (to as { was: string }).was) || !(await disk.swap(at, bytes, textLike(bytes, next, name)))) throw new Error(`${path.basename(file)} changed while you were writing. Copy your text, close it and open it again.`);
  return named(cwd, now.name);
}
