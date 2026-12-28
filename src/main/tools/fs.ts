import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { isHomeScanRoot, leadsToSecret, realish } from '../permissions';
import { type Disk, diskOf, type Entry, filesThere, machine, quoted } from '../machines';
import { allCrlf, asCrlf, BOM, encodeText, localPart, WORKTREES_DIR } from '../platform';
import { isOffice, isOfficePath, type Shown } from '../office';
import type { Tool, ToolContext } from './types';
import { askToRead, LeftOut, othersNote } from './closed';
import { fileChange, keptChange } from './file-change';
import { closestLines, fuzzyMatch } from './find-text';
import { cellSources, isNotebookPath, notebookView, withSources } from './notebook';
import { isCsvPath, officeImage, officeText, tableOf, wantsCells } from './office-files';
import { readPdf } from './pdf';
import { partOf, partsOf, wasRead } from './reads';
import { savedOutputDir } from './saved-output';
import { likeBefore, textToEdit } from './text-kept';
import { formatBytes, truncate } from './types';

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', 'venv', '__pycache__', '.cache', 'target']);
/** A path below a search's root that is another session's copy of the project (a search in the worktree itself starts there) */
const inWorktrees = (rel: string): boolean => `/${rel}/`.includes(`/${WORKTREES_DIR}/`);

export function resolvePath(cwd: string, p: string, home = os.homedir()): string {
  const expanded = p.replace(/^~(?=$|\/)/, home);
  return path.resolve(cwd, expanded);
}

/** Where a call's path is: the disk, and its path there */
interface Place {
  disk: Disk;
  file: string;
  /** The same as the call names it, and with every link on the way followed */
  named: string;
  real: string;
  /** The session's folder on that disk */
  cwd: string;
}

/**
 * A path a call names, from the session's folder: on the machine the session works on, but for the app's own files, which
 * are on this Mac (a loaded skill's, a long command's saved output). There a symlink is resolved: the rules, which judge
 * by the path's text, then see where it leads.
 */
export async function placeOf(ctx: ToolContext, raw: unknown): Promise<Place> {
  const { disk, at: cwd } = diskOf(ctx.cwd);
  const p = String(raw ?? '.');
  const here = async (d: Disk, file: string): Promise<Place> => ({ disk: d, file, named: file, real: await d.real(file), cwd });
  if (!disk.host) return here(disk, resolvePath(cwd, p));
  const mine = resolvePath('/', p);
  if (/^[/~]/.test(p) && [path.dirname(savedOutputDir('x')), ...(ctx.skills ?? []).map((s) => path.dirname(s.path))].some((d) => mine.startsWith(d + path.sep))) return here(diskOf(mine).disk, mine);
  const named = resolvePath(cwd, p, await disk.home());
  const real = await disk.real(named);
  return { disk, file: real, named, real, cwd };
}

/**
 * A read of a secret path (keys, credentials, .env, the app's own data), or a walk (`walks`: grep, glob) rooted at the
 * home folder, ~/Library, /, /Users or /Volumes, asks first: the rules decide (Bypass runs it, Auto mode's check or a
 * card with "reads secrets" or "scans the home folder" otherwise). A link counts as what it leads to, and the card names
 * both. Null when it may go on, else the message for the model.
 */
export async function approveRead(ctx: ToolContext, name: string, { disk, named, real, cwd }: Place, walks = false): Promise<string | null> {
  // (where a link leads on another machine is known only here: the rules have judged the name)
  if (disk.host && real !== named) {
    const top = await disk.real(cwd);
    const at = real.startsWith(`${top}/`) ? path.join(cwd, real.slice(top.length)) : real;
    const closed = at === named ? null : await askToRead(ctx, at, real);
    if (closed) return closed;
  }
  const asks = (p: string): boolean => leadsToSecret(p, cwd, p) || (walks && isHomeScanRoot(p, cwd));
  if (!asks(named) && !asks(real)) return null;
  const approval = asks(named) ? await ctx.approve(name, named, named) : await ctx.approve(name, `${named}\n(a link to ${real})`, real);
  return approval.ok ? null : approval.message;
}

/** Whether a file below a search's root is a secret, judged below where the root really is: a link to ~/.docker holds its config.json */
const secretBelow = ({ file, real }: Place, rel: string): boolean => leadsToSecret(path.join(file, rel), '/', path.join(real, rel));

/** A file's mtime and size */
interface Stamp {
  mtimeMs: number;
  size: number;
}
/** What a session saw of a file when read_file last returned it, or the agent last wrote it */
interface Seen extends Stamp {
  /** How many of its lines the model has seen, from the first on; Infinity: all of it */
  lines: number;
  /** It was shown as something else than what is in the file: a notebook's cells */
  asCells?: boolean;
  /** A document: which of its lines, rows or pages, from the first on */
  shown?: Shown[];
}
/** What the model is sent of one result (MODEL_RESULT_CHARS in sessions/model-view.ts); a longer read counts up to there */
export const SHOWN_CHARS = 30_000;
const MAX_SESSIONS = 50;
const MAX_FILES = 500;
/** Per session, the files it read (oldest first; both maps capped) */
const seen = new Map<string, Map<string, Seen>>();

/** (`file`: as the session has it, the machine's name in it) */
async function stat(file: string): Promise<Stamp | null> {
  const { disk, at } = diskOf(file);
  return disk.stat(at);
}

/** Records what a session saw of a file (read_file, and the agent's own writes and edits): `lines` of it, from the first on. */
export async function remember(sessionId: string, file: string, lines: number, asCells = false, shown?: Shown[]): Promise<void> {
  const st = await stat(file);
  if (!st) return;
  let files = seen.get(sessionId);
  if (files) seen.delete(sessionId);
  else files = new Map();
  seen.set(sessionId, files);
  if (seen.size > MAX_SESSIONS) seen.delete(seen.keys().next().value as string);
  files.delete(file);
  files.set(file, { ...st, lines, ...(asCells ? { asCells } : {}), ...(shown ? { shown } : {}) });
  if (files.size > MAX_FILES) files.delete(files.keys().next().value as string);
}

const seenOf = (sessionId: string, file: string): Seen | undefined => seen.get(sessionId)?.get(file);
/** Records what read_file showed of a document, on from what it showed of the same one before */
async function rememberShown(sessionId: string, file: string, shown: Shown[]): Promise<void> {
  const was = seenOf(sessionId, file);
  const before = was && same(was, await stat(file)) ? was : undefined;
  const all = new Map((before?.shown ?? []).map((s) => [s.name, s]));
  for (const s of shown) {
    const to = all.get(s.name)?.to ?? 0;
    all.set(s.name, { ...s, from: 1, to: s.from <= to + 1 ? Math.max(to, s.to) : to });
  }
  return remember(sessionId, file, before?.lines === Infinity ? Infinity : 0, false, [...all.values()]);
}

/** After an edit_document: what was all read still is, whatever the change added; of the rest the count has to start again */
export function rememberChanged(sessionId: string, file: string): Promise<void> {
  const was = seenOf(sessionId, file);
  return remember(sessionId, file, was?.lines ?? 0, false, was?.shown?.map((s) => ({ ...s, to: s.to >= s.of ? Infinity : 0 })));
}

/** What a session has not read of a document. `all`: what there is to read (a PDF's pages are known from reading it) */
export function unreadOf(sessionId: string, file: string, all?: Shown[]): Shown[] {
  const was = seenOf(sessionId, file);
  if (was?.lines === Infinity) return [];
  const to = new Map(was?.shown?.map((s) => [s.name, s.to]));
  return (all ?? was?.shown ?? []).map((s) => ({ ...s, to: to.get(s.name) ?? 0 })).filter((s) => s.to < s.of);
}

const same = (a: Stamp | null | undefined, b: Stamp | null | undefined): boolean => Boolean(a && b && a.mtimeMs === b.mtimeMs && a.size === b.size);

/** The user's message carried the whole file (an @-mention): the session has seen it. */
export function fileShown(sessionId: string, file: string): Promise<void> {
  return remember(sessionId, file, Infinity);
}

/** The error when the file changed on disk since the session read it; null when it did not, or was never read. */
async function staleError(sessionId: string, file: string): Promise<string | null> {
  const was = seenOf(sessionId, file);
  if (!was || same(was, await stat(file))) return null;
  return `${localPart(file)} changed on disk since you read it; read it again before editing.`;
}

/**
 * Why write_file may not replace the file there: the session never read it, read a part of it, or it changed since.
 * Null for a new or an empty file, and for one the session has seen all of.
 */
async function overwriteError(sessionId: string, file: string): Promise<string | null> {
  const { disk, at } = diskOf(file);
  const now = await disk.stat(at);
  if (now?.kind !== 'file' || now.size === 0) return null;
  const was = seenOf(sessionId, file);
  file = at;
  const instead = 'To change part of it, use edit_file.';
  if (!was) return `Not written: ${file} exists and you have not read it. Read it first, then write it. ${instead}`;
  if (!same(was, now)) return `Not written: ${file} changed on disk since you read it. Read it again first. ${instead}`;
  if (was.asCells) return `Not written: you have seen ${file} as cells, not as the JSON it is, and this would replace all of it. Change its cells with edit_file.`;
  if (was.lines === Infinity) return null;
  return `Not written: you have read only ${was.lines ? `the first ${was.lines} lines` : 'a part'} of ${file}, and this replaces all of it. Read the rest first. ${instead}`;
}

/**
 * Why write_document and edit_document may not change the file there: the session never read it, or it changed since. (How
 * much of it was read is another question, which only one that replaces it asks: unreadOf)
 */
export async function unseenError(sessionId: string, file: string, done: 'written' | 'changed'): Promise<string | null> {
  const { disk, at } = diskOf(file);
  const now = await disk.stat(at);
  if (now?.kind !== 'file' || now.size === 0) return null;
  const was = seenOf(sessionId, file);
  if (!was) return `Not ${done}: ${at} exists and you have not read it. Read it first${done === 'written' ? ', or write to another name' : ''}.`;
  return same(was, now) ? null : `Not ${done}: ${at} changed on disk since you read it. Read it again first.`;
}

/** What a file is by its first bytes: a PDF, text, or the words for what else ("a PNG image", "a binary file") */
async function kindOf({ disk, file }: Place): Promise<'text' | 'pdf' | 'office' | { other: string }> {
  const head = await disk.read(file, 8000);
  const starts = (...bytes: number[]) => bytes.every((x, i) => head[i] === x);
  if (head.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (isOffice(file, head)) return 'office';
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { other: 'a PNG image' };
  if (starts(0xff, 0xd8, 0xff)) return { other: 'a JPEG image' };
  if (starts(0x47, 0x49, 0x46, 0x38)) return { other: 'a GIF image' };
  if (starts(0x52, 0x49, 0x46, 0x46) && head.subarray(8, 12).equals(Buffer.from('WEBP'))) return { other: 'a WebP image' };
  // UTF-16 has zero bytes too, and says so at its start
  return head.includes(0) && !starts(0xff, 0xfe) && !starts(0xfe, 0xff) ? { other: 'a binary file' } : 'text';
}

/** What is counted of an office file (Shown) */
const unitOf = (file: string): string => (/\.pptx?$/i.test(file) ? 'slides' : /\.docx?$/i.test(file) ? 'lines' : 'rows');

/** A PDF's text; one of another machine is fetched for it */
async function pdfText({ disk, file }: Place, pages: unknown, signal?: AbortSignal): ReturnType<typeof readPdf> {
  if (!disk.host) return readPdf(file, pages, signal);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-pdf-'));
  try {
    const copy = path.join(dir, path.basename(file));
    fs.writeFileSync(copy, await disk.read(file));
    const { text, shown, data } = await readPdf(copy, pages, signal);
    return { text: text.replaceAll(copy, file), shown, data };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const readFile: Tool = {
  name: 'read_file',
  description: 'Read a file: text with line numbers (page through a large one with offset/limit), a PDF, Word, Excel or PowerPoint file as its text, a Jupyter notebook as its cells.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path, absolute or relative to the working directory' },
      offset: { type: 'integer', description: '1-based line number to start at (default 1)' },
      limit: { type: 'integer', description: 'Maximum number of lines to return (default 2000)' },
      pages: { type: 'string', description: 'PDF, PowerPoint: the pages or slides to read, as "3" or "5-12"' },
      sheet: { type: 'string', description: 'Excel: the sheet to read (default: the first)' },
      range: { type: 'string', description: 'Excel, CSV: the cells to read, as "A1:F40"' },
      image: { type: 'integer', description: 'Office files: look at the picture their text calls [image N]' },
    },
    required: ['path'],
  },
  async run(args, ctx) {
    const place = await placeOf(ctx, args.path);
    const { disk, file } = place;
    const key = disk.full(file);
    const refused = await approveRead(ctx, 'read_file', place);
    if (refused) return { content: refused };
    const kind = await kindOf(place);
    if (kind === 'pdf') {
      const { text, shown, data } = await pdfText(place, args.pages, ctx.signal);
      wasRead(ctx.sessionId, key, data, { part: partsOf('pages', shown) });
      // (write_document may replace it, once all of it was read)
      await rememberShown(ctx.sessionId, key, shown);
      return { content: text };
    }
    if (kind === 'office') {
      const bytes = await disk.read(file);
      if (args.image) {
        const picture = await officeImage(file, bytes, Number(args.image), ctx);
        wasRead(ctx.sessionId, key, bytes, { part: `picture ${Number(args.image)}` });
        await rememberShown(ctx.sessionId, key, []);
        return picture;
      }
      const { text, shown } = await officeText(file, bytes, args, ctx.signal);
      wasRead(ctx.sessionId, key, bytes, { part: args.range ? [args.sheet, args.range].filter(Boolean).join(' ') : partsOf(unitOf(file), shown) });
      // (for edit_document, which finds what this showed, and for write_document)
      await rememberShown(ctx.sessionId, key, shown);
      return { content: text };
    }
    if (kind !== 'text') throw new Error(`${file} is ${kind.other} (${formatBytes((await disk.stat(file))?.size ?? 0)}), not text.${/image/.test(kind.other) && !disk.host ? ' show_image shows it to the user.' : ''}`);
    const table = isCsvPath(file);
    const bytes = await disk.read(file);
    if (table && wantsCells(args)) {
      const { text } = await officeText(file, bytes, args, ctx.signal);
      wasRead(ctx.sessionId, key, bytes, { part: String(args.range ?? '') });
      return { content: text };
    }
    const raw = table ? tableOf(bytes) : bytes.toString('utf8');
    const view = isNotebookPath(file) ? notebookView(raw) : null;
    const data = view ? view.text : raw;
    const lines = data.split('\n');
    const start = Math.max(1, Number(args.offset) || 1);
    const limit = Math.max(1, Number(args.limit) || 2000);
    const slice = lines.slice(start - 1, start - 1 + limit);
    const width = String(start + slice.length).length;
    const numbered = slice.map((l, i) => `${String(start + i).padStart(width)}| ${l}`);
    // What the session has seen of it: on from an earlier read of the same file, the lines that reach the model whole
    // (at least one, so that a file of one huge line can be read to its end)
    const was = seenOf(ctx.sessionId, key);
    let to = was && same(was, await stat(key)) ? was.lines : 0;
    let shown = 0;
    for (let used = 0; shown < numbered.length && (shown === 0 || used + numbered[shown].length < SHOWN_CHARS); shown++) used += numbered[shown].length + 1;
    if (start <= to + 1) to = Math.max(to, start - 1 + shown);
    const all = lines.length - (lines[lines.length - 1] === '' ? 1 : 0);
    await remember(ctx.sessionId, key, to >= all ? Infinity : to, Boolean(view));
    if (shown) wasRead(ctx.sessionId, key, bytes, { part: partOf('lines', start, Math.min(start - 1 + shown, all), all) });
    let out = numbered.join('\n');
    if (start - 1 + limit < lines.length) out += `\n…(${lines.length} lines total; continue with offset=${start + limit})`;
    if (view) out += `\n[Jupyter notebook, ${view.cells} cell${view.cells === 1 ? '' : 's'}. To change a cell, use edit_file with its text as shown here.]`;
    return { content: truncate(out) };
  },
};

/** What a write_file call will write, settled before anybody is asked: the bytes, and what they change in the file as it is now */
async function planWrite(args: Record<string, unknown>, ctx: ToolContext) {
  const { disk, file } = await placeOf(ctx, args.path);
  const key = disk.full(file);
  const content = String(args.content ?? '');
  if (isOfficePath(file)) throw new Error(`Not written: ${path.basename(file)} would be a text file that its program cannot open. write_document makes Word and Excel files (load_tools: documents).`);
  const refused = await overwriteError(ctx.sessionId, key);
  if (refused) throw new Error(refused);
  const before = await disk.stat(file);
  const was = before ? await disk.read(file) : null;
  const { data, kept } = was ? likeBefore(was, content) : { data: Buffer.from(content), kept: '' };
  return { disk, file, key, content, before, was, data, kept, change: fileChange('write', was, data) };
}

export const writeFile: Tool = {
  name: 'write_file',
  description: 'Create a file, or replace all of one you have read, with the given content. Parent directories are created as needed.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path, absolute or relative to the working directory' },
      content: { type: 'string', description: 'Full file content' },
    },
    required: ['path', 'content'],
  },
  changeOf: async (args, ctx) => (await planWrite(args, ctx)).change,
  async run(args, ctx) {
    const { disk, file, key, content, before, was, data, kept, change } = await planWrite(args, ctx);
    const approval = await ctx.approve('write_file', `${file}\n(${content.length} characters)`, file, { change });
    if (!approval.ok) return { content: approval.message };
    // Those bytes are written, or nothing is: the file may have changed, or someone made one there, while the card waited
    const changed = await overwriteError(ctx.sessionId, key);
    if (changed) throw new Error(changed);
    const moved = `Not written: ${file} changed on disk before it could be written. Read it again first.`;
    const now = await disk.stat(file);
    if ((before || now) && !same(before, now)) throw new Error(moved);
    await ctx.beforeChange(key, data);
    if (!(await disk.swap(file, was, data))) throw new Error(moved);
    await remember(ctx.sessionId, key, Infinity);
    // "Created" or "Wrote": the window's summary of a run of calls says which
    return { content: was ? `Wrote ${data.length} bytes to ${file}${kept}` : `Created ${file} (${data.length} bytes)`, change: keptChange(change) };
  },
};

/** What an edit_file call will write, settled before anybody is asked (planWrite) */
async function planEdit(args: Record<string, unknown>, ctx: ToolContext) {
  const { disk, file } = await placeOf(ctx, args.path);
  const key = disk.full(file);
  const { edits, multi } = editList(args);
  if (isOfficePath(file)) throw new Error(`${path.basename(file)} is not a text file. edit_document changes Word and Excel files (load_tools: documents).`);
  const stale = await staleError(ctx.sessionId, key);
  if (stale) throw new Error(stale);
  const before = await disk.stat(file);
  const was = await disk.read(file);
  const { data, encoding } = textToEdit(was, file, edits.map((e) => e.oldStr + e.newStr).join(''));
  // Every replacement is found and made in memory first: one that does not match writes nothing
  let updated = data;
  const done: Applied[] = [];
  for (const [i, e] of edits.entries()) {
    try {
      const r = (isNotebookPath(file) && applyToCells(updated, e, file)) || applyEdit(updated, e, file);
      updated = r.text;
      done.push(r);
    } catch (err) {
      if (!multi) throw err;
      throw new Error(`edits[${i}]: ${(err as Error).message} Nothing was written: none of the ${edits.length} edits was made.`);
    }
  }
  // In words, for rules, hooks and Auto mode's check: one replacement as it is; several as the lines of the file they
  // span, before and after
  const shown = multi ? changedLines(data, updated) : { old: done[0].target, new: edits[0].newStr };
  const max = multi ? 20_000 : 800;
  const preview = `${file}\n--- old\n${truncate(shown.old, max)}\n+++ new\n${truncate(shown.new, max)}`;
  const next = encodeText(updated, encoding)!;
  return { disk, file, key, edits, multi, before, was, next, encoding, done, preview, change: fileChange('edit', was, next) };
}

export const editFile: Tool = {
  name: 'edit_file',
  description:
    'Replace an exact string in a file with a new string. old_string must match exactly once unless replace_all is true. Read the file first so the match is exact.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path, absolute or relative to the working directory' },
      old_string: { type: 'string', description: 'Exact text to find' },
      new_string: { type: 'string', description: 'Replacement text' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
      edits: {
        type: 'array',
        description: 'Several replacements instead of one, applied in order, all or nothing',
        items: {
          type: 'object',
          properties: { old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } },
          required: ['old_string', 'new_string'],
        },
      },
    },
    required: ['path'],
  },
  changeOf: async (args, ctx) => (await planEdit(args, ctx)).change,
  async run(args, ctx) {
    const { disk, file, key, edits, multi, before, was, next, encoding, done, preview, change } = await planEdit(args, ctx);
    const approval = await ctx.approve('edit_file', preview, file, { change });
    if (!approval.ok) return { content: approval.message };
    // The file changed while the card waited
    const moved = `${file} changed on disk since you read it; read it again before editing.`;
    if (!same(await disk.stat(file), before)) throw new Error(moved);
    await ctx.beforeChange(key, next);
    if (!(await disk.swap(file, was, next))) throw new Error(moved);
    const read = seenOf(ctx.sessionId, key);
    await remember(ctx.sessionId, key, read?.lines ?? 0, read?.asCells);
    const count = done.reduce((n, r) => n + r.count, 0);
    const notes = [...done.map((r, i) => (r.note ? `${multi ? `edits[${i}] ` : ''}${r.note}` : '')), encoding === 'latin1' ? 'not UTF-8, so edited as Latin-1' : ''].filter(Boolean).map((n) => `; ${n}`).join('');
    return { content: `Edited ${file} (${multi ? `${edits.length} edits, ` : ''}${count} replacement${count === 1 ? '' : 's'}${notes})`, change: keptChange(change) };
  },
};

/** One replacement of an edit_file call */
interface OneEdit {
  oldStr: string;
  newStr: string;
  all: boolean;
}

/** A replacement made in memory: the text after it, how many places, the exact text it replaced, and a note on a loose match */
interface Applied {
  text: string;
  count: number;
  target: string;
  note: string;
}

/** The replacements an edit_file call asks for: old_string and new_string, or the edits list (also as a JSON string). */
function editList(args: Record<string, unknown>): { edits: OneEdit[]; multi: boolean } {
  let list = args.edits;
  if (list === undefined || list === null) {
    const oldStr = String(args.old_string ?? '');
    if (!oldStr) throw new Error('old_string must not be empty');
    // A replacement left out is not an empty one: that would delete the text
    if (args.new_string === undefined || args.new_string === null) throw new Error('new_string is missing. Give the replacement text, or "" to delete old_string.');
    return { multi: false, edits: [{ oldStr, newStr: String(args.new_string), all: !!args.replace_all }] };
  }
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list) as unknown;
    } catch {
      /* said below */
    }
  }
  if (args.old_string !== undefined || args.new_string !== undefined) throw new Error('Give old_string and new_string, or edits, not both.');
  if (!Array.isArray(list) || !list.length) throw new Error('edits must be a non-empty list of { old_string, new_string, replace_all? }.');
  const edits = list.map((e, i): OneEdit => {
    const o = e && typeof e === 'object' ? (e as Record<string, unknown>) : {};
    const oldStr = typeof o.old_string === 'string' ? o.old_string : '';
    if (!oldStr) throw new Error(`edits[${i}]: old_string must not be empty`);
    if (o.new_string === undefined || o.new_string === null) throw new Error(`edits[${i}]: new_string is missing. Give the replacement text, or "" to delete old_string.`);
    return { oldStr, newStr: String(o.new_string), all: !!o.replace_all };
  });
  return { multi: true, edits };
}

/** One replacement in `data`, or an error that says why it cannot be made (not found, ambiguous, several places). */
function applyEdit(data: string, e: OneEdit, file: string): Applied {
  let target = e.oldStr;
  let count = data.split(target).length - 1;
  let note = '';
  // The model does not see a CRLF, and writes its lines with LF: found and written as the file has them
  const plain = !/\r/.test(e.oldStr + e.newStr);
  if (count === 0 && plain && data.includes('\r\n')) {
    const n = data.split(asCrlf(target)).length - 1;
    if (n) {
      target = asCrlf(target);
      count = n;
    }
  }
  if (count === 0) {
    // Models often reproduce the text with slightly different whitespace. Fall back to a match that only treats
    // runs of whitespace (and quote and dash styles) as equal and, if it is unique, edit that exact span instead.
    const match = fuzzyMatch(data, e.oldStr);
    if (match === null) {
      const near = closestLines(data, e.oldStr);
      throw new Error(`old_string was not found in ${file}, even ignoring whitespace differences.${near ? `\nThe closest lines in the file:\n${near}\n` : ' '}Read the file and copy the text exactly.`);
    }
    if (match === 'ambiguous') throw new Error('old_string matches several places (ignoring whitespace); include more surrounding lines to make it unique.');
    target = match.text;
    count = data.split(target).length - 1;
    note = `matched ignoring ${match.how} at ${match.startLine === match.endLine ? `line ${match.startLine}` : `lines ${match.startLine}–${match.endLine}`}`;
  }
  if (count > 1 && !e.all) throw new Error(`old_string occurs ${count} times; make it unique or set replace_all=true`);
  const crlf = plain && (target.includes('\n') ? allCrlf(target) : allCrlf(data));
  const newStr = crlf ? asCrlf(e.newStr) : e.newStr;
  const text = e.all ? data.split(target).join(newStr) : data.replace(target, () => newStr);
  return { text, count, target, note };
}

/**
 * The same in a notebook's cells, whose text the model saw instead of the file's JSON. Null when the file is not a
 * notebook, or when the text is the JSON's own (the model read that with a command): it is then edited as any file.
 */
function applyToCells(data: string, e: OneEdit, file: string): Applied | null {
  const cells = cellSources(data);
  if (!cells) return null;
  const has = cells.filter((c) => c.text.includes(e.oldStr));
  if (!has.length && data.includes(e.oldStr)) return null;
  // One text of all cells for the search: what is not found, or found in several places, is then said as for any file
  const mark = '\n\u0000\n';
  const all = applyEdit(cells.map((c) => c.text).join(mark), e, file);
  const texts = all.text.split(mark);
  if (texts.length !== cells.length) throw new Error('old_string spans two cells; change one cell at a time.');
  const changed = cells.map((at, i) => ({ at, text: texts[i] })).filter((c) => c.text !== c.at.text);
  const names = changed.map((c) => c.at.cell).join(', ');
  const stale = changed.some((c) => c.at.hasOutput) ? ', whose saved output is from before this' : '';
  const where = changed.length ? `${changed.length === 1 ? 'cell' : 'cells'} ${names}${stale}` : '';
  // The line numbers of a loose match are the joined text's: the cell says where
  return { ...all, text: withSources(data, changed), note: [all.note.replace(/ at lines? [\d–]+$/, ''), where].filter(Boolean).join('; ') };
}

/** The whole lines of `before` that differ from `after`, and what they became: the span from the first change to the last. */
export function changedLines(before: string, after: string): { old: string; new: string } {
  let pre = 0;
  while (pre < before.length && pre < after.length && before[pre] === after[pre]) pre++;
  let suf = 0;
  while (suf < before.length - pre && suf < after.length - pre && before[before.length - 1 - suf] === after[after.length - 1 - suf]) suf++;
  const start = pre === 0 ? 0 : before.lastIndexOf('\n', pre - 1) + 1;
  const endOf = (t: string) => {
    const nl = t.indexOf('\n', t.length - suf);
    return nl < 0 ? t.length : nl;
  };
  return { old: before.slice(start, endOf(before)), new: after.slice(start, endOf(after)) };
}

export const listDirectory: Tool = {
  name: 'list_directory',
  description: 'List the entries of a directory. Directories end with a slash.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'Directory path (default: working directory)' } },
  },
  async run(args, ctx) {
    const place = await placeOf(ctx, args.path);
    const { disk, file: dir } = place;
    const refused = await approveRead(ctx, 'list_directory', place);
    if (refused) return { content: refused };
    const left = LeftOut.of(ctx, place);
    const entries: Entry[] = [];
    for (const e of await disk.list(dir)) if (!left?.take(e.name, e)) entries.push(e);
    const names = entries
      .map((e) => (e.dir ? `${e.name}/` : e.name))
      .sort((a, b) => a.localeCompare(b));
    const shown = names.slice(0, 500);
    let out = `${dir}\n` + shown.join('\n');
    if (names.length > shown.length) out += `\n…(${names.length - shown.length} more entries)`;
    return { content: out + (left?.note() ?? '') };
  },
};

/** Characters of one grep line the model gets: a line of a minified file can be the whole file. */
export const GREP_LINE_CHARS = 400;
/** Matching lines grep returns at most */
export const GREP_MAX_LINES = 300;
/** Characters of a grep or glob result: one wide search otherwise rides along in every later request of the session. */
export const SEARCH_RESULT_CHARS = 12_000;

/** The first lines that fit in `max` characters (at least one), joined, and how many that is. */
function fitLines(lines: string[], max: number): { text: string; kept: number } {
  let size = 0;
  let kept = 0;
  for (const l of lines) {
    const next = size + (kept ? 1 : 0) + l.length;
    if (kept && next > max) break;
    size = next;
    kept++;
  }
  return { text: lines.slice(0, kept).join('\n'), kept };
}

export function globToRegExp(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{') {
      const end = pattern.indexOf('}', i);
      if (end > i) {
        const alts = pattern.slice(i + 1, end).split(',').map((a) => a.replace(/[.+^$()|[\]\\]/g, '\\$&'));
        re += `(?:${alts.join('|')})`;
        i = end;
      } else re += '\\{';
    } else if ('.+^$()|[]\\'.includes(c)) {
      re += '\\' + c;
    } else re += c;
  }
  return new RegExp(`^${re}$`);
}

/**
 * The files below a folder, as paths from it, without what the searches leave alone (IGNORED_DIRS, other sessions' copies).
 * `skip`: a file or a whole folder that is not wanted. On another machine it is one command there, rather than a round
 * trip for each folder, so `left` counts what is closed from the list of the files.
 */
async function walkBelow({ disk, file: root }: Place, stop: () => boolean, found: (rel: string) => void, skip: (rel: string, e: Entry) => boolean, left: LeftOut | null, signal?: AbortSignal): Promise<void> {
  if (disk.host) {
    for (const rel of await filesThere(disk.host, root, IGNORED_DIRS, signal)) {
      if (stop()) return;
      if (!inWorktrees(rel) && !left?.takeFile(rel) && !skip(rel, { name: path.basename(rel), dir: false })) found(rel);
    }
    return;
  }
  const walk = async (dir: string, below: string): Promise<void> => {
    for (const e of stop() ? [] : await disk.list(dir).catch(() => [])) {
      if (stop()) return;
      const rel = below + e.name;
      if ((e.dir && (IGNORED_DIRS.has(e.name) || inWorktrees(rel))) || skip(rel, e)) continue;
      if (e.dir) await walk(path.join(dir, e.name), `${rel}/`);
      else found(rel);
    }
  };
  await walk(root, '');
}

export const glob: Tool = {
  name: 'glob',
  description: 'Find files matching a glob pattern (e.g. "src/**/*.ts", "**/*.test.js"). Ignores node_modules, .git and build output.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob pattern relative to the search root' },
      path: { type: 'string', description: 'Directory to search in (default: working directory)' },
    },
    required: ['pattern'],
  },
  async run(args, ctx) {
    const place = await placeOf(ctx, args.path);
    const { disk, file: root } = place;
    const refused = await approveRead(ctx, 'glob', place, true);
    if (refused) return { content: refused };
    // Inside a search root that is not secret itself, secret files are left out (not asked about)
    const skipSecrets = !secretBelow(place, '');
    const re = globToRegExp(String(args.pattern));
    const left = LeftOut.of(ctx, place);
    const results: string[] = [];
    const MAX = 1000;
    const found = (relPath: string): void => void (re.test(relPath) && results.push(relPath));
    await walkBelow(place, () => results.length >= MAX, found, (relPath, e) => !!left?.take(relPath, e) || (skipSecrets && secretBelow(place, relPath)), left, ctx.signal);
    if (left) left.cut = results.length >= MAX;
    const closed = (left?.note() ?? '') + (skipSecrets ? othersNote(place) : '');
    if (!results.length) return { content: `No files matched ${args.pattern} under ${root}${closed}` };
    // Newest-modified first
    const times = new Map<string, number>();
    await Promise.all(results.map(async (r) => times.set(r, (await disk.stat(path.join(root, r)))?.mtimeMs ?? 0)));
    results.sort((a, b) => (times.get(b) ?? 0) - (times.get(a) ?? 0) || a.localeCompare(b));
    const { text, kept } = fitLines(results, SEARCH_RESULT_CHARS);
    let out = text;
    const stopped = results.length >= MAX;
    if (kept < results.length) out += `\n…(${results.length - kept} more files${stopped ? ` found before the search stopped at ${MAX}` : ''}; narrow the pattern or path)`;
    else if (stopped) out += `\n…(stopped at ${MAX} results)`;
    return { content: out + closed };
  },
};

export const grep: Tool = {
  name: 'grep',
  description: 'Search file contents with a regular expression (extended regex). Returns matching lines as path:line:text.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regular expression to search for' },
      path: { type: 'string', description: 'File or directory to search (default: working directory)' },
      include: { type: 'string', description: 'Only search files matching this glob, e.g. "*.ts"' },
      ignore_case: { type: 'boolean', description: 'Case-insensitive search' },
    },
    required: ['pattern'],
  },
  async run(args, ctx) {
    const place = await placeOf(ctx, args.path);
    const { disk, file: target, cwd } = place;
    const refused = await approveRead(ctx, 'grep', place, true);
    if (refused) return { content: refused };
    const skipSecrets = !secretBelow(place, '');
    const left = LeftOut.of(ctx, place);
    // (each file once: some greps read through a link they meet, so its real place counts)
    const judged = new Map<string, boolean>();
    const kept = (file: string): boolean => {
      let is = judged.get(file);
      if (is === undefined) {
        const rel = file.slice(target.length).replace(/^\//, '');
        const real = disk.host ? undefined : realish(file);
        is = file.startsWith(target) && !inWorktrees(rel) && !left?.closed(rel, real) && !(skipSecrets && (secretBelow(place, rel) || (!!real && leadsToSecret(file, '/', real))));
        judged.set(file, is);
      }
      return is;
    };
    const count = left?.counting((stop) => walkBelow(place, stop, () => undefined, (rel, e) => !disk.host && left.take(rel, e), left, ctx.signal));
    const { out, timedOut } = await search(disk.host, target, String(args.pattern), !!args.ignore_case, args.include ? String(args.include) : undefined, ctx.signal).finally(() => count?.end());
    const stopped = timedOut ? `\n…(the search stopped after ${grepTimeout / 1000} s; narrow the pattern or path)` : '';
    const closed = (left?.note() ?? '') + (skipSecrets ? othersNote(place) : '');
    // Matches in secret files (inside a search root that is not secret itself) and in those a rule closes are left out.
    // (the file's name ends at a NUL: a name can have a colon and a number in it, and one with a line break in it is left out)
    const lines = out.split('\n').flatMap((l) => {
      const at = l.indexOf('\0');
      return at > 0 && kept(l.slice(0, at)) ? [`${l.slice(0, at)}:${l.slice(at + 1)}`] : [];
    });
    if (!lines.length) return { content: `${timedOut ? `No matches before the search stopped after ${grepTimeout / 1000} s; narrow the pattern or path.` : 'No matches.'}${closed}` };
    const shown = lines
      .slice(0, GREP_MAX_LINES)
      .map((l) => (l.startsWith(cwd + '/') ? l.slice(cwd.length + 1) : l))
      .map((l) => (l.length > GREP_LINE_CHARS ? `${l.slice(0, GREP_LINE_CHARS)}…(${l.length - GREP_LINE_CHARS} more characters)` : l));
    const fit = fitLines(shown, SEARCH_RESULT_CHARS);
    if (lines.length > fit.kept) fit.text += `\n…(${lines.length - fit.kept} more matches; narrow with a tighter pattern, a path or include)`;
    return { content: truncate(fit.text) + stopped + closed };
  },
};

/** How long a grep search may run */
export const GREP_TIMEOUT = 30_000;
let grepTimeout = GREP_TIMEOUT;
/** For the tests: a shorter time cap (undefined: back to GREP_TIMEOUT) */
export function setGrepTimeout(ms: number | undefined): void {
  grepTimeout = ms ?? GREP_TIMEOUT;
}
const SEARCH_BUFFER = 20 * 1024 * 1024;
const RG_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', `${os.homedir()}/.cargo/bin`, '/usr/bin', '/bin'];
let rgPath: string | null | undefined;

/** ripgrep's path when it is installed (on PATH, or where Homebrew and cargo put it), else null. Looked up once. */
export function findRipgrep(): string | null {
  if (rgPath !== undefined) return rgPath;
  rgPath = null;
  for (const dir of [...(process.env.PATH ?? '').split(':').filter(Boolean), ...RG_DIRS]) {
    const p = path.join(dir, 'rg');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) {
        rgPath = p;
        break;
      }
    } catch {
      /* not here */
    }
  }
  return rgPath;
}

/** For the tests: forget the ripgrep lookup, or set it (null: use grep) */
export function setRipgrep(p: string | null | undefined): void {
  rgPath = p;
}

/** The search's command: ripgrep (hidden files searched, .gitignore honoured, the fixed folders left out), else grep -rnIE. Lines come as the path, a NUL and line:text either way. */
function searchCommand(rg: string | null, target: string, pattern: string, ignoreCase: boolean, include?: string): string[] {
  // Line-buffered: a search killed at its time cap has written every line it found (a pipe is block-buffered)
  const argv = rg ? [rg, '--no-heading', '--with-filename', '-n', '--hidden', '--no-require-git', '--color', 'never', '--no-messages', '--line-buffered', '--null'] : ['grep', '-rnHIE', '--line-buffered', '--null'];
  if (ignoreCase) argv.push('-i');
  for (const d of IGNORED_DIRS) argv.push(...(rg ? ['--glob', `!${d}`] : [`--exclude-dir=${d}`]));
  if (include) argv.push(...(rg ? ['--glob', include] : [`--include=${include}`]));
  return [...argv, '-e', pattern, target];
}

/** Runs the search, here or on the machine `host`. Stops after GREP_TIMEOUT with what it found so far. */
async function search(host: string | null, target: string, pattern: string, ignoreCase: boolean, include?: string, signal?: AbortSignal): Promise<{ out: string; timedOut: boolean }> {
  if (host) {
    const m = machine(host);
    const argv = searchCommand((await m.connect()).rg, target, pattern, ignoreCase, include);
    const r = await m.run(argv.map(quoted).join(' '), { timeout: grepTimeout, signal, max: SEARCH_BUFFER });
    if (r.lost) throw new Error(`The connection to ${host} was lost during the search.`);
    if (r.code !== null && r.code > 1 && !r.stdout) throw new Error(r.stderr.trim() || `The search failed on ${host}.`);
    return { out: r.stdout, timedOut: r.stopped === 'timeout' };
  }
  const [file, ...argv] = searchCommand(findRipgrep(), target, pattern, ignoreCase, include);
  return new Promise((resolve, reject) => {
    execFile(file, argv, { maxBuffer: SEARCH_BUFFER, timeout: grepTimeout, killSignal: 'SIGKILL' }, (err, stdout) => {
      const e = err as (Error & { code?: unknown; killed?: boolean; signal?: string }) | null;
      // More output than the buffer holds: what it holds is plenty (the result keeps 300 lines)
      if (e?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ out: stdout ?? '', timedOut: false });
      if (e?.killed || (e && e.signal === 'SIGKILL')) return resolve({ out: stdout ?? '', timedOut: true });
      if (e && Number(e.code) === 1) return resolve({ out: '', timedOut: false });
      if (e && !stdout) return reject(e);
      resolve({ out: stdout, timedOut: false });
    });
  });
}
