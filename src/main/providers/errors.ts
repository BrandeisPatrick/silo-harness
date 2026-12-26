// What a run's errors say to the user: a provider's refusal in plain words, and never with a key in it.

import type { AppConfig, ErrorHelp } from '../../shared/types';
import { isContextLengthError } from '../sessions';
import { explainError, isUnreachable, NoModel, NotReady, plainError, resolveProvider } from './providers';
import { networkMessage, scrub } from '../platform';
import { RetryGaveUp, statusOf, StreamDropped } from './retry';
import { chatGptWords } from './responses';

/** A service answered with an error, or could not be reached (as opposed to an error of the app's own) */
function fromService(err: unknown): boolean {
  // (a ChatGPT plan's limit can also be reached in the middle of a reply, which has no status; a reply that broke off
  // says so itself)
  return typeof (err as { status?: unknown })?.status === 'number' || chatGptWords(err) !== undefined || networkMessage(err) !== null || (isUnreachable(err) && !(err instanceof StreamDropped));
}

/** The retry loop gave up: one sentence that says so, then the provider's own message; "Could not reach" is said once. */
function afterTries(gaveUp: RetryGaveUp, said: string): string {
  const tries = /after (\d+) tries:$/.exec(gaveUp.lead);
  return tries && said.startsWith('Could not reach ') ? `${said} Tried ${tries[1]} times.` : `${gaveUp.lead} ${said}`;
}

/**
 * What a run's error says: a service's refusal or an unreachable address in plain words, naming the provider and
 * what to check (plainError); anything else as it is. Never with a key.
 */
export function providerErrorMessage(err: unknown, cfg: AppConfig): string {
  if (err instanceof RetryGaveUp) return afterTries(err, providerErrorMessage(err.last, cfg));
  if (!fromService(err) || isContextLengthError(err)) return errorMessage(err);
  try {
    return plainError(err, resolveProvider(cfg));
  } catch {
    return errorMessage(err);
  }
}

/**
 * The error that ends a run, for the conversation: the words without codes, those apart as details, and what puts it
 * right.
 */
export function providerError(err: unknown, cfg: AppConfig): ErrorHelp & { message: string } {
  if (err instanceof RetryGaveUp) {
    const e = providerError(err.last, cfg);
    return { ...e, message: afterTries(err, e.message), trouble: 'passing', ...(err.wait === undefined ? {} : { wait: err.wait }) };
  }
  if (err instanceof NoModel) return { message: err.message, fix: 'model', trouble: 'setup' };
  if (err instanceof NotReady) return { message: errorMessage(err), trouble: 'setup' };
  const ollama = typeof (err as { httpStatus?: unknown })?.httpStatus === 'number';
  const dropped = err instanceof StreamDropped;
  if ((!ollama && !dropped && !fromService(err)) || isContextLengthError(err)) return { message: errorMessage(err) };
  try {
    const r = resolveProvider(cfg);
    // (its own words say it; the address makes it one that can be tried again)
    if (dropped) return { message: errorMessage(err), details: scrub(`${r.baseURL} · ${r.model}`) };
    const { plain: _plain, ...e } = explainError(err, r);
    // (a 429 or 402 that was not tried again: the credit is used up)
    const setup = e.fix !== undefined || chatGptWords(err) !== undefined || [401, 402, 403, 404, 429].includes(statusOf(err) ?? 0);
    return { ...e, ...(setup ? { trouble: 'setup' as const } : {}) };
  } catch {
    return { message: errorMessage(err) };
  }
}

/** An error where nothing folds (a terminal, a CI log, an editor): its code and address in the same line */
export function errorLine({ message, details }: { message: string; details?: string }): string {
  return details ? `${message} (${details})` : message;
}

/** An error's message (what is wrong with the proxy or a certificate comes first), with any key the providers resolved taken out (a service's error may quote it). */
export function errorMessage(err: unknown): string {
  return scrub(networkMessage(err) ?? (err instanceof Error ? err.message : String(err)));
}
