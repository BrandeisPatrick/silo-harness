// What goes each way, in the words of the other side: a message from the editor (text, files it links to or brings
// along, pictures) as the agent takes one, and a tool call as the editor shows one. Pure functions, except that a diff
// needs what the file holds.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImageAttachment, McpCallNames, QuestionAnswer, UserQuestion } from '../../shared/types';
import { imageSize, sniffImage } from '../outputs';
import { clip } from '../sessions';
import { savedOutputDir, saveOutput, truncateMiddle } from '../tools';
import { INVALID_PARAMS, type Params, RpcError } from './connection';

/** The most text of one file that goes into the message; the rest is in a file the agent can read */
const MAX_BLOCK = 40_000;
/** What the services take (shared/session.ts ImageAttachment) */
const MAX_IMAGE = 4 * 1024 * 1024;
/** What of a tool's result the editor gets */
const MAX_RESULT = 20_000;
/** A file up to this size is shown as a whole in its diff, so the lines have their real numbers */
const MAX_DIFF_FILE = 512 * 1024;

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// ---------- A message ----------

export interface Message {
  text: string;
  attachments: ImageAttachment[];
  /** <file> blocks: what the editor brought along, as an @-mentioned file comes */
  blocks: string;
}

/** Where a resource is: a file (with the lines meant, as Zed and JetBrains write them: #L10-20, #L10:20), or something else */
function placeOf(uri: string, cwd: string): { file?: string; label: string; lines?: string } {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return { label: uri };
  }
  if (url.protocol !== 'file:') return { label: uri };
  const range = /^#L(\d+)(?:[:-]L?(\d+))?$/.exec(url.hash);
  let file: string;
  try {
    file = fileURLToPath(`file://${url.host}${url.pathname}`);
  } catch {
    return { label: uri };
  }
  const rel = path.relative(cwd, file);
  const label = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file;
  return { file, label, ...(range ? { lines: range[2] && range[2] !== range[1] ? `lines ${range[1]}-${range[2]}` : `line ${range[1]}` } : {}) };
}

function fileBlock(label: string, lines: string | undefined, text: string): string {
  const attr = (s: string) => s.replace(/"/g, '&quot;');
  const notes = [lines ?? ''];
  let body = text;
  if (text.length > MAX_BLOCK) {
    const file = saveOutput(text, { dir: savedOutputDir('editor-input'), sessionId: 'editor', name: 'resource.txt' });
    notes.push(`first ${MAX_BLOCK} of ${text.length} characters; all of it is in ${file}, use read_file for the rest`);
    body = text.slice(0, MAX_BLOCK);
  }
  const note = notes.filter(Boolean).join('; ');
  return `<file path="${attr(label)}"${note ? ` note="${attr(note)}"` : ''}>\n${body.replace(/<\/file>/g, '<\\/file>')}\n</file>`;
}

/**
 * The blocks of session/prompt as one message. A linked file is named with an @, so it comes along as one the user
 * typed does (workspace/mentions.ts); a linked range, or a file outside the folder, is named for the agent to read.
 */
export function messageOf(prompt: unknown, cwd: string): Message {
  const out: Message = { text: '', attachments: [], blocks: '' };
  const blocks: string[] = [];
  for (const b of Array.isArray(prompt) ? prompt : []) {
    if (!isRecord(b)) continue;
    if (b.type === 'text') out.text += str(b.text);
    else if (b.type === 'resource_link') {
      const at = placeOf(str(b.uri), cwd);
      const inside = at.file && !path.isAbsolute(at.label);
      if (!at.file) out.text += `[${str(b.title) || str(b.name)}](${at.label})`;
      else if (inside && !at.lines) out.text += /[\s"'`<>()[\]{}]/.test(at.label) ? `@"${at.label}"` : `@${at.label}`;
      else out.text += `${at.label}${at.lines ? ` (${at.lines})` : ''}`;
    } else if (b.type === 'resource' && isRecord(b.resource)) {
      const at = placeOf(str(b.resource.uri), cwd);
      out.text += `${at.label}${at.lines ? ` (${at.lines})` : ''}`;
      if (typeof b.resource.text === 'string') blocks.push(fileBlock(at.label, at.lines, b.resource.text));
    } else if (b.type === 'image') {
      const data = str(b.data);
      const bytes = Buffer.from(data, 'base64');
      const kind = sniffImage(bytes);
      if (!kind || kind.ext === 'svg') throw new RpcError(INVALID_PARAMS, 'A picture has to be PNG, JPEG, WebP or GIF.');
      if (data.length > MAX_IMAGE) throw new RpcError(INVALID_PARAMS, `A picture may have ${MAX_IMAGE / 1024 / 1024} MB; this one has ${(data.length / 1024 / 1024).toFixed(1)}.`);
      out.attachments.push({ id: randomUUID(), name: path.basename(placeOf(str(b.uri), cwd).file ?? '') || 'Pasted image', mime: kind.mime, dataUrl: `data:${kind.mime};base64,${data}`, ...(imageSize(bytes, kind) ?? { width: 0, height: 0 }), size: bytes.length });
    } else throw new RpcError(INVALID_PARAMS, `Silo takes no ${str(b.type) || 'such'} content.`);
  }
  out.blocks = blocks.join('\n\n');
  return out;
}

// ---------- A tool call ----------

const text = (s: string): Params => ({ type: 'content', content: { type: 'text', text: s } });

/** Output as it is, whatever it holds: the editors render text as Markdown */
export function plain(s: string, language = ''): Params {
  const body = truncateMiddle(s, MAX_RESULT).replace(/\s+$/, '');
  const ticks = Math.max(2, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(ticks + 1);
  return text(`${fence}${language}\n${body}\n${fence}`);
}

interface CallWords {
  kind: string;
  title: (a: Record<string, unknown>, short: (p: unknown) => string) => string;
}

const CALLS: Record<string, CallWords> = {
  read_file: { kind: 'read', title: (a, short) => `Read ${short(a.path)}` },
  list_directory: { kind: 'read', title: (a, short) => `List ${short(a.path ?? '.')}` },
  glob: { kind: 'search', title: (a) => `Find files: ${str(a.pattern)}` },
  grep: { kind: 'search', title: (a) => `Search for ${str(a.pattern)}` },
  edit_file: { kind: 'edit', title: (a, short) => `Edit ${short(a.path)}` },
  write_file: { kind: 'edit', title: (a, short) => `Write ${short(a.path)}` },
  edit_document: { kind: 'edit', title: (a, short) => `Edit ${short(a.path)}` },
  write_document: { kind: 'edit', title: (a, short) => `Write ${short(a.path)}` },
  bash: { kind: 'execute', title: (a) => str(a.command) },
  web_search: { kind: 'search', title: (a) => `Search the web: ${str(a.query)}` },
  web_fetch: { kind: 'fetch', title: (a) => `Read ${str(a.url)}` },
  skill: { kind: 'other', title: (a) => `Use the skill ${str(a.name ?? a.skill)}` },
  load_tools: { kind: 'other', title: () => 'Load tools' },
  session_spawn: { kind: 'other', title: (a) => `Start sub-session "${str(a.title)}"` },
  session_read: { kind: 'read', title: () => 'Read a session' },
  session_send: { kind: 'other', title: () => 'Message a session' },
  session_merge: { kind: 'other', title: () => 'Merge a sub-session' },
};

export const EDITS = new Set(['edit_file', 'write_file', 'edit_document', 'write_document']);

/** The file a call names, whole */
export function fileOf(name: string, args: unknown, cwd: string): string | undefined {
  const p = isRecord(args) && (EDITS.has(name) || name === 'read_file' || name === 'list_directory') ? str(args.path) : '';
  return p ? path.resolve(cwd, p.replace(/^~(?=\/|$)/, process.env.HOME ?? '~')) : undefined;
}

/** How the editor shows the call: its title, the icon's kind, and the file to follow it to */
export function callOf(name: string, args: unknown, cwd: string, mcp?: McpCallNames): Params {
  const a = isRecord(args) ? args : {};
  const short = (p: unknown): string => {
    const file = path.resolve(cwd, str(p));
    const rel = path.relative(cwd, file);
    return !rel ? '.' : rel.startsWith('..') ? str(p) : rel;
  };
  const words = CALLS[name];
  const title = clip((mcp ? `${mcp.server}: ${mcp.tool}` : words?.title(a, short) || name).trim(), 2000);
  const file = fileOf(name, args, cwd);
  const line = name === 'read_file' && Number.isInteger(a.offset) && Number(a.offset) > 0 ? Number(a.offset) : undefined;
  return { title, name, kind: words?.kind ?? 'other', ...(file ? { locations: [{ path: file, ...(line ? { line } : {}) }] } : {}), rawInput: args };
}

/** What a file holds: null when there is none, undefined when it is too large or no text */
export function contentsOf(file: string): string | null | undefined {
  try {
    if (fs.statSync(file).size > MAX_DIFF_FILE) return undefined;
    const buf = fs.readFileSync(file);
    return buf.includes(0) ? undefined : buf.toString('utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
}

const diff = (file: string, oldText: string | null, newText: string): Params => ({ type: 'diff', path: file, oldText, newText });

/** An edit that waits for the user's OK, as the call says it */
export function proposedDiff(name: string, args: unknown, file: string): Params[] {
  const a = isRecord(args) ? args : {};
  if (name === 'write_file') return [diff(file, contentsOf(file) ?? null, str(a.content))];
  // (a document's text as the call has it: the file itself is no text)
  if (name === 'write_document') return typeof a.content === 'string' ? [diff(file, null, a.content)] : [];
  if (name === 'edit_document' && Array.isArray(a.cells)) return [plain(a.cells.map((c) => (typeof c === 'string' ? c : JSON.stringify(c))).join('\n'))];
  let list: unknown = a.edits ?? [a];
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  return (Array.isArray(list) ? list : []).filter(isRecord).map((e) => diff(file, str(e.old_string ?? e.old_text), str(e.new_string ?? e.new_text)));
}

/** An edit that was made: the file before and after, or what the call says when it is too large to show */
export function madeDiff(name: string, args: unknown, file: string, before: string | null | undefined): Params[] {
  const after = contentsOf(file);
  return before !== undefined && typeof after === 'string' ? [diff(file, before, after)] : proposedDiff(name, args, file);
}

/** What came of a call that is no edit */
export function resultOf(name: string, result: string, image?: string): Params[] {
  const out: Params[] = [];
  const m = image && /^data:([^;]+);base64,(.*)$/s.exec(image);
  if (m) out.push({ type: 'content', content: { type: 'image', mimeType: m[1], data: m[2] } });
  // Pages and servers answer in Markdown or prose; files and commands do not
  if (result.trim()) out.push(name in CALLS && !name.startsWith('web_') ? plain(result, name === 'bash' ? 'console' : '') : text(truncateMiddle(result, MAX_RESULT)));
  return out;
}

// ---------- ask_user, as a form ----------

const OTHER = '_other';

/** The questions as the fields of a form: a choice each, and room for an answer of one's own */
export function formOf(questions: UserQuestion[]): { message: string; requestedSchema: Params } {
  const properties: Params = {};
  // One question is the form's own text already
  const one = questions.length === 1;
  questions.forEach((q, i) => {
    const options = q.options.map((o) => ({ const: o.label, title: o.description ? `${o.label}: ${o.description}` : o.label }));
    properties[`q${i}`] = { title: one ? q.header : q.question, ...(q.multiSelect ? { type: 'array', items: { anyOf: options } } : { type: 'string', oneOf: options }) };
    properties[`q${i}${OTHER}`] = { type: 'string', title: one ? 'Something else' : `${q.header}: something else` };
  });
  return { message: one ? questions[0].question : `${questions.length} questions`, requestedSchema: { type: 'object', properties } };
}

/** The answers in the form's `content` (tools/ask-user.ts checks them against the questions) */
export function answersOf(questions: UserQuestion[], content: unknown): QuestionAnswer[] {
  const c = isRecord(content) ? content : {};
  return questions.map((_, i) => {
    const v = c[`q${i}`];
    const other = str(c[`q${i}${OTHER}`]).trim();
    return { selected: Array.isArray(v) ? v.map(String) : v ? [String(v)] : [], ...(other ? { other } : {}) };
  });
}
