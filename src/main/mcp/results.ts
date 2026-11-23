import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { formatBytes, type ToolResult } from '../tools';
import { scrub } from '../platform';

const MAX_DETAIL = 2000;
/** A text result longer than this is written to a file; the model gets its start and end and the path */
export const SPILL_OVER_CHARS = 100_000;
export const SPILL_HEAD_CHARS = 60_000;
export const SPILL_TAIL_CHARS = 10_000;
const SPILL_MAX_AGE_MS = 24 * 3600_000;

/** The longest server name an MCP group keeps (mcp:<name>) */
export const MAX_GROUP_NAME = 48;

export function sanitizeName(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** A tool's `title`, else `annotations.title`: one line, at most 64 characters, for the interface only. */
export function toolTitle(t: { title?: unknown; annotations?: { title?: unknown } }): string {
  const raw = typeof t.title === 'string' && t.title.trim() ? t.title : typeof t.annotations?.title === 'string' ? t.annotations.title : '';
  const line = raw.replace(/\s+/g, ' ').trim();
  return line.length > 64 ? `${line.slice(0, 63)}…` : line;
}

/** JSON of a tool's arguments for the approval card, pretty and bounded. */
export function approvalDetail(args: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(args ?? {}, null, 2);
  } catch {
    text = String(args);
  }
  return text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL) + '\n…' : text;
}

export interface CallResult {
  content?: unknown;
  isError?: boolean;
  structuredContent?: unknown;
}

/** Maps a tool result's content blocks onto text (and the first image) for the model. */
export function contentToResult(res: CallResult): ToolResult {
  const texts: string[] = [];
  let image: string | undefined;
  const blocks = Array.isArray(res.content) ? (res.content as Record<string, unknown>[]) : [];
  for (const part of blocks) {
    switch (part.type) {
      case 'text':
        texts.push(String(part.text ?? ''));
        break;
      case 'image': {
        const mime = String(part.mimeType || 'image/png');
        const data = String(part.data ?? '');
        if (!image && /^image\//.test(mime)) image = `data:${mime};base64,${data}`;
        texts.push(`[image: ${mime}, ${formatBytes(Math.floor((data.length * 3) / 4))}${image?.endsWith(data) ? ', shown to the user' : ''}]`);
        break;
      }
      case 'audio':
        texts.push(`[audio: ${String(part.mimeType || 'audio')}, ${formatBytes(Math.floor((String(part.data ?? '').length * 3) / 4))}, not played]`);
        break;
      case 'resource': {
        const r = (part.resource ?? {}) as Record<string, unknown>;
        const uri = typeof r.uri === 'string' ? r.uri : '';
        if (typeof r.text === 'string') texts.push(uri ? `[resource ${uri}]\n${r.text}` : r.text);
        else texts.push(`[resource ${uri || '(no uri)'}: ${String(r.mimeType || 'binary')}, ${formatBytes(Math.floor((String(r.blob ?? '').length * 3) / 4))}]`);
        break;
      }
      case 'resource_link':
        texts.push(`[resource link: ${String(part.uri ?? '')}${part.name ? ` (${String(part.name)})` : ''}${part.description ? ` — ${String(part.description)}` : ''}]`);
        break;
      default:
        texts.push(`[${String(part.type ?? 'content')} block]`);
    }
  }
  if (!texts.length && res.structuredContent !== undefined) texts.push(JSON.stringify(res.structuredContent, null, 2));
  let content = texts.join('\n').trim();
  if (res.isError) content = `Error: ${content || 'the tool reported an error'}`;
  if (!content) content = image ? '[image returned]' : '(no output)';
  return image ? { content, image } : { content };
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      const m = /spawn (\S+) ENOENT/.exec(err.message);
      return `Command not found${m ? `: ${m[1]}` : ''}. Check that it is installed and on your PATH.`;
    }
    return scrub(err.message || String(err));
  }
  return scrub(String(err));
}

/**
 * Why a connection failed, for the row (never the model): an HTTP status said as a number. The SDK's "Streamable HTTP
 * error: Error POSTing to endpoint: forbidden" says it only in words.
 */
export function connectErrorText(err: unknown): string {
  const status = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  if (!(err instanceof Error) || typeof status !== 'number' || status < 400 || status >= 600) return errorText(err);
  return scrub(`HTTP ${status}: ${(err.message || '').replace(/^Streamable HTTP error:\s*(Error POSTing to endpoint:\s*)?/i, '')}`.trim());
}

export const firstLine = (s: string): string => s.trim().split('\n')[0] ?? '';

/** A network failure or a lost session: what reconnecting can fix. */
export function isConnectionLoss(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: unknown; code?: unknown; cause?: { code?: unknown; message?: unknown } };
  if (e.code === 404) return true; // streamable HTTP: the server no longer knows the session (it restarted)
  const text = `${String(e.message ?? '')} ${String(e.cause?.code ?? '')} ${String(e.cause?.message ?? '')}`;
  return /fetch failed|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|socket hang up|other side closed|terminated|SSE stream disconnected|Failed to reconnect|Maximum reconnection attempts|SSE error/i.test(text);
}

/**
 * The answers the MCP spec's backwards-compatibility section names for a server that only speaks the older HTTP+SSE
 * transport: a 4xx to the streamable POST, such as 400, 404 or 405. Never 401 or 403: those are about credentials, and
 * trying SSE would only hide the real answer.
 */
export function isOldServerAnswer(err: unknown): boolean {
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  return code === 400 || code === 404 || code === 405;
}

export function isTimeout(err: unknown): boolean {
  return err instanceof McpError && err.code === ErrorCode.RequestTimeout;
}

export function formatMs(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`;
}

/** A path segment from a name: no separators, no leading dots. */
function safeSegment(s: string): string {
  return s.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_').slice(0, 80) || '_';
}

/**
 * A text result over SPILL_OVER_CHARS: the whole text goes to a file (mode 0600, in a 0700 folder per session) and the
 * model gets its first SPILL_HEAD_CHARS and last SPILL_TAIL_CHARS, how much was left out and the file's path.
 * Images and other parts are unchanged.
 */
export function spillResult(result: ToolResult, o: { dir: string; sessionId?: string; server: string; tool: string }): ToolResult {
  const text = result.content;
  if (text.length <= SPILL_OVER_CHARS) return result;
  const head = text.slice(0, SPILL_HEAD_CHARS);
  const tail = text.slice(text.length - SPILL_TAIL_CHARS);
  const left = text.length - head.length - tail.length;
  let file: string | null = null;
  try {
    const dir = path.join(o.dir, safeSegment(o.sessionId || 'no-session'));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(o.dir, 0o700);
    fs.chmodSync(dir, 0o700);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    file = path.join(dir, `${stamp}-${safeSegment(o.server)}-${safeSegment(o.tool)}-${crypto.randomBytes(3).toString('hex')}.txt`);
    fs.writeFileSync(file, text, { mode: 0o600 });
  } catch (err) {
    console.warn('[mcp] could not save a large result:', errorText(err));
    file = null;
  }
  const n = (x: number) => x.toLocaleString('en-US');
  const where = file
    ? `The full result (${n(text.length)} characters) is saved in ${file}; read it in parts (read_file with offset and limit, or grep).`
    : `The result has ${n(text.length)} characters and could not be saved to a file.`;
  const content = `[${where} Shown here: the first ${n(head.length)} and the last ${n(tail.length)} characters.]\n${head}\n…[${n(left)} characters left out${file ? `; they are in ${file}` : ''}]…\n${tail}`;
  return { ...result, content };
}

/** Removes saved results older than `maxAgeMs`, and session folders left empty. */
export async function cleanOldResults(root: string, maxAgeMs = SPILL_MAX_AGE_MS, now = Date.now()): Promise<void> {
  let dirs: fs.Dirent[];
  try {
    dirs = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    let files: string[] = [];
    try {
      files = await fs.promises.readdir(dir);
    } catch {
      continue;
    }
    let kept = 0;
    for (const f of files) {
      const p = path.join(dir, f);
      try {
        const st = await fs.promises.lstat(p);
        if (st.isFile() && now - st.mtimeMs > maxAgeMs) await fs.promises.unlink(p);
        else kept++;
      } catch {
        kept++;
      }
    }
    if (!kept) await fs.promises.rmdir(dir).catch(() => undefined);
  }
}
