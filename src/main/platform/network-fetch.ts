// Every request the app itself makes goes out here: netFetch (the providers, MCP, hooks, sign-ins) and openSocket (web
// search and fetch, the update check), both by the ways network.ts names and with the authorities of network-tls.ts.
// A failure comes back in words that name the proxy or the certificate (network-words.ts), as the `cause` of what
// fetch throws. Not here, on purpose: the Browser pane (Chromium's own network), and the servers the app runs itself.

import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import type { Agent, Dispatcher } from 'undici';
import { proxyAuth, waysTo, type Way } from './network';
import { type SeenCertificate, seenCertificate, tlsFacts, tlsStamp, withAuthorities } from './network-tls';
import { goneWords, NetworkError, networkCause, proxyDown, proxyRefused, tlsWords } from './network-words';

/** As Node's own fetch has it; a proxy also has to connect further */
const CONNECT_MS = 10_000;
const PROXY_MS = 30_000;
/** A proxy that did not answer is passed over this long, when the system names another way */
const DOWN_MS = 5 * 60_000;

export interface SocketOptions {
  /** Pins the host to an address that was checked (web/fetch.ts); a proxy looks the name up itself */
  lookup?: net.LookupFunction;
  signal?: AbortSignal;
}

const bare = (host: string): string => host.replace(/^\[|\]$/g, '');
const portOf = (url: URL): number => Number(url.port) || (url.protocol === 'https:' ? 443 : 80);

/** Resolves when `event` comes; rejects on an error, the time limit or a stop, and the socket is closed then */
function settled<T extends net.Socket>(socket: T, event: string, host: string, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const over = (err?: Error) => {
      clearTimeout(timer);
      socket.off('error', over).off(event, ready).off('close', closed);
      signal?.removeEventListener('abort', stop);
      if (!err) return resolve(socket);
      socket.on('error', () => undefined).destroy();
      reject(err);
    };
    const ready = () => over();
    const closed = () => over(Object.assign(new Error(`${host} closed the connection.`), { code: 'ECONNRESET' }));
    const stop = () => over(signal?.reason instanceof Error ? signal.reason : new Error('Aborted.'));
    const timer = setTimeout(() => over(Object.assign(new Error(`${host} did not answer within ${Math.round(ms / 1000)} s.`), { code: 'UND_ERR_CONNECT_TIMEOUT' })), ms);
    socket.once('error', over).once(event, ready).once('close', closed);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

/** TLS sessions by host, so that another connection to one is quicker; a changed setting makes new ones */
const sessions = new Map<string, Buffer>();

/** `over`: makes the connection the secure one runs in (a proxy's tunnel); without it, straight to the host */
type Over = (() => Promise<net.Socket>) | null;

async function startTls(url: URL, over: Over, ms: number, opts: SocketOptions, more: tls.ConnectionOptions): Promise<tls.TLSSocket> {
  const host = bare(url.hostname);
  const to = over ? { socket: await over() } : { port: portOf(url), ...(opts.lookup ? { lookup: opts.lookup } : {}) };
  const socket = tls.connect({ ...to, host, ...(net.isIP(host) ? {} : { servername: host }), ALPNProtocols: ['http/1.1'], ...more });
  return settled(socket, 'secureConnect', url.host, ms, opts.signal);
}

/** A checked secure connection; what is wrong with the certificate comes back in words */
async function secure(url: URL, over: Over, ms: number, opts: SocketOptions): Promise<tls.TLSSocket> {
  const key = `${url.host}\n${tlsStamp()}`;
  try {
    return await withAuthorities(async (secureContext) => {
      const socket = await startTls(url, over, ms, opts, { secureContext, session: sessions.get(key) });
      socket.on('session', (s) => {
        if (sessions.size > 200) sessions.clear();
        sessions.set(key, s);
      });
      keepAlerts(socket);
      return socket;
    });
  } catch (err) {
    sessions.delete(key);
    throw inWords(url, err, /CERT|ISSUER|SIGNATURE/.test(networkCause(err).code) ? await look(url, over, ms, opts) : null);
  }
}

/** The certificate a host shows, on a connection of its own that nothing is sent on; it need not be one to trust */
async function look(url: URL, over: Over, ms: number, opts: SocketOptions): Promise<SeenCertificate | null> {
  try {
    const socket = await startTls(url, over, ms, opts, { rejectUnauthorized: false });
    const seen = seenCertificate(socket);
    socket.on('error', () => undefined).destroy();
    return seen;
  } catch {
    return null;
  }
}

/** `err` as a NetworkError with a sentence, when it is a secure connection's; else as it is */
export function inWords(url: URL, err: unknown, cert: SeenCertificate | null = null): unknown {
  const { own, code } = networkCause(err);
  const words = own || !code ? null : tlsWords(url.host, code, { ...tlsFacts(), ...(cert ? { issuer: cert.issuer, names: cert.names, validTo: cert.validTo } : {}) });
  return own ?? (words ? new NetworkError(words, code, true, { cause: err }) : err);
}

/**
 * Why the other side ended a secure connection that stood, by this side's port: with TLS 1.3 a server says only then
 * that it wants a client certificate, and undici reports no more than "other side closed", with the port.
 */
const alerts = new Map<number, Error>();

function keepAlerts(socket: tls.TLSSocket): void {
  const port = socket.localPort;
  socket.on('error', (err: NodeJS.ErrnoException) => {
    if (!port || !/^ERR_SSL_.*ALERT/.test(err.code ?? '')) return;
    if (alerts.size > 50) alerts.clear();
    alerts.set(port, err);
  });
}

function alertOf(err: unknown): Error | undefined {
  const port = (err as { cause?: { socket?: { localPort?: number } } })?.cause?.socket?.localPort;
  const said = port ? alerts.get(port) : undefined;
  if (port) alerts.delete(port);
  return said;
}

/** A connection to the proxy itself (one with an https:// address is spoken to over TLS) */
function toProxy(proxy: URL, signal?: AbortSignal): Promise<net.Socket> {
  if (proxy.protocol === 'https:') return secure(proxy, null, CONNECT_MS, { signal });
  return settled(net.connect({ host: bare(proxy.hostname), port: portOf(proxy) }), 'connect', proxy.host, CONNECT_MS, signal);
}

/** Asks a proxy for a way through to host:port */
function tunnel(way: NonNullable<Way>, url: URL, signal?: AbortSignal): Promise<net.Socket> {
  const target = `${url.hostname}:${portOf(url)}`;
  return toProxy(way.proxy, signal).then(
    (socket) =>
      new Promise<net.Socket>((resolve, reject) => {
        const auth = proxyAuth(way.proxy);
        const req = http.request({ method: 'CONNECT', path: target, headers: { host: target, ...(auth ? { 'proxy-authorization': auth } : {}) }, createConnection: () => socket, ...(signal ? { signal } : {}) });
        const fail = (err: Error) => {
          clearTimeout(timer);
          socket.destroy();
          reject(err);
        };
        const timer = setTimeout(() => fail(proxyDown(url.host, way.proxy, way.from, Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))), PROXY_MS);
        req.on('error', (err) => fail(signal?.aborted ? err : proxyDown(url.host, way.proxy, way.from, err)));
        req.on('connect', (res, open, head) => {
          if (res.statusCode !== 200) return fail(proxyRefused(url.host, way.proxy, res.statusCode ?? 0, res.statusMessage ?? ''));
          clearTimeout(timer);
          if (head.length) open.unshift(head);
          resolve(open as net.Socket);
        });
        // (a proxy that answers CONNECT as if it were a page)
        req.on('response', (res) => fail(proxyRefused(url.host, way.proxy, res.statusCode ?? 0, res.statusMessage ?? '')));
        req.end();
      }),
    (err: Error) => {
      if (signal?.aborted) throw err;
      down.set(way.proxy.href, Date.now());
      throw proxyDown(url.host, way.proxy, way.from, err);
    },
  );
}

/** Proxies that did not answer, and when */
const down = new Map<string, number>();
const isDown = (w: Way): boolean => w !== null && Date.now() - (down.get(w.proxy.href) ?? -DOWN_MS) < DOWN_MS;
/** The ways to try, those last seen working first: at home, a company's list often ends in DIRECT */
const inOrder = (ways: readonly Way[]): Way[] => [...ways.filter((w) => !isDown(w)), ...ways.filter(isDown)];

/** What goes on the wire is set up: a socket the request can be written to, and the proxy when the request has to name the whole address */
export interface Open {
  socket: net.Socket;
  way: Way;
}

/** Connects by one way. Plain http through a proxy: the socket is the proxy's, and the request asks it for the whole URL. */
async function connectBy(way: Way, url: URL, opts: SocketOptions): Promise<net.Socket> {
  if (url.protocol === 'https:') return secure(url, way && (() => tunnel(way, url, opts.signal)), way ? PROXY_MS : CONNECT_MS, opts);
  if (!way) return settled(net.connect({ host: bare(url.hostname), port: portOf(url), ...(opts.lookup ? { lookup: opts.lookup } : {}) }), 'connect', url.host, CONNECT_MS, opts.signal);
  try {
    return await toProxy(way.proxy, opts.signal);
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    down.set(way.proxy.href, Date.now());
    throw proxyDown(url.host, way.proxy, way.from, err as Error);
  }
}

async function connect(ways: readonly Way[], url: URL, opts: SocketOptions): Promise<Open> {
  const list = inOrder(ways);
  for (const [i, way] of list.entries()) {
    try {
      const socket = (await connectBy(way, url, opts)).setNoDelay(true);
      if (way) down.delete(way.proxy.href);
      return { socket, way };
    } catch (err) {
      // Another way only when it is the proxy that is away, not when the host or its certificate is the trouble
      if (i === list.length - 1 || opts.signal?.aborted || !isDown(way)) throw err;
    }
  }
  throw new Error('no way');
}

/** A connection to a URL's host by the way in effect */
export async function openSocket(url: URL, opts: SocketOptions = {}): Promise<Open> {
  return connect(await waysTo(url), url, opts);
}

/** The headers a proxy needs beside the request's own, for plain http */
export function proxyHeaders(url: URL, way: Way): Record<string, string> {
  const auth = way && url.protocol === 'http:' ? proxyAuth(way.proxy) : null;
  return auth ? { 'proxy-authorization': auth } : {};
}

// ---------- fetch ----------

let agents = new Map<string, Agent>();
let madeFor = '';
const nameOf = (way: Way): string => way?.proxy.href ?? 'direct';

/** Connections are kept by the way they took; when a certificate file or a way changes, the next request makes new ones */
function agentFor(ways: Way[]): Agent {
  const stamp = tlsStamp();
  if (stamp !== madeFor) {
    for (const old of agents.values()) void old.close().catch(() => undefined);
    agents = new Map();
    madeFor = stamp;
  }
  const key = ways.map(nameOf).join(' ');
  let agent = agents.get(key);
  if (!agent) {
    // Loaded with the first request, not with the settings: `silo config` makes none
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const undici = require('undici') as typeof import('undici');
    agent = new undici.Agent({
      connect: (o, done) => {
        const url = new URL(`${o.protocol}//${o.hostname.includes(':') && !o.hostname.startsWith('[') ? `[${o.hostname}]` : o.hostname}${o.port ? `:${o.port}` : ''}`);
        connect(ways, url, {}).then(
          ({ socket }) => done(null, socket),
          (err: Error) => done(err, null),
        );
      },
    });
    agents.set(key, agent);
  }
  return agent;
}

type Headers = Dispatcher.DispatchOptions['headers'];

function withHeaders(headers: Headers, more: Record<string, string>): Headers {
  if (Array.isArray(headers)) return [...(headers as string[]), ...Object.entries(more).flat()];
  if (headers && Symbol.iterator in headers) return [...(headers as Iterable<[string, string]>), ...Object.entries(more)].flat() as string[];
  return { ...(headers as Record<string, string>), ...more };
}

const dispatcher = {
  dispatch(opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    const origin = new URL(String(opts.origin));
    const go = (ways: Way[]): boolean => {
      if (origin.protocol === 'https:') return agentFor(ways).dispatch(opts, handler);
      const way = inOrder(ways)[0];
      return agentFor([way]).dispatch(way ? { ...opts, path: `${origin.origin}${opts.path}`, headers: withHeaders(opts.headers, proxyHeaders(origin, way)) } : opts, handler);
    };
    const ways = waysTo(origin);
    if (Array.isArray(ways)) return go(ways);
    ways.then(go).catch((err: Error) => handler.onError?.(err));
    return true;
  },
};

/** The host a failed request was for: a socket's error does not always name it */
const askedFor = new WeakMap<Error, string>();

/** fetch, by the way the user's network needs */
export const netFetch: typeof fetch = async (input, init) => {
  try {
    return await fetch(input, { ...init, dispatcher } as RequestInit);
  } catch (err) {
    if (err instanceof TypeError && !networkCause(err).own) {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      askedFor.set(err, url.host);
      const said = inWords(url, alertOf(err) ?? err);
      if (said instanceof NetworkError) err.cause = said;
    }
    throw err;
  }
};

/** What went wrong on the way, in a sentence, when the network module has one: for whoever shows an error */
export const networkMessage = (err: unknown): string | null => networkCause(err).own?.message ?? null;

/** The same, or a sentence for a host that is not there: for whoever would else show "fetch failed" */
export function reachMessage(err: unknown): string | null {
  const { own, code } = networkCause(err);
  const host = err instanceof Error ? askedFor.get(err) : undefined;
  return own?.message ?? (host ? goneWords(host, code) : null);
}

/** The certificate a host shows by the way in effect, and that way: for the connection check */
export async function seeHost(url: URL, signal?: AbortSignal): Promise<{ way: Way; seen: SeenCertificate | null }> {
  const way = inOrder(await waysTo(url))[0];
  return { way, seen: url.protocol === 'https:' ? await look(url, way && (() => tunnel(way, url, signal)), way ? PROXY_MS : CONNECT_MS, { signal }) : null };
}
