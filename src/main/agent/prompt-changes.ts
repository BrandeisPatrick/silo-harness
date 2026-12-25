// What is changed of the system prompt's parts (prompt-parts.ts), and by whom: the plugins whose words the user agreed
// to, the files in ~/.silo-harness/prompts, the `prompt` setting, the file of the custom agent a session runs as, and an
// organisation's managed settings, each over the one before. A run reads them once, as it starts, so the prompt stays
// the same from its first request to its last and a provider's cache keeps it. What cannot be used is a problem line,
// and the part stays as it was.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig, PromptChanges, SessionAgent } from '../../shared/types';
import { managedText } from '../config';
import { configDir, tilde } from '../platform';
import { MAX_PART, namesFile, partProblem, PROMPT_PARTS } from '../workspace';
import type { PromptEdits } from './prompt-parts';

export interface PromptProblem {
  /** The setting ("prompt.replace"), or the file under ~/.silo-harness */
  key: string;
  message: string;
  /** It is an organisation's */
  managed?: true;
}

/** A changed part, for `silo doctor` and /prompt: `from` names the file or the setting */
export interface PartChange {
  id: string;
  how: 'replaced' | 'off';
  from: string;
}

export interface ResolvedPrompt {
  edits: PromptEdits;
  changes: PartChange[];
  /** Whose texts are added at the end, in words */
  ends: string[];
  problems: PromptProblem[];
}

const promptsDir = (): string => path.join(configDir(), 'prompts');

/** A value that is only a file's name, which its writer took for the file */
const FILE_NAME = /^\S+\.(?:md|markdown|txt)$/i;

const readText = (file: string): string => fs.readFileSync(file, 'utf8');

/** The text a value stands for: itself, or the file it names (`dir`: what ./ is beside; `read`: how such a file is read). */
export function partText(id: string, value: string, dir: string, read = readText): { text: string } | { problem: string } {
  let text = value.trim();
  if (!namesFile(text) && FILE_NAME.test(text)) return { problem: `${id}: "${text}" is taken as the text itself; for the file, write "./${text}"` };
  if (namesFile(text)) {
    const file = path.resolve(dir, text.replace(/^~(?=\/)/, os.homedir()));
    try {
      text = read(file).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!code) return { problem: `${id}: ${tilde(file)} ${(err as Error).message}` };
      return { problem: `${id}: ${code === 'ENOENT' || code === 'ENOTDIR' ? 'there is no file' : 'could not read'} ${tilde(file)}` };
    }
    if (!text) return { problem: `${id}: ${tilde(file)} is empty; to leave the part out, name it in "off"` };
  }
  return text.length > MAX_PART ? { problem: `${id}: ${text.length} characters; a part takes at most ${MAX_PART}` } : { text };
}

/** The files ~/.silo-harness/prompts/<part>.md; append.md goes to the end */
function fromFiles(dir: string): { changes: PromptChanges; problems: PromptProblem[] } {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^[^.].*\.md$/i.test(n)).sort();
  } catch {
    /* there is no such folder */
  }
  const problems: PromptProblem[] = [];
  const replace: Record<string, string> = {};
  for (const name of names) {
    const id = name.slice(0, -3);
    const problem = id === 'append' ? null : partProblem(id);
    if (problem) problems.push({ key: `prompts/${name}`, message: problem });
    else replace[id] = `./${name}`;
  }
  const { append, ...parts } = replace;
  return { changes: { replace: parts, ...(append ? { append } : {}) }, problems };
}

interface Layer {
  changes: PromptChanges | undefined;
  /** What ./ is beside; unset: the values are texts, their files were read before (an agent's, a plugin's) */
  dir?: string;
  from: (id: string) => string;
  /** What a problem of `replace` and `off` is listed under */
  key?: (id: string, field: 'replace' | 'off') => string;
  managed?: true;
}

/** What `prompt: replace` in an agent's file leaves to the file's own words */
const AGENTS_OWN = ['work', 'finish', 'progress', 'tasks'];

const agentChanges = (a: SessionAgent): PromptChanges => (a.promptReplaced ? { replace: { identity: `You are the agent "${a.name}", working in Silo Harness. Your instructions are below.` }, off: AGENTS_OWN } : {});

/** What is changed of the prompt now, for a session of `cfg` that runs as `agent` */
export function resolvePrompt(cfg: Pick<AppConfig, 'prompt'>, agent?: SessionAgent): ResolvedPrompt {
  const files = fromFiles(promptsDir());
  const { managed, plugins, ...yours } = cfg.prompt ?? {};
  const agentFile = () => `the agent "${agent?.name}"`;
  const layers: Layer[] = [
    // (their files were read with their settings.json: config/plugin-settings.ts)
    ...(plugins ?? []).map((p): Layer => ({ changes: p, from: () => `the plugin ${p.name}` })),
    { changes: files.changes, dir: promptsDir(), from: (id) => `prompts/${id}.md`, key: (id) => `prompts/${id}.md` },
    { changes: yours, dir: configDir(), from: () => 'settings.json', key: (_id, field) => `prompt.${field}` },
    ...(agent ? [agentChanges(agent), agent.promptChanges].map((changes) => ({ changes, from: agentFile })) : []),
    { changes: managed, dir: configDir(), from: () => 'your organisation', key: (id, field) => (field === 'replace' ? `prompt.replace.${id}` : 'prompt.off'), managed: true },
  ];
  const replace = new Map<string, string>();
  const off = new Set<string>();
  const from = new Map<string, string>();
  const append: string[] = [];
  const ends = new Set<string>();
  const problems = [...files.problems];
  for (const l of layers) {
    const mine = l.managed ? { managed: true as const } : {};
    const bad = (id: string, field: 'replace' | 'off', message: string) => l.key && problems.push({ key: l.key(id, field), message: l.managed ? message.replace(`${id}: `, '') : message, ...mine });
    for (const [id, value] of Object.entries(l.changes?.replace ?? {})) {
      const why = partProblem(id, l.managed);
      const got = why ? { problem: why } : l.dir === undefined ? { text: value } : partText(id, value, l.dir, l.managed ? managedText : undefined);
      if ('problem' in got) {
        bad(id, 'replace', got.problem);
        continue;
      }
      replace.set(id, got.text);
      off.delete(id);
      from.set(id, l.from(id));
    }
    for (const id of l.changes?.off ?? []) {
      const why = partProblem(id, l.managed);
      if (why) {
        bad(id, 'off', why);
        continue;
      }
      replace.delete(id);
      off.add(id);
      from.set(id, l.from(id));
    }
    const more = l.changes?.append?.trim();
    const ofFile = l.changes === files.changes;
    const got = more ? (ofFile ? partText('append', more, promptsDir()) : FILE_NAME.test(more) ? { problem: `append takes the text itself, not the name of a file; a file's place is ${tilde(path.join(promptsDir(), 'append.md'))}` } : { text: more }) : null;
    if (got && 'problem' in got) problems.push({ key: ofFile ? 'prompts/append.md' : 'prompt.append', message: got.problem, ...mine });
    else if (got) {
      append.push(got.text);
      ends.add(l.managed ? "a text of your organisation's" : 'a text of yours');
    }
  }
  const changes = Object.keys(PROMPT_PARTS).filter((id) => from.has(id)).map((id): PartChange => ({ id, how: off.has(id) ? 'off' : 'replaced', from: from.get(id)! }));
  return { edits: { replace, off, append: append.join('\n\n') }, changes, ends: [...ends], problems };
}

/** The lines Settings and `silo doctor` show about the `prompt` setting, yours and an organisation's, and your files in ~/.silo-harness/prompts */
export function promptProblems(cfg: AppConfig): (PromptProblem & { beside?: true })[] {
  return resolvePrompt(cfg).problems.map((p) => (p.key.startsWith('prompts/') ? { ...p, beside: true as const } : p));
}

/** What is changed of the prompt and what could not be, a line each, for a person ('' when it is the app's own) */
export function changesText(r: ResolvedPrompt): string {
  return [
    ...(r.changes.length ? [`Changed: ${r.changes.map((c) => `${c.id} (${c.how === 'off' ? 'left out' : 'replaced'}, ${c.from})`).join(', ')}`] : []),
    ...(r.ends.length ? [`Added at the end: ${r.ends.join(', ')}`] : []),
    ...r.problems.map((p) => `Not used: ${p.key}: ${p.message}`),
  ].join('\n');
}

/** What an agent's file changes of the prompt, its files read (they are beside it): a session keeps a copy of the texts. */
export function agentPrompt(changes: PromptChanges, dir: string): { changes: PromptChanges; notes: string[] } {
  const notes: string[] = [];
  const replace: Record<string, string> = {};
  for (const [id, value] of Object.entries(changes.replace ?? {})) {
    const got = partText(id, value, dir);
    if ('problem' in got) notes.push(`prompt: ${got.problem}`);
    else replace[id] = got.text;
  }
  return { changes: { ...changes, ...(changes.replace ? { replace } : {}) }, notes };
}
