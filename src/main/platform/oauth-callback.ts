// The browser's way back from a sign-in: a listener on 127.0.0.1 that takes one request on one path, with the state
// the sign-in was started with. Used by the MCP servers' sign-in (mcp/mcp-auth.ts) and ChatGPT's (providers/chatgpt.ts).

import http from 'node:http';
import { remember } from './secrets';

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** The browser came back with an OAuth error (`code`, such as access_denied) instead of a code. */
export class SignInRefused extends Error {
  constructor(
    readonly code: string,
    description: string,
  ) {
    super(`Sign-in failed: ${code}${description ? ` (${description})` : ''}.`);
    this.name = 'SignInRefused';
  }
}

interface CallbackListener {
  port: number;
  redirectUrl: string;
  /** Resolves with the query of the one accepted callback, which has a code */
  query: Promise<URLSearchParams>;
  /** Resolves with that callback's authorization code */
  code: Promise<string>;
  close(): void;
}

const PAGE_HEADERS = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close' };

/**
 * Listens on 127.0.0.1 (a free port, or `port`) for the browser's return. Accepts one request on `path` with the
 * expected state, answers it with a short plain page and closes. A wrong state or an error from the server fails the
 * sign-in. Closes after `timeoutMs` or on close().
 */
export function startCallbackListener(opts: { state: string; path: string; port?: number; timeoutMs?: number }): Promise<CallbackListener> {
  return new Promise((resolveListener, rejectListener) => {
    let settle!: (err: Error | null, query?: URLSearchParams) => void;
    const query = new Promise<URLSearchParams>((resolve, reject) => {
      let done = false;
      settle = (err, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        server.close();
        server.closeAllConnections?.();
        if (err) reject(err);
        else resolve(value!);
      };
    });
    const code = query.then((q) => q.get('code')!);
    // the caller awaits one of them; an unawaited rejection is not a crash
    query.catch(() => undefined);
    code.catch(() => undefined);
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || url.pathname !== opts.path) {
        res.writeHead(404, PAGE_HEADERS).end('Not found.');
        return;
      }
      const q = url.searchParams;
      const fail = (err: Error) => {
        res.writeHead(400, PAGE_HEADERS).end('Sign-in failed. You can close this tab.');
        settle(err);
      };
      if (q.get('state') !== opts.state) return fail(new Error('Sign-in failed: the browser came back with an unexpected state.'));
      const error = q.get('error');
      if (error) return fail(new SignInRefused(error.replace(/[^\w.-]/g, '').slice(0, 60), (q.get('error_description') ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 200)));
      const value = q.get('code');
      if (!value) return fail(new Error('Sign-in failed: the browser came back without a code.'));
      remember(value);
      res.writeHead(200, PAGE_HEADERS).end('Signed in. You can close this tab.');
      settle(null, q);
    });
    const timer = setTimeout(() => settle(new Error('Sign-in timed out.')), opts.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
    timer.unref?.();
    server.once('error', (err) => {
      clearTimeout(timer);
      const busy = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
      rejectListener(new Error(busy ? `The callback port ${opts.port} is in use.` : `Could not start the sign-in callback: ${err.message}`));
    });
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolveListener({ port, redirectUrl: `http://127.0.0.1:${port}${opts.path}`, query, code, close: () => settle(new Error('Sign-in cancelled.')) });
    });
  });
}
