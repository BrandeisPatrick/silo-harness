// What changed between two states of the plugins' record, as lines of the audit log: the app and the silo command both
// change it, and both tell it this way.

import type { AuditNote } from '../../shared/records';
import { scrub } from '../platform';
import type { PluginRecord, PluginRecords } from '../workspace';

/** Where it came from and exactly which one it is */
const which = (r: PluginRecord): string => scrub([r.source, r.path, r.commit ?? r.hash.slice(0, 12)].filter(Boolean).join(' '));

export function pluginChanges(was: PluginRecords, now: PluginRecords): AuditNote[] {
  const out: AuditNote[] = [];
  const say = (target: string, change: string, r?: PluginRecord) => out.push({ event: 'plugin', target, change, ...(r ? { value: which(r) } : {}) });
  for (const name of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const [a, b] = [was[name], now[name]];
    if (!b) say(name, 'removed', a);
    else if (!a) say(name, 'installed', b);
    else {
      if (a.hash !== b.hash || a.commit !== b.commit) say(name, 'updated', b);
      if (a.enabled !== b.enabled) say(name, b.enabled ? 'on' : 'off');
      if (JSON.stringify(a.options) !== JSON.stringify(b.options)) say(name, 'settings changed');
    }
  }
  return out;
}
