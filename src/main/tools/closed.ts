// What the person's and the organisation's rules for Read leave out of a search or a listing from the folder above, and
// the line that says so (which path has which rule: permissions/read-rules.ts). How many files are closed never depends
// on what was searched for: a number that did would tell what is in them.

import path from 'node:path';
import type { Disk, Entry } from '../machines';
import { othersFolders } from '../platform';
import { deniedByRule, type ReadRules, readRules, realish } from '../permissions';
import type { ToolContext } from './types';

/** The paths named in the line, at most; the rest is a number */
const NAMED = 10;
/** How long the count goes on after the search has ended */
const COUNT_MS = 2000;

const some = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What was left out of one listing, in words; '' for nothing. `atLeast`: not every folder was looked at */
export function leftOutNote(o: { files: number; folders: number; asks: readonly string[] }, atLeast = false): string {
  const n = o.files + o.folders;
  const lines = [
    n ? `(${atLeast ? 'At least ' : ''}${[o.files ? some(o.files, 'file') : '', o.folders ? some(o.folders, 'folder') : ''].filter(Boolean).join(' and ')} ${n === 1 ? 'is' : 'are'} closed by a rule and left out.)` : '',
    o.asks.length ? `(A rule asks first, so this is left out: ${o.asks.slice(0, NAMED).join(', ')}${o.asks.length > NAMED ? ` and ${o.asks.length - NAMED} more` : ''}. Give one of them as the path to ask for it.)` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/** Where a listing starts, on its disk (fs.ts) */
interface Root {
  disk: Disk;
  named: string;
  real: string;
  cwd: string;
}

/** One search's or listing's share of the rules. Paths are from its root */
export class LeftOut {
  files = 0;
  folders = 0;
  asks: string[] = [];
  private met = new Set<string>();
  /** The walk ended before it was through */
  cut = false;

  private constructor(private rules: ReadRules, private root: Root) {
    [this.named, this.real] = [root.named, root.real].map((p) => (p === '/' ? p : `${p}/`));
  }

  /** The root as the call named it and where it is, with the / before what is in it */
  private named: string;
  private real: string;

  /** Null when no rule is about reading files */
  static of(ctx: ToolContext, root: Root): LeftOut | null {
    const rules = readRules(ctx.config ?? {}, ctx.cwd, [root.named, root.real]);
    return rules && new LeftOut(rules, root);
  }

  /** Whether a path is closed; `real`: where it is, when a link leads elsewhere */
  closed(rel: string, real = this.real + rel): boolean {
    return this.rules.of(this.named + rel, real) !== null;
  }

  /** The same for an entry met on the way down from the root, which is counted when it is closed */
  take(rel: string, e: Entry): boolean {
    // (a link on another machine is judged by its name: asking where each leads is a round trip)
    const v = this.rules.of(this.named + rel, e.link && !this.root.disk.host ? realish(this.named + rel) : this.real + rel);
    if (!v || this.met.has(rel)) return !!v;
    this.met.add(rel);
    if (v.list === 'ask') {
      const from = path.relative(this.root.cwd, this.named + rel);
      this.asks.push(`${from.startsWith('..') ? this.named + rel : from}${e.dir ? '/' : ''}`);
    } else if (e.dir) this.folders++;
    else this.files++;
    return true;
  }

  /** The same for a file from a list of them all: the topmost folder it is in that is closed is what is counted */
  takeFile(rel: string): boolean {
    if (!this.closed(rel)) return false;
    const segs = rel.split('/');
    for (let i = 1; i < segs.length; i++) if (this.take(segs.slice(0, i).join('/'), { name: segs[i - 1], dir: true })) return true;
    return this.take(rel, { name: segs[segs.length - 1], dir: false });
  }

  /**
   * Counts what is closed below the root while a search runs, which itself says nothing of the files it was not to show.
   * `end` waits for the count, but not long after the search.
   */
  counting(count: (stop: () => boolean) => Promise<void>): { end: () => Promise<void> } {
    let stop = !this.rules.below;
    const all = stop ? Promise.resolve() : count(() => stop).catch(() => undefined);
    return {
      end: async () => {
        const timer = setTimeout(() => (this.cut = stop = true), COUNT_MS);
        await all;
        clearTimeout(timer);
      },
    };
  }

  /** The line under the result, with the line break before it */
  note(): string {
    const text = leftOutNote(this, this.cut);
    return text ? `\n${text}` : '';
  }
}

/** The line under a search from above a folder that belongs to another space, whose files are left out as secrets are; '' for none */
export function othersNote({ real, cwd }: Pick<Root, 'real' | 'cwd'>): string {
  const top = real === '/' ? real : `${real}/`.toLowerCase();
  const left = othersFolders().filter((d) => d.toLowerCase().startsWith(top)).map((d) => ((from) => (from.startsWith('..') ? d : from))(path.relative(cwd, d)));
  if (!left.length) return '';
  return `\n(Left out, since ${left.length === 1 ? 'it belongs' : 'they belong'} to another space: ${left.slice(0, NAMED).join(', ')}${left.length > NAMED ? ` and ${left.length - NAMED} more` : ''}. Give ${left.length === 1 ? 'it' : 'one of them'} as the path to ask for it.)`;
}

/** What the rules say of a file that no call names as its own path (a template, a page of the browser): the refusal's words, or null. One that asks puts up its card */
export async function askToRead(ctx: ToolContext, named: string, real = named): Promise<string | null> {
  const v = readRules(ctx.config ?? {}, ctx.cwd)?.of(named, real);
  if (!v) return null;
  if (v.list === 'deny') return deniedByRule(v.rule, v.file);
  const answer = await ctx.approve('read_file', named, undefined, { custom: true, alwaysAsk: true, readOnly: true, sessionKey: `read:${real}`, sessionLabel: 'Allow this file for this session' });
  return answer.ok ? null : answer.message;
}
