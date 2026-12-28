// The models an agent can run on, for the pickers of Settings → Agents: every usable provider's list, asked for when a
// picker opens. The pickers show what is there meanwhile.

import type { ProviderCatalog } from '../../shared/providers';
import { allProviders } from '../bars/index.js';
import type { Ctx } from './ctx.js';
import { type AgentModelGroup, modelIds, refusedModel } from './models-model.js';

/** The lists are asked for again when a picker opens this long after the last time */
const FRESH_MS = 2 * 60_000;

export interface AgentModelLists {
  ask(): void;
  groups(): AgentModelGroup[];
  /** The line at the foot of a list: how many more there are, or that lists are on their way */
  foot(more: number): string;
}

/** `came`: a list is there */
export function agentModelLists(ctx: Ctx, came: () => void): AgentModelLists {
  const catalogs = new Map<string, ProviderCatalog>();
  let askedAt = 0;
  let waiting = 0;
  const usable = () => allProviders(ctx.config()).filter((p) => p.key !== 'missing');
  return {
    ask() {
      if (Date.now() - askedAt < FRESH_MS) return;
      askedAt = Date.now();
      for (const p of usable()) {
        waiting++;
        void ctx
          .call('providers.catalog', p.name)
          .then((cat) => catalogs.set(p.name, cat), () => undefined)
          .then(() => {
            waiting--;
            came();
          });
      }
    },
    groups: () => usable().map((p) => ({ name: p.name, label: p.label, models: modelIds(p, catalogs.get(p.name)), refused: refusedModel(p, catalogs.get(p.name)) })),
    foot: (more) => (more ? `${more.toLocaleString('en-US')} more. Type to narrow.` : waiting ? 'Asking for the lists…' : ''),
  };
}
