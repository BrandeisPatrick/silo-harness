// A provider's key from a command (keyCommand of its entry, in the user's own files only): a company's sign-in tool, a
// cloud's command line, a password manager. It prints the token, or JSON with the token and when it ends.
//
// The command runs when the first request needs a key, a little before the token ends, and once more when the service
// refuses the token (401): nothing else starts it. The token is kept in memory only and is on the scrub list
// (platform/secrets.ts). Until the request leaves, KEY_FROM_COMMAND stands in its place, so that nothing which reads
// a resolved provider ever holds it.

import { spawn } from 'node:child_process';
import os from 'node:os';
import { policy } from '../config';
import { forNode, isRecord, loginPath, netFetch, remember, scrub } from '../platform';

/** What stands where the key belongs until the request leaves */
export const KEY_FROM_COMMAND = 'key-from-command';
/** The code of the answer a request gets when the command gave no key */
const NO_KEY = 'key_command_failed';

export const keyCommandTiming = {
  /** A sign-in tool may open the browser and wait for the person */
  limitMs: 60_000,
  /** A token that ends sooner than this is asked for again first */
  aheadMs: 60_000,
};
const MOST_OUTPUT = 64 * 1024;

interface Token {
  token: string;
  /** ms since 1970; none: until the service refuses it */
  ends?: number;
}

const kept = new Map<string, Token>();
const running = new Map<string, Promise<Token>>();

/** A moment as tools print it: seconds or milliseconds since 1970, or a date */
function moment(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{9,}$/.test(v.trim()) ? Number(v) : NaN;
  if (Number.isFinite(n)) return n < 1e11 ? n * 1000 : n;
  const d = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(d) ? d : undefined;
}

/** The token in what a command printed: the text itself, or JSON. Throws what is wrong with it, never quoting it. */
export function readToken(printed: string, now = Date.now()): Token {
  const text = printed.trim();
  if (!text) throw new Error('printed nothing');
  let out: Token = { token: text };
  if (text.startsWith('{')) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('printed something that starts like JSON and is not');
    }
    const o = isRecord(data) ? data : {};
    const token = [o.token, o.key, o.access_token, o.accessToken].find((v) => typeof v === 'string' && v.trim());
    if (!token) throw new Error('printed JSON without a "token"');
    const last = Number(o.expiresIn ?? o.expires_in);
    // (Azure prints expiresOn in local time and expires_on in seconds: the sure one first)
    const ends = [o.expires_on, o.expiresAt, o.expires_at, o.expiresOn, o.expiration].map(moment).find((v) => v !== undefined) ?? (last > 0 ? now + last * 1000 : undefined);
    out = { token: String(token).trim(), ...(ends === undefined ? {} : { ends }) };
  }
  if (/\s/.test(out.token)) throw new Error('printed more than a token: it must print the token alone, or JSON with "token" and "expiresAt"');
  return out;
}

function run(command: string): Promise<Token> {
  return new Promise((resolve, reject) => {
    void (async () => {
      const env = { ...process.env, ...forNode(process.env), PATH: await loginPath() };
      const p = spawn('/bin/sh', ['-c', command], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      let out = '';
      let said = '';
      let late = false;
      const stop = () => {
        try {
          process.kill(-p.pid!, 'SIGKILL');
        } catch {
          /* gone already */
        }
      };
      const limit = setTimeout(() => {
        late = true;
        stop();
      }, keyCommandTiming.limitMs);
      p.stdout.on('data', (d) => {
        if ((out += d).length > MOST_OUTPUT) stop();
      });
      p.stderr.on('data', (d) => (said = (said + d).slice(-4000)));
      p.on('error', (err) => {
        clearTimeout(limit);
        reject(err);
      });
      p.on('close', (code) => {
        clearTimeout(limit);
        if (late) return reject(new Error(`did not finish within ${Math.round(keyCommandTiming.limitMs / 1000)} seconds`));
        if (code !== 0) {
          const line = said.trim().split('\n').pop()?.trim().slice(0, 300);
          return reject(new Error(`failed${code === null ? '' : ` with exit code ${code}`}${line ? `: ${line}` : ''}`));
        }
        try {
          const t = readToken(out);
          remember(t.token);
          resolve(t);
        } catch (err) {
          reject(err as Error);
        }
      });
    })().catch(reject);
  });
}

/** The key the command gives: the one kept, unless it ends soon or is `refused`. Requests that wait for it share one run. */
export async function commandKey(command: string, refused?: string): Promise<string> {
  const have = kept.get(command);
  if (have && have.token !== refused && (have.ends === undefined || have.ends - Date.now() > keyCommandTiming.aheadMs)) return have.token;
  let p = running.get(command);
  if (!p) {
    p = run(command).finally(() => running.delete(command));
    running.set(command, p);
  }
  const t = await p;
  kept.set(command, t);
  return t.token;
}

/** The command gave no key: its message is what the command did */
class NoKey extends Error {}

/** What a request gets in place of an answer: a refusal, which no caller tries again */
const noKey = (message: string): Response => Response.json({ error: { message, type: NO_KEY, code: NO_KEY } }, { status: 401 });

/** Forgets every token (a test) */
export const forgetCommandKeys = (): void => kept.clear();

/** `p`, or the abort of `signal` when that comes first: the command goes on, for the next request */
function orAborted<T>(p: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * How a provider's requests leave: netFetch, or, for one with a keyCommand, netFetch with the command's token where
 * KEY_FROM_COMMAND stands in the headers. A refused token (401) is asked for again and the request sent once more;
 * a command without a token answers like a refusal, which no caller tries again, and says what is wrong (keyCommandWords).
 */
export function fetchFor(r: { keyCommand?: string; baseURL: string; label?: string }): typeof fetch {
  const command = r.keyCommand;
  if (!command) return netFetch;
  return async (input, init) => {
    const send = (key: string) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      for (const [k, v] of [...headers]) if (v.includes(KEY_FROM_COMMAND)) headers.set(k, v.split(KEY_FROM_COMMAND).join(key));
      return netFetch(input, { ...init, headers });
    };
    const ask = (refused?: string) =>
      orAborted(commandKey(command, refused), init?.signal).catch((err: Error) => {
        throw init?.signal?.aborted ? err : new NoKey(err.message);
      });
    // (asked again here: the organisation's file may have changed since the client was made)
    const no = policy.why('keyCommand', { command, baseURL: r.baseURL });
    if (no) return noKey(no);
    try {
      const key = await ask();
      const res = await send(key);
      // (a stream can be sent only once)
      if (res.status !== 401 || input instanceof Request || init?.body instanceof ReadableStream) return res;
      const next = await ask(key);
      if (next === key) return res;
      await res.body?.cancel().catch(() => {});
      return await send(next);
    } catch (err) {
      if (!(err instanceof NoKey)) throw err;
      const message = `The command that prints the key for ${r.label ?? 'this provider'} ${scrub(err.message).replace(/[.\s]+$/, '')}. Run it in a terminal to see why; it is keyCommand in your settings.json.`;
      return noKey(message);
    }
  };
}

/** What a failed request says when the command gave no key. (The two SDKs keep the answer's body at different depths.) */
export function keyCommandWords(err: unknown): string | undefined {
  type E = { code?: unknown; message?: unknown; error?: E };
  for (let e = err as E | undefined, n = 0; isRecord(e) && n < 4; e = e.error as E | undefined, n++) if (e.code === NO_KEY && !(isRecord(e.error) && e.error.code === NO_KEY)) return String(e.message);
  return undefined;
}
