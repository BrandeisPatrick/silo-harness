// The values of a plugin's settings as they are typed and kept: whether each fits, and the names of the secrets in the
// Keychain (docs/plugins.md#settings-a-plugin-asks-for).

import { checkOption, dropSecret, keychainName, namesKey, type OptionValues } from '../platform';
import { PluginError, type PluginPackage, type PluginRecord } from '../workspace';
import { plain } from './plain';

/** The name of a plugin's secret in the Keychain: another than that of the version kept beside it (`taken`) */
export function secretName(plugin: string, key: string, taken?: unknown): string {
  const name = `plugin.${plugin}.${key}`;
  return keychainName(taken) === name ? `${name}.2` : name;
}

/** Drops the secrets of a record that neither the new one nor the version kept beside it has */
export function dropUnused(old: PluginRecord | null, now?: PluginRecord): void {
  const of = (r: PluginRecord | null | undefined) => [r?.options, r?.before?.options].flatMap((o) => Object.values(o ?? {}));
  for (const v of new Set(of(old))) if (!of(now).includes(v)) dropSecret(v);
}

/** The values a plugin has with `next` over them, those it no longer asks for left out. Throws on one that does not fit. */
export function withValues(pkg: PluginPackage, had: OptionValues | undefined, next: Record<string, unknown>): OptionValues {
  const out: OptionValues = {};
  for (const key of Object.keys(next)) if (!pkg.options.some((o) => o.key === key)) throw new PluginError(`The plugin has no setting "${key}"${pkg.options.length ? `: it has ${pkg.options.map((o) => o.key).join(', ')}` : ''}.`);
  for (const o of pkg.options) {
    const given = Object.hasOwn(next, o.key);
    // (what stands for one in the Keychain is the app's to write: typed, it could name a key of another service)
    if (given && namesKey(next[o.key])) throw new PluginError(`"${plain(o.title)}" cannot be a name of the Keychain: type the value itself.`);
    const r = checkOption(o, given ? next[o.key] : had && Object.hasOwn(had, o.key) ? had[o.key] : undefined);
    if ('problem' in r) {
      // One it had may not fit a newer version's setting: the default then
      if (given) throw new PluginError(`${r.problem}.`);
    } else if (r.value !== undefined) out[o.key] = r.value;
  }
  return out;
}
