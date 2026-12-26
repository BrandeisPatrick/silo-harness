// What an organisation's managed settings turn off or narrow of a part (docs/enterprise.md), so that whoever wrote the
// file can check it by reading the Customize page. A part names the keys it is held by; what no part names stands on
// the row of the organisation itself, so nothing in the file goes unsaid.

import type { PartHeld } from '../../shared/parts';
import type { ManagedFeature } from '../../shared/settings-info';
import { policy, settingsLayer, toolsTaken } from '../config';

export interface HeldBy {
  /** The feature this part is: turned off, the row says so and nothing else */
  feature?: ManagedFeature;
  /** What narrows it: locks ("policy.use.mcp", "policy.allowedModes"), lists the file adds to ("skillsOff"), and "prompt" */
  keys?: readonly string[];
}

const OFF = 'Off: ';
/** "Only these models: a. Off: b, c": what is off is said once, with all of it */
function words(texts: string[], off: string[]): string {
  const gone = [...texts.filter((t) => t.startsWith(OFF)).map((t) => t.slice(OFF.length)), ...off];
  return [...texts.filter((t) => !t.startsWith(OFF)), ...(gone.length ? [`${OFF}${gone.join(', ')}`] : [])].join('. ');
}

/** What a list of the file takes away, by name; the tools a turned-off feature takes with it go by the feature's name */
const listed = (key: string, lists: Record<string, string[]>): string[] => (key === 'tools.off' ? toolsTaken().filter((t) => t.key.startsWith(key)).map((t) => t.tool) : (lists[key] ?? []));

/** What the organisation holds of a part; undefined where it leaves it alone, or where nobody manages this copy */
export function heldIn({ feature, keys = [] }: HeldBy): PartHeld | undefined {
  const m = settingsLayer.info().managed;
  if (!m) return undefined;
  if (feature && m.features[feature]) return { off: true, text: '' };
  const says = keys.flatMap((k) => m.locks.filter((l) => l.key === k).map((l) => l.text));
  if (keys.includes('prompt') && policy.files().some((f) => f.data.prompt !== undefined)) says.push('Its own words in the system prompt');
  const text = words(says, keys.flatMap((k) => listed(k, m.lists ?? {})));
  return text ? { text } : undefined;
}

/** The row of the organisation: why no run starts, else its locks that no part of the list names; null on a copy nobody manages */
export function heldElsewhere(named: readonly HeldBy[]): string | null {
  const m = settingsLayer.info().managed;
  if (!m) return null;
  if (m.stop) return m.stop;
  const said = new Set(named.flatMap((h) => [...(h.keys ?? []), ...(h.feature ? [`policy.features.${h.feature}`] : [])]));
  return words(m.locks.filter((l) => !said.has(l.key)).map((l) => l.text), []) || 'Nothing more';
}
