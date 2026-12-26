// What a model costs, in dollars per million tokens: the list prices this app knows, the prices somebody set (`prices` in
// settings.json), and which of the two counts. Where an organisation limits the dollars of a request, a price of the
// person's own does not make the limit wider. What a session has cost is summed in providers/cost.ts.

import type { AppConfig, ModelPrice } from '../../shared/types';
import { num } from '../platform';

/** Dollars per million tokens. cacheWrite: a five-minute cache write; cacheWrite1h: a one-hour one. */
export interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
}

/** A model of the built-in table: its rates, and the higher rates of a request whose prompt is over `long.over` tokens. */
export interface TableEntry extends Rates {
  id: string;
  long?: Rates & { over: number };
}

const r = (input: number, cacheWrite: number, cacheWrite1h: number, cacheRead: number, output: number): Rates => ({ input, cacheWrite, cacheWrite1h, cacheRead, output });

/**
 * Anthropic's list prices, read from https://platform.claude.com/docs/en/about-claude/pricing on 2026-11-10 ("Model
 * pricing": base input, 5m cache writes, 1h cache writes, cache hits, output). Used only for a call to Anthropic's own
 * API. Claude Haiku 5.5 "is priced by prompt length": a request whose prompt (all of its input tokens, cache reads and
 * writes included) is over 100,000 tokens pays the second set of rates. Retired models (Opus 4.1, Opus 4, Sonnet 4)
 * are left out. The ids follow the page's model ID format (claude-{name}-{major}[-{minor}], with a -YYYYMMDD
 * snapshot before the 4.6 generation, which is stripped before the lookup).
 */
export const PRICE_TABLE: TableEntry[] = [
  { id: 'claude-fable-5-2', ...r(8, 10, 16, 0.2, 40) },
  { id: 'claude-mythos-5-2', ...r(8, 10, 16, 0.2, 40) },
  { id: 'claude-fable-5-1', ...r(10, 12.5, 20, 0.25, 50) },
  { id: 'claude-mythos-5-1', ...r(10, 12.5, 20, 0.25, 50) },
  { id: 'claude-fable-5', ...r(10, 12.5, 20, 1, 50) },
  { id: 'claude-mythos-5', ...r(10, 12.5, 20, 1, 50) },
  { id: 'claude-opus-5-5', ...r(4, 5, 8, 0.2, 20) },
  { id: 'claude-opus-5', ...r(5, 6.25, 10, 0.5, 25) },
  { id: 'claude-opus-4-8', ...r(5, 6.25, 10, 0.5, 25) },
  { id: 'claude-opus-4-7', ...r(5, 6.25, 10, 0.5, 25) },
  { id: 'claude-opus-4-6', ...r(5, 6.25, 10, 0.5, 25) },
  { id: 'claude-opus-4-5', ...r(5, 6.25, 10, 0.5, 25) },
  { id: 'claude-sonnet-5-5', ...r(2, 2.5, 4, 0.1, 10) },
  { id: 'claude-sonnet-5', ...r(2, 2.5, 4, 0.2, 10) },
  { id: 'claude-sonnet-4-6', ...r(3, 3.75, 6, 0.3, 15) },
  { id: 'claude-sonnet-4-5', ...r(3, 3.75, 6, 0.3, 15) },
  { id: 'claude-haiku-5-5', ...r(0.1, 0.125, 0.2, 0.01, 0.5), long: { over: 100_000, ...r(0.5, 0.625, 1, 0.05, 2.5) } },
  { id: 'claude-haiku-4-5', ...r(1, 1.25, 2, 0.1, 5) },
];

/** The table's entry for a model id ("claude-haiku-4-5-20251001" finds claude-haiku-4-5), if it has one. */
export function tableEntry(model: string): TableEntry | undefined {
  const id = String(model ?? '').trim().toLowerCase().replace(/-\d{8}$/, '');
  return PRICE_TABLE.find((e) => e.id === id);
}

/** The price somebody set for the model */
export const ownPrice = (model: string, prices: AppConfig['prices']): ModelPrice | undefined => (prices && Object.prototype.hasOwnProperty.call(prices, model) ? prices[model] : undefined);

/** A user price's higher rates, when it has complete ones */
export function longPrice(p: ModelPrice): { over: number; rates: Rates } | undefined {
  const rates = userRates(p.long);
  const over = num(p.long?.over);
  return rates && over ? { over, rates } : undefined;
}

/** A user-set price as rates: cacheRead and cacheWrite default to the input price; a one-hour write costs cacheWrite. */
export function userRates(p: ModelPrice | undefined): Rates | null {
  if (!p || typeof p !== 'object') return null;
  const input = num(p.input);
  const output = num(p.output);
  if (input === undefined || output === undefined) return null;
  const cacheWrite = num(p.cacheWrite) ?? input;
  return { input, output, cacheRead: num(p.cacheRead) ?? input, cacheWrite, cacheWrite1h: num(p.cacheWrite1h) ?? cacheWrite };
}

/** What decides a call's price: the model, whether it went to Anthropic's own API, on a ChatGPT plan, and over the model's step */
interface Priced {
  model: string;
  anthropic?: true;
  plan?: true;
  long?: true;
}

/** The rates a bucket is priced at: the user's price for its model, else the table's (Anthropic's API only), else null (a ChatGPT plan's calls have none). */
export function ratesFor(b: Priced, prices: AppConfig['prices']): Rates | null {
  if (b.plan) return null;
  const set = ownPrice(b.model, prices);
  const own = userRates(set);
  if (own) return (b.long && longPrice(set!)?.rates) || own;
  if (!b.anthropic) return null;
  const e = tableEntry(b.model);
  if (!e) return null;
  return b.long && e.long ? e.long : e;
}

/** Whether a call from there has a price: the user's, or the table's. */
export function priced(src: Pick<Priced, 'model' | 'plan'> & { anthropic: boolean }, prices: AppConfig['prices']): boolean {
  return ratesFor({ model: src.model, plan: src.plan, ...(src.anthropic ? { anthropic: true as const } : {}) }, prices) !== null;
}

/** Whether calls to this address cost what the table says */
export function listPriced(baseURL: string): boolean {
  try {
    return new URL(baseURL).hostname === 'api.anthropic.com';
  } catch {
    return false;
  }
}

/**
 * The prices that count of a person's own where an organisation limits the dollars and sets no prices itself: of a model
 * the table knows, each rate where it is no lower than the table's, else that one; of any other model none, since nobody
 * can tell what is too low (providers/allowed.ts then says that its price is not known).
 */
export function pricesNoLower(yours: AppConfig['prices']): AppConfig['prices'] {
  const out: Record<string, ModelPrice> = {};
  for (const [model, p] of Object.entries(yours ?? {})) {
    const e = tableEntry(model);
    const mine = userRates(p);
    if (!e || !mine) continue;
    const long = longPrice(p);
    const over = Math.min(long?.over ?? Infinity, e.long?.over ?? Infinity);
    out[model] = { ...higher(mine, e), ...(Number.isFinite(over) ? { long: { over, ...higher(long?.rates ?? mine, e.long ?? e) } } : {}) };
  }
  return Object.keys(out).length ? out : undefined;
}

const higher = (a: Rates, b: Rates): Rates => ({ input: Math.max(a.input, b.input), output: Math.max(a.output, b.output), cacheRead: Math.max(a.cacheRead, b.cacheRead), cacheWrite: Math.max(a.cacheWrite, b.cacheWrite), cacheWrite1h: Math.max(a.cacheWrite1h, b.cacheWrite1h) });
