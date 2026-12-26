// What a run may cost and how long it may work. A limit is hard: at it no step starts, what runs is stopped, and the
// run waits for a person to raise it. Pure.

import type { FlowLimits } from '../../shared/flows';
import type { RunState } from './state';

export const DEFAULT_LIMITS: FlowLimits = { usd: 5, minutes: 60 };

const round = (n: number): string => String(Math.round(n * 100) / 100);
const dollars = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** "$4, 40 min, 500000 tokens" */
export function limitsText(l: FlowLimits): string {
  return [l.usd === undefined ? '' : dollars(l.usd), l.minutes === undefined ? '' : `${round(l.minutes)} min`, l.tokens === undefined ? '' : `${Math.round(l.tokens).toLocaleString('en-US')} tokens`].filter(Boolean).join(', ');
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

/** Spent so far. `usd` is missing when a model's price is unknown; `known` is what the priced ones came to. */
export function spentOf(state: RunState): { usd?: number; known: number; tokens: number } {
  const all = [...state.spent.values()];
  const known = all.reduce((n, s) => n + (s.usd ?? 0), 0);
  return { ...(all.every((s) => s.usd !== undefined) ? { usd: known } : {}), known, tokens: all.reduce((n, s) => n + s.tokens, 0) };
}

/** What going on adds: the most of these that is at most this share of what the run has used. The sum is a multiple of `by` */
const MORE = {
  cents: { from: [0.1, 0.25, 0.5], share: 0.75, by: 0.05 },
  usd: { from: [1, 2, 5, 10, 20, 50, 100], share: 0.75, by: 1 },
  tokens: { from: [50_000, 100_000, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000], share: 0.75, by: 10_000 },
  minutes: { from: [5, 10, 15, 30, 60, 120], share: 0.35, by: 1 },
};

/**
 * The limit that gets a run going again which stands at this one. It counts from where the run is: a step can end well
 * above its limit, and a new one between the two would stop the run again at once.
 */
export function raised(state: RunState): FlowLimits | undefined {
  const at = state.paused?.reached;
  const limit = at && state.limits[at];
  if (!at || limit === undefined) return undefined;
  const spent = spentOf(state);
  const used = Math.max(limit, { usd: spent.known, tokens: spent.tokens, minutes: state.ms / 60_000 }[at]);
  const { from, share, by } = MORE[at === 'usd' && used < 1 ? 'cents' : at];
  const more = from.filter((n) => n <= used * share).pop() ?? from[0];
  // (0.15 / 0.05 is 2.9999…: what is a hair above a step is that step)
  const base = Math.ceil(used / by - 1e-9) * by;
  return { [at]: Math.round((base + more) * 100) / 100 };
}

/** As --limits reads it, which takes no comma within a number: "$4, 40 min, 60k tokens" */
export const limitsTyped = (l: FlowLimits): string =>
  [l.usd === undefined ? '' : dollars(l.usd), l.minutes === undefined ? '' : `${l.minutes} min`, l.tokens === undefined ? '' : l.tokens % 1000 ? `${l.tokens} tokens` : `${l.tokens / 1000}k tokens`].filter(Boolean).join(', ');

/** The limit a run is at, and the sentence for it. Dollars count as far as prices are known. */
export function limitReached(state: RunState, ms: number): { reached: keyof FlowLimits; reason: string } | null {
  const { limits } = state;
  const spent = spentOf(state);
  const minutes = ms / 60_000;
  const hit: [keyof FlowLimits, string, string] | null =
    limits.usd !== undefined && spent.known >= limits.usd
      ? ['usd', limitsText({ usd: limits.usd }), `${dollars(spent.known)} spent`]
      : limits.tokens !== undefined && spent.tokens >= limits.tokens
        ? ['tokens', limitsText({ tokens: limits.tokens }), `${spent.tokens.toLocaleString('en-US')} used`]
        : limits.minutes !== undefined && minutes >= limits.minutes
          ? ['minutes', limitsText({ minutes: limits.minutes }), `${round(minutes)} min worked`]
          : null;
  return hit ? { reached: hit[0], reason: `The limit of ${hit[1]} is reached (${hit[2]}). Raise it to go on, or end the run.` } : null;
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
