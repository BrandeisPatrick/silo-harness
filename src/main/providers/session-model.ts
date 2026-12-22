// The model of one session. A session has its own from its first reply on, or from the user's choice under the chat bar
// before that (Session.model); until then it runs on the app's, which is what new sessions start with (Settings →
// Models). Everything that acts for a session (its runs, titles, summaries, Auto mode's check, the context meter) reads
// the config through sessionConfig, so none of it has to know.

import type { AppConfig, NamedProviderConfig, SessionModel } from '../../shared/types';
import { activeModel, effortOf, providerNames, withModel } from './providers';

/** The provider, model and effort a config runs on. */
export function modelOf(cfg: AppConfig): SessionModel {
  const provider = cfg.provider || 'ollama';
  const effort = effortOf(cfg, provider);
  return { provider, model: activeModel(cfg), ...(effort ? { effort } : {}) };
}

/**
 * The config with a session's own model in place of the app's. A provider that is no longer there stays in it, and the
 * session says so when it runs: falling back to another would send the conversation to a service the user did not pick.
 */
export function sessionConfig(cfg: AppConfig, own: SessionModel | undefined): AppConfig {
  if (!own) return cfg;
  let next = withModel(cfg, own.provider, own.model);
  const entry = next.providers?.[own.provider];
  if (entry) {
    const { effort: _apps, ...rest } = entry;
    next = { ...next, providers: { ...next.providers, [own.provider]: { ...rest, ...(own.effort ? { effort: own.effort } : {}) } as NamedProviderConfig } };
  }
  // A check model without its provider (autoMode.model) is one of the app's provider, which this session may not use
  const spec = (cfg.autoMode?.model ?? '').trim();
  const apps = cfg.provider || 'ollama';
  if (spec && own.provider !== apps && !providerNames(cfg).includes(spec.split(':')[0])) next = { ...next, autoMode: { ...cfg.autoMode!, model: `${apps}:${spec}` } };
  return next;
}
