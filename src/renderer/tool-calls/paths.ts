import { homeDir, machineOf, tilde } from '../home.js';
import type { Args } from './labels.js';

// ---------- Known file contents (for real line numbers in edit diffs) ----------

export const files = new Map<string, string>();
let cwd = '';
/** The session works on another machine: paths are as they are there (the main process knows which), and what ~ is there is not known here */
let away = false;

export function setToolCwd(dir: string): void {
  const there = machineOf(dir);
  away = there !== null;
  cwd = (there?.dir ?? dir).replace(/\/+$/, '');
}
/** Drops one file's cached content (e.g. after it was reverted on disk). */
export function forgetFile(path: string): void {
  files.delete(fileKey(path));
}
/** The working directory and its /private twin (macOS resolves /tmp and /var through /private). */
function cwdVariants(): string[] {
  if (!cwd) return [];
  const v = [cwd];
  if (cwd.startsWith('/private/')) v.push(cwd.slice('/private'.length));
  else if (/^\/(tmp|var|etc)\//.test(cwd)) v.push('/private' + cwd);
  return v;
}

/** A path for display: relative to the working directory, ~ for home, middle-truncated past `max` with the file name kept. */
export function displayPath(p: string, max = 56): string {
  let s = (p ?? '').trim();
  if (!s) return '';
  for (const c of cwdVariants()) {
    if (s === c) return '.';
    if (s.startsWith(c + '/')) {
      s = s.slice(c.length + 1);
      break;
    }
  }
  s = tilde(s);
  if (s.length <= max) return s;
  const parts = s.split('/');
  if (parts.length <= 2) return '…' + s.slice(-(max - 1));
  let tail = parts[parts.length - 1];
  let i = parts.length - 2;
  while (i > 0 && tail.length + parts[i].length + 1 <= max - 4) {
    tail = `${parts[i]}/${tail}`;
    i--;
  }
  return `${parts[0]}/…/${tail}`;
}

/** Shortens absolute working-directory paths inside tool output for display (the model still sees the full text). */
export function stripCwd(text: string): string {
  let t = text;
  for (const c of cwdVariants()) t = t.split(c + '/').join('');
  return t;
}

// ---------- Paths that open in the editor ----------

/**
 * A tool's path argument as an absolute path, resolved the way the main process does it: "~" is the home folder,
 * relative paths start at the working directory, "." and ".." are folded. '' when that cannot be told here (no
 * working directory yet, or "~" while the working directory is outside the home folder).
 */
export function absolutePath(p: string, base = cwd): string {
  let s = String(p ?? '').trim();
  if (!s) return '';
  if (s === '~' || s.startsWith('~/')) {
    const home = away ? '' : homeDir(base);
    if (!home) return '';
    s = home + s.slice(1);
  } else if (!s.startsWith('/')) {
    if (!base) return '';
    s = `${base}/${s}`;
  }
  const out: string[] = [];
  for (const part of s.split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return '/' + out.join('/');
}

/** Rows whose argument is a file or folder: the path in the row opens it */
export const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'write_document', 'edit_document', 'list_directory']);

/**
 * Makes a path shown in a tool row or an approval card a link-like button (.path-link) that opens it with the
 * system's editor; renderer.ts handles the click. `el` is replaced by a <button> with its classes and content, or
 * stays as it is when the path cannot be resolved. Returns the element that is in the DOM now.
 */
export function linkPath(el: HTMLElement | null, rawPath: string): HTMLElement | null {
  const abs = absolutePath(rawPath);
  if (!el || !el.parentNode || !abs) return el;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `${el.className} path-link`;
  btn.title = 'Open in editor';
  btn.dataset.path = abs;
  btn.append(...el.childNodes);
  el.replaceWith(btn);
  return btn;
}

export function fileKey(p: string): string {
  const path = p.trim();
  let k = (machineOf(path)?.dir ?? path).replace(/^\.\//, '');
  if (cwd && k.startsWith(cwd + '/')) k = k.slice(cwd.length + 1);
  return k;
}
/** 1-based line where `snippet` starts in the cached file, if the file is known and the snippet occurs in it. */
export function startLine(path: string, snippet: string): number | undefined {
  const content = files.get(fileKey(path));
  if (content === undefined || !snippet) return undefined;
  const at = content.indexOf(snippet);
  if (at < 0) return undefined;
  return content.slice(0, at).split('\n').length;
}

export const READ_LINE = /^\s*(\d+)\| ?(.*)$/;
/** What read_file read of a PDF or an office file, by its first line ("[PDF: pages 1-3 of 12]"): "pages 1–3 of 12"; null for any other file */
export function documentRead(result: string): string | null {
  const m = /^\[(?:(?:PDF|PowerPoint|Word document): ((?:page|slide|line)s? [\d-]+ of \d+)|Excel workbook: (\d+ sheets?)|(?:CSV|TSV) table: (\d+ rows))|^--- sheet "([^"]*)"[^:]*:(?:.*, read (\S+))?/.exec(result);
  if (!m) return /^Image \d+(?= of .* \(image\/)/.exec(result)?.[0].toLowerCase() ?? null;
  const range = (m[5] ?? '').replace(/[;:]$/, '');
  return m[1]?.replace('-', '–') ?? m[2] ?? m[3] ?? [m[4], range].filter(Boolean).join(' ');
}

export function rememberRead(path: string, result: string, args: Args): void {
  if (Number(args.offset) > 1 || /\n…\(\d+ lines total/.test(result) || /…\[truncated \d+ more characters\]$/.test(result)) return;
  const lines = result.split('\n');
  const text: string[] = [];
  for (const l of lines) {
    const m = READ_LINE.exec(l);
    if (!m) return;
    text.push(m[2]);
  }
  files.set(fileKey(path), text.join('\n'));
}
