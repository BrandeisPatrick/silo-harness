// Word, Excel and PowerPoint files, and tables in text files, for read_file. The work is done in a process of its own
// (office/child.ts); here is what a call asks of it, and the words around what comes back.

import path from 'node:path';
import { csvText, extensionOf, MAX_OFFICE_BYTES, type OfficeAnswer, type OfficeAsk, officeRun, type Shown } from '../office';
import { formatBytes, type ToolContext, type ToolResult } from './types';

/** Text of one call: under what the model is sent of a result (MODEL_RESULT_CHARS), so that the note at its end arrives */
const ROOM = 26_000;
/** What a model takes of a picture */
const MAX_IMAGE = 3_700_000;

export const isCsvPath = (file: string): boolean => /^\.(csv|tsv)$/.test(extensionOf(file));
export const wantsCells = (args: Record<string, unknown>): boolean => typeof args.range === 'string' && args.range.trim() !== '';
/** A table's text as its lines are, in whatever letters Excel wrote it */
export const tableOf = csvText;

/** What the process says of a file; what is wrong with it as an Error that names it */
export async function askOffice(file: string, ask: OfficeAsk, files: Buffer[], signal?: AbortSignal): Promise<OfficeAnswer> {
  const large = files.find((b) => b.length > MAX_OFFICE_BYTES);
  if (large) throw new Error(`${file} is ${formatBytes(large.length)}; ${formatBytes(MAX_OFFICE_BYTES)} is the most that is read.`);
  let a: OfficeAnswer;
  try {
    a = await officeRun(ask, files, signal);
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new Error(`${file} ${(err as Error).message}.`);
  }
  if (a.error) throw new Error(`${file} ${a.error}.`);
  return a;
}

const given = (v: unknown): string | undefined => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim());

export async function officeText(file: string, bytes: Buffer, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; shown: Shown[] }> {
  const ask: OfficeAsk = { do: 'read', ext: extensionOf(file).slice(1), room: ROOM, sheet: given(args.sheet), range: given(args.range), pages: given(args.pages), offset: Number(args.offset) || undefined };
  const { text = '', shown = [] } = await askOffice(file, ask, [bytes], signal);
  return { text, shown };
}

export async function officeImage(file: string, bytes: Buffer, image: number, ctx: ToolContext): Promise<ToolResult> {
  const a = await askOffice(file, { do: 'image', ext: extensionOf(file).slice(1), image }, [bytes], ctx.signal);
  const size = a.bytes?.length ?? 0;
  if (!a.bytes || size > MAX_IMAGE) throw new Error(`Image ${image} of ${file} is too large to show (${formatBytes(size)}).`);
  const seen = ctx.config?.sendScreenshotsToModel ? '' : '\nThe user sees it here. You are not sent it: that needs "Send browser screenshots" in Settings and a model with vision.';
  return { content: `Image ${image} of ${path.basename(file)}${a.text ? `: ${a.text}` : ''} (${a.mime}, ${formatBytes(size)})${seen}`, image: `data:${a.mime};base64,${a.bytes.toString('base64')}` };
}
