// Which model a custom agent runs on (docs/agents.md): the one the user picked for it in Settings → Agents, else the
// one its file asks for, else the model of the session that starts it. A file says "haiku", a model id, or
// "<provider>:<model>"; the first two are looked up in what the starting session's own provider lists. A project's
// file never moves work to another provider: that would send the conversation to a service the user did not choose.

import type { AppConfig, SessionModel } from '../../shared/types';
import { notAllowed } from './allowed';
import { isEffortLevel } from './effort';
import { listModels, resolveProvider, withModel } from './providers';
import { namedModel } from '../config';

export interface AgentModelWish {
  /** AppConfig.agentModels: "<provider>:<model>" or "inherit"; '' for none */
  picked?: string;
  /** The file's `model` and `effort`, as written */
  model?: string;
  effort?: string;
  /** The file is the user's own, not one that came with a project */
  own?: boolean;
}

/** Claude Code's words for a family of models */
const FAMILY = /^(haiku|sonnet|opus|fable)$/;
/** How long a provider's list is used again, and how long to wait for one: the sub-session waits for it too */
const FRESH_MS = 10 * 60_000;
const WAIT_MS = 5000;
const lists = new Map<string, { at: number; models: Promise<string[]> }>();

function modelsOf(cfg: AppConfig, provider: string): Promise<string[]> {
  const r = resolveProvider(cfg, provider);
  const key = JSON.stringify([provider, r.baseURL, r.models]);
  const known = lists.get(key);
  if (known && Date.now() - known.at < FRESH_MS) return known.models;
  const models = listModels(r, WAIT_MS);
  lists.set(key, { at: Date.now(), models });
  // (one that failed is asked again the next time)
  models.catch(() => lists.delete(key));
  return models;
}

/** "anthropic/claude-haiku-4.5" and "claude-haiku-4-5-20251001" are the same model */
const plain = (id: string): string => id.toLowerCase().replace(/^.*\//, '').replace(/\./g, '-').replace(/-\d{8}$/, '');
const familyOf = (id: string): string | undefined => /claude.*?(haiku|sonnet|opus|fable)/.exec(id.toLowerCase())?.[1];
/** The version in a Claude id: 4.5 is [4, 5]; a date is no part of it */
const versionOf = (id: string): number[] => (plain(id).match(/(?<![a-z\d])\d{1,2}(?!\d)/g) ?? []).map(Number);

/** The newest model of a family in a list; between two ids of one version, the shorter (no date, no variant) */
export function newestOf(family: string, ids: readonly string[]): string | undefined {
  const newer = (a: string, b: string): number => {
    const [x, y] = [versionOf(a), versionOf(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return a.length - b.length || a.localeCompare(b);
  };
  return ids.find((id) => id.toLowerCase() === family) ?? ids.filter((id) => familyOf(id) === family).sort(newer)[0];
}

export interface AgentModelFound {
  model: SessionModel;
  /** Why it is not the one asked for */
  note?: string;
  /** The same in two or three words, for a line that names the model it uses: "sonnet not found" */
  missing?: string;
}

/**
 * The model a custom agent runs on when a session on `base` starts it, and a `note` when it is not the one asked for:
 * then it is the starting session's, never another provider's. An effort in the file holds on whichever it is; without
 * one, the starting session's effort goes with its model only.
 */
export async function agentModel(cfg: AppConfig, base: SessionModel, wish: AgentModelWish): Promise<AgentModelFound> {
  const found = await wished(cfg, base, wish);
  const { provider, model } = found.model;
  if ((provider === base.provider && model === base.model) || !resolveProvider(withModel(cfg, provider, model), provider).refused) return found;
  return {
    ...(await wished(cfg, base, { picked: 'inherit', effort: wish.effort })),
    note: `your organisation does not allow ${provider}:${model}, which it would run on`,
    missing: `${model} not allowed`,
  };
}

async function wished(cfg: AppConfig, base: SessionModel, wish: AgentModelWish): Promise<AgentModelFound> {
  const effort = isEffortLevel(wish.effort) ? wish.effort : undefined;
  const on = (provider: string, model: string): SessionModel => {
    const level = effort ?? (provider === base.provider && model === base.model ? base.effort : undefined);
    return { provider, model, ...(level ? { effort: level } : {}) };
  };
  const inherit = (missing?: string, note?: string): AgentModelFound => ({ model: on(base.provider, base.model), ...(note ? { note, missing } : {}) });

  const picked = (wish.picked ?? '').trim();
  if (picked === 'inherit') return inherit();
  if (picked) {
    const m = namedModel(cfg, picked);
    return m ? { model: on(m.provider, m.model) } : inherit(`${picked} not found`, `the model picked for it in Settings, ${picked}, is not there any more`);
  }

  const spec = (wish.model ?? '').trim();
  if (!spec || spec.toLowerCase() === 'inherit' || spec === base.model) return inherit();
  const m = namedModel(cfg, spec);
  if (m && (wish.own || m.provider === base.provider)) return { model: on(m.provider, m.model) };
  if (m) return inherit(`${spec} not used`, `its file asks for ${spec}, another provider than this session's; the user can pick that in Settings → Agents`);
  const family = FAMILY.exec(spec.toLowerCase())?.[1];
  if (family && familyOf(base.model) === family) return inherit();
  const label = resolveProvider(cfg, base.provider).label;
  let ids: string[];
  try {
    ids = (await modelsOf(cfg, base.provider)).filter((id) => !notAllowed('', id));
  } catch {
    return inherit(`${spec} not found`, `its file asks for ${spec}, and ${label} could not say which models it has`);
  }
  const hit = family ? newestOf(family, ids) : (ids.find((id) => id === spec) ?? ids.find((id) => plain(id) === plain(spec)));
  return hit ? { model: on(base.provider, hit) } : inherit(`${spec} not found`, `its file asks for ${spec}, which ${label} does not list`);
}
