// A change to a JSON file that somebody writes by hand (a settings.json, a project's .mcp.json), made in its text: only
// the lines of what changed are written. The indent, the order, the line ends, a long number and \u00fc as it was typed
// stay as they are, so that a commit shows the change and nothing else.

import { isRecord } from './json';
import { BOM } from './text-file';

/** A value where it stands in the text. `live` is the one the change works on: an object of it is found again by itself */
interface Spot {
  start: number;
  end: number;
  live: unknown;
  /** An object: its members, in the order of the text (`start` is that of the name) */
  members?: { key: string; start: number; value: Spot }[];
  /** A list */
  items?: Spot[];
}

/** Where each value stands; `raw` is valid JSON */
function spots(raw: string): Spot {
  let at = 0;
  const space = () => {
    while (/\s/.test(raw[at] ?? '')) at++;
  };
  const text = (): string => {
    const from = at++;
    for (; raw[at] !== '"'; at++) if (raw[at] === '\\') at++;
    return JSON.parse(raw.slice(from, ++at)) as string;
  };
  /** What stands between two brackets, `one` for each */
  const each = (one: () => void): void => {
    at++;
    for (space(); raw[at] !== '}' && raw[at] !== ']'; space()) {
      one();
      space();
      if (raw[at] === ',') at++;
    }
    at++;
  };
  const value = (): Spot => {
    space();
    const start = at;
    if (raw[at] === '{') {
      const live: Record<string, unknown> = {};
      const members: NonNullable<Spot['members']> = [];
      each(() => {
        const from = at;
        const key = text();
        space();
        at++;
        const v = value();
        members.push({ key, start: from, value: v });
        // (as JSON.parse does: "__proto__" is a name like any other)
        Object.defineProperty(live, key, { value: v.live, enumerable: true, configurable: true, writable: true });
      });
      return { start, end: at, live, members };
    }
    if (raw[at] === '[') {
      const items: Spot[] = [];
      each(() => items.push(value()));
      return { start, end: at, live: items.map((i) => i.live), items };
    }
    if (raw[at] === '"') return { start, live: text(), end: at };
    while (at < raw.length && !/[\s,}\]]/.test(raw[at])) at++;
    return { start, end: at, live: JSON.parse(raw.slice(start, at)) };
  };
  return value();
}

const keysOf = (v: Record<string, unknown>): string[] => Object.keys(v).filter((k) => v[k] !== undefined);

/** What the text says there is what `next` says */
function says(spot: Spot, next: unknown): boolean {
  if (spot.items) return Array.isArray(next) && next.length === spot.items.length && spot.items.every((s, i) => says(s, next[i]));
  if (!spot.members) return spot.live === next;
  if (!isRecord(next)) return false;
  // (of two members of one name the last counts)
  const last = new Map(spot.members.map((m) => [m.key, m.value]));
  return keysOf(next).length === last.size && [...last].every(([k, s]) => Object.hasOwn(next, k) && says(s, next[k]));
}

/** The text `raw`, which holds a JSON object or nothing at all, after `change` has changed what it says */
export function changeJson(raw: string, change: (data: Record<string, unknown>) => void): string {
  const mark = raw.startsWith(BOM) ? BOM : '';
  const text = raw.slice(mark.length);
  if (!text.trim()) {
    const data = {};
    change(data);
    return `${mark}${JSON.stringify(data, null, 2)}\n`;
  }
  const root = spots(text);
  const data = root.live as Record<string, unknown>;
  change(data);

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  /** The indent of the line `at` is on */
  const indentAt = (at: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1))![0];
  /** The one of a line after this white space, when it ends one */
  const indentIn = (gap: string) => (gap.includes('\n') ? gap.slice(gap.lastIndexOf('\n') + 1) : null);
  const step = (root.members?.length && indentIn(text.slice(root.start + 1, root.members[0].start))) || '  ';
  const written = (v: unknown, indent: string | null): string => (indent === null ? JSON.stringify(v) : JSON.stringify(v, null, step).replace(/\n/g, eol + indent));

  /** The text of a value that is there, saying `next` */
  const put = (spot: Spot, next: unknown): string => {
    if (says(spot, next)) return text.slice(spot.start, spot.end);
    if (spot.members && isRecord(next)) {
      const last = new Map(spot.members.map((m) => [m.key, m]));
      const colon = spot.members[0] ? /:\s*$/.exec(text.slice(spot.members[0].start, spot.members[0].value.start))![0] : ': ';
      return list(
        spot,
        spot.members.map((m) => ({ start: m.start, end: m.value.end, to: last.get(m.key) !== m ? undefined : next[m.key] === undefined ? undefined : text.slice(m.start, m.value.start) + put(m.value, next[m.key]) })),
        keysOf(next).filter((k) => !last.has(k)).map((k) => (indent) => `${JSON.stringify(k)}${indent === null ? colon : ': '}${written(next[k], indent)}`),
        colon === ':' ? '' : ' ',
      );
    }
    if (spot.items && Array.isArray(next)) {
      // Which of those that were there each is: the same object, whatever was changed in it, or one that says the same
      const to: (string | undefined)[] = spot.items.map(() => undefined);
      const added = new Map<number, unknown[]>();
      let from = 0;
      for (const v of next) {
        const i = spot.items.findIndex((s, n) => n >= from && (typeof v === 'object' && v !== null && s.live === v ? true : says(s, v)));
        if (i < 0) added.set(from, [...(added.get(from) ?? []), v]);
        else {
          to[i] = put(spot.items[i], v);
          from = i + 1;
        }
      }
      return list(spot, spot.items.map((s, i) => ({ start: s.start, end: s.end, to: to[i], before: added.get(i)?.map((v) => (indent: string | null) => written(v, indent)) })), (added.get(spot.items.length) ?? []).map((v) => (indent) => written(v, indent)));
    }
    return written(next, indentAt(spot.start));
  };

  type New = (indent: string | null) => string;
  /** An object or a list again: each of `there` as it is to be (undefined: gone), with the space before it, and those that are new (`apart`: after a comma, where all is in one line) */
  function list(spot: Spot, there: { start: number; end: number; to: string | undefined; before?: New[] }[], more: New[], apart = ' '): string {
    const lead = (i: number) => /\s*$/.exec(text.slice(i ? there[i - 1].end : spot.start + 1, there[i].start))![0];
    const first = there.length ? lead(0) : '';
    const own = indentAt(spot.start);
    // One to a line, or all in one line; one that had nothing in it does as the file does
    const indent = there.length ? indentIn(first) : spot === root || text.trim().includes('\n') ? own + step : null;
    const gap = indent === null ? (there.length > 1 ? lead(1) : apart) : eol + indent;
    const parts: { gap: string; text: string }[] = [];
    there.forEach((t, i) => {
      for (const n of t.before ?? []) parts.push({ gap, text: n(indent) });
      if (t.to !== undefined) parts.push({ gap: i ? lead(i) : gap, text: t.to });
    });
    for (const n of more) parts.push({ gap, text: n(indent) });
    const [open, close] = [text[spot.start], text[spot.end - 1]];
    if (!parts.length) return open + close;
    const end = there.length ? /\s*$/.exec(text.slice(there.at(-1)!.end, spot.end - 1))![0] : indent === null ? '' : eol + own;
    return open + parts.map((p, i) => (i ? p.gap : there.length ? first : indent === null ? '' : gap) + p.text).join(',') + end + close;
  }

  const out = text.slice(0, root.start) + put(root, data) + text.slice(root.end);
  // It says what it has to, or the file is written anew: better a big change than a wrong one
  return mark + (says(spots(out), data) ? out : `${JSON.stringify(data, null, step)}\n`);
}
