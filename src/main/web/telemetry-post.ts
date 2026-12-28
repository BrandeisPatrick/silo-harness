// The way out for telemetry (records/telemetry.ts, docs/telemetry.md): one body of OpenTelemetry's protocol, as JSON over
// HTTP, to the address the person or the organisation named. A redirect is not followed: the headers are for that address.

import dns from 'node:dns';
import type { AppConfig } from '../../shared/types';
import { expandEnvRefs, isLoopback, isOffline, netFetch, offlineWords, reachMessage, scrub } from '../platform';
import { blockedReason } from './address';

/** What went wrong; `again`: it may work later */
export interface NotSent {
  error: string;
  again: boolean;
  offline?: boolean;
}

/** With network.offline a server of the own network is still asked, a public one never */
async function inside(host: string): Promise<boolean> {
  if (isLoopback(host)) return true;
  const all = await dns.promises.lookup(host.replace(/^\[|\]$/g, ''), { all: true }).catch(() => []);
  return all.length > 0 && all.every((a) => blockedReason(a.address) !== null);
}

/** Null: it is there. `stop`: nobody waits for it any more */
export async function postTelemetry(to: AppConfig['telemetry'], what: 'traces' | 'metrics', body: unknown, ms: number, stop?: AbortSignal): Promise<NotSent | null> {
  const url = new URL(to?.endpoint ?? '');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/v1/${what}`;
  if (isOffline() && !(await inside(url.hostname))) return { error: offlineWords('Nothing is sent'), again: false, offline: true };
  try {
    const headers = Object.fromEntries(Object.entries(to?.headers ?? {}).map(([k, v]) => [k, expandEnvRefs(v)]));
    const res = await netFetch(url, { method: 'POST', redirect: 'manual', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(ms), ...(stop ? [stop] : [])]) });
    await res.body?.cancel().catch(() => undefined);
    return res.ok ? null : { error: `${url.host} answered ${res.status}`, again: res.status === 429 || res.status >= 500 };
  } catch (err) {
    return { error: scrub(reachMessage(err) ?? (err instanceof Error ? err.message : String(err))), again: true };
  }
}
