// Starts the process that takes an office file apart (child.ts), and what a file is by its name and first bytes.

import path from 'node:path';
import { spawn } from 'node:child_process';
import { type OfficeAnswer, type OfficeAsk, pack, unpack } from './child';
import { OfficeError } from './zip';

export const MAX_OFFICE_BYTES = 100 * 1024 * 1024;
const TIMEOUT = 60_000;

const EXTENSIONS = /^\.(doc|docx|docm|dotx|dotm|xls|xlsx|xlsm|xltx|xltm|xlsb|ppt|pptx|pptm|potx|ppsx|odt|ods|odp|pages|numbers|key)$/;
const NEW = /^\.(docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|potx|ppsx)$/;
export const extensionOf = (file: string): string => path.extname(file).toLowerCase();

/** An office file by its name: Word, Excel or PowerPoint of today */
export const isOfficePath = (file: string): boolean => NEW.test(extensionOf(file));

/** The words for one by its name, and what is read of it; null when the name says something else */
export function officeWords(file: string): { what: string; gives: string; saveAs?: string } | null {
  const ext = extensionOf(file);
  const kind = /^\.do[ct]/.test(ext) ? { what: 'a Word document', gives: 'its text', x: '.docx' } : /^\.xl/.test(ext) ? { what: 'an Excel workbook', gives: 'its sheets', x: '.xlsx' } : /^\.p[op][tps]/.test(ext) ? { what: 'a PowerPoint file', gives: 'its slides', x: '.pptx' } : null;
  if (!kind || !EXTENSIONS.test(ext)) return null;
  return { what: kind.what, gives: kind.gives, ...(NEW.test(ext) ? {} : { saveAs: kind.x }) };
}

/** What Word, Excel or PowerPoint wrote starts like this: a zip, or the file system of the old formats */
export function isOffice(file: string, head: Buffer): boolean {
  if (head.length < 8) return false;
  const magic = head.readUInt32BE(0);
  if (magic === 0xd0cf11e0) return true;
  return magic === 0x504b0304 && (EXTENSIONS.test(extensionOf(file)) || head.includes('[Content_Types].xml'));
}

export function officeRun(ask: OfficeAsk, files: Buffer[], signal?: AbortSignal): Promise<OfficeAnswer> {
  return new Promise((resolve, reject) => {
    // Electron's own binary is node here; the process gets nothing else of the environment (keys, tokens)
    const child = spawn(process.execPath, ['--max-old-space-size=1024', path.join(__dirname, 'child.js')], {
      env: { ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: TIMEOUT,
      killSignal: 'SIGKILL',
      signal,
    });
    const out: Buffer[] = [];
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.on('error', reject);
    child.on('close', (_code, killed) => {
      try {
        const { json, blobs } = unpack(Buffer.concat(out));
        resolve({ ...(json as OfficeAnswer), ...(blobs[0] ? { bytes: blobs[0] } : {}) });
      } catch {
        reject(new OfficeError(killed === 'SIGKILL' ? 'took too long to read' : 'could not be read: it is too large or damaged'));
      }
    });
    child.stdin.on('error', () => undefined); // it ended early: 'close' says so
    child.stdin.end(pack(ask, files));
  });
}
