// The remote-control HTTP server: listening, the request pipeline with its checks, and the page's static files.
//
// Every request goes through, in order:
//   1. the per-address throttle (429 while an address is locked out),
//   2. the Host check (DNS rebinding: a foreign name pointing at this machine gets a bare 404),
//   3. the token in the path, compared in constant time (bare 404, counted by the throttle),
//   4. whether an organisation has turned remote control off (403 with the reason),
//   5. the Origin check (403 for another site's page),
//   6. for POSTs, the JSON content type and the x-silo-harness-remote header (x-open-harness-remote from a page loaded before the rename) (no form or "simple" request qualifies).
//
// Over HTTPS (a certificate is given) one port takes both: the first byte of a connection says which it speaks. Plain
// HTTP is then answered to this Mac alone.

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { App, AuditService } from '../app';
import { policy } from '../config';
import { Api } from './api';
import type { Certificate } from './certificate';
import { Connections, type Limits } from './connections';
import { bare, BASE_HEADERS, HttpError, json, PAGE_CSP, peerAddress, splitPath, Throttle, tokenDigest, tokenMatches } from './guard';
import { EventStream } from './stream';

export type Bind = 'localhost' | 'lan';

const STATIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
/** A file name of the page folder: no directories, no dot files, nothing to traverse with */
const STATIC_NAME = /^[a-z0-9][a-z0-9-]*\.[a-z]+$/;

/** The IPv4 addresses the server answers on: loopback, plus every non-internal interface for `lan`. */
export function listenAddresses(bind: Bind): string[] {
  const out = ['127.0.0.1'];
  if (bind === 'lan') {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !out.includes(a.address)) out.push(a.address);
    }
  }
  return out;
}

export class RemoteServer {
  private server: { listener: net.Server; web: http.Server; secure: https.Server | null; connections: Connections } | null = null;
  private names: string[] = [];
  private digest: Buffer;
  readonly throttle = new Throttle();
  readonly stream: EventStream;
  private readonly api: Api;
  private bind: Bind = 'localhost';
  private port: number | null = null;
  /** The addresses that came with the link: each is one line in the audit log */
  private readonly met = new Set<string>();

  constructor(
    private readonly app: App,
    private token: string,
    onClients: (n: number) => void,
    private readonly limits?: Limits,
  ) {
    this.digest = tokenDigest(token);
    this.stream = new EventStream(() => app.runtime.list(), () => this.api.waiting(), onClients);
    this.api = new Api(app, { sessionsMoved: () => this.stream.sessionsChanged(), mark: (id) => this.stream.mark(id) });
  }

  get listening(): { bind: Bind; port: number; https: boolean } | null {
    return this.server && this.port ? { bind: this.bind, port: this.port, https: !!this.server.secure } : null;
  }

  urls(): string[] {
    const l = this.listening;
    if (!l) return [];
    const at = listenAddresses(l.bind);
    const link = (scheme: string, host: string) => `${scheme}://${host}:${l.port}/r/${this.token}/`;
    if (!l.https) return at.map((a) => link('http', a));
    // The network's links are those the certificate covers: its name first, then the addresses this Mac still has
    return [link('http', '127.0.0.1'), ...this.names.filter((n) => !net.isIP(n) || at.includes(n)).map((n) => link('https', n))];
  }

  /** Serves with another certificate from the next connection on. */
  setCertificate(c: Certificate): void {
    this.names = c.names;
    this.server?.secure?.setSecureContext({ cert: c.cert, key: c.key });
  }

  /** Swaps the token: open streams and kept-alive connections made with the old one are closed. */
  setToken(token: string): void {
    this.token = token;
    this.met.clear();
    this.digest = tokenDigest(token);
    this.stream.closeAll();
    this.server?.connections.close('idle');
  }

  /** Listens on 127.0.0.1 (localhost) or every IPv4 interface (lan); with a certificate, over HTTPS. Rejects with a readable message. */
  listen(bind: Bind, port: number, certificate: Certificate | null = null): Promise<number> {
    return new Promise((resolve, reject) => {
      const connections = new Connections(this.limits);
      const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
        connections.request(req, res);
        this.handle(req, res).catch((err) => {
          if (res.headersSent) return void res.destroy();
          if (err instanceof HttpError) json(res, err.status, { error: err.message });
          else {
            console.warn('[remote] request failed:', err);
            json(res, 500, { error: err instanceof Error ? err.message : 'Something went wrong.' });
          }
        });
      };
      const web = http.createServer(onRequest);
      const secure = certificate ? https.createServer({ cert: certificate.cert, key: certificate.key, minVersion: 'TLSv1.2' }, onRequest) : null;
      for (const s of secure ? [web, secure] : [web]) {
        // (what holds for one that is slow to ask is in connections.ts)
        s.keepAliveTimeout = 5_000;
      }
      const listener = secure ? net.createServer((socket) => this.sort(socket, web, secure)) : web;
      listener.on('connection', (socket: net.Socket) => connections.add(socket));
      listener.on('error', (err: NodeJS.ErrnoException) => {
        listener.close();
        if (err.code === 'EADDRINUSE') reject(new Error(`Port ${port} is already in use.`));
        else if (err.code === 'EACCES') reject(new Error(`Not allowed to listen on port ${port}.`));
        else if (err.code === 'EADDRNOTAVAIL') reject(new Error('That network address is not available.'));
        else reject(new Error(err.message));
      });
      listener.listen({ host: bind === 'lan' ? '0.0.0.0' : '127.0.0.1', port }, () => {
        listener.removeAllListeners('error');
        listener.on('error', (err) => console.warn('[remote] server error:', err));
        this.server = { listener, web, secure, connections };
        this.names = certificate?.names ?? [];
        this.bind = bind;
        this.port = (listener.address() as net.AddressInfo).port;
        resolve(this.port);
      });
    });
  }

  /** Hands a new connection to the server it speaks to: a TLS one starts with a handshake record (22). */
  private sort(socket: net.Socket, web: http.Server, secure: https.Server): void {
    const drop = () => socket.destroy();
    socket.on('error', drop);
    socket.setTimeout(10_000, drop);
    socket.once('readable', () => {
      const first = socket.read(1) as Buffer | null;
      if (!first) return drop();
      socket.setTimeout(0);
      socket.off('timeout', drop);
      socket.unshift(first);
      (first[0] === 22 ? secure : web).emit('connection', socket);
    });
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = null;
    this.stream.closeAll();
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.listener.close(() => resolve());
      server.connections.close('all');
    });
  }

  private hostAllowed(host: string | undefined): boolean {
    const l = this.listening;
    if (!host || !l) return false;
    const h = host.toLowerCase();
    if (h === `localhost:${l.port}`) return true;
    return [...listenAddresses(l.bind), ...(l.https ? this.names : [])].some((a) => h === `${a}:${l.port}`);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // No Date header: rejections must be byte-identical whenever they are sent.
    res.sendDate = false;
    const peer = peerAddress(req);
    if (this.throttle.isBlocked(peer)) return bare(res, 429, { 'Retry-After': '60' });

    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://remote.invalid');
    } catch {
      url = new URL('http://remote.invalid/');
    }
    const { candidate, rest } = splitPath(url.pathname);
    // The comparison runs for every request, valid Host or not, so nothing about the token leaks through timing.
    const tokenOk = tokenMatches(candidate, this.digest);
    const secure = 'encrypted' in req.socket;
    // Over HTTPS, a plain request from the network gets nothing: its path would carry the token for all to read
    if (this.server?.secure && !secure && !peer.startsWith('127.')) return bare(res, 404);
    if (!this.hostAllowed(req.headers.host)) return bare(res, 404);
    if (!tokenOk) {
      this.throttle.fail(peer);
      return bare(res, 404);
    }

    // (it stops listening once the app has looked at the organisation's file; until then nobody gets anything)
    const off = policy.why('feature', 'remoteControl');
    if (off) return json(res, 403, { error: off });

    this.server?.connections.know(req);
    if (!this.met.has(peer)) this.app.service<AuditService>('audit')?.note({ event: 'remote', change: 'connected', target: peer });
    this.met.add(peer);
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `${secure ? 'https' : 'http'}://${req.headers.host!.toLowerCase()}`) return bare(res, 403);

    // /r/<token> without the slash: the page's relative links need it.
    if (rest === null) return bare(res, 308, { Location: `${candidate}/` });

    const method = req.method ?? 'GET';
    if (method === 'POST') {
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') return json(res, 415, { error: 'Send JSON (content-type: application/json).' });
      if (req.headers['x-silo-harness-remote'] !== '1' && req.headers['x-open-harness-remote'] !== '1') return bare(res, 403);
    } else if (method !== 'GET' && method !== 'HEAD') {
      return bare(res, 405, { Allow: 'GET, POST' });
    }

    if (rest === '/api/events') {
      if (method !== 'GET') return json(res, 405, { error: 'Use GET.' });
      if (!this.stream.attach(res)) json(res, 503, { error: 'Too many open connections.' });
      return;
    }
    if (rest.startsWith('/api/')) {
      if (!(await this.api.handle(rest.slice(5), url, req, res))) bare(res, 404);
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') return bare(res, 404);
    return this.serveStatic(rest === '/' ? 'index.html' : rest.slice(1), method === 'HEAD', res);
  }

  private serveStatic(name: string, head: boolean, res: http.ServerResponse): void {
    const type = STATIC_TYPES[path.extname(name)];
    if (!STATIC_NAME.test(name) || !type) return bare(res, 404);
    let data: Buffer;
    try {
      data = fs.readFileSync(path.join(this.app.appRoot, 'remote', name));
    } catch {
      return bare(res, 404);
    }
    res.writeHead(200, { ...BASE_HEADERS, 'Content-Security-Policy': PAGE_CSP, 'Content-Type': type, 'Content-Length': String(data.length) });
    res.end(head ? undefined : data);
  }
}
