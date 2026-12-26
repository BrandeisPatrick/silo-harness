// Whether the organisation that manages this copy allows a model service and a model (config/policy.ts). A provider that
// is not allowed resolves with the reason as its error, so it reads like one without a key; and what sends a request asks
// again here, so no way round that leads to a service.

import { listPriced, managedValue, policy, priced, WHO } from '../config';
import type { AppConfig } from '../../shared/types';

/** Why this service may not be asked, or not for this model, or not with a key from this command; null when it may */
export function notAllowed(baseURL: string, model?: string, keyCommand?: string): string | null {
  return policy.why('call') ?? (baseURL ? policy.why('provider', baseURL) : null) ?? (model ? policy.why('model', model) : null) ?? (keyCommand ? policy.why('keyCommand', { command: keyCommand, baseURL }) : null);
}

/**
 * Why a model that is allowed may not be asked all the same: the organisation limits the dollars of a request, and nobody
 * knows what this one costs. A limit of theirs in tokens holds for any model. Ollama's on the person's own computer cost
 * nothing, and a ChatGPT plan is paid for whatever is asked of it: neither has a price.
 */
export function costUnknown(r: { type: string; baseURL: string; model: string }, prices: AppConfig['prices']): string | null {
  if (!r.model || r.type === 'ollama' || r.type === 'chatgpt') return null;
  if (managedValue('limits.usd') === undefined || managedValue('limits.tokens') !== undefined) return null;
  if (priced({ model: r.model, anthropic: listPriced(r.baseURL) }, prices)) return null;
  return `Your organisation limits what a request may cost, and the price of ${r.model} is not known, so it is not asked. Ask ${WHO}: its price goes under "prices" in the managed settings, or a limit in tokens under "limits".`;
}

/** The models of a list that are not allowed, each with the reason; undefined when all are */
export function modelsRefused(models: readonly string[]): Record<string, string> | undefined {
  const no = models.flatMap((m) => {
    const why = m ? policy.why('model', m) : null;
    return why ? [[m, why] as const] : [];
  });
  return no.length ? Object.fromEntries(no) : undefined;
}

/** Throws that reason */
export function mustAllow(baseURL: string, model?: string, keyCommand?: string): void {
  const no = notAllowed(baseURL, model, keyCommand);
  if (no) throw new Error(no);
}
