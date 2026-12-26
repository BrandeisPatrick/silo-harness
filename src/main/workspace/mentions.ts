// @-mentions: an "@path" token in a user message names a file or folder of the session's folders; its contents
// (or listing) are appended to the message as a <file> block so the model sees it with the request, as in
// Claude Code. Only paths inside those folders are expanded; anything else stays plain text.
// The transcript shows the original text: sessions.ts strips the blocks again for display.

import fs from 'node:fs';
import path from 'node:path';
import { officeWords } from '../office';
import { isSecretPath, leadsToSecret, type ReadRules, realPath, type RuleVerdict } from '../permissions';
import { formatBytes, isNotebookPath, leftOutNote, notebookView } from '../tools';

/** Every <file …>…</file> block appended to a user message (for display stripping) */
export const FILE_BLOCK_RE = /\n*<file path="[^"]*"(?: note="[^"]*")?>\n?[\s\S]*?<\/file>/g;
const FILE_OPEN_RE = /<file path="([^"]*)"/g;
/** "@" at the start or after whitespace or an opening bracket, then a quoted path or a bare token */
const MENTION_RE = /(^|[\s(,;])@(?:"([^"\n]+)"|([^\s@"'`<>()[\]{}]+))/g;
const MAX_FILE_CHARS = 12_000;
const MAX_TOTAL_CHARS = 40_000;
const MAX_FILE_BYTES = 512 * 1024;
/** A notebook is mostly pictures, which are left out */
const MAX_NOTEBOOK_BYTES = 20 * 1024 * 1024;
const MAX_DIR_ENTRIES = 200;

export interface MentionResult {
  /** The text with the file blocks appended (unchanged when nothing resolved) */
  content: string;
  /** The paths as the user wrote them, in order, that resolved inside the session's folders */
  mentions: string[];
  /** The files whose whole text went into the message (absolute paths) */
  whole: string[];
  /** All whose text did, as they were read; `part`: only so much of it */
  given: { file: string; data: Buffer; part?: string }[];
}

/** The tokens the user typed, with trailing punctuation dropped ("@src/a.ts," → "src/a.ts"). */
export function findMentions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    let p = m[2] ?? m[3] ?? '';
    if (!m[2]) p = p.replace(/[.,;:!?]+$/, '');
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** Paths named by the <file> blocks of a stored message, for the transcript. */
export function mentionedPaths(content: string): string[] {
  const out: string[] = [];
  for (const m of content.matchAll(FILE_OPEN_RE)) {
    const p = m[1].replace(/&quot;/g, '"');
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

function isText(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

function attr(s: string): string {
  return s.replace(/"/g, '&quot;');
}

/** True when `abs` is one of the folders or inside it (both resolved; symlinks not followed). */
function insideAny(abs: string, folders: readonly string[]): boolean {
  return folders.map((f) => path.resolve(f)).some((root) => abs === root || abs.startsWith(root + path.sep));
}

/** Why a file or folder that a rule for Read names does not go with the message */
const closedNote = (v: RuleVerdict): string => (v.list === 'deny' ? `not inlined: closed by the rule ${v.rule}` : `not inlined: the rule ${v.rule} asks first; read_file asks the user`);

/**
 * Expands the mentions of a message: paths from the working directory, in it or in another of the session's `folders`.
 * Unknown or outside paths are left alone. `rules`: what the rules for Read close stays out of the message (it may be the
 * agent's own: what it tells a sub-session), and is not named in a folder's listing.
 */
export function expandMentions(text: string, cwd: string, folders: readonly string[] = [], rules: ReadRules | null = null): MentionResult {
  const tokens = findMentions(text);
  if (!tokens.length) return { content: text, mentions: [], whole: [], given: [] };
  const blocks: string[] = [];
  const mentions: string[] = [];
  const whole: string[] = [];
  const given: MentionResult['given'] = [];
  let total = 0;
  for (const token of tokens) {
    if (path.isAbsolute(token) || token.startsWith('~')) continue;
    const abs = path.resolve(cwd, token);
    if (!insideAny(abs, [cwd, ...folders])) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    mentions.push(token);
    const label = attr(token);
    if (total >= MAX_TOTAL_CHARS) {
      blocks.push(`<file path="${label}" note="not inlined: the message already carries ${Math.round(MAX_TOTAL_CHARS / 1000)}k characters of files; use read_file">\n</file>`);
      continue;
    }
    const closed = rules?.of(abs, realPath(abs));
    if (closed) {
      blocks.push(`<file path="${label}" note="${attr(closedNote(closed))}">\n</file>`);
      continue;
    }
    if (st.isDirectory()) {
      let listing = '';
      const left = { files: 0, folders: 0, asks: [] as string[] };
      const open = (d: fs.Dirent): boolean => {
        const p = path.join(abs, d.name);
        const v = rules?.of(p, d.isSymbolicLink() ? realPath(p) : p);
        if (v?.list === 'ask') left.asks.push(`${path.relative(cwd, p)}${d.isDirectory() ? '/' : ''}`);
        else if (v) left[d.isDirectory() ? 'folders' : 'files']++;
        return !v;
      };
      try {
        const names = fs
          .readdirSync(abs, { withFileTypes: true })
          .filter((d) => d.name !== '.DS_Store' && open(d))
          .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
          .map((d) => (d.isDirectory() ? `${d.name}/` : d.name));
        listing = names.slice(0, MAX_DIR_ENTRIES).join('\n') + (names.length > MAX_DIR_ENTRIES ? `\n… ${names.length - MAX_DIR_ENTRIES} more entries` : '');
      } catch {
        listing = '(could not list)';
      }
      listing = [listing, leftOutNote(left)].filter(Boolean).join('\n');
      total += listing.length;
      blocks.push(`<file path="${label}" note="folder listing">\n${listing}\n</file>`);
      continue;
    }
    if (!st.isFile()) {
      mentions.pop();
      continue;
    }
    // The user named docs/notes.md, not the key the link leads to (one named by its own path is theirs to send)
    if (!isSecretPath(abs) && leadsToSecret(abs)) {
      blocks.push(`<file path="${label}" note="not inlined: a link to a file that may hold keys; read_file asks the user first">\n</file>`);
      continue;
    }
    if (/\.pdf$/i.test(abs)) {
      blocks.push(`<file path="${label}" note="a PDF, ${formatBytes(st.size)}: read_file gives its text">\n</file>`);
      continue;
    }
    const office = officeWords(abs);
    if (office) {
      const how = office.saveAs ? `an older format that is not read here; ask the user to save it as ${office.saveAs}` : `read_file gives ${office.gives}`;
      blocks.push(`<file path="${label}" note="${office.what}, ${formatBytes(st.size)}: ${how}">\n</file>`);
      continue;
    }
    if (st.size > (isNotebookPath(abs) ? MAX_NOTEBOOK_BYTES : MAX_FILE_BYTES)) {
      blocks.push(`<file path="${label}" note="not inlined: ${Math.round(st.size / 1024)} KB; use read_file for the parts you need">\n</file>`);
      continue;
    }
    let buf: Buffer;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      blocks.push(`<file path="${label}" note="could not be read">\n</file>`);
      continue;
    }
    if (!isText(buf)) {
      blocks.push(`<file path="${label}" note="binary, ${Math.round(st.size / 1024)} KB">\n</file>`);
      continue;
    }
    const raw = buf.toString('utf8');
    const cells = isNotebookPath(abs) ? notebookView(raw)?.text : undefined;
    let body = cells ?? raw;
    const room = Math.min(MAX_FILE_CHARS, MAX_TOTAL_CHARS - total);
    let note = '';
    if (body.length > room) {
      const cut = body.length - room;
      body = body.slice(0, room);
      note = ` note="first ${room} characters; ${cut} more not shown, use read_file for the rest"`;
    }
    // A notebook's cells are not all of its file
    if (!note && cells === undefined) whole.push(abs);
    given.push({ file: abs, data: buf, ...(note ? { part: `the first ${room} characters` } : {}) });
    total += body.length;
    blocks.push(`<file path="${label}"${note}>\n${body.replace(/<\/file>/g, '<\\/file>')}\n</file>`);
  }
  if (!blocks.length) return { content: text, mentions: [], whole: [], given: [] };
  return { content: `${text}\n\n${blocks.join('\n\n')}`, mentions, whole, given };
}
