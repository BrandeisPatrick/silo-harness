// write_document and edit_document: Word documents, Excel workbooks and PDFs. The files are made and changed in a process
// of their own (office/child.ts); here is what goes into it and what the user is asked. A PDF is a page the app prints
// (outputs/print.ts), so it takes the window.

import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { PrintService } from '../app';
import { extensionOf, isOfficePath, type OfficeAnswer, type OfficeAsk } from '../office';
import type { Disk } from '../machines';
import { compileRules, deniedByRule, ruleVerdict } from '../permissions';
import { localPart, projectFolder } from '../platform';
import { approveRead, placeOf, remember, rememberChanged, unreadOf, unseenError } from './fs';
import { askOffice } from './office-files';
import { formatBytes, type Tool, type ToolContext, truncate } from './types';

const MAX_PICTURES = 100;
const MAX_PICTURE_BYTES = 50 * 1024 * 1024;

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const some = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : isDict(v) ? Object.keys(v).length > 0 : typeof v === 'string' && v !== '');

let known: Promise<string> | undefined;
/** Who the user is, for a document's author and a tracked change: their name as the Mac has it, else the one they log in with */
export function userName(): Promise<string> {
  const login = (): string => {
    try {
      return os.userInfo().username;
    } catch {
      return 'Silo user';
    }
  };
  return (known ??= new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(login());
    execFile('/usr/bin/id', ['-F'], { timeout: 5000 }, (err, out) => resolve((!err && out.trim()) || login()));
  }));
}

/** Paper as the user's country has it: Letter in North America and a few others, A4 everywhere else */
const letterHere = (): boolean => /-(US|CA|MX|PH|CO|CL|VE|GT|CR|PA|PR|DO|SV|NI)\b/.test(Intl.DateTimeFormat().resolvedOptions().locale);
/** The time as the user's clock has it, which is how Word keeps that of a change */
const localTime = (): string => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().replace(/\.\d+/, '');
};

/** A file the call reads besides the one it writes: the template, a picture. What the user's rules say of reading it holds here too */
async function otherFile(ctx: ToolContext, raw: string): Promise<{ file: string; bytes: Buffer } | { refused: string }> {
  const place = await placeOf(ctx, raw);
  const secret = await approveRead(ctx, 'read_file', place);
  if (secret) return { refused: secret };
  const rules = compileRules(ctx.config?.allowRules?.[projectFolder(ctx.cwd)], ctx.config?.permissions);
  const v = ruleVerdict(rules, 'read_file', { path: place.named }, localPart(ctx.cwd)) ?? ruleVerdict(rules, 'read_file', { path: place.real }, localPart(ctx.cwd));
  if (v?.list === 'deny') return { refused: deniedByRule(v.rule, v.file) };
  if (v) {
    const answer = await ctx.approve('read_file', place.named, undefined, { custom: true, alwaysAsk: true, readOnly: true });
    if (!answer.ok) return { refused: answer.message };
  }
  return { file: place.file, bytes: await place.disk.read(place.file) };
}

/** The pictures a Markdown text names, read from the disk: from the session's folder, or beside the document */
async function picturesOf(ctx: ToolContext, markdown: string, beside: string): Promise<{ images: string[]; files: Buffer[] } | { refused: string }> {
  if (!/!\[/.test(markdown)) return { images: [], files: [] };
  const images = JSON.parse((await askOffice('The text', { do: 'pictures', markdown }, [], ctx.signal)).text ?? '[]') as string[];
  if (images.length > MAX_PICTURES) throw new Error(`Not written: ${images.length} pictures are more than the ${MAX_PICTURES} one document takes.`);
  const files: Buffer[] = [];
  let size = 0;
  for (const src of images) {
    if (/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(src)) throw new Error(`Not written: ${truncate(src, 200)} is on the web, and pictures are not fetched. Save it as a file first and name that.`);
    const name = src.replace(/^file:\/\//i, '');
    const tried = [name, ...(path.isAbsolute(name) || name.startsWith('~') ? [] : [path.join(beside, name)])];
    let got: Awaited<ReturnType<typeof otherFile>> | null = null;
    for (const p of tried) got ??= await otherFile(ctx, p).catch(() => null);
    if (!got) throw new Error(`Not written: the picture ${name} was not found.`);
    if ('refused' in got) return got;
    size += got.bytes.length;
    if (size > MAX_PICTURE_BYTES) throw new Error(`Not written: the pictures are larger than ${formatBytes(MAX_PICTURE_BYTES)} together. Make them smaller first.`);
    files.push(got.bytes);
  }
  return { images, files };
}

/**
 * The program a document is open in, by the file it keeps beside it while it is. What it holds is written over ours at its
 * next save. Word leaves out letters of a longer name: ~$ntract.docx for contract.docx.
 */
async function openIn(disk: Disk, file: string): Promise<string> {
  const [dir, name] = [path.dirname(file), path.basename(file)];
  const there = async (n: string) => Boolean(await disk.stat(path.join(dir, n)).catch(() => null));
  if (await there(`.~lock.${name}#`)) return 'LibreOffice';
  const word = /^\.do/.test(extensionOf(file));
  const long = path.basename(file, path.extname(file)).length;
  const own = [name, ...(word && long > 6 ? [name.slice(long > 7 ? 2 : 1)] : [])];
  for (const n of own) if (await there(`~$${n}`)) return word ? 'Word' : 'Excel';
  return '';
}

const count = (n: number, one: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`;

/**
 * What a document that is about to be replaced holds, in a few words for the card ("3 sheets, one hidden"); '' when there
 * is none. An error when the agent has not read all of it: what it does not know of would be gone with it.
 */
async function replaced(ctx: ToolContext, disk: Disk, file: string): Promise<string> {
  const now = await disk.stat(file);
  if (now?.kind !== 'file' || now.size === 0) return '';
  const key = disk.full(file);
  const ext = extensionOf(file).slice(1);
  const about: OfficeAnswer = ext === 'pdf' ? {} : await askOffice(file, { do: 'about', ext }, [await disk.read(file)], ctx.signal);
  const left = unreadOf(ctx.sessionId, key, about.shown);
  if (!left.length) return about.text || formatBytes(now.size);
  const instead = ext === 'pdf' ? 'Read the rest first, or write to another name.' : 'Read the rest first, change it with edit_document, or write to another name.';
  if (ext !== 'xlsx') throw new Error(`Not written: this replaces all of ${file}, and you have read only ${left[0].to ? `the first ${left[0].to}` : 'a part'} of its ${count(left[0].of, ext === 'pdf' ? 'page' : 'line')}. ${instead}`);
  const sheets = left.slice(0, 20).map((s) => (s.to ? `${s.to + 1 === s.of ? `row ${s.of}` : `rows ${s.to + 1}-${s.of}`} of "${s.name}"` : `"${s.name}"`));
  throw new Error(`Not written: this replaces the whole workbook ${file}, and you have not read ${sheets.join(', ')}${left.length > 20 ? ` and ${left.length - 20} more sheets` : ''}. ${instead}`);
}

/** Of the formulas that have no result: no program was there to work them out */
const unworked = (n = 0): string => (n ? `${n === 1 ? '1 formula has' : `${n.toLocaleString('en-US')} formulas have`} no result until Excel opens the file and works ${n === 1 ? 'it' : 'them'} out.` : '');
const lostOf = (ctx: ToolContext, key: string, size = 0): string => ctx.lostNote?.(key, size) ?? '';
const openWarning = (app: string): string => (app ? `Open in ${app}: saving it there would undo this change.` : '');
const tellOpen = (app: string): string => (app ? `The file is open in ${app}. Tell the user to close it there without saving and to open it again, or this change is lost.` : '');

const CELL = 'a number, true, null (empty), "=SUM(B2:B9)", a date as "2026-03-04", or text (\'42 keeps a number as text)';

export const writeDocument: Tool = {
  name: 'write_document',
  description: 'Make a Word document (.docx) or a PDF from Markdown, or an Excel workbook (.xlsx) from rows; also from a template of the user. Replaces a file only if you have read all of it.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Where to write it; its ending (.docx, .pdf, .xlsx) says what it becomes' },
      content: { type: 'string', description: 'docx, pdf: the text as Markdown. Also footnotes ([^1]), pictures as ![what it shows](file.png), and <!-- pagebreak -->' },
      sheets: {
        type: 'array',
        description: 'xlsx: its sheets',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            rows: { type: 'array', items: { type: 'array' }, description: `Rows of values: ${CELL}` },
            columns: { type: 'array', items: { type: 'object', properties: { width: { type: 'number' }, format: { type: 'string', description: 'As in Excel: "#,##0.00", "0.0%"' } } }, description: 'Of each column, from the first on; {} for one that needs nothing' },
            header: { type: 'boolean', description: 'The first row is the head: bold, stays in view (default true)' },
          },
          required: ['rows'],
        },
      },
      template: { type: 'string', description: 'A .docx or .xlsx whose styles, header and footer are kept. content goes where it says {{content}}, or replaces its text' },
      values: { type: 'object', description: 'For the {{name}} places of the template: {"name": "Ann Lee"}' },
      cells: { type: 'array', items: { type: 'object' }, description: 'xlsx with a template: more cells to fill, as in edit_document' },
    },
    required: ['path'],
  },
  async run(args, ctx) {
    const { disk, file } = await placeOf(ctx, args.path);
    const key = disk.full(file);
    const ext = extensionOf(file).slice(1);
    if (ext !== 'docx' && ext !== 'xlsx' && ext !== 'pdf') throw new Error(`Not written: write_document makes .docx, .xlsx and .pdf files, not ${ext ? `.${ext}` : 'one without an ending'}.`);
    const markdown = typeof args.content === 'string' ? args.content : undefined;
    const print = ctx.app?.service<PrintService>('print');
    if (ext === 'pdf' && !print) throw new Error('Not written: a PDF is printed by the app, and this run has no window. Write a .docx instead; "soffice --headless --convert-to pdf" makes a PDF of it where LibreOffice is installed.');
    if (ext === 'pdf' && (args.template || markdown === undefined)) throw new Error('Not written: a PDF is made from content, without a template. To use a template write a .docx.');
    if (ext === 'xlsx' && markdown) throw new Error('Not written: a workbook is made from sheets, as [{"name": "Sales", "rows": [["Region", "Units"], ["North", 12]]}], not from content.');
    if (ext === 'docx' && (some(args.sheets) || some(args.cells))) throw new Error('Not written: sheets and cells are for .xlsx. A Word document is made from content; a table in it is a Markdown table.');
    if (!args.template && (some(args.values) || some(args.cells))) throw new Error('Not written: values and cells fill a template, and none is given.');
    if (!args.template && (ext === 'xlsx' ? !some(args.sheets) : markdown === undefined)) throw new Error(`Not written: ${ext === 'xlsx' ? 'sheets' : 'content'} is missing.`);
    if (args.template && some(args.sheets)) throw new Error('Not written: with a template, fill its sheets with values and cells instead of sheets.');
    const unseen = await unseenError(ctx.sessionId, key, 'written');
    if (unseen) throw new Error(unseen);
    const old = await replaced(ctx, disk, file);

    // The template and the pictures
    let template: { file: string; bytes: Buffer } | null = null;
    if (args.template) {
      const got = await otherFile(ctx, String(args.template));
      if ('refused' in got) return { content: got.refused };
      template = got;
    }
    const pictures = await picturesOf(ctx, markdown ?? '', path.dirname(file));
    if ('refused' in pictures) return { content: pictures.refused };

    const base = { letter: letterHere(), author: await userName(), date: new Date().toISOString().replace(/\.\d+/, ''), values: isDict(args.values) ? (args.values as Record<string, string | number | boolean | null>) : {}, ...(template ? { template: extensionOf(template.file).slice(1) } : {}) };
    const files = [...(template ? [template.bytes] : []), ...pictures.files];
    let data: Buffer;
    let made: OfficeAnswer = {};
    if (ext === 'pdf') {
      const page = await askOffice(file, { do: 'page', markdown: markdown!, images: pictures.images }, files, ctx.signal);
      data = await print!.pdf(page.text ?? '', { letter: base.letter });
    } else {
      const ask: OfficeAsk = ext === 'docx' ? { do: 'docx', markdown, images: pictures.images, ...base } : { do: 'xlsx', sheets: args.sheets, cells: args.cells, title: path.basename(file, '.xlsx'), ...base };
      made = await askOffice(template && !markdown ? template.file : file, ask, files, ctx.signal);
      data = made.bytes!;
    }

    const app = await openIn(disk, file);
    const lost = lostOf(ctx, key, (await disk.stat(file))?.size);
    const what = { docx: 'Word document', xlsx: 'Excel workbook', pdf: 'PDF' }[ext];
    // (the window shows the first two lines and the note)
    const replaces = old && `Replaces the file: ${old}.`;
    const detail = [file, `(${what}, ${formatBytes(data.length)}${template ? `, from ${template.file}` : ''})`, replaces].filter(Boolean).join('\n');
    const approval = await ctx.approve('write_document', detail, file, { note: [replaces, openWarning(app), lost].filter(Boolean).join(' ') });
    if (!approval.ok) return { content: approval.message };
    // The file changed, or someone made one there, while the card waited
    const changed = await unseenError(ctx.sessionId, key, 'written');
    if (changed) throw new Error(changed);
    const existed = Boolean(await disk.stat(file));
    await ctx.beforeChange(key, data);
    await disk.write(file, data);
    await remember(ctx.sessionId, key, Infinity);
    const notes = [
      old ? `Replaced the file that was there: ${old}.` : '',
      made.open?.length ? `No value was given for ${made.open.map((n) => `{{${n}}}`).join(', ')}; that is still in the text.` : '',
      unworked(made.unworked),
      ...(made.notes ?? []),
      tellOpen(app),
      lost,
    ].filter(Boolean);
    return { content: `${existed ? 'Wrote' : 'Created'} ${file} (${what}, ${formatBytes(data.length)})${notes.length ? `\n${notes.join('\n')}` : ''}` };
  },
};

export const editDocument: Tool = {
  name: 'edit_document',
  description: 'Change text in a Word document or cells in an Excel workbook; everything else in the file stays. Read it first.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'A .docx or .xlsx file' },
      edits: {
        type: 'array',
        description: 'Word: texts to replace, all or nothing. old_text as read_file shows it, within one paragraph; each line of new_text is a paragraph, and "" takes the text out',
        items: { type: 'object', properties: { old_text: { type: 'string' }, new_text: { type: 'string' }, all: { type: 'boolean', description: 'Every place, not just one' } }, required: ['old_text', 'new_text'] },
      },
      track: { type: 'boolean', description: "Word: as tracked changes in the user's name, to accept or reject in Word (default true); false only if the user wants it changed at once" },
      cells: {
        type: 'array',
        description: 'Excel: cells to write, all or nothing',
        items: {
          type: 'object',
          properties: {
            sheet: { type: 'string', description: 'Default: the first' },
            cell: { type: 'string', description: 'The cell, or the first one of rows: "B5"' },
            value: { description: CELL },
            rows: { type: 'array', items: { type: 'array' }, description: 'Rows of values instead of one' },
            format: { type: 'string', description: 'A number format, "0.0%"; default: the one there' },
          },
          required: ['cell'],
        },
      },
    },
    required: ['path'],
  },
  async run(args, ctx) {
    const { disk, file } = await placeOf(ctx, args.path);
    const key = disk.full(file);
    if (!isOfficePath(file)) throw new Error(`Not changed: edit_document changes .docx and .xlsx files. ${/^\.(doc|xls)$/.test(extensionOf(file)) ? 'Save this one in the new format first' : 'edit_file changes a text file'}.`);
    if (/^\.p/.test(extensionOf(file))) throw new Error('Not changed: PowerPoint files can be read but are not changed here. Say what should change, so that the user can do it.');
    if (!(await disk.stat(file))) throw new Error(`Not changed: ${file} does not exist. write_document makes a new one.`);
    const unseen = await unseenError(ctx.sessionId, key, 'changed');
    if (unseen) throw new Error(unseen);
    const word = /^\.do/.test(extensionOf(file));
    if (word ? some(args.cells) : some(args.edits)) throw new Error(`Not changed: ${word ? 'cells are for Excel files. Give edits for a Word document' : 'edits are for Word documents. Give cells for an Excel file'}.`);
    const track = word && args.track !== false ? { author: await userName(), date: localTime() } : undefined;
    const edits = ((args.edits ?? []) as Dict[]).map((e) => ({ old_text: String(e.old_text ?? ''), new_text: String(e.new_text ?? ''), all: e.all === true }));
    if (edits.some((e) => !e.old_text.trim())) throw new Error('Not changed: old_text must not be empty. To add a paragraph, take the one before it as old_text and give both in new_text.');
    const before = await disk.read(file);
    const made = await askOffice(file, { do: 'edit', ext: extensionOf(file).slice(1), edits, cells: args.cells, track }, [before], ctx.signal);

    // The card shows the text or the cells, before and after
    const old = word ? edits.map((e) => e.old_text).join('\n') : (made.old ?? '');
    const next = word ? edits.map((e) => e.new_text).join('\n') : (made.next ?? '');
    const app = await openIn(disk, file);
    const lost = lostOf(ctx, key, before.length);
    const places = made.places ?? 0;
    const note = [places > edits.length ? `Changes ${places} places.` : '', openWarning(app), lost].filter(Boolean).join(' ');
    const approval = await ctx.approve('edit_document', `${file}\n--- old\n${truncate(old, 20_000)}\n+++ new\n${truncate(next, 20_000)}`, file, { note });
    if (!approval.ok) return { content: approval.message };
    const changed = await unseenError(ctx.sessionId, key, 'changed');
    if (changed) throw new Error(changed);
    await ctx.beforeChange(key, made.bytes!);
    await disk.write(file, made.bytes!);
    await rememberChanged(ctx.sessionId, key);
    const how = word ? ` (${places} ${places === 1 ? 'place' : 'places'}${track ? `, as tracked changes by ${track.author}, to accept or reject in Word` : ''})` : '';
    return { content: [`Edited ${file}${how}`, unworked(made.unworked), ...(made.notes ?? []), tellOpen(app), lost].filter(Boolean).join('\n') };
  },
};

export const documentTools: Tool[] = [writeDocument, editDocument].map((t) => ({ ...t, group: 'documents' }));
