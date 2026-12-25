// What a run may cost and how long it may work. A limit is hard: at it no step starts, what runs is stopped, and the
// run waits for a person to raise it. Pure.

import type { FlowLimits } from '../../shared/flows';
import type { RunState } from './state';
import { spentOf } from './state';

export const DEFAULT_LIMITS: FlowLimits = { usd: 5, minutes: 60 };

const round = (n: number): string => String(Math.round(n * 100) / 100);

/** "$4, 40 min, 500000 tokens" */
export function limitsText(l: FlowLimits): string {
  return [l.usd === undefined ? '' : `$${round(l.usd)}`, l.minutes === undefined ? '' : `${round(l.minutes)} min`, l.tokens === undefined ? '' : `${Math.round(l.tokens).toLocaleString('en-US')} tokens`].filter(Boolean).join(', ');
}

/** What the file leaves out comes from the settings, and what those leave out from the app: a run always has limits */
export function limitsFor(file: FlowLimits, settings: FlowLimits | undefined): FlowLimits {
  const out: FlowLimits = {};
  for (const k of ['usd', 'minutes', 'tokens'] as const) {
    const n = file[k] ?? settings?.[k] ?? DEFAULT_LIMITS[k];
    if (n !== undefined) out[k] = n;
  }
  return out;
}

/** The limit a run is at, and the sentence for it. Dollars count as far as prices are known. */
export function limitReached(state: RunState, ms: number): { reached: keyof FlowLimits; reason: string } | null {
  const { limits } = state;
  const spent = spentOf(state);
  const minutes = ms / 60_000;
  const hit: [keyof FlowLimits, string, string] | null =
    limits.usd !== undefined && spent.known >= limits.usd
      ? ['usd', limitsText({ usd: limits.usd }), `$${round(spent.known)} spent`]
      : limits.tokens !== undefined && spent.tokens >= limits.tokens
        ? ['tokens', limitsText({ tokens: limits.tokens }), `${spent.tokens.toLocaleString('en-US')} used`]
        : limits.minutes !== undefined && minutes >= limits.minutes
          ? ['minutes', limitsText({ minutes: limits.minutes }), `${round(minutes)} min worked`]
          : null;
  return hit ? { reached: hit[0], reason: `The limit of ${hit[1]} is reached (${hit[2]}). Raise it to go on, or stop.` } : null;
}

/** Why these limits do not do, or null */
export function badLimits(limits: unknown): string | null {
  if (limits === undefined || limits === null) return null;
  if (typeof limits !== 'object' || Array.isArray(limits)) return 'Limits are dollars (usd), minutes and tokens.';
  for (const [k, v] of Object.entries(limits)) {
    if (k !== 'usd' && k !== 'minutes' && k !== 'tokens') return `"${k}" is not a limit. They are usd, minutes and tokens.`;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return `The limit "${k}" must be a number above 0.`;
  }
  return null;
}
