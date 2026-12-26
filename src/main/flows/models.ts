// The models of a flow's steps, looked at before it starts: whether their providers have them, and whether a limit in
// dollars can hold. Dollars count only where the price of a model is known, and nobody should learn that from the bill.

import type { FlowInfo, FlowLimits, FlowStep } from '../../shared/flows';
import type { AppConfig } from '../../shared/types';
import type { App } from '../app';
import { managedValue, namedModel, priced } from '../config';
import { callSource, isOllama, notAsked, offered, withModel, wrongModel } from '../providers';
import { limitsText } from './limits';
import { allSteps } from './parse';
import { prepareStep } from './step';

/** The model the file names for a step */
export const specOf = (flow: FlowInfo, s: FlowStep): string | undefined => (s.kind === 'agent' ? (s.model ?? flow.model) : undefined);

const providersOf = (cfg: AppConfig, flow: FlowInfo): string[] => [...new Set(allSteps(flow.steps).flatMap((s) => namedModel(cfg, specOf(flow, s) ?? '')?.provider ?? []))];

/** Asks the providers these flows name which models they have. true: one of them said so for the first time, so files may read otherwise now */
export async function askModels(cfg: AppConfig, flows: readonly FlowInfo[]): Promise<boolean> {
  const open = [...new Set(flows.flatMap((f) => providersOf(cfg, f)))].filter((p) => notAsked(cfg, p));
  await Promise.all(open.map((p) => offered(cfg, p)));
  return open.some((p) => !notAsked(cfg, p));
}

/** Why a step cannot run on the model its file names; null: nothing speaks against it */
export async function noModelFor(cfg: AppConfig, flow: FlowInfo): Promise<string | null> {
  await askModels(cfg, [flow]);
  for (const s of allSteps(flow.steps)) {
    const spec = specOf(flow, s);
    const wrong = spec && wrongModel(cfg, spec);
    if (wrong && !wrong.warning) return `"${s.name}" is to run on ${spec}: ${wrong.text}`;
  }
  return null;
}

/** The limits that hold, and why the one in dollars does not, or not for all of it */
export interface Held {
  limits: FlowLimits;
  unheld?: string;
}

const listed = (names: string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Looks at every model the flow would work with when it starts here, an agent's own among them */
export async function heldLimits(app: App, flow: FlowInfo, limits: FlowLimits, from: { cwd: string; sessionId?: string }): Promise<Held> {
  const { usd, ...others } = limits;
  if (usd === undefined) return { limits };
  const cfg = from.sessionId && app.store.get(from.sessionId) ? app.configFor(from.sessionId) : app.configIn(from.cwd);
  const without = new Set<string>();
  let plan = false;
  let counts = false;
  for (const s of allSteps(flow.steps)) {
    if (s.kind !== 'agent') continue;
    // (one that cannot start says why when it is to)
    const made = await prepareStep(app, s, { ...from, model: flow.model }).catch(() => null);
    if (!made) continue;
    const on = made.model ? withModel(cfg, made.model.provider, made.model.model) : cfg;
    const src = callSource(on);
    // (a model on the user's own computer costs nothing)
    if (!src.model || isOllama(on) || priced(src, on.prices)) counts = true;
    else if (src.plan) plan = true;
    else without.add(src.model);
  }
  if (!plan && !without.size) return { limits };
  const names = [...without];
  const why = [...(names.length ? [`${names.length > 1 ? 'The prices' : 'The price'} of ${listed(names)} ${names.length > 1 ? 'are' : 'is'} not known`] : []), ...(plan ? [`${names.length ? 'calls' : 'Calls'} on your ChatGPT plan have none`] : [])].join(', and ');
  const what = limitsText({ usd });
  const then = counts ? `what ${names.length + Number(plan) > 1 ? 'they cost' : 'it costs'} does not count toward the limit of ${what}` : `the limit of ${what} cannot hold: the run stops only at ${limitsText(others).split(', ').join(' or ')}`;
  // (what an organisation limits, its own prices and limits put right)
  const theirs = managedValue('limits.usd') !== undefined || managedValue('prices') !== undefined;
  const tokens = limits.tokens === undefined && !counts;
  const fix = [...(names.length ? [`Set ${names.length > 1 ? 'their prices' : 'its price'} under "prices" in settings.json`] : []), ...(tokens ? [names.length ? 'or a limit in tokens' : 'Set a limit in tokens'] : [])].join(', ');
  return { limits: counts ? limits : others, unheld: `${why}, so ${then}.${theirs || !fix ? '' : ` ${fix}.`}` };
}
