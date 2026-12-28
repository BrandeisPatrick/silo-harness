// The setting `models`: a model of its own for the calls the app makes beside a session's own replies, usually a smaller
// one (the summary of a long conversation, its title, the check of a goal, a commit message, a merge report). It is the
// user's to say which service gets the conversation, so a project's settings.json may not set it (config/project-scope.ts).

import type { AppConfig, ModelPurpose } from '../../shared/types';
import { namedModel } from '../config';
import { errorMessage } from './errors';
import { resolveProvider, withModel } from './providers';

const PURPOSES: readonly ModelPurpose[] = ['compaction', 'title', 'goal', 'commit', 'report'];
/** A model with the session's own behind it is not tried for long */
const SPARE_TRIES = 2;

/** `cfg` on the model set for `purpose`, or what is wrong with it; null when none is set */
function modelFor(cfg: AppConfig, purpose: ModelPurpose): { cfg: AppConfig } | { problem: string } | null {
  const spec = (cfg.models?.[purpose] ?? '').trim();
  if (!spec) return null;
  const m = namedModel(cfg, spec);
  if (!m) return { problem: `"${spec}" is not "<provider>:<model>" of a provider that is set up; the session's model is used` };
  const on = withModel(cfg, m.provider, m.model);
  const { error, refused } = resolveProvider(on);
  if (refused) return { problem: `${refused} The session's model is used.` };
  return error ? { problem: `${error} Until then the session's model is used` } : { cfg: on };
}

/** `cfg` on the model set for `purpose`; `cfg` itself without one that can be used */
export function purposeConfig(cfg: AppConfig, purpose: ModelPurpose): AppConfig {
  const m = modelFor(cfg, purpose);
  return m && 'cfg' in m ? m.cfg : cfg;
}

/** What is wrong with the values of `models`, for Settings and `silo doctor` */
export function modelProblems(cfg: AppConfig): { key: string; message: string }[] {
  return PURPOSES.flatMap((p) => {
    const m = modelFor(cfg, p);
    return m && 'problem' in m ? [{ key: `models.${p}`, message: m.problem }] : [];
  });
}

/**
 * Runs `ask` on the model set for `purpose`, and on the session's own (`cfg`) when that one fails; `failed` hears of it.
 * `tries`: how often a request on the first is worth sending, undefined on the session's own.
 */
export async function askFor<T>(cfg: AppConfig, purpose: ModelPurpose, ask: (use: AppConfig, tries?: number) => Promise<T>, o: { signal?: AbortSignal; failed?: (label: string, why: string) => void } = {}): Promise<T> {
  const use = purposeConfig(cfg, purpose);
  if (use === cfg) return ask(cfg);
  try {
    return await ask(use, SPARE_TRIES);
  } catch (err) {
    if (o.signal?.aborted) throw err;
    const r = resolveProvider(use);
    const why = errorMessage(err);
    console.warn(`[models] ${purpose} on ${r.name}:${r.model} failed, so the session's model does it:`, why);
    o.failed?.(`${r.label} · ${r.model}`, why);
    return ask(cfg);
  }
}
