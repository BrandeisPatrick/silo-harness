// The list of parts a person can change. A module says in its setup.ts what its part is and how to read what holds now;
// the list knows no part by name. A part that cannot be read says so on its own line and takes no other with it.

import type { PartGroup, PartInfo, PartNow, PartOfProject, PartOpens, PartSource } from '../../shared/parts';
import { scrub } from '../platform';
import { type HeldBy, heldElsewhere, heldIn } from './held';

export interface Part {
  id: string;
  /** Plain words: "Model", "Skills and commands" */
  name: string;
  /** One sentence on what it is */
  what: string;
  group: PartGroup;
  /** Its place in the group, lowest first; parts without one come after, as they were registered */
  order?: number;
  /** What holds in a folder. Never a secret: a key is "set", never what it is. */
  now(cwd: string): PartNow | Promise<PartNow>;
  opens: PartOpens;
  /** What an organisation's file can turn off or narrow of it */
  held?: HeldBy;
  /** Only for a part a project's files may set: what they say of it */
  project?(cwd: string): PartOfProject | Promise<PartOfProject>;
}

const GROUPS: PartGroup[] = ['The agent', 'What you can add', 'The app'];
/** The longest line shown; a model's or a file's name can be any length */
const MAX_LINE = 160;

/** One line without a secret this process has used, should a part put one in all the same */
function line(text: string): string {
  const t = scrub(String(text ?? '').replace(/\s+/g, ' ').trim());
  return t.length > MAX_LINE ? `${t.slice(0, MAX_LINE - 1).trimEnd()}…` : t;
}

export class Parts {
  private readonly parts: Part[] = [];
  private readonly listeners = new Set<() => void>();

  register(part: Part): () => void {
    if (this.parts.some((p) => p.id === part.id)) throw new Error(`A part ${part.id} is already registered.`);
    this.parts.push(part);
    this.changed();
    return () => {
      const i = this.parts.indexOf(part);
      if (i < 0) return;
      this.parts.splice(i, 1);
      this.changed();
    };
  }

  /** What holds may be another now: a module calls this for what the config does not show (a file, a server) */
  changed(): void {
    for (const cb of [...this.listeners]) cb();
  }

  onChanged(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async list(cwd: string): Promise<PartInfo[]> {
    const place = (p: Part) => GROUPS.indexOf(p.group) * 1000 + (p.order ?? 999);
    const sorted = [...this.parts].sort((a, b) => place(a) - place(b));
    const rows = await Promise.all(
      sorted.map(async (p): Promise<PartInfo> => {
        const { id, name, what, group, opens } = p;
        const held = p.held && heldIn(p.held);
        const now: PartNow = held?.off ? { text: 'Off', from: ['managed'] } : await read(p, () => p.now(cwd), { text: 'Could not be read' });
        const own = p.project && (await read(p, () => p.project!(cwd), { text: '' }));
        return {
          id, name, what, group,
          now: line(now.text),
          from: now.from ? [...new Set(now.from)] : ['builtin'],
          opens,
          ...(held ? { held } : {}),
          ...(own ? { project: { text: line(own.text), opens: own.opens ?? opens } } : {}),
        };
      }),
    );
    // On a managed copy, last: what its file holds that no row above has said
    const rest = heldElsewhere(this.parts.flatMap((p) => p.held ?? []));
    if (rest !== null) rows.push({ id: 'organisation', name: 'Your organisation', what: 'What else it holds on this copy.', group: 'The app', now: line(rest), from: ['managed'], opens: { settings: 'file-managed' } });
    return rows;
  }
}

async function read<T>(p: Part, fn: () => T | Promise<T>, otherwise: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    console.warn(`[parts] ${p.id}:`, err instanceof Error ? err.message : err);
    return otherwise;
  }
}

/** "3 rules", "1 rule" */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** The words of the app's modules for where a thing comes from, as parts name it */
const SOURCES: Record<string, PartSource> = { project: 'project', user: 'user', plugin: 'plugin', mod: 'plugin', bundled: 'builtin', builtin: 'builtin', managed: 'managed' };
const ORDER: PartSource[] = ['project', 'user', 'plugin', 'managed', 'builtin'];

/** Things that come from several places, as a part's line: "4 agents", with every place. `none`: the line without any */
export function tally(things: readonly { source: string }[], one: string, none = 'None yet'): PartNow {
  const from = new Set(things.map((t) => SOURCES[t.source] ?? 'builtin'));
  return { text: things.length ? count(things.length, one) : none, from: ORDER.filter((s) => from.has(s)) };
}
