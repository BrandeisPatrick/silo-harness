// Jupyter notebooks (.ipynb) as text: read_file shows the cells and what they printed instead of the JSON they are kept
// in, and edit_file takes a cell's text as it was shown. An edit rewrites that cell's `source` in the file's own text and
// nothing else: the rest of the JSON (outputs, metadata, number formats) stays byte for byte, so a diff shows the edit.

import { isRecord } from '../platform';
import { formatBytes, truncateMiddle } from './types';

/** What one output may take: a cell that printed a whole table is not worth the page it fills */
const MAX_OUTPUT_CHARS = 4000;

export const isNotebookPath = (file: string): boolean => /\.ipynb$/i.test(file);

/** A value of the notebook format that is text, as one string or as a list of lines */
function joined(v: unknown): string {
  if (typeof v === 'string') return v;
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('') : '';
}

// eslint-disable-next-line no-control-regex
const plain = (s: string): string => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\n+$/, '');

function outputText(o: unknown): string {
  if (!isRecord(o)) return '';
  if (o.output_type === 'stream') return plain(joined(o.text));
  if (o.output_type === 'error') return plain(joined(o.traceback) ? (o.traceback as unknown[]).join('\n') : `${String(o.ename ?? 'Error')}: ${String(o.evalue ?? '')}`);
  const data = isRecord(o.data) ? o.data : {};
  const text = plain(joined(data['text/plain']) || joined(data['text/markdown']));
  const others = Object.keys(data).filter((k) => k !== 'text/plain' && k !== 'text/markdown' && (!text || k.startsWith('image/')));
  return [text, ...others.map((k) => `[${k}, ${formatBytes(joined(data[k]).length || JSON.stringify(data[k] ?? '').length)}]`)].filter(Boolean).join('\n');
}

export interface NotebookView {
  /** The cells and their outputs, one after the other */
  text: string;
  cells: number;
}

/** A notebook's cells as text, or null when the file is not a notebook of format 4 (it is then read as the JSON it is) */
export function notebookView(raw: string): NotebookView | null {
  let nb: unknown;
  try {
    nb = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(nb) || !Array.isArray(nb.cells)) return null;
  const parts: string[] = [];
  for (const [i, c] of nb.cells.entries()) {
    if (!isRecord(c)) continue;
    parts.push(`=== cell ${i + 1}, ${String(c.cell_type ?? 'unknown')} ===`);
    const source = joined(c.source);
    if (source) parts.push(source);
    const out = (Array.isArray(c.outputs) ? c.outputs : []).map(outputText).filter(Boolean).join('\n');
    if (out) parts.push(`--- output of cell ${i + 1} ---`, truncateMiddle(out, MAX_OUTPUT_CHARS));
  }
  return { text: parts.join('\n'), cells: nb.cells.length };
}

// ---------- Editing ----------

/** Where a cell's source stands in the file's text */
export interface CellSource {
  /** 1-based, as the view numbers them */
  cell: number;
  text: string;
  start: number;
  end: number;
  /** It has outputs, which an edit leaves as they were */
  hasOutput: boolean;
}

const WS = /[\s]/;

/** Walks JSON text that parses, telling `visit` where each value starts and ends (its path in keys and indexes). */
function walk(raw: string, visit: (path: (string | number)[], start: number, end: number) => void): void {
  let i = 0;
  const skip = () => {
    while (i < raw.length && WS.test(raw[i])) i++;
  };
  const string = (): string => {
    const from = i++;
    while (raw[i] !== '"') i += raw[i] === '\\' ? 2 : 1;
    i++;
    return raw.slice(from, i);
  };
  const value = (path: (string | number)[]): void => {
    skip();
    const start = i;
    if (raw[i] === '"') string();
    else if (raw[i] === '{' || raw[i] === '[') {
      const close = raw[i] === '{' ? '}' : ']';
      i++;
      for (let n = 0; ; n++) {
        skip();
        if (raw[i] === ',') {
          i++;
          skip();
        }
        if (raw[i] === close) break;
        let key: string | number = n;
        if (close === '}') {
          key = JSON.parse(string()) as string;
          skip();
          i++; // the colon
        }
        // Only the cells and their sources matter: a notebook's outputs can be megabytes deep in one string, not in paths
        value([...path, key]);
      }
      i++;
    } else while (i < raw.length && !/[,\]}\s]/.test(raw[i])) i++;
    visit(path, start, i);
  };
  value([]);
}

/** Every cell's source with its place in the file; null when the file is not a notebook of format 4 */
export function cellSources(raw: string): CellSource[] | null {
  const view = notebookView(raw);
  if (!view) return null;
  const cells = (JSON.parse(raw) as { cells: unknown[] }).cells;
  const out: CellSource[] = [];
  walk(raw, (path, start, end) => {
    if (path.length !== 3 || path[0] !== 'cells' || path[2] !== 'source') return;
    const n = path[1] as number;
    const c = cells[n];
    out.push({ cell: n + 1, text: joined(isRecord(c) ? c.source : ''), start, end, hasOutput: isRecord(c) && Array.isArray(c.outputs) && c.outputs.length > 0 });
  });
  return out;
}

/** The file's text with new sources for some of its cells, each written the way the file writes its own (one string, or a list of lines) */
export function withSources(raw: string, changed: { at: CellSource; text: string }[]): string {
  let out = raw;
  for (const { at, text } of [...changed].sort((a, b) => b.at.start - a.at.start)) {
    const was = raw.slice(at.start, at.end);
    out = out.slice(0, at.start) + (was.startsWith('"') ? JSON.stringify(text) : listOfLines(text, was, raw, at.start)) + out.slice(at.end);
  }
  return out;
}

function listOfLines(text: string, was: string, raw: string, start: number): string {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (!lines.length) return '[]';
  // The indent of the list's own lines, or for an empty one what the file uses: one step more than the line it is on
  const own = /^\[(\s*)"/.exec(was)?.[1];
  const lineStart = raw.lastIndexOf('\n', start) + 1;
  const outer = /^[ \t]*/.exec(raw.slice(lineStart))?.[0] ?? '';
  const inner = own ?? (raw.includes('\n') ? `\n${outer} ` : '');
  const close = own === undefined ? (inner ? `\n${outer}` : '') : (/"(\s*)\]$/.exec(was)?.[1] ?? '');
  return `[${inner}${lines.map((l) => JSON.stringify(l)).join(`,${inner || ' '}`)}${close}]`;
}
