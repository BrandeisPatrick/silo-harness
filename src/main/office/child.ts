// The process that works on one office file (run.ts starts it): what to do and the files' bytes come on standard input,
// the answer goes out on standard output. Such a file is a stranger's data, so it is taken apart here, away from the
// app: with a memory limit, a time limit, none of the app's environment and no word of where the file is.

import { linesOfCsv, readCsv } from './csv';
import { readDocx } from './docx-read';
import { openOffice, pictureType, plural } from './parts';
import { readPptx } from './pptx-read';
import { linesOfXlsx, previewXlsx, readXlsx } from './xlsx-read';
import { DAMAGED, OfficeError, Zip } from './zip';

export type OfficeAsk =
  /** Its text for the model, as much as fits in `room` characters. `offset`: a document's first line, `pages`: slides */
  | { do: 'read'; ext: string; room: number; offset?: number; sheet?: string; range?: string; pages?: string }
  /** All of its text, to compare two versions of it */
  | { do: 'text'; ext: string; room: number }
  /** The same as Markdown, for the user to look at */
  | { do: 'preview'; ext: string; room: number }
  /** One of its pictures */
  | { do: 'image'; ext: string; image: number };

export interface OfficeAnswer {
  /** Why not, in words that go on after the file's name */
  error?: string;
  text?: string;
  /** Of the picture in `bytes` */
  mime?: string;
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

function read(ask: Extract<OfficeAsk, { do: 'read' }>, bytes: Buffer): string {
  const { room } = ask;
  if (ask.ext === 'csv' || ask.ext === 'tsv') return readCsv(bytes, ask.ext, ask.range, room);
  const zip = open(bytes, ask.ext);
  const { kind, main } = openOffice(zip, ask.ext);
  if (kind === 'docx') {
    const d = readDocx(zip, main);
    const from = Math.max(1, ask.offset ?? 1);
    const { out, to } = fit(d.lines, from, room);
    if (from > 1 && from > d.lines.length) throw new OfficeError(`has ${plural(d.lines.length, 'line')} of text; there is no line ${from}`);
    const head = heads(`Word document: ${d.lines.length ? `lines ${from}-${to} of ${d.lines.length}` : 'no text'}`, from === 1 ? [...d.head.filter((l) => !/^\d+ images?\.$/.test(l)), pictureHint(d.pictures.list.length)].filter(Boolean) : []);
    return [...head, ...out, ...(to < d.lines.length ? [`…(continue with offset=${to + 1})`] : [])].join('\n');
  }
  if (kind === 'xlsx') {
    const x = readXlsx(zip, main, ask);
    const [title, ...more] = x.head;
    const all = title && /^\d+ sheet/.test(title) ? [title, ...more] : more;
    const about = x.head.length ? heads(`Excel workbook: ${all[0]}`, [title === all[0] ? '' : title, ...all.slice(1), pictureHint(x.pictures.list.length)].filter(Boolean)) : [];
    return [...about, ...x.lines].join('\n');
  }
  const p = readPptx(zip, main);
  if (!p.slides.length) return '[PowerPoint: no slides]';
  const { first, last } = slidesOf(ask.pages, p.slides.length);
  const { out, to } = fit(p.slides.slice(0, last).map((s, i) => `--- slide ${i + 1} ---\n${s || '(nothing with text on it)'}`), first, room);
  const head = heads(`PowerPoint: ${first === to ? `slide ${first}` : `slides ${first}-${to}`} of ${p.slides.length}`, first === 1 ? [...p.head.filter((l) => !/^\d+ images?\.$/.test(l)), pictureHint(p.pictures.list.length)].filter(Boolean) : []);
  return [...head, ...out, ...(to < last ? [`…(continue with pages="${to + 1}-${last}")`] : [])].join('\n');
}

/** Everything in it, a line each */
function whole(ask: Extract<OfficeAsk, { do: 'text' | 'preview' }>, bytes: Buffer): string {
  if (ask.ext === 'csv' || ask.ext === 'tsv') return linesOfCsv(bytes, ask.ext);
  const zip = open(bytes, ask.ext);
  const { kind, main } = openOffice(zip, ask.ext);
  const preview = ask.do === 'preview';
  if (kind === 'xlsx') return (preview ? previewXlsx(zip, main, { rows: 200, columns: 30 }) : linesOfXlsx(zip, main, ask.room)).join('\n');
  if (kind === 'pptx') return readPptx(zip, main).slides.map((s, i) => (preview ? `## Slide ${i + 1}\n\n${s.replace(/^# (.*)$/m, '**$1**\n')}\n` : `--- slide ${i + 1} ---\n${s}`)).join('\n').slice(0, ask.room);
  const d = readDocx(zip, main);
  const edges = d.head.filter((l) => /^(Header|Footer): /.test(l)).map((l) => `[${l}]`);
  if (!preview) return [...edges, ...d.lines].join('\n').slice(0, ask.room);
  // In Markdown a paragraph ends with a blank line, but for the lines of one list or one table
  const same = (l: string) => (/^\s*(- |\d+[.)] )/.test(l) ? 'list' : l.startsWith('|') ? 'table' : '');
  return d.lines.map((l, i) => (i && !(same(l) && same(l) === same(d.lines[i - 1])) ? `\n${l}` : l)).join('\n').slice(0, ask.room);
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

export function work(ask: OfficeAsk, files: Buffer[]): OfficeAnswer {
  try {
    if (ask.do === 'read') return { text: read(ask, files[0]) };
    if (ask.do === 'image') return image(ask, files[0]);
    return { text: whole(ask, files[0]) };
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
