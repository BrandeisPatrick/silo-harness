// The way to the network, as the app's window has it (platform/network.ts decides, network-fetch.ts connects): macOS is
// asked for its proxy, the app's own pages and the Browser pane follow `network.proxy` when one is set, a proxy that
// wants a name and password gets those of the settings, and a changed setting applies at once. Also what Settings shows
// of it, and the check of the connections (reach.ts).

import type { AppConfig } from '../../shared/types';
import type { NetworkStatus, ReachResult } from '../../shared/network';
import type { FileTokenStore } from '../mcp';
import { clientCert, exceptions, extraCa, isLoopback, isOffline, networkSettings, parseProxy, proxyInUse, proxyLogin, tilde, useSystemProxy, waysTo, windowProxy } from '../platform';
import { resolveProvider } from '../providers';
import type { AppHost } from './app';
import { checkReach } from './reach';
import { RELEASES_API } from './updates';

/** The parts of an Electron session used here */
export interface ProxySession {
  setProxy(config: ReturnType<typeof windowProxy>): Promise<void>;
  closeAllConnections(): Promise<void>;
  resolveProxy(url: string): Promise<string>;
}

type LoginListener = (event: { preventDefault(): void }, wc: unknown, details: { firstAuthAttempt: boolean }, auth: { isProxy: boolean; host: string; port: number }, callback: (name?: string, password?: string) => void) => void;

export interface WindowNetwork {
  /** The settings in effect, to the window's sessions */
  apply(): Promise<void>;
}

/** Called before the app is built, so that its first request already asks macOS. `sessions`: the app's own first. */
export function windowNetwork(electron: { on(event: 'login', fn: LoginListener): unknown }, sessions: ProxySession[]): WindowNetwork {
  let ready: Promise<unknown> = Promise.resolve();
  // (a session that still has a proxy of the settings would name that one)
  useSystemProxy(async (url) => {
    await ready;
    return sessions[0].resolveProxy(url);
  });
  electron.on('login', (event, _wc, details, auth, callback) => {
    if (!auth.isProxy) return;
    const own = parseProxy(networkSettings().proxy);
    const login = own && proxyLogin(own);
    const port = Number(own?.port) || (own?.protocol === 'https:' ? 443 : 80);
    // Once: a proxy that turns them down is not asked for ever
    if (!own || !login || !details.firstAuthAttempt || auth.host !== own.hostname.replace(/^\[|\]$/g, '') || auth.port !== port) return;
    event.preventDefault();
    callback(login.name, login.password);
  });
  return {
    apply() {
      const want = windowProxy();
      const next = Promise.all(
        sessions.map(async (s) => {
          await s.setProxy(want);
          await s.closeAllConnections();
        }),
      ).then(
        () => undefined,
        (err: unknown) => console.warn('[network] the window did not take the proxy:', err),
      );
      ready = next;
      return next;
    },
  };
}

/** What the model's requests go through, or, with a model on this machine, what a request to the internet would */
async function proxyOf(cfg: AppConfig): Promise<string | null> {
  let url = new URL(RELEASES_API);
  try {
    const model = new URL(resolveProvider(cfg).baseURL);
    if (!isLoopback(model.hostname)) url = model;
  } catch {
    /* no address */
  }
  const way = (await waysTo(url))[0];
  return way ? `${way.proxy.protocol}//${way.proxy.host}` : null;
}

/** What is in effect, for Settings and `silo doctor` */
export async function networkStatus(cfg: AppConfig): Promise<NetworkStatus> {
  const use = proxyInUse();
  const ca = extraCa();
  const client = clientCert();
  return {
    proxy: use.address ?? (use.from === 'system' ? await proxyOf(cfg) : null),
    from: use.source,
    noProxy: exceptions(),
    ...(ca ? { caFile: { path: tilde(ca.path), from: ca.from, count: ca.certs.length, ...(ca.problem ? { problem: ca.problem } : {}) } } : {}),
    ...(client ? { clientCert: { path: tilde(client.path), ...(client.problem ? { problem: client.problem } : {}) } } : {}),
    offline: isOffline(),
    ...(use.other ? { problem: use.other } : {}),
  };
}

/** Changes when anything about the way to the network does, the `env` block of settings.json included */
const stamp = (): string => JSON.stringify([networkSettings(), proxyInUse(), exceptions(), extraCa()?.path]);

export function setupNetwork(app: AppHost, win: WindowNetwork, tokens: FileTokenStore): void {
  void win.apply();
  let known = stamp();
  app.onConfig(() => {
    const now = stamp();
    if (now === known) return;
    known = now;
    void win.apply().then(() => {
      // What could not be reached may be reachable now
      for (const s of app.mcp?.list() ?? []) if (s.status === 'error') void app.mcp?.reconnect(s.name, s.scope).catch(() => undefined);
    });
  });
  let running: Promise<ReachResult[]> | null = null;
  app.rpc.handle('network.status', () => networkStatus(app.config()));
  app.rpc.handle('network.check', () => {
    running ??= checkReach(app.config(), { tokens }, (r) => app.push('network:checked', r)).finally(() => (running = null));
    return running;
  });
}
