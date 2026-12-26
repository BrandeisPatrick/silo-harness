// What the command palette (dialog.ts) shows for what is typed. Nothing here touches the DOM.

import type { IconName } from '../icons.js';

export interface PaletteEntry {
  label: string;
  /** A muted word behind it: a session's folder, what a command does */
  note?: string;
  /** Other words it is found by; not shown */
  also?: string;
  icon?: IconName;
  /** In place of the icon: it waits for the user, or it ended in an error */
  mark?: 'waiting' | 'failed';
  keys?: string[];
  run(): void;
}

export interface PaletteGroup {
  label: string;
  entries: PaletteEntry[];
  /** How many stand there before anything is typed (default: all) */
  atFirst?: number;
}

/** How many a group shows for what is typed */
const MOST = 6;

const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** The words of a text, each after a space: "/review-changes" has "review" and "changes" */
const spaced = (s: string): string => ` ${s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;

/** How well an entry fits, 0 the best: its whole name, how it begins, how its words begin, a part of it, only the words beside it. Null: it does not. */
export function fits(entry: Pick<PaletteEntry, 'label' | 'note' | 'also'>, query: string): number | null {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const label = plain(entry.label);
  const beside = plain([entry.also, entry.note].filter(Boolean).join(' '));
  const starts = (text: string, w: string): boolean => spaced(text).includes(` ${w}`) || ` ${text}`.includes(` ${w}`);
  if (!words.every((w) => label.includes(w) || starts(beside, w))) return null;
  const typed = words.join(' ');
  if (label === typed) return 0;
  if (label.startsWith(typed)) return 1;
  if (words.every((w) => starts(label, w))) return 2;
  return words.every((w) => label.includes(w)) ? 3 : 4;
}

/** The groups with what fits in them, the group with the best one first; without a query, how the palette opens */
export function findEntries(groups: PaletteGroup[], query: string): PaletteGroup[] {
  if (!query.trim()) return groups.map((g) => ({ ...g, entries: g.entries.slice(0, g.atFirst) })).filter((g) => g.entries.length);
  return groups
    .map((g) => {
      const found = g.entries.map((entry) => ({ entry, at: fits(entry, query) })).filter((x): x is { entry: PaletteEntry; at: number } => x.at !== null);
      found.sort((a, b) => a.at - b.at);
      return { best: found[0]?.at ?? Infinity, group: { ...g, entries: found.slice(0, MOST).map((x) => x.entry) } };
    })
    .filter((x) => x.group.entries.length)
    .sort((a, b) => a.best - b.best)
    .map((x) => x.group);
}
