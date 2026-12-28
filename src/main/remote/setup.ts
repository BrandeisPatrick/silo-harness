// Remote control: a small web server inside the app, off by default, that lets the owner follow and steer their
// sessions from another device (a phone on the same network). The page lives in <appRoot>/remote/; the server
// pieces are the files beside this one. Loads under plain Node (no Electron import), so the test suite can run it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { App } from '../app';
import type { AuditService, FlowsService, RemoteService } from '../app';
import { policy } from '../config';
import type { RemoteStatus } from '../../shared/remote';
import { loadState, newToken, saveState, type RemoteState } from './store';
import { localName, makeCertificate, validUntil } from './certificate';
import { listenAddresses, RemoteServer, type Bind } from './server';

interface Patch {
  bind?: Bind;
  port?: number;
  https?: boolean;
}

/** The file a phone installs: its name is what the phone's owner sees arrive */
const CERTIFICATE_FILE = 'Silo Harness.crt';

export interface RemoteController extends RemoteService {
  configure(patch: Patch): Promise<RemoteStatus>;
  newLink(): Promise<RemoteStatus>;
  certificate(which?: unknown): Promise<RemoteStatus>;
  /** Stops the server without changing the setting (quit) */
  shutdown(): Promise<void>;
}

/** Validates a configure patch from the window: unknown values are refused, not guessed at. */
function cleanPatch(patch: unknown): Patch {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  const out: Patch = {};
  if (p.bind !== undefined) {
    if (p.bind !== 'localhost' && p.bind !== 'lan') throw new Error('bind must be "localhost" or "lan".');
    out.bind = p.bind;
  }
  if (p.port !== undefined) {
    if (typeof p.port !== 'number' || !Number.isInteger(p.port) || p.port < 0 || p.port > 65535) throw new Error('port must be a whole number from 0 to 65535 (0: any free port).');
    out.port = p.port;
  }
  if (p.https !== undefined) {
    if (typeof p.https !== 'boolean') throw new Error('https must be true or false.');
    out.https = p.https;
  }
  return out;
}

/** `reveal`: shows a file in Finder. `name`: this Mac's name on the network. */
export interface RemoteOptions {
  reveal?: (file: string) => void | Promise<void>;
  name?: () => string | null;
}

export function createRemote(app: App, opts: RemoteOptions = {}): RemoteController {
  const reveal = opts.reveal ?? (async (file: string) => (await import('electron')).shell.showItemInFolder(file));
  const nameNow = opts.name ?? localName;
  let state: RemoteState = loadState(app.userData);
  let clients = 0;
  let startedAt: number | undefined;
  let error: string | undefined;
  const server = new RemoteServer(app, state.token, (n) => {
    if (n === clients) return;
    clients = n;
    push();
  });

  /** What a certificate has to cover: the name first, since a phone's link to it survives a new address */
  const names = (): string[] => {
    const own = nameNow();
    return [...(own ? [own] : []), ...listenAddresses('lan').filter((a) => a !== '127.0.0.1')];
  };
  const renew = () => {
    const at = names();
    const label = `Silo Harness on ${(at[0] ?? os.hostname()).replace(/\.local$/, '')}`;
    state = { ...state, certificate: makeCertificate(at.length ? at : ['127.0.0.1'], label) };
    saveState(app.userData, state);
  };
  let named: string | null = null;
  const certificate = (): RemoteStatus['certificate'] => {
    const c = state.certificate;
    const until = c && validUntil(c);
    if (!c || !until) return undefined;
    const covered = named ? c.names.includes(named) : listenAddresses('lan').some((a) => c.names.includes(a));
    return { until, stale: !covered };
  };

  const status = (): RemoteStatus => {
    const cfg = app.config().remote;
    const l = server.listening;
    return {
      enabled: cfg.enabled,
      running: !!l,
      bind: l?.bind ?? cfg.bind,
      port: l?.port ?? null,
      urls: server.urls(),
      clients,
      https: cfg.https === true,
      ...(cfg.https && certificate() ? { certificate: certificate() } : {}),
      ...(l && startedAt ? { startedAt } : {}),
      ...((refused() ?? error) ? { error: refused() ?? error } : {}),
      ...(refused() ? { refused: refused()! } : {}),
    };
  };
  const push = () => app.push('remote:changed', status());
  const refused = () => policy.why('feature', 'remoteControl');

  /** Where the server should listen, per the setting; null when it should be off. */
  const desired = (): { bind: Bind; port: number; https: boolean } | null => {
    const r = app.config().remote;
    const bind = r.bind === 'localhost' ? 'localhost' : 'lan';
    // (this Mac talking to itself needs none)
    return r.enabled && !refused() ? { bind, port: r.port, https: r.https === true && bind === 'lan' } : null;
  };

  const replaceToken = () => {
    state = { ...state, token: newToken(), plain: false };
    saveState(app.userData, state);
    server.setToken(state.token);
    app.service<AuditService>('audit')?.note({ event: 'remote', change: 'new link' });
  };

  // One change at a time: a start racing a stop must not leave a server nobody tracks.
  let chain: Promise<void> = Promise.resolve();
  let quitting = false;
  let latest: Promise<RemoteStatus> | null = null;
  const reconcile = (): Promise<RemoteStatus> => {
    chain = chain.then(async () => {
      const want = quitting ? null : desired();
      const have = server.listening;
      const samePort = (port: number) => (want!.port === 0 ? port === state.port || state.port === null : port === want!.port);
      if (want && have && have.bind === want.bind && have.https === want.https && samePort(have.port)) return;
      if (have) {
        await server.close();
        startedAt = undefined;
      }
      if (!want) {
        error = undefined;
        return;
      }
      try {
        if (want.https) {
          named = nameNow();
          if (!state.certificate || !validUntil(state.certificate)) renew();
          // Links that went over the network in plain HTTP could have been read there: they stop here
          if (state.plain) replaceToken();
        } else if (want.bind === 'lan' && !state.plain) {
          state = { ...state, plain: true };
          saveState(app.userData, state);
        }
        const secure = want.https ? state.certificate : null;
        let port: number;
        if (want.port !== 0) {
          port = await server.listen(want.bind, want.port, secure);
        } else {
          // 0: the port picked last time keeps old links working; if something else took it, pick a new one.
          try {
            port = await server.listen(want.bind, state.port ?? 0, secure);
          } catch {
            port = await server.listen(want.bind, 0, secure);
          }
          if (port !== state.port) {
            state = { ...state, port };
            saveState(app.userData, state);
          }
        }
        startedAt = Date.now();
        error = undefined;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        console.warn('[remote] could not start:', error);
      }
    });
    latest = chain.then(() => {
      push();
      return status();
    });
    return latest;
  };

  /**
   * Saves the setting. When that changed it, the config subscription below has already queued the restart, and its
   * result is what the caller gets; otherwise (nothing changed, e.g. a retry after an error) it runs here.
   */
  const apply = (patch: Patch & { enabled?: boolean }): Promise<RemoteStatus> => {
    const before = latest;
    app.updateConfig((c) => ({ ...c, remote: { ...c.remote, ...patch } }));
    return latest !== before && latest ? latest : reconcile();
  };

  // A change from anywhere (the Settings panel saving the whole config, a settings file) is applied the same way.
  app.onConfig((next, prev) => {
    const a = next.remote;
    const b = prev.remote;
    if (a.enabled !== b.enabled || a.bind !== b.bind || a.port !== b.port || a.https !== b.https) void reconcile();
  });

  policy.onChange(() => void reconcile());

  // Every session's events feed the open streams.
  app.events.on((sessionId, ev) => server.stream.publish(sessionId, ev));
  // (flows are set up before the remote)
  const flows = app.service<FlowsService>('flows');
  flows?.onState(() => server.stream.flowsChanged());
  flows?.onCommandRuns(() => server.stream.flowsChanged());

  return {
    status,
    // (what is not allowed is not saved either: it would start by itself the day it is)
    start: async () => (refused() ? status() : apply({ enabled: true })),
    stop: () => apply({ enabled: false }),
    configure: async (patch) => apply(cleanPatch(patch)),
    newLink: async () => {
      await chain;
      replaceToken();
      // (the new one goes the way of the old where the page is plain HTTP)
      const l = server.listening;
      if (l?.bind === 'lan' && !l.https) {
        state = { ...state, plain: true };
        saveState(app.userData, state);
      }
      push();
      return status();
    },
    certificate: async (which) => {
      if (which !== undefined && which !== 'new') throw new Error('The certificate is shown, or made new.');
      await chain;
      if (!app.config().remote.https) throw new Error('Turn on HTTPS first.');
      if (which === 'new' || !state.certificate || !validUntil(state.certificate)) {
        named = nameNow();
        renew();
        server.setCertificate(state.certificate!);
        push();
      }
      const file = path.join(app.userData, CERTIFICATE_FILE);
      fs.writeFileSync(file, state.certificate!.root);
      await reveal(file);
      return status();
    },
    shutdown: async () => {
      quitting = true;
      await reconcile();
    },
  };
}

export function setupRemote(app: App, opts: RemoteOptions = {}): void {
  const remote = createRemote(app, opts);
  app.rpc.handle('remote.status', () => remote.status());
  app.rpc.handle('remote.start', () => remote.start());
  app.rpc.handle('remote.stop', () => remote.stop());
  app.rpc.handle('remote.configure', (patch) => remote.configure(patch));
  app.rpc.handle('remote.newLink', () => remote.newLink());
  app.rpc.handle('remote.certificate', (which) => remote.certificate(which));
  app.provide('remote', { status: remote.status, start: remote.start, stop: remote.stop } satisfies RemoteService);
  app.onQuit(() => remote.shutdown());
  if (app.config().remote.enabled) void remote.start();
}
