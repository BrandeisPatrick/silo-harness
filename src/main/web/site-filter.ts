// The websites a sandboxed command may reach (sandbox.allowSites). The sandbox's profile names addresses, never sites,
// so it opens one port of this Mac: this proxy's. It reads the site a program asks for, connects when the user listed
// it, and refuses the rest; what goes through is not opened (HTTPS stays between the program and the site). Each run of
// a command gets a pass of its own (the password in its proxy address), so a refusal is known by the run it stopped,
// and a process the command leaves behind has no network once the run is over.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { type Duplex, pipeline } from 'node:stream';
import { siteFor, type AllowedSite } from '../platform';
import { blockedReason, isLocalName } from './address';

/** One run's way to the network: what its environment gets, the sites it was refused, and its end */
export interface SitePass {
  env: Record<string, string>;
  /** The hosts it asked for that are not on the list, in order, each once (a port when it is not the web's) */
  refused(): string[];
  close(): void;
}

export interface SiteFilter {
  port: number;
  /** `from`: the environment the command would have outside, for the proxy its network needs, if it names one */
  pass(sites: readonly AllowedSite[], from?: NodeJS.ProcessEnv): SitePass;
  close(): void;
}

interface Pass {
  token: string;
  sites: readonly AllowedSite[];
  from: NodeJS.ProcessEnv;
  refused: string[];
  sockets: Set<Duplex>;
}

/** The hosts kept for one run: enough to say, never a flood */
const MAX_REFUSED = 5;
const CONNECT_MS = 30_000;
const WEB_PORTS = new Set([80, 443]);
/** Networks a site may be on when the user wrote its very name (a company's own registry); never this Mac or a cloud machine's metadata */
const OWN_NETWORK = new Set(['private', 'unique-local', 'shared (CGNAT)']);

type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

/** Host and port of a CONNECT's target (`example.com:443`, `[::1]:443`), or null */
function target(s: string | undefined): { host: string; port: number } | null {
  const m = /^(\[[0-9a-f:.]+\]|[^\s:/@]+):(\d{1,5})$/i.exec(s ?? '');
  const port = Number(m?.[2]);
  return m && port > 0 && port < 65536 ? { host: m[1].toLowerCase(), port } : null;
}

/** The proxy an environment names for this kind of address, when it is one this file can speak to (http://) and NO_PROXY does not except the host */
function upstreamOf(env: NodeJS.ProcessEnv, secure: boolean, host: string): URL | null {
  const raw = secure ? (env.https_proxy ?? env.HTTPS_PROXY) : (env.http_proxy ?? env.HTTP_PROXY);
  if (!raw) return null;
  const except = (env.no_proxy ?? env.NO_PROXY ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/^\*?\./, '')).filter(Boolean);
  if (except.some((x) => x === '*' || host === x || host.endsWith(`.${x}`))) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
    return u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

const authOf = (u: URL): string | null => (u.username ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}` : null);

/** For tests: names and addresses of their own */
export interface FilterOptions {
  lookup?: Lookup;
  blocked?: (address: string) => string | null;
}

/** Starts a filter on a free port of 127.0.0.1. It does not keep the app or the silo command running. */
export async function startSiteFilter(opts: FilterOptions = {}): Promise<SiteFilter> {
  const lookup: Lookup = opts.lookup ?? ((host) => dns.lookup(host, { all: true }));
  const blocked = opts.blocked ?? blockedReason;
  const passes = new Map<string, Pass>();

  const passOf = (header: string | undefined): Pass | null => {
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header ?? '');
    const given = Buffer.from(m ? Buffer.from(m[1], 'base64').toString('utf8').replace(/^[^:]*:/, '') : '');
    for (const p of passes.values()) {
      const token = Buffer.from(p.token);
      if (token.length === given.length && timingSafeEqual(token, given)) return p;
    }
    return null;
  };

  /** Where to connect for a listed site: a proxy of the user's, or the site's own addresses, looked up here and checked; a string says why not */
  const route = async (pass: Pass, host: string, port: number, secure: boolean): Promise<{ via: URL } | { addresses: { address: string; family: number }[] } | string> => {
    const site = siteFor(pass.sites, host, port);
    if (!site) {
      const name = WEB_PORTS.has(port) ? host : `${host}:${port}`;
      if (!pass.refused.includes(name) && pass.refused.length < MAX_REFUSED) pass.refused.push(name);
      return `Silo's sandbox does not let this command reach ${name}. The user lists the websites it may reach in Settings, Permissions.`;
    }
    const bad = (address: string): string | null => {
      const why = blocked(address);
      return why && !(OWN_NETWORK.has(why) && !site.wide) ? why : null;
    };
    const via = upstreamOf(pass.from, secure, host);
    if (via) return (net.isIP(host) ? bad(host) : isLocalName(host) && site.wide) ? `${host} is on the local network.` : { via };
    let addresses: { address: string; family: number }[];
    try {
      addresses = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host);
    } catch {
      return `${host} was not found.`;
    }
    const why = addresses.map((a) => bad(a.address)).find(Boolean);
    return why || !addresses.length ? `${host} has an address that is not on the internet (${why ?? 'none'}).` : { addresses };
  };

  const keep = (pass: Pass, ...sockets: Duplex[]) => {
    for (const s of sockets) {
      pass.sockets.add(s);
      s.once('close', () => pass.sockets.delete(s));
    }
  };
  /** A socket to one of the addresses that were checked: the name is not looked up again */
  const dial = (to: { via: URL } | { addresses: { address: string; family: number }[] }, host: string, port: number): net.Socket => {
    const s =
      'via' in to
        ? net.connect(Number(to.via.port) || 80, to.via.hostname.replace(/^\[|\]$/g, ''))
        : net.connect({
            host,
            port,
            lookup: (_h, o, cb) => (o.all ? (cb as (e: null, a: { address: string; family: number }[]) => void)(null, to.addresses) : (cb as (e: null, a: string, f: number) => void)(null, to.addresses[0].address, to.addresses[0].family)),
          });
    const timer = setTimeout(() => s.destroy(new Error('it did not answer')), CONNECT_MS);
    s.once('connect', () => clearTimeout(timer)).once('close', () => clearTimeout(timer));
    return s;
  };
  const NO_PASS = { status: 407, text: 'This port is for commands in Silo\'s sandbox.', head: { 'proxy-authenticate': 'Basic realm="Silo"' } };

  const server = http.createServer((req, res) => {
    // Plain http: the whole address is in the request line
    const say = (status: number, text: string, head: Record<string, string> = {}) => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close', ...head }).end(`${text}\n`);
    };
    const pass = passOf(req.headers['proxy-authorization']);
    if (!pass) return say(NO_PASS.status, NO_PASS.text, NO_PASS.head);
    let url: URL;
    try {
      url = new URL(req.url ?? '');
      if (url.protocol !== 'http:') throw new Error();
    } catch {
      return say(400, 'Not an http address.');
    }
    keep(pass, req.socket);
    const host = url.hostname;
    const port = Number(url.port) || 80;
    void route(pass, host.replace(/^\[|\]$/g, ''), port, false).then((to) => {
      if (typeof to === 'string') return say(403, to);
      const headers: http.OutgoingHttpHeaders = { ...req.headers, host: url.host };
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      const auth = 'via' in to ? authOf(to.via) : null;
      if (auth) headers['proxy-authorization'] = auth;
      const socket = dial(to, host, port);
      keep(pass, socket);
      const out = http.request({ method: req.method, path: 'via' in to ? url.href : `${url.pathname}${url.search}`, headers, createConnection: () => socket }, (back) => {
        res.writeHead(back.statusCode ?? 502, back.headers);
        // (an answer that breaks off breaks off for the command too)
        pipeline(back, res, () => undefined);
      });
      out.on('error', (err) => say(502, `${host} could not be reached: ${err.message}`));
      res.on('close', () => out.destroy());
      req.pipe(out);
    });
  });

  server.on('connect', (req: http.IncomingMessage, client: Duplex, first: Buffer) => {
    client.on('error', () => client.destroy());
    const say = (status: number, text: string, head: Record<string, string> = {}) => {
      const body = `${text}\n`;
      const lines = Object.entries({ 'content-type': 'text/plain; charset=utf-8', 'content-length': String(Buffer.byteLength(body)), connection: 'close', ...head }).map(([k, v]) => `${k}: ${v}`);
      client.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n${lines.join('\r\n')}\r\n\r\n${body}`);
    };
    const pass = passOf(req.headers['proxy-authorization']);
    if (!pass) return say(NO_PASS.status, NO_PASS.text, NO_PASS.head);
    const to = target(req.url);
    if (!to) return say(400, 'Not a host and a port.');
    keep(pass, client);
    void route(pass, to.host.replace(/^\[|\]$/g, ''), to.port, true).then((way) => {
      if (typeof way === 'string') return say(403, way);
      if (client.destroyed || !passes.has(pass.token)) return client.destroy();
      const site = dial(way, to.host, to.port);
      keep(pass, site);
      let open = false;
      site.on('error', (err) => (open ? client.destroy() : say(502, `${to.host} could not be reached: ${err.message}`)));
      client.on('close', () => site.destroy());
      const join = (rest?: Buffer) => {
        open = true;
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest?.length) client.write(rest);
        if (first.length) site.write(first);
        site.pipe(client).pipe(site);
        site.on('close', () => client.destroy());
      };
      if (!('via' in way)) return void site.once('connect', () => join());
      // Through the user's own proxy: the same request, and its answer up to the blank line
      const auth = authOf(way.via);
      site.once('connect', () => site.write(`CONNECT ${to.host}:${to.port} HTTP/1.1\r\nhost: ${to.host}:${to.port}\r\n${auth ? `proxy-authorization: ${auth}\r\n` : ''}\r\n`));
      let got = Buffer.alloc(0);
      const answer = (d: Buffer) => {
        got = Buffer.concat([got, d]);
        const end = got.indexOf('\r\n\r\n');
        if (end < 0 && got.length < 16_384) return;
        site.off('data', answer);
        const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(got.toString('latin1'))?.[1]);
        if (end < 0 || status !== 200) {
          say(502, `${to.host} could not be reached: the proxy ${way.via.host} answered ${status || 'nothing it understands'}.`);
          return void site.destroy();
        }
        join(got.subarray(end + 4));
      };
      site.on('data', answer);
    });
  });
  server.on('clientError', (_e, s) => s.destroy());

  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  server.unref();
  const { port } = server.address() as net.AddressInfo;

  return {
    port,
    pass(sites, from = {}) {
      const p: Pass = { token: randomBytes(18).toString('hex'), sites, from, refused: [], sockets: new Set() };
      passes.set(p.token, p);
      const url = `http://silo:${p.token}@127.0.0.1:${port}`;
      const local = 'localhost,127.0.0.1,::1';
      return {
        env: {
          http_proxy: url, HTTP_PROXY: url, https_proxy: url, HTTPS_PROXY: url, no_proxy: local, NO_PROXY: local,
          // npm's and Yarn's own settings go before those. (Not NODE_USE_ENV_PROXY, for Node's fetch: Node 22 then
          // prints a warning in every process, which a test that reads stderr would see)
          npm_config_proxy: url, npm_config_https_proxy: url, npm_config_noproxy: local, YARN_HTTP_PROXY: url, YARN_HTTPS_PROXY: url,
        },
        refused: () => [...p.refused],
        close() {
          passes.delete(p.token);
          for (const s of [...p.sockets]) s.destroy();
        },
      };
    },
    close() {
      for (const p of passes.values()) for (const s of [...p.sockets]) s.destroy();
      passes.clear();
      server.close();
    },
  };
}

let shared: Promise<SiteFilter> | null = null;

/** The app's one filter, started when the first command needs it; asked again after a start that failed. */
export function siteFilter(opts?: FilterOptions): Promise<SiteFilter> {
  shared ??= startSiteFilter(opts).catch((err: unknown) => {
    shared = null;
    throw err;
  });
  return shared;
}
