// What changed between two states of the plugins' record, as lines of the audit log: the app and the silo command both
// change it, and both tell it this way.

import type { AuditNote } from '../../shared/records';
import { scrub } from '../platform';
import type { PluginRecord, PluginRecords } from '../workspace';

const clip = (s: string): string => (s.length > 200 ? `${s.slice(0, 199)}…` : s);

/** Where it came from and exactly which one it is */
const which = (r: PluginRecord): string => scrub([r.source, r.path, r.commit ?? r.hash.slice(0, 12)].filter(Boolean).join(' '));

export function pluginChanges(was: PluginRecords, now: PluginRecords): AuditNote[] {
  const out: AuditNote[] = [];
  const say = (target: string, change: string, r?: PluginRecord) => out.push({ event: 'plugin', target, change, ...(r ? { value: which(r) } : {}) });
  /** Both versions, where they are known: a record of before they were written down knows only the one that is kept beside it */
  const moved = (target: string, a: PluginRecord, b: PluginRecord) => {
    const back = a.before?.hash === b.hash;
    const [from, to] = [a.version ?? b.before?.version, b.version ?? (back ? a.before?.version : undefined)];
    out.push({ event: 'plugin', target, change: back ? 'rolled back' : 'updated', ...(from ? { was: from } : {}), value: [to, which(b)].filter(Boolean).join(', ') });
  };
  for (const name of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const [a, b] = [was[name], now[name]];
    if (!b) say(name, 'removed', a);
    else if (!a) say(name, 'installed', b);
    else {
      if (a.hash !== b.hash || a.commit !== b.commit) moved(name, a, b);
      if (a.enabled !== b.enabled) say(name, b.enabled ? 'on' : 'off');
      // (a secret in the Keychain is under the same name before and after)
      if (JSON.stringify(a.options) !== JSON.stringify(b.options) || (a.hash === b.hash && a.setAt !== b.setAt)) say(name, 'settings changed');
    }
    // What the user said yes to of its settings.json, and no longer; of words for the model only which part
    const yes = (r?: PluginRecord) => Object.entries(r?.agreed ?? {}).flatMap(([key, texts]) => texts.map((t) => (key.startsWith('prompt.') ? key : `${key}: ${t.replace(/\s+/g, ' ')}`)));
    const [had, has] = [yes(a), yes(b)];
    for (const [change, lines] of [['agreed', has.filter((x) => !had.includes(x))], ['no longer agreed', b ? had.filter((x) => !has.includes(x)) : []]] as const) {
      for (const line of lines) out.push({ event: 'plugin', target: name, change, value: clip(scrub(line)) });
    }
  }
  return out;
}
