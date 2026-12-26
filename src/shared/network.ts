// The way to the network: what a settings.json says about it, what is in effect, and the check of every connection in
// use (`silo doctor --reach`, Settings → Developer → Check connections). Types only.

/** AppConfig.network: from the user's own settings.json alone, never a project's */
export interface NetworkConfig {
  /** http://host:port or https://host:port, with name:password@ when the proxy wants them; "none": no proxy, whatever the environment and macOS say */
  proxy?: string;
  /** Hosts reached without the proxy: names (what is under them too), addresses, ranges (10.0.0.0/8) */
  noProxy?: string[] | string;
  /** A PEM file with certificate authorities to trust beside the known ones */
  caFile?: string;
  /** The client certificate and its key, PEM files (the key may be in the certificate's) */
  clientCert?: string;
  clientKey?: string;
  /** The app itself asks nothing of the public internet: no update check, no web search or fetch, no CDN in artifacts */
  offline?: boolean;
}

/** What is in effect now, for Settings. No name or password of a proxy, ever. */
export interface NetworkStatus {
  /** The proxy for the model's address (or in general), or null for none */
  proxy: string | null;
  /** Where that comes from: "network.proxy", "HTTPS_PROXY", "macOS"; '' when nothing says anything */
  from: string;
  noProxy: string[];
  caFile?: { path: string; from: string; count: number; problem?: string };
  clientCert?: { path: string; problem?: string };
  offline: boolean;
  /** Something set that cannot be used, in one sentence */
  problem?: string;
}

/** What a check looked at */
export type ReachKind = 'model' | 'models' | 'search' | 'mcp' | 'updates' | 'git' | 'telemetry';

/** One connection, tried */
export interface ReachResult {
  kind: ReachKind;
  /** What the user calls it: "Anthropic, claude-…", "MCP server github" */
  name: string;
  /** Its host ('' when it has none) */
  host: string;
  /** Not tried, and why: off, offline, not trusted */
  skipped?: string;
  ok: boolean;
  ms: number;
  /** The proxy it went through */
  via?: string;
  /** Who signed its certificate, when that is not one of the public authorities */
  issuer?: string;
  /** Not ok: the reason and what to do */
  error?: string;
}

export interface NetworkRpc {
  'network.status': () => NetworkStatus;
  /** Tries every connection in use; each result also comes as `network:checked` when it is there */
  'network.check': () => ReachResult[];
}

export interface NetworkEvents {
  'network:checked': ReachResult;
}
