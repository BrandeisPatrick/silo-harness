// The check of the connections (`silo doctor --reach`, Settings → Developer → Check connections): really calls each
// thing in use, the way the app itself would, and says for each whether it answered, how fast, through which proxy, and
// when it did not, why and what to do. The model is asked for one word, so a check costs a fraction of a cent. No
// Electron here, and nothing is changed: a server on this machine is not started, a server that wants a sign-in is
// told as such, and what an organisation does not allow (config/policy.ts) is not called.

import type { AppConfig } from '../../shared/types';
import type { ReachKind, ReachResult } from '../../shared/network';
import { type FileTokenStore, McpManager, myServers } from '../mcp';
import { envOf, isGitUrl, isOffline, offlineWords, projectFolder, safeGit, scrub, seeHost, tilde, waysTo } from '../platform';
import { policy, serverRefused } from '../config';
import { providerCatalog, resolveProvider, testProvider } from '../providers';
import { postTelemetry, providerHost, runSearch, searchLabel, searchSettings } from '../web';
import { installedPlugins, pluginRefused, pluginServers } from '../workspace';
import { githubJson, RELEASES_API } from './updates';

export interface ReachDeps {
  /** The sign-ins of MCP servers (mcp-auth.json in the app's data folder) */
  tokens: FileTokenStore;
  version?: string;
}

const LIMIT_MS = 30_000;

type Tried = Partial<Pick<ReachResult, 'ms' | 'error' | 'skipped'>>;
interface Look {
  kind: ReachKind;
  name: string;
  /** What is called: its host is shown, and looked at for the proxy and the certificate once it answered */
  url: string;
  try: () => Promise<Tried>;
}

/** An https, http or git address as a URL; "git@host:path" and what is no address at all: null */
function urlOf(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.hostname ? u : null;
  } catch {
    return null;
  }
}

const hostOf = (raw: string): string => urlOf(raw)?.host ?? /^[^@\s/]+@([\w.-]+):/.exec(raw)?.[1] ?? '';
const wordsOf = (err: unknown): string => scrub(err instanceof Error ? err.message : String(err));

function modelLooks(cfg: AppConfig): Look[] {
  const r = resolveProvider(cfg);
  if (r.error?.startsWith('There is no provider')) return [{ kind: 'model', name: r.name, url: '', try: () => Promise.resolve({ error: r.error }) }];
  return [
    {
      kind: 'model',
      name: `${r.label}${r.model ? ` · ${r.model}` : ''}`,
      url: r.baseURL,
      try: async () => {
        const t = await testProvider(r);
        return t.ok ? { ms: t.ms } : { ms: t.ms, error: t.error };
      },
    },
    {
      kind: 'models',
      name: `${r.label}: its list of models`,
      url: r.baseURL,
      try: async () => {
        const c = await providerCatalog(r, LIMIT_MS);
        if (c.listed) return {};
        return / has no list of models /.test(c.error ?? '') ? { skipped: 'this service has none; type the model’s name' } : { error: c.error };
      },
    },
  ];
}

function searchLook(cfg: AppConfig): Look[] {
  if (!cfg.webSearch?.provider) return [];
  const s = searchSettings(cfg);
  const url = providerHost(s) ? (s.provider === 'searxng' ? s.baseUrl : `https://${providerHost(s)}/`) : '';
  return [
    {
      kind: 'search',
      name: `Web search · ${searchLabel(s)}`,
      url,
      try: async () => {
        const no = url ? policy.why('web', url) : null;
        if (no) return { skipped: no };
        if (isOffline() && s.provider !== 'searxng') return { skipped: offlineWords('not tried,') };
        await runSearch(s, 'weather', 1, undefined, { signal: AbortSignal.timeout(LIMIT_MS) });
        return {};
      },
    },
  ];
}

function updateLook(cfg: AppConfig): Look {
  return {
    kind: 'updates',
    name: 'Updates',
    url: RELEASES_API,
    try: async () => {
      if (isOffline()) return { skipped: offlineWords('not tried,') };
      if (cfg.checkForUpdates === false) return { skipped: 'Check for updates is off' };
      await githubJson(RELEASES_API);
      return {};
    },
  };
}

/** An empty list: the server says whether it takes any, and has nothing to keep */
function telemetryLook(cfg: AppConfig): Look[] {
  const url = cfg.telemetry?.endpoint;
  if (!url) return [];
  return [
    {
      kind: 'telemetry',
      name: 'Telemetry',
      url,
      try: async () => {
        const no = await postTelemetry(cfg.telemetry, 'traces', { resourceSpans: [] }, LIMIT_MS);
        return no ? (no.offline ? { skipped: offlineWords('not tried,') } : { error: no.error }) : {};
      },
    },
  ];
}

/** The Git host of the installed plugins, each host once */
function gitLooks(): Look[] {
  const hosts = new Map<string, { source: string; plugins: string[] }>();
  for (const p of installedPlugins()) {
    if (!isGitUrl(p.record.source) || pluginRefused(p.record)) continue;
    const host = hostOf(p.record.source);
    const known = hosts.get(host);
    if (known) known.plugins.push(p.name);
    else hosts.set(host, { source: p.record.source, plugins: [p.name] });
  }
  return [...hosts.values()].map(({ source, plugins }) => ({
    kind: 'git' as const,
    name: `Plugins · ${plugins.slice(0, 3).join(', ')}${plugins.length > 3 ? ` and ${plugins.length - 3} more` : ''}`,
    url: source,
    try: async () => {
      await safeGit(['ls-remote', '--exit-code', '--', source, 'HEAD'], process.cwd(), LIMIT_MS);
      return {};
    },
  }));
}

/** The servers over HTTP, asked by a manager of their own: the sessions' connections stay as they are */
async function mcpLooks(cfg: AppConfig, deps: ReachDeps): Promise<{ looks: Look[]; close: () => Promise<void> }> {
  const folder = projectFolder(cfg.workingDirectory);
  /** Why an organisation does not allow a server: said in place of a failure */
  const refusals = new Set<string>();
  const m = new McpManager({
    getConfig: () => cfg,
    saveConfig: () => {},
    cwd: () => folder,
    env: () => envOf(cfg),
    plugins: pluginServers,
    mine: myServers,
    remoteOnly: true,
    refuses: (server) => {
      const no = serverRefused(server);
      if (no) refusals.add(no);
      return no;
    },
    version: deps.version,
    auth: { store: deps.tokens, openExternal: () => Promise.reject(new Error('a check signs in nowhere')) },
    connectTimeoutMs: LIMIT_MS,
    reconnect: { tries: 0 },
  });
  const started = Date.now();
  const settled = new Map<string, number>();
  const note = () => {
    for (const s of m.list()) if (s.status !== 'connecting' && !settled.has(`${s.scope}:${s.name}`)) settled.set(`${s.scope}:${s.name}`, Date.now() - started);
  };
  m.on('servers', note);
  const all = m.reload().then(note);
  const looks = m
    .list()
    .filter((s) => s.status !== 'disabled')
    .map((s): Look => ({
      kind: 'mcp',
      name: `MCP server · ${s.plugin ? s.plugin.server : s.name}`,
      url: s.target,
      try: async () => {
        await all;
        const now = m.get(s.name, s.scope);
        const ms = settled.get(`${s.scope}:${s.name}`) ?? Date.now() - started;
        switch (now?.status) {
          case 'connected':
            return { ms };
          case 'blocked':
            return { skipped: `not tried: ${tilde(folder)} names it, and you have not trusted it (Settings → MCP servers)` };
          case 'needs-auth':
            return { ms, error: 'It answers and wants you to sign in: Settings → MCP servers → Sign in.' };
          default:
            if (now?.error && refusals.has(now.error)) return { skipped: now.error };
            return { ms, error: now?.error ?? now?.status ?? 'it is gone' };
        }
      },
    }));
  return { looks, close: () => m.close() };
}

/** Tries every connection in use, all at once; `onResult` gets each as it is there. The list comes in a fixed order. */
export async function checkReach(cfg: AppConfig, deps: ReachDeps, onResult?: (r: ReachResult) => void): Promise<ReachResult[]> {
  const mcp = await mcpLooks(cfg, deps);
  const looks = [...modelLooks(cfg), ...searchLook(cfg), ...mcp.looks, updateLook(cfg), ...gitLooks(), ...telemetryLook(cfg)];
  try {
    return await Promise.all(
      looks.map(async (l) => {
        const started = Date.now();
        const t = await l.try().catch((err: unknown): Tried => ({ error: wordsOf(err) }));
        const r: ReachResult = { kind: l.kind, name: l.name, host: hostOf(l.url), ok: !t.error && !t.skipped, ms: t.skipped ? 0 : (t.ms ?? Date.now() - started) };
        if (t.skipped) r.skipped = t.skipped;
        else {
          if (t.error) r.error = scrub(t.error).replace(/\s*\n\s*/g, ' ');
          const url = urlOf(l.url);
          if (url && /^https?:$/.test(url.protocol)) {
            // (a call that failed says itself what is wrong with the certificate)
            const s = await (t.error ? Promise.resolve(waysTo(url)).then((w) => ({ way: w[0], seen: null })) : seeHost(url, AbortSignal.timeout(LIMIT_MS))).catch(() => null);
            if (s?.way) r.via = `${s.way.proxy.protocol}//${s.way.proxy.host}`;
            if (s?.seen && !s.seen.isPublic) r.issuer = s.seen.issuer;
          }
        }
        onResult?.(r);
        return r;
      }),
    );
  } finally {
    await mcp.close();
  }
}
