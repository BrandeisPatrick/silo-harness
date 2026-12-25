// What a run's errors say to the user: a provider's refusal in plain words, and never with a key in it.

import type { AppConfig } from '../../shared/types';
import { isContextLengthError } from '../sessions';
import { plainError, resolveProvider } from './providers';
import { networkMessage, scrub } from '../platform';
import { RetryGaveUp } from './retry';
import { chatGptWords } from './responses';

/**
 * What a run's error says: a service's refusal or an unreachable address in plain words, naming the provider and
 * what to check (plainError); anything else as it is. Never with a key.
 */
export function providerErrorMessage(err: unknown, cfg: AppConfig): string {
  // The retry loop gave up: one sentence that says so, then the provider's own message
  if (err instanceof RetryGaveUp) return `${err.lead} ${providerErrorMessage(err.last, cfg)}`;
  const e = err as { status?: unknown; name?: unknown };
  // (a ChatGPT plan's limit can also be reached in the middle of a reply, which has no status)
  const fromService = typeof e?.status === 'number' || chatGptWords(err) !== undefined || e?.name === 'APIConnectionError' || e?.name === 'APIConnectionTimeoutError';
  if (!fromService || isContextLengthError(err)) return errorMessage(err);
  try {
    return plainError(err, resolveProvider(cfg));
  } catch {
    return errorMessage(err);
  }
}

/** An error's message (what is wrong with the proxy or a certificate comes first), with any key the providers resolved taken out (a service's error may quote it). */
export function errorMessage(err: unknown): string {
  return scrub(networkMessage(err) ?? (err instanceof Error ? err.message : String(err)));
}
