// A PDF's text for read_file, page by page. The parsing runs in a process of its own (pdf-child.ts).

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { Shown } from '../office';
import { formatBytes } from './types';
import { PDF_ANSWER, type PdfAnswer } from './pdf-child';

const MAX_BYTES = 100 * 1024 * 1024;
const TIMEOUT = 60_000;
/** Text of one call: under what the model is sent of a result (MODEL_RESULT_CHARS), so that the note at its end arrives */
const ROOM = 26_000;

/** "3", "5-12", "5-" → its first and last page (0: to the end); an error for anything else */
export function pageRange(pages: unknown): { first: number; last: number } {
  const s = String(pages ?? '').trim();
  if (!s) return { first: 1, last: 0 };
  const m = /^(\d+)(?:\s*[-–]\s*(\d*))?$/.exec(s);
  const first = m ? Number(m[1]) : 0;
  const last = !m ? 0 : m[2] === undefined ? first : Number(m[2] || 0);
  if (!first || (m?.[2] && last < first)) throw new Error(`pages must be a page or a range, as "3" or "5-12", not "${s}".`);
  return { first, last };
}

function parse(bytes: Buffer, first: number, last: number, signal?: AbortSignal): Promise<PdfAnswer> {
  return new Promise((resolve, reject) => {
    // Electron's own binary is node here; the PDF's process gets nothing else of the environment (keys, tokens)
    const child = spawn(process.execPath, ['--max-old-space-size=1024', path.join(__dirname, 'pdf-child.js'), String(first), String(last), String(ROOM)], {
      env: { ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: TIMEOUT,
      killSignal: 'SIGKILL',
      signal,
    });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (out += s));
    child.on('error', reject);
    child.on('close', (_code, killed) => {
      const at = out.lastIndexOf(PDF_ANSWER);
      if (at >= 0) return resolve(JSON.parse(out.slice(at + PDF_ANSWER.length)) as PdfAnswer);
      reject(new Error(killed ? 'the PDF took too long to read' : 'the PDF could not be read'));
    });
    child.stdin.on('error', () => undefined); // it ended early: 'close' says so
    child.stdin.end(bytes);
  });
}

/** The text of a PDF's pages with a mark before each, as many as fit, and where to go on; and which pages these are */
export async function readPdf(file: string, pages: unknown, signal?: AbortSignal): Promise<{ text: string; shown: Shown[]; data: Buffer }> {
  const { first, last } = pageRange(pages);
  const { size } = await fs.stat(file);
  if (size > MAX_BYTES) throw new Error(`${file} is a PDF of ${formatBytes(size)}; ${formatBytes(MAX_BYTES)} is the most that is read.`);
  const data = await fs.readFile(file);
  const a = await parse(data, first, last, signal);
  if (a.error === 'password') throw new Error(`${file} is a PDF locked with a password. Ask the user for a copy without one.`);
  if (a.error) throw new Error(`${file} is not a PDF that can be read (it may be damaged).`);
  if (first > a.total) throw new Error(`${file} has ${a.total} page${a.total === 1 ? '' : 's'}; there is no page ${first}.`);
  const to = first + a.pages.length - 1;
  const wanted = last ? Math.min(last, a.total) : a.total;
  const head = `[PDF: ${first === to ? `page ${first}` : `pages ${first}-${to}`} of ${a.total}]`;
  const body = a.pages.map((t, i) => `--- page ${first + i} ---\n${t.trim() ? (t.length > ROOM ? `${t.slice(0, ROOM)}\n…(the rest of this page is left out)` : t) : '(no text on this page: a picture or a scan)'}`).join('\n');
  const empty = a.pages.every((t) => !t.trim()) ? '\n[None of these pages has text: this looks like a scan, and reading it needs text recognition (OCR).]' : '';
  const cut = a.pages.findIndex((t) => t.length > ROOM);
  return { text: `${head}\n${body}${empty}${to < wanted ? `\n…(continue with pages="${to + 1}-${wanted}")` : ''}`, shown: [{ name: '', from: first, to: cut < 0 ? to : first + cut - 1, of: a.total }], data };
}
