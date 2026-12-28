// The plugins a plugin needs (`dependencies` in its manifest, docs/plugins.md#plugins-that-need-others): whether what is
// installed will do, and why not. Bringing in those of the same marketplace is the service's (service.ts).

import { satisfies, valid } from 'semver';
import type { PluginNeed } from '../../shared/plugins';
import { plain } from '../platform';
import type { InstalledPlugin } from '../workspace';

type There = Pick<InstalledPlugin, 'name' | 'record' | 'pkg' | 'refused'>;

/** "audit-logger ^2.0" */
export const needText = (n: PluginNeed): string => plain([n.name, n.version].filter(Boolean).join(' '));

/** Whether a version is in a need's range. A need without one takes any; one with a range takes no plugin without a version. */
export const fits = (n: PluginNeed, version: string): boolean => !n.version || (!!valid(version) && satisfies(version, n.version));

/** What is missing for a plugin to work: a line for each need that is not met by the plugins there are */
export function unmet(needs: PluginNeed[], there: There[]): string[] {
  return needs.flatMap((n) => {
    const p = there.find((x) => x.name === n.name);
    if (!p) return [`It needs the plugin ${needText(n)}, which is not installed${n.source ? `: install it from ${plain(n.source)}` : n.marketplace ? `: it is in the marketplace "${plain(n.marketplace)}"` : ''}.`];
    if (!fits(n, p.pkg.version)) return [`It needs ${needText(n)}; installed is ${p.pkg.version ? plain(p.pkg.version) : 'one without a version'}.`];
    if (p.refused) return [`It needs ${needText(n)}, which is not in use: ${p.refused}`];
    return p.record.enabled ? [] : [`It needs ${needText(n)}, which is off.`];
  });
}

/** A need that is not met: whose it is, and what to say of it. `gone`: no plugin of that name is here */
export interface Missing {
  need: PluginNeed;
  text: string;
  gone: boolean;
}

/** Everything that `name` needs of what is there, on or off, each with the need it meets, and those these need in turn; and what is missing or off */
export function below(name: string, there: There[]): { has: Map<string, PluginNeed>; missing: Missing[] } {
  const has = new Map<string, PluginNeed>();
  const missing: Missing[] = [];
  const look = (of: string): void => {
    for (const n of there.find((p) => p.name === of)?.pkg.needs ?? []) {
      if (n.name === name || has.has(n.name)) continue;
      const p = there.find((x) => x.name === n.name);
      for (const line of unmet([n], there)) missing.push({ need: n, text: of === name ? line : line.replace(/^It\b/, plain(of)), gone: !p });
      if (!p || !fits(n, p.pkg.version)) continue;
      has.set(n.name, n);
      look(n.name);
    }
  };
  look(name);
  return { has, missing };
}
