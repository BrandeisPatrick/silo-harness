// The plugins a plugin needs (`dependencies` in its manifest, docs/plugins.md#plugins-that-need-others): whether what is
// installed will do, and why not. Bringing in those of the same marketplace is the service's (service.ts).

import { satisfies, valid } from 'semver';
import type { PluginNeed } from '../../shared/plugins';
import type { InstalledPlugin } from '../workspace';
import { plain } from './plain';

/** "audit-logger ^2.0" */
export const needText = (n: PluginNeed): string => plain([n.name, n.version].filter(Boolean).join(' '));

/** Whether a version is in a need's range. A need without one takes any; one with a range takes no plugin without a version. */
export const fits = (n: PluginNeed, version: string): boolean => !n.version || (!!valid(version) && satisfies(version, n.version));

/** What is missing for a plugin to work: a line for each need that is not met by the plugins there are */
export function unmet(needs: PluginNeed[], there: Pick<InstalledPlugin, 'name' | 'record' | 'pkg'>[]): string[] {
  return needs.flatMap((n) => {
    const p = there.find((x) => x.name === n.name);
    if (!p) return [`It needs the plugin ${needText(n)}, which is not installed${n.source ? `: install it from ${plain(n.source)}` : n.marketplace ? `: it is in the marketplace "${plain(n.marketplace)}"` : ''}.`];
    if (!fits(n, p.pkg.version)) return [`It needs ${needText(n)}; installed is ${p.pkg.version ? plain(p.pkg.version) : 'one without a version'}.`];
    return p.record.enabled ? [] : [`It needs ${needText(n)}, which is off.`];
  });
}
