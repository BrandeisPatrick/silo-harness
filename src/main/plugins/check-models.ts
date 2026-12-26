// The models a plugin names, held against the providers it brings or builds on, for the one who makes it (check.ts): one
// that its provider does not list, and a limit in dollars where a model has no price, which would stop nobody.

import fs from 'node:fs';
import path from 'node:path';
import { listPriced, priced } from '../config';
import { allSteps, didYouMean, parseFlow } from '../flows';
import { isRecord, parseFrontmatter } from '../platform';
import { sameModel } from '../providers';
import type { InstalledPlugin, PluginPackage } from '../workspace';
import { plain } from './plain';

export interface Models {
  dir: string;
  pkg: PluginPackage;
  bases: readonly InstalledPlugin[];
  /** The line of a key in its settings.json */
  lineOf: (key: string) => number;
  say: (wrong: boolean, file: string, line: number | undefined, text: string) => void;
}

/** Where a model is named: "acme:acme-small", the words in front of it, and the line */
interface Named {
  spec: string;
  file: string;
  line: number | undefined;
  as: string;
}

function read(file: string | null): string {
  try {
    return file ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
}

function settingsOf(file: string | null): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(read(file));
    return isRecord(v) ? v : {};
  } catch {
    return {};
  }
}

const at = (o: Record<string, unknown>, ...keys: string[]): unknown => keys.reduce<unknown>((v, k) => (isRecord(v) ? v[k] : undefined), o);
const section = (o: Record<string, unknown>, key: string): Record<string, unknown> => (isRecord(o[key]) ? (o[key] as Record<string, unknown>) : {});
const word = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function checkModels(o: Models): void {
  const own = settingsOf(o.pkg.settings);
  const providers = Object.assign({}, ...o.bases.map((b) => section(settingsOf(b.pkg.settings), 'providers')), section(own, 'providers')) as Record<string, unknown>;
  const entry = (spec: string): Record<string, unknown> | undefined => {
    const e = providers[spec.slice(0, spec.indexOf(':'))];
    return isRecord(e) ? e : undefined;
  };
  const modelOf = (spec: string): string => spec.slice(spec.indexOf(':') + 1);

  const rel = (file: string): string => path.relative(o.dir, file);
  const lineIn = (text: string, what: string): number | undefined => text.split('\n').findIndex((l) => /model/.test(l) && l.includes(what)) + 1 || undefined;
  const inSettings: Named[] = [
    ...Object.entries(section(own, 'models')).map(([k, v]) => [`models.${k}`, v] as const),
    ...Object.entries(section(own, 'agentModels')).map(([k, v]) => [`agentModels.${k}`, v] as const),
    ['autoMode.model', at(own, 'autoMode', 'model')] as const,
  ].map(([key, v]) => ({ spec: word(v), file: 'settings.json', line: o.lineOf(key), as: key }));
  const agents: Named[] = o.pkg.agents.map(({ file }) => {
    const text = read(file);
    const spec = word(parseFrontmatter(text).data.model);
    return { spec, file: rel(file), line: lineIn(text, spec), as: 'model' };
  });
  const flows = o.pkg.flows.map(({ file }) => {
    const text = read(file);
    const flow = parseFlow(text, { file, source: 'plugin' });
    const specs = allSteps(flow.steps).flatMap((s) => (s.kind === 'agent' ? [s.model ?? flow.model ?? ''] : []));
    const named = [...new Set([flow.model, ...allSteps(flow.steps).map((s) => s.model)])].flatMap((spec) => (spec ? [{ spec, file: rel(file), line: lineIn(text, spec), as: 'model' }] : []));
    return { file: rel(file), limits: flow.limits, line: text.split('\n').findIndex((l) => /^limits\s*:/.test(l)) + 1, specs, named };
  });

  for (const { spec, file, line, as } of [...inSettings, ...agents, ...flows.flatMap((f) => f.named)]) {
    const e = entry(spec);
    const lists = Array.isArray(e?.models) ? e.models.filter((m): m is string => typeof m === 'string') : [];
    const model = modelOf(spec);
    if (!e || !lists.length || !model) continue;
    const has = [...new Set([...lists, word(e.model)])].filter(Boolean);
    if (has.some((id) => sameModel(id, model, e.type === 'ollama'))) continue;
    const meant = didYouMean(model, has);
    // (a service may have more than its entry lists; a name close to one of them is that one misspelled)
    o.say(!!meant, file, line, `${as}: "${plain(model)}" is not among the "models" of the provider "${plain(spec.slice(0, spec.indexOf(':')))}".${meant}`);
  }

  // Whoever uses a provider of the plugin starts with the model of its entry
  const first = Object.entries(section(own, 'providers')).flatMap(([name, e]) => (isRecord(e) && word(e.model) ? [`${name}:${word(e.model)}`] : []));
  const unpriced = (specs: string[]): string[] => {
    const without = specs.filter((spec) => {
      const e = entry(spec);
      if (!e || !modelOf(spec) || e.type === 'ollama') return false;
      const anthropic = e.type === 'anthropic' && !word(e.baseURL) ? true : listPriced(word(e.baseURL));
      return !priced({ model: modelOf(spec), anthropic }, undefined);
    });
    return [...new Set(without.map(modelOf))].map(plain);
  };
  const limit = (key: string, specs: string[], file: string, line: number, instead: string) => {
    const names = unpriced(specs);
    if (names.length) o.say(false, file, line, `${key}: ${names.length > 1 ? 'the prices' : 'the price'} of ${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} not known, and a plugin cannot set one. So this limit stops nobody who has not set "prices" for ${names.length > 1 ? 'them' : 'it'}. Set ${instead} too: that one holds for all.`);
  };
  const inFlows = flows.flatMap((f) => f.specs.map((s) => s || first).flat());
  if (at(own, 'limits', 'usd') !== undefined && at(own, 'limits', 'tokens') === undefined) limit('limits.usd', [...first, ...agents.map((a) => a.spec), ...inFlows], 'settings.json', o.lineOf('limits.usd'), 'limits.tokens');
  if (at(own, 'flows', 'limits', 'usd') !== undefined && at(own, 'flows', 'limits', 'tokens') === undefined) limit('flows.limits.usd', inFlows, 'settings.json', o.lineOf('flows.limits.usd'), 'flows.limits.tokens');
  // (what a file leaves out comes from the settings)
  const tokens = at(own, 'flows', 'limits', 'tokens') !== undefined;
  for (const f of flows) if (f.limits.usd !== undefined && f.limits.tokens === undefined && !tokens) limit('limits', f.specs.flatMap((s) => s || first), f.file, f.line, 'a limit in tokens');
}
