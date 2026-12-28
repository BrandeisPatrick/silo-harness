// The process that works on one office file (run.ts starts it): what to do and the files' bytes come on standard input,
// the answer goes out on standard output. Such a file is a stranger's data, so it is taken apart here, away from the
// app: with a memory limit, a time limit, none of the app's environment and no word of where the file is.

import type { TrackedLines } from '../../shared/types';
import { readCsv } from './csv';
import { editDocument, type TextEdit } from './docx-edit';
import { linesToCompare } from './docx-lines';
import { readDocx } from './docx-read';
import { fromTemplate, newDocx } from './docx-write';
import { pageOf } from './html';
import { blocksOf, imagesOf } from './markdown';
import { type Given, Package } from './package';
import { openOffice, pictureType, plural, type Shown } from './parts';
import { readPptx } from './pptx-read';
import { previewCsv, previewDocx, previewPptx, previewXlsx } from './preview';
import { attr, first } from './xml';
import { linesOfXlsx, readXlsx, Workbook } from './xlsx-read';
import { cellsBefore, changesOf, type Edited, editXlsx } from './xlsx-edit';
import { type CellEdit, type NewSheet, newXlsx, type Value } from './xlsx-write';
import { DAMAGED, OfficeError, Zip } from './zip';

export type OfficeAsk =
  /** Its text for the model, as much as fits in `room` characters. `offset`: a document's first line, `pages`: slides */
  | { do: 'read'; ext: string; room: number; offset?: number; sheet?: string; range?: string; pages?: string }
  /** What is in it, for a card that says what goes: "3 sheets, one hidden" in `text`, and all there is of it to read in `shown` */
  | { do: 'about'; ext: string }
  /** All of its text, to compare two versions of it */
  | { do: 'text'; ext: string; room: number }
  /** As HTML, for the user to look at (preview.ts) */
  | { do: 'preview'; ext: string }
  /** One of its pictures */
  | { do: 'image'; ext: string; image: number }
  /** The pictures a Markdown text names, a JSON list in `text` */
  | { do: 'pictures'; markdown: string }
  /** A page to print, from Markdown; the files are its pictures. HTML in `text`, its title in `title` */
  | { do: 'page'; markdown: string; images: string[] }
  /** A Word document from Markdown, or a workbook from rows. The files: the template when there is one, then the pictures */
  | ({ do: 'docx'; markdown?: string; images: string[] } & Made)
  | ({ do: 'xlsx'; sheets?: NewSheet[]; cells?: CellEdit[]; title: string } & Made)
  /** A change to one that leaves the rest as it is. `track`: as a tracked change, with this name */
  | { do: 'edit'; ext: string; edits?: TextEdit[]; cells?: CellEdit[]; track?: { author: string; date: string } };
interface Made {
  /** The ending of the template, which is the first of the files */
  template?: string;
  /** For its {{placeholders}} */
  values: Record<string, Value>;
  letter: boolean;
  author: string;
  date: string;
}

export interface OfficeAnswer {
  /** Why not, in words that go on after the file's name */
  error?: string;
  text?: string;
  /** What of the file a reading showed; of `about` all there is, none of it shown */
  shown?: Shown[];
  /** The lines of `text` that have tracked changes, in their pieces */
  tracked?: TrackedLines;
  /** Of the picture in `bytes` */
  mime?: string;
  title?: string;
  /** What a change of cells took away and what it put there, a line each, for the user to see */
  old?: string;
  next?: string;
  /** How many places a change of a document had, and what else to say of it, a sentence each */
  places?: number;
  notes?: string[];
  /** Formulas of a workbook that have no result until Excel works them out */
  unworked?: number;
  /** Placeholders of a template that no value was given for */
  open?: string[];
  bytes?: Buffer;
}

// ---------- The two ways: a line of JSON that says how long each of the byte strings after it is ----------

export function pack(json: object, blobs: Buffer[] = []): Buffer {
  return Buffer.concat([Buffer.from(`${JSON.stringify({ json, sizes: blobs.map((b) => b.length) })}\n`), ...blobs]);
}
export function unpack(b: Buffer): { json: unknown; blobs: Buffer[] } {
  let at = b.indexOf(10) + 1;
  const { json, sizes } = JSON.parse(b.toString('utf8', 0, at)) as { json: unknown; sizes: number[] };
  return { json, blobs: sizes.map((n) => b.subarray(at, (at += n))) };
}

// ---------- Reading ----------

/** The lines from `from` on that fit, and the number of the last; a line that is too long alone is cut */
function fit(lines: string[], from: number, room: number): { out: string[]; to: number } {
  const out: string[] = [];
  let used = 0;
  let i = from - 1;
  for (; i < lines.length; i++) {
    if (out.length && used + lines[i].length > room) break;
    out.push(lines[i].length > room ? `${lines[i].slice(0, room)}…(the rest of this line is left out)` : lines[i]);
    used += lines[i].length + 1;
  }
  return { out, to: i };
}

const heads = (first: string, more: string[]): string[] => [`[${first}]`, ...more.map((l) => `[${l}]`)];
const pictureHint = (n: number): string => (n ? `${plural(n, 'image')}: read_file with image=${n > 1 ? `1 to ${n}` : '1'} shows ${n > 1 ? 'one of them' : 'it'} to you.` : '');

function slidesOf(pages: string | undefined, total: number): { first: number; last: number } {
  const m = /^(\d+)(?:\s*[-–]\s*(\d*))?$/.exec(String(pages ?? '1-').trim());
  const first = Number(m?.[1] ?? 0);
  const last = m?.[2] === undefined ? first : Number(m[2] || total);
  if (!m || !first || last < first) throw new OfficeError(`was not read: pages must be a slide or a range, as "3" or "5-12", not "${pages}"`);
  if (first > total) throw new OfficeError(`has ${plural(total, 'slide')}; there is no slide ${first}`);
  return { first, last: Math.min(last, total) };
}

function read(ask: Extract<OfficeAsk, { do: 'read' }>, bytes: Buffer): OfficeAnswer {
  const { room } = ask;
  if (ask.ext === 'csv' || ask.ext === 'tsv') return { text: readCsv(bytes, ask.ext, ask.range, room) };
  const zip = open(bytes, ask.ext);
  const { kind, main } = openOffice(zip, ask.ext);
  if (kind === 'docx') {
    const d = readDocx(zip, main);
    const from = Math.max(1, ask.offset ?? 1);
    const { out, to } = fit(d.lines, from, room);
    if (from > 1 && from > d.lines.length) throw new OfficeError(`has ${plural(d.lines.length, 'line')} of text; there is no line ${from}`);
    const head = heads(`Word document: ${d.lines.length ? `lines ${from}-${to} of ${d.lines.length}` : 'no text'}`, from === 1 ? [...d.head.filter((l) => !/^\d+ images?\.$/.test(l)), pictureHint(d.pictures.list.length)].filter(Boolean) : []);
    // (a line too long to be shown whole was not read)
    const cut = d.lines.slice(from - 1, to).findIndex((l) => l.length > room);
    return { text: [...head, ...out, ...(to < d.lines.length ? [`…(continue with offset=${to + 1})`] : [])].join('\n'), shown: [{ name: '', from, to: cut < 0 ? to : from - 1 + cut, of: d.lines.length }] };
  }
  if (kind === 'xlsx') {
    const x = readXlsx(zip, main, ask);
    const [title, ...more] = x.head;
    const all = title && /^\d+ sheet/.test(title) ? [title, ...more] : more;
    const about = x.head.length ? heads(`Excel workbook: ${all[0]}`, [title === all[0] ? '' : title, ...all.slice(1), pictureHint(x.pictures.list.length)].filter(Boolean)) : [];
    return { text: [...about, ...x.lines].join('\n'), shown: [x.shown] };
  }
  const p = readPptx(zip, main);
  if (!p.slides.length) return { text: '[PowerPoint: no slides]' };
  const { first, last } = slidesOf(ask.pages, p.slides.length);
  const { out, to } = fit(p.slides.slice(0, last).map((s, i) => `--- slide ${i + 1} ---\n${s || '(nothing with text on it)'}`), first, room);
  const head = heads(`PowerPoint: ${first === to ? `slide ${first}` : `slides ${first}-${to}`} of ${p.slides.length}`, first === 1 ? [...p.head.filter((l) => !/^\d+ images?\.$/.test(l)), pictureHint(p.pictures.list.length)].filter(Boolean) : []);
  return { text: [...head, ...out, ...(to < last ? [`…(continue with pages="${to + 1}-${last}")`] : [])].join('\n') };
}

/** All there is to read in one that is about to be replaced, and in a few words what it is */
function about(ext: string, bytes: Buffer): OfficeAnswer {
  const zip = open(bytes, ext);
  const { kind, main } = openOffice(zip, ext);
  const more = (n: number, what: string): string => (n ? plural(n, what) : '');
  const files = (name: RegExp): number => zip.names().filter((n) => name.test(n)).length;
  if (kind === 'xlsx') {
    const book = new Workbook(zip, main);
    const hidden = book.sheets.filter((s) => s.hidden).length;
    const shown = book.sheets.filter((s) => !s.other).map((s) => {
      let of = 0;
      book.cells(s, (cell) => void (of = Math.max(of, cell.r)));
      return { name: s.name, from: 1, to: 0, of };
    });
    return { shown, text: [plural(book.sheets.length, 'sheet'), hidden ? `${hidden === 1 ? 'one' : hidden} hidden` : '', more(files(/^xl\/charts\/chart[^/]*\.xml$/), 'chart'), more(files(/^xl\/media\//), 'picture')].filter(Boolean).join(', ') };
  }
  if (kind === 'pptx') return { text: plural(readPptx(zip, main).slides.length, 'slide') };
  const d = readDocx(zip, main);
  const words = d.lines.join('\n').match(/\p{Ideographic}|[^\s\p{Ideographic}]*[\p{L}\p{N}][^\s\p{Ideographic}]*/gu)?.length ?? 0;
  return { shown: [{ name: '', from: 1, to: 0, of: d.lines.length }], text: [words === 1 ? '1 word' : `${words.toLocaleString('en-US')} words`, more(d.pictures.list.length, 'picture'), d.head.find((l) => /^\d+ comments?\.$/.test(l))?.slice(0, -1)].filter(Boolean).join(', ') };
}

/** Everything in it, a line each */
function whole(ask: Extract<OfficeAsk, { do: 'text' }>, bytes: Buffer): OfficeAnswer {
  const zip = open(bytes, ask.ext);
  const { kind, main } = openOffice(zip, ask.ext);
  if (kind === 'xlsx') return { text: linesOfXlsx(zip, main, ask.room).join('\n') };
  if (kind === 'pptx') return { text: readPptx(zip, main).slides.map((s, i) => `--- slide ${i + 1} ---\n${s}`).join('\n').slice(0, ask.room) };
  return linesToCompare(zip, main, ask.room);
}

function preview(ext: string, bytes: Buffer): string {
  if (ext === 'csv' || ext === 'tsv') return previewCsv(bytes, ext);
  const zip = open(bytes, ext);
  const { kind, main } = openOffice(zip, ext);
  return (kind === 'xlsx' ? previewXlsx : kind === 'pptx' ? previewPptx : previewDocx)(zip, main);
}

function image(ask: Extract<OfficeAsk, { do: 'image' }>, bytes: Buffer): OfficeAnswer {
  const zip = open(bytes, ask.ext);
  const { kind, main } = openOffice(zip, ask.ext);
  const { list } = kind === 'docx' ? readDocx(zip, main).pictures : kind === 'pptx' ? readPptx(zip, main).pictures : readXlsx(zip, main, { room: 1 }).pictures;
  const one = list[ask.image - 1];
  if (!one) throw new OfficeError(list.length ? `has ${plural(list.length, 'image')}; there is no image ${ask.image}` : 'has no images');
  const data = zip.read(one.part);
  const mime = data && pictureType(data);
  if (!data || !mime) throw new OfficeError(`has image ${ask.image} as .${one.part.split('.').pop()}, which cannot be shown here`);
  return { mime, bytes: Buffer.from(data), text: one.alt };
}

const OLD: [string, string, string, string][] = [
  ['WordDocument', 'Word', 'doc', 'docx'],
  ['Workbook', 'Excel', 'xls', 'xlsx'],
  ['Book', 'Excel', 'xls', 'xlsx'],
  ['PowerPoint Document', 'PowerPoint', 'ppt', 'pptx'],
];

/** The file's parts, or the sentence that says what to do with one that is not of this kind */
function open(bytes: Buffer, ext: string): Zip {
  if (bytes.readUInt32BE(0) === 0xd0cf11e0) {
    const has = (name: string) => bytes.includes(Buffer.from(name, 'utf16le'));
    if (has('EncryptedPackage')) throw new OfficeError('is locked with a password. Ask the user for a copy without one');
    const [, app, was, now] = OLD.find(([name]) => has(name)) ?? ['', 'Office', ext, 'docx'];
    throw new OfficeError(`is an old ${app} file (.${was}), which is not read here: make a .${now} of it with ${was === 'doc' ? '"textutil -convert docx" (on a Mac) or ' : ''}"soffice --headless --convert-to ${now}" where LibreOffice is installed, or ask the user to save it as .${now}`);
  }
  return Zip.read(bytes);
}

// ---------- Writing ----------

/** A signature says that nobody changed the file since, and somebody would have to sign again */
function unsigned(file: Package, done: string): void {
  if (file.rels('').some((r) => /^origin$/.test(r.type))) throw new OfficeError(`${done}: it is signed, and a change would break the signature. Ask the user for a copy without it`);
}
/** Whoever protected it in Word or Excel meant that it is not changed without their say */
function unprotected(file: Package, main: string, tracked: boolean): void {
  const settings = file.rels(main).find((r) => r.type === 'settings')?.target;
  const lock = settings ? first(file.tree(settings), 'w:documentProtection') : undefined;
  const on = lock && !/^(0|false|off)$/.test(attr(lock, 'enforcement') ?? '0') ? attr(lock, 'edit') : undefined;
  if (on && on !== 'none' && !(on === 'trackedChanges' && tracked)) throw new OfficeError(on === 'trackedChanges' ? 'was not changed: it allows only tracked changes. Leave out track: false' : 'was not changed: it is protected against changes. Ask the user to stop the protection in Word (Review › Protect Document)');
}

const kindIn = (bytes: Buffer, ext: string, want: 'docx' | 'xlsx', what: string): string => {
  const zip = open(bytes, ext);
  const { kind, main } = openOffice(zip, ext);
  unsigned(new Package(zip), 'cannot be used as a template');
  if (kind !== want) throw new OfficeError(what);
  return main;
};
const named = (images: string[], files: Buffer[]): Given[] => images.map((src, i) => ({ src, bytes: files[i] }));

const written = (x: Edited): OfficeAnswer => ({ bytes: x.bytes, notes: x.notes, unworked: x.open });

function make(ask: Extract<OfficeAsk, { do: 'docx' | 'xlsx' }>, files: Buffer[]): OfficeAnswer {
  if (ask.do === 'docx') {
    const blocks = ask.markdown === undefined ? null : blocksOf(ask.markdown);
    if (!ask.template) return { bytes: newDocx(blocks ?? [], named(ask.images, files), ask, ask.author, ask.date) };
    const main = kindIn(files[0], ask.template, 'docx', 'cannot be used as a template for a Word document: it is another kind of file');
    return fromTemplate(files[0], main, blocks, named(ask.images, files.slice(1)), Object.fromEntries(Object.entries(ask.values).map(([k, v]) => [k, v === null ? '' : String(v)])));
  }
  if (!ask.template) return written(newXlsx(ask.sheets ?? [], ask.title, ask.author, ask.date));
  const main = kindIn(files[0], ask.template, 'xlsx', 'cannot be used as a template for a workbook: it is another kind of file');
  const values = new Map(Object.entries(ask.values).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const left = new Set<string>();
  return { ...written(editXlsx(files[0], main, changesOf(ask.cells ?? []), { values, open: left })), open: [...left] };
}

function edit(ask: Extract<OfficeAsk, { do: 'edit' }>, bytes: Buffer): OfficeAnswer {
  const { kind, main } = openOffice(open(bytes, ask.ext), ask.ext);
  if (kind === 'pptx') throw new OfficeError('was not changed: a PowerPoint file can be read here, not changed');
  if (kind === 'xlsx') {
    if (!ask.cells?.length) throw new OfficeError('was not changed: give cells for an Excel file, as [{"sheet": "Sales", "cell": "B5", "value": 12}]');
    const changes = changesOf(ask.cells);
    unsigned(new Package(Zip.read(bytes)), 'was not changed');
    return { ...written(editXlsx(bytes, main, changes)), ...cellsBefore(bytes, main, changes) };
  }
  if (!ask.edits?.length) throw new OfficeError('was not changed: give edits for a Word document, as [{"old_text": "…", "new_text": "…"}]');
  const file = new Package(Zip.read(bytes));
  unsigned(file, 'was not changed');
  unprotected(file, main, Boolean(ask.track));
  const { places, notes } = editDocument(file, main, ask.edits, ask.track ?? null);
  return { bytes: file.zip.bytes(), places, notes };
}

export function work(ask: OfficeAsk, files: Buffer[]): OfficeAnswer {
  try {
    if (ask.do === 'pictures') return { text: JSON.stringify(imagesOf(blocksOf(ask.markdown))) };
    if (ask.do === 'page') {
      const { html, title } = pageOf(ask.markdown, named(ask.images, files));
      return { text: html, title };
    }
    if (ask.do === 'docx' || ask.do === 'xlsx') return make(ask, files);
    if (ask.do === 'edit') return edit(ask, files[0]);
    if (ask.do === 'read') return read(ask, files[0]);
    if (ask.do === 'about') return about(ask.ext, files[0]);
    if (ask.do === 'image') return image(ask, files[0]);
    if (ask.do === 'preview') return { text: preview(ask.ext, files[0]) };
    return whole(ask, files[0]);
  } catch (err) {
    return { error: err instanceof OfficeError ? err.message : DAMAGED };
  }
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const { json, blobs } = unpack(Buffer.concat(chunks));
  const { bytes, ...answer } = work(json as OfficeAsk, blobs);
  process.stdout.write(pack(answer, bytes ? [bytes] : []), () => process.exit(0));
}

if (require.main === module) void main();
