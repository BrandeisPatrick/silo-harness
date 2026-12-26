import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { formatBytes, safeSegment, saveOutput, type ToolResult } from '../tools';
import { networkCause, reachMessage, scrub } from '../platform';
import { SignInAwayError } from './mcp-auth';

const MAX_DETAIL = 2000;
/** A text result longer than this is written to a file; the model gets its start and end and the path */
export const SPILL_OVER_CHARS = 100_000;
export const SPILL_HEAD_CHARS = 60_000;
export const SPILL_TAIL_CHARS = 10_000;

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
    return scrub(reachMessage(err) ?? (err.message || String(err)));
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
  if (err instanceof SignInAwayError) return true;
  const e = err as { message?: unknown; code?: unknown; cause?: { code?: unknown; message?: unknown } };
  // (a certificate nobody here knows, a proxy that says no: the next try ends the same)
  if (networkCause(err).own?.final) return false;
  if (e.code === 404) return true; // streamable HTTP: the server no longer knows the session (it restarted)
  const text = `${String(e.message ?? '')} ${String(e.cause?.code ?? '')} ${String(e.cause?.message ?? '')}`;
  return /fetch failed|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|socket hang up|other side closed|terminated|SSE stream disconnected|Failed to reconnect|Maximum reconnection attempts|SSE error/i.test(text);
}

/** No way to the server just now (no network, a VPN that is off, a restart): it may be there later. An answer that says no (401, 404) is one. */
export function isAway(err: unknown): boolean {
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  if (typeof code === 'number' && code >= 400) return code >= 502 && code <= 504;
  return code === ErrorCode.ConnectionClosed || isTimeout(err) || isConnectionLoss(err) || (err instanceof Error && /^No answer within/.test(err.message));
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

/** Reads what a server writes to its standard error, and keeps its last `max` lines without their colours in the list `into` gives */
export function lastLines(into: () => string[], max: number): (chunk: Buffer) => void {
  let buf = '';
  return (chunk) => {
    const lines = (buf + chunk.toString()).split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!clean) continue;
      const kept = into();
      kept.push(clean.slice(0, 300));
      if (kept.length > max) kept.shift();
    }
  };
}

export function formatMs(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`;
}

/**
 * Of a text result over SPILL_OVER_CHARS the model gets the first SPILL_HEAD_CHARS and last SPILL_TAIL_CHARS and how much
 * was left out. The whole text goes to a file (mode 0600, in a 0700 folder per session), which the result then names,
 * once the hooks have seen it (ToolResult.whole). Images and other parts are unchanged.
 */
export function spillResult(result: ToolResult, o: { dir: string; sessionId?: string; server: string; tool: string }): ToolResult {
  const text = result.content;
  if (text.length <= SPILL_OVER_CHARS) return result;
  const head = text.slice(0, SPILL_HEAD_CHARS);
  const tail = text.slice(text.length - SPILL_TAIL_CHARS);
  const n = (x: number) => x.toLocaleString('en-US');
  const all = `The result has ${n(text.length)} characters`;
  const cut = (where: string, file = '') => `[${where} Shown here: the first ${n(head.length)} and the last ${n(tail.length)} characters.]\n${head}\n…[${n(text.length - head.length - tail.length)} characters left out${file ? `; they are in ${file}` : ''}]…\n${tail}`;
  const keep = (whyNot?: string): string => {
    if (whyNot) return cut(`${all} and is in no file: ${whyNot}.`);
    try {
      const file = saveOutput(text, { dir: o.dir, sessionId: o.sessionId, name: `${safeSegment(o.server)}-${safeSegment(o.tool)}` });
      return cut(`The full result (${n(text.length)} characters) is saved in ${file}; read it in parts (read_file with offset and limit, or grep).`, file);
    } catch (err) {
      console.warn('[mcp] could not save a large result:', errorText(err));
      return cut(`${all} and could not be saved to a file.`);
    }
  };
  return { ...result, content: cut(`${all}.`), whole: { text, keep } };
}
