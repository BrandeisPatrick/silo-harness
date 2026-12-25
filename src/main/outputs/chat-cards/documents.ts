// Documents the agent wrote, opened from their card in the chat. Markdown and plain text are shown in the artifact
// viewer through artifact://view/_doc/<token>/<name> (artifacts.ts serves it), and so is what is in a Word, Excel,
// PowerPoint or CSV file (office/preview.ts); an HTML file is opened as itself (file:), so the pages and pictures beside
// it load too; a PDF goes to the Mac's default app. The tokens live in
// memory and name only files a card asked for; every request reads the file again. No Electron here.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { extensionOf, isOfficePath, officeRun } from '../../office';

export type DocumentKind = 'markdown' | 'text' | 'html' | 'pdf' | 'office';

const KINDS: Record<string, DocumentKind> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.mdx': 'markdown',
  '.txt': 'text',
  '.text': 'text',
  '.html': 'html',
  '.htm': 'html',
  '.pdf': 'pdf',
  '.csv': 'office',
  '.tsv': 'office',
};

/** Larger files are opened with the default app instead of the viewer */
const MAX_VIEWER_BYTES = 4 * 1024 * 1024;
const MAX_OFFICE_BYTES = 40 * 1024 * 1024;

/** A document's kind by its extension, or null for a file that is not one. */
export function documentKind(file: string): DocumentKind | null {
  return KINDS[path.extname(String(file ?? '')).toLowerCase()] ?? (isOfficePath(String(file ?? '')) ? 'office' : null);
}

/** Whether the viewer takes the file: one of its kinds, and not too large for it */
export function inViewer(file: string): boolean {
  const kind = documentKind(file);
  if (kind !== 'markdown' && kind !== 'text' && kind !== 'office') return false;
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size <= (kind === 'office' ? MAX_OFFICE_BYTES : MAX_VIEWER_BYTES);
  } catch {
    return false;
  }
}

let last: { of: string; html: Promise<string> } | undefined;
/** What is in an office file, as HTML; made once for the card's click and the page it opens. Rejects when the file cannot be read */
export function officePreview(file: string): Promise<string> {
  const st = fs.statSync(file);
  const of = `${file}\n${st.size} ${st.mtimeMs}`;
  if (last?.of !== of) {
    const html = officeRun({ do: 'preview', ext: extensionOf(file).slice(1) }, [fs.readFileSync(file)]).then((a) => {
      if (a.error !== undefined) throw new Error(`${path.basename(file)} ${a.error}`);
      return a.text ?? '';
    });
    html.catch(() => undefined);
    last = { of, html };
  }
  return last.html;
}

const byToken = new Map<string, string>();
const tokenByPath = new Map<string, string>();

/** The URL path (after artifact://view/) of the viewer for a file it takes; the same file keeps its URL. */
export function documentViewerPath(file: string): string {
  let token = tokenByPath.get(file);
  if (!token) {
    token = randomBytes(12).toString('hex');
    byToken.set(token, file);
    tokenByPath.set(file, token);
  }
  return `_doc/${token}/${encodeURIComponent(path.basename(file))}`;
}

/** The file behind a viewer token, while the viewer still takes it. */
export function documentFile(token: string): string | null {
  const file = byToken.get(token);
  return file && inViewer(file) ? file : null;
}

/** The document's title for the viewer: a Markdown file's first heading, else its file name. */
export function documentTitle(file: string, source: string): string {
  if (documentKind(file) === 'markdown') {
    const m = /^\s{0,3}#{1,2}\s+(.+?)\s*#*\s*$/m.exec(source.slice(0, 4000));
    if (m) return m[1].trim();
  }
  return path.basename(file);
}
