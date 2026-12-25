// Whether the organisation that manages this copy allows a model service and a model (config/policy.ts). A provider that
// is not allowed resolves with the reason as its error, so it reads like one without a key; and what sends a request asks
// again here, so no way round that leads to a service.

import { policy } from '../config';

/** Why this service may not be asked, or not for this model, or not with a key from this command; null when it may */
export function notAllowed(baseURL: string, model?: string, keyCommand?: string): string | null {
  return (baseURL ? policy.why('provider', baseURL) : null) ?? (model ? policy.why('model', model) : null) ?? (keyCommand ? policy.why('keyCommand', keyCommand) : null);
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
