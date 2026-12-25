// The way to the network: the proxy, the hosts that need none, the certificate files and `offline`, from the user's own
// settings.json (`network`), else the variables other programs read (HTTPS_PROXY, HTTP_PROXY, NO_PROXY,
// NODE_EXTRA_CA_CERTS), else, in the app's window, what macOS says. This file decides; network-fetch.ts connects.
//
// The settings layer writes `network` into the environment too (networkEnv), so Git, MCP servers, hooks and commands
// get the same values without knowing of the setting. A project's file never gets here: a proxy or a certificate
// authority of a repository's choosing could read everything the user sends.

import net from 'node:net';
import os from 'node:os';
import type { NetworkConfig } from '../../shared/network';
import type { Check } from './checks';
import { kind, stringList } from './checks';
import { remember } from './secrets';
import { HERE, type ProxyFrom } from './network-words';

/** One way to a host: through a proxy, or straight */
export type Way = { proxy: URL; from: ProxyFrom } | null;

let settings: NetworkConfig = {};
const YOURS = 'settings.json';
let offlineSetIn = YOURS;
/** What the system says about a URL, in Chromium's words: "PROXY a:8080; DIRECT" (only in the app's window) */
let system: ((url: string) => Promise<string>) | null = null;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const names = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).map((x) => text(x)).filter(Boolean);

/** The effective `network` block, and where its `offline` is set; the settings layer calls this whenever it was read again. */
export function useNetwork(next: NetworkConfig | undefined, offlineIn = YOURS): void {
  settings = next && typeof next === 'object' ? next : {};
  offlineSetIn = offlineIn;
  const password = parseProxy(settings.proxy)?.password;
  if (password) remember(decode(password));
}

/** The app's window asks macOS (session.resolveProxy); null: nobody does. */
export function useSystemProxy(resolve: ((url: string) => Promise<string>) | null): void {
  system = resolve;
}

export const networkSettings = (): NetworkConfig => settings;
export const isOffline = (): boolean => settings.offline === true;

/** "network.offline is on in settings.json", or in your organisation's settings */
export const offlineWhy = (): string => `network.offline is on in ${offlineSetIn}`;
/** … and that is an organisation's word, not the user's own */
export const offlineIsTheirs = (): boolean => offlineSetIn !== YOURS;
/** Why something does not happen offline: one sentence, for the user and the model */
export const offlineWords = (what: string): string => `${what} because ${offlineWhy()}.`;

// ---------- Proxies ----------

/** `network.proxy: "none"`: straight to every host, whatever the environment and macOS say */
const NONE = 'none';

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** A proxy's address: http:// or https://, or just host:port; null for anything else (a SOCKS proxy among them) */
export function parseProxy(raw: unknown): URL | null {
  const s = text(raw);
  if (!s || s === NONE) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u : null;
  } catch {
    return null;
  }
}

/** A proxy's address as it may be shown: without the name and password it may hold */
export function shownProxy(raw: unknown): string {
  const u = parseProxy(raw);
  return u?.username || u?.password ? `${u.protocol}//…@${u.host}` : text(raw);
}

/** The name and password in a proxy's address; null when it has none */
export const proxyLogin = (proxy: URL): { name: string; password: string } | null => (proxy.username ? { name: decode(proxy.username), password: decode(proxy.password) } : null);

/** What a proxy is told about who asks */
export function proxyAuth(proxy: URL): string | null {
  const l = proxyLogin(proxy);
  return l && `Basic ${Buffer.from(`${l.name}:${l.password}`).toString('base64')}`;
}

const bare = (host: string): string => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

/** This machine itself: never through a proxy, which would reach its own */
export function isLoopback(host: string): boolean {
  const h = bare(host).replace(/^::ffff:/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '::' || h === '0.0.0.0' || (net.isIPv4(h) && h.startsWith('127.')) || /^7f[0-9a-f]{2}:/.test(h);
}

/**
 * Whether a host is on a no-proxy list, as curl, Go and Python read one: a name covers itself and what is under it (with
 * or without a leading dot or "*."), a port narrows an entry, an address may be a range (10.0.0.0/8), "*" is every host.
 */
export function exempt(list: readonly string[], host: string, port: number): boolean {
  const h = bare(host);
  const family = net.isIP(h);
  return list.some((raw) => {
    let entry = raw.toLowerCase();
    if (entry === '*') return true;
    const range = /^(.+)\/(\d{1,3})$/.exec(entry);
    if (range) {
      const at = bare(range[1]);
      const of = net.isIP(at);
      if (!of || of !== family || Number(range[2]) > (of === 6 ? 128 : 32)) return false;
      const block = new net.BlockList();
      block.addSubnet(at, Number(range[2]), of === 6 ? 'ipv6' : 'ipv4');
      return block.check(h, of === 6 ? 'ipv6' : 'ipv4');
    }
    const ported = net.isIPv6(entry) ? null : /^(.+):(\d{1,5})$/.exec(entry);
    if (ported) {
      if (Number(ported[2]) !== port) return false;
      entry = ported[1];
    }
    const name = bare(entry).replace(/^\*?\./, '');
    return h === name || (!family && h.endsWith(`.${name}`));
  });
}

const portOf = (url: URL): number => Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
/** Unset and empty are the same here; lower case first, as curl does */
const variable = (env: NodeJS.ProcessEnv, name: string): string => text(env[name.toLowerCase()]) || text(env[name.toUpperCase()]);

/** The proxy an environment names for a URL; null when it names none this app can speak to, or excepts the host */
export function envProxy(env: NodeJS.ProcessEnv, url: URL): URL | null {
  if (isLoopback(url.hostname)) return null;
  const proxy = parseProxy(variable(env, url.protocol === 'https:' ? 'HTTPS_PROXY' : 'HTTP_PROXY')) ?? parseProxy(variable(env, 'ALL_PROXY'));
  return proxy && !exempt(names(variable(env, 'NO_PROXY')), url.hostname, portOf(url)) ? proxy : null;
}

/** Whether the environment says anything about proxies: then macOS is not asked, as with curl or git */
const envSpeaks = (env: NodeJS.ProcessEnv): boolean => ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'].some((n) => variable(env, n));

/** Chromium's list ("PROXY a:8080; HTTPS b:443; SOCKS5 c:1080; DIRECT") as ways; a SOCKS proxy is not one this app can use */
export function parseSystem(said: string): Way[] {
  const ways: Way[] = [];
  for (const part of said.split(';')) {
    const [word, at] = part.trim().split(/\s+/);
    if (/^direct$/i.test(word)) ways.push(null);
    else if (/^(proxy|https?)$/i.test(word) && at) {
      const proxy = parseProxy(`${/^https$/i.test(word) ? 'https' : 'http'}://${at}`);
      if (proxy) ways.push({ proxy, from: 'system' });
    }
  }
  return ways.length ? ways : [null];
}

/** The hosts reached without the proxy: the settings' list, else the environment's */
export const exceptions = (): string[] => (settings.noProxy === undefined ? names(variable(process.env, 'NO_PROXY')) : names(settings.noProxy));

/** The ways to a URL, the first to try first. Only macOS's answer takes time. */
export function waysTo(url: URL): Way[] | Promise<Way[]> {
  if (isLoopback(url.hostname) || text(settings.proxy) === NONE) return [null];
  const own = parseProxy(settings.proxy);
  if (own) return [exempt(exceptions(), url.hostname, portOf(url)) ? null : { proxy: own, from: 'settings' }];
  if (envSpeaks(process.env) || !system) {
    const proxy = envProxy(process.env, url);
    return [proxy && { proxy, from: 'environment' }];
  }
  if (exempt(names(settings.noProxy), url.hostname, portOf(url))) return [null];
  return system(url.href).then(parseSystem, () => [null]);
}

// ---------- The same values for other programs ----------

/** Variables that decide where traffic goes and who may read it: a project's `env` block may not set them */
export const NETWORK_ENV_NAME = /^((HTTPS?|ALL|NO|FTP)_PROXY|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_USE_(ENV_PROXY|SYSTEM_CA)|SSL_CERT_(FILE|DIR)|(REQUESTS|CURL)_CA_BUNDLE|GIT_SSL_\w+|GIT_PROXY_\w+)$/i;

const LOCAL = ['localhost', '127.0.0.1', '::1'];

/** The variables that carry a `network` block to every program the app starts; undefined takes one away */
export function networkEnv(block: NetworkConfig | undefined): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  if (!block || typeof block !== 'object') return out;
  const both = (name: string, value: string | undefined) => {
    out[name] = value;
    out[name.toLowerCase()] = value;
  };
  const none = text(block.proxy) === NONE;
  const proxy = parseProxy(block.proxy);
  if (none || proxy) {
    // (no trailing slash: some programs put the value together with a path)
    for (const name of ['HTTPS_PROXY', 'HTTP_PROXY']) both(name, proxy?.href.replace(/\/$/, ''));
    both('ALL_PROXY', undefined);
  }
  if (none) both('NO_PROXY', undefined);
  else if (proxy || block.noProxy !== undefined) {
    const list = block.noProxy === undefined ? names(variable(process.env, 'NO_PROXY')) : names(block.noProxy);
    both('NO_PROXY', [...new Set([...list, ...LOCAL])].join(','));
  }
  const ca = filePath(block.caFile);
  if (ca) out.NODE_EXTRA_CA_CERTS = ca;
  return out;
}

/** A Node program takes a proxy from its environment only when told to; and then it would send this machine's own addresses there as well */
export function forNode(env: NodeJS.ProcessEnv): Record<string, string> {
  if (!envSpeaks(env) || env.NODE_USE_ENV_PROXY !== undefined) return {};
  const except = [...new Set([...names(variable(env, 'NO_PROXY')), ...LOCAL])].join(',');
  return { NODE_USE_ENV_PROXY: '1', NO_PROXY: except, no_proxy: except };
}

/** A file named in the settings: absolute, or under ~ */
export function filePath(raw: unknown): string {
  const s = text(raw);
  return s === '~' || s.startsWith('~/') ? `${os.homedir()}${s.slice(1)}` : s;
}

// ---------- The settings' checks ----------

const HOW = 'expected the address of an HTTP proxy, e.g. "http://proxy.example.com:8080", or "none"';

/** network.proxy */
export const proxyCheck: Check = Object.assign(
  (v: unknown): string | null => {
    if (typeof v !== 'string') return `${HOW}, got ${kind(v)}`;
    if (!v.trim() || v.trim() === NONE || parseProxy(v)) return null;
    return /^socks/i.test(v.trim()) ? `a SOCKS proxy is not supported; ${HOW}` : HOW;
  },
  { schema: { type: 'string' } },
);

/** network.noProxy: a list, or one string as in NO_PROXY */
export const noProxyCheck: Check = Object.assign((v: unknown): string | null => (typeof v === 'string' ? null : Array.isArray(v) ? stringList(v) : `expected a list of hosts, e.g. ["example.com", "10.0.0.0/8"], got ${kind(v)}`), {
  schema: { type: ['array', 'string'], items: { type: 'string', minLength: 1 } },
});

/** network.caFile, clientCert, clientKey: whether the file can be read is said where it is used (it may come later) */
export const fileCheck: Check = Object.assign(
  (v: unknown): string | null => {
    if (typeof v !== 'string') return `expected the path of a PEM file, got ${kind(v)}`;
    return !v.trim() || /^(\/|~\/)/.test(v.trim()) ? null : 'expected an absolute path (/… or ~/…)';
  },
  { schema: { type: 'string' } },
);

// ---------- What is in effect, for Settings and `silo doctor` ----------

/** Which setting or variable the proxy in effect comes from, with its address (no name or password); `other`: one that cannot be used */
export function proxyInUse(): { address?: string; from: ProxyFrom | 'off' | 'none'; source: string; other?: string } {
  const shown = (u: URL) => `${u.protocol}//${u.host}`;
  if (text(settings.proxy) === NONE) return { from: 'off', source: 'network.proxy' };
  const own = parseProxy(settings.proxy);
  if (own) return { address: shown(own), from: 'settings', source: 'network.proxy' };
  for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']) {
    const raw = variable(process.env, name);
    const p = parseProxy(raw);
    if (p) return { address: shown(p), from: 'environment', source: name };
    if (raw) return { from: 'none', source: name, other: `${name} names a proxy Silo cannot use (only http:// and https:// ones): ${HERE} connects directly` };
  }
  return system ? { from: 'system', source: 'macOS' } : { from: 'none', source: '' };
}

/** The same way for the app's own window and the Browser pane, in Electron's words (session.setProxy): macOS decides unless `network.proxy` is set */
export function windowProxy(): { mode: 'system' | 'direct' } | { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules: string } {
  if (text(settings.proxy) === NONE) return { mode: 'direct' };
  const own = parseProxy(settings.proxy);
  if (!own) return { mode: 'system' };
  // (a bare name means that host alone there; this machine is left out by itself)
  const bypass = exceptions().flatMap((n) => {
    const name = n.replace(/^\*?\./, '');
    return n === '*' || n.includes('/') || net.isIP(bare(n)) ? [n] : [name, `*.${name}`];
  });
  return { mode: 'fixed_servers', proxyRules: `${own.protocol}//${own.host}`, proxyBypassRules: bypass.join(';') };
}
