// What a request may cost (`limits` in settings.json, --max-usd and --max-tokens of `silo run`). A request is what the
// user asked for with everything done for it: the run, its goal's rounds, the title, Auto mode's checks, compactions, and
// what the sub-sessions it started do, whose reports may start more runs of this session. All of that adds to one tally
// (providers/cost.ts), which the run loop looks at before each model call (agent.ts). The user's next message is a new
// request with a tally of its own.

import type { AppConfig } from '../../shared/types';
import { managedValue, priced, WHO } from '../config';
import { type CallSource, formatUsd, isOllama, joinRequest, requestCost, startRequest } from '../providers';
import type { Session, SessionStore } from '../sessions';
import type { SendOptions } from './agent';

/** What a run that starts now counts toward: the request it is a part of, or a new one. */
export function openRequest(session: Session, opts: SendOptions, store: SessionStore, running: (id: string) => boolean): void {
  const from = opts.origin === 'session' && opts.from ? store.get(opts.from) : undefined;
  // A sub-session's report: this session goes on with what it was at
  if (opts.goesOn || from?.parentId === session.id) joinRequest(session, session);
  // Another session asks for it, on its own request while it runs. When it does not, the user sent it from there
  else if (from && running(from.id)) joinRequest(session, from);
  else startRequest(session, ...(from ? [from] : []));
}

const count = (n: number) => `${Math.round(n).toLocaleString('en-US')} tokens`;
/** Cents, and more digits for less than one */
const dollars = (usd: number) => (usd > 0 && usd < 0.01 ? `$${Number(usd.toPrecision(2))}` : formatUsd(usd));

/** The limits for people ("$5.00", "$5.00 or 200,000 tokens"); '' without any. */
export function limitText(limits: AppConfig['limits']): string {
  return [limits?.usd ? dollars(limits.usd) : '', limits?.tokens ? count(limits.tokens) : ''].filter(Boolean).join(' or ');
}

/** A limit a request reached, and what it has used up of it, in words */
export interface OverLimit {
  key: 'limits.usd' | 'limits.tokens';
  /** The limit itself */
  of: number;
  text: string;
}

/** The limit the session's request reached; null while it may go on. */
export function overLimit(session: Session, cfg: Pick<AppConfig, 'limits' | 'prices'>): OverLimit | null {
  const { usd, tokens } = cfg.limits ?? {};
  if (!usd && !tokens) return null;
  const spent = requestCost(session, cfg.prices);
  if (usd && spent.usd >= usd) return { key: 'limits.usd', of: usd, text: `Stopped at the spending limit: this request cost ${dollars(spent.usd)} of ${dollars(usd)}.` };
  if (tokens && spent.tokens >= tokens) return { key: 'limits.tokens', of: tokens, text: `Stopped at the spending limit: this request used ${Math.round(spent.tokens).toLocaleString('en-US')} of ${count(tokens)}.` };
  return null;
}

/** Whether the limit `now` of this setting is the organisation's (an agent of yours can have a lower one) */
export const limitIsTheirs = (key: string, now: number): boolean => managedValue(key) === now;

/** What to do about the limit `now` when it is too low, after "or" or a semicolon: `how`, or whom to ask where an organisation set it */
export const raiseIt = (key: string, now: number, how: string): string => (limitIsTheirs(key, now) ? `ask ${WHO} to raise it: your organisation sets it` : how);

/** Said before a run whose model has no known price, so that nobody counts on the limit in dollars; null when it holds. */
export function unpricedNote(cfg: AppConfig, src: CallSource): string | null {
  const { usd, tokens } = cfg.limits ?? {};
  // (a model on the user's own computer costs nothing)
  if (!usd || isOllama(cfg) || priced(src, cfg.prices)) return null;
  const why = src.plan ? 'Calls on your ChatGPT plan have no price' : `The price of ${src.model} is not known`;
  const then = tokens ? `only the limit of ${count(tokens)} holds` : `the limit of ${dollars(usd)} cannot hold`;
  // (what an organisation limits, its own prices and limits put right)
  if (managedValue('limits.usd') !== undefined) return `${why}, so ${then}.`;
  const what = src.plan ? (tokens ? '' : ' Set limits.tokens instead.') : ` Set its price under "prices" in settings.json${tokens ? '' : ', or limits.tokens'}.`;
  return `${why}, so ${then}.${what}`;
}
