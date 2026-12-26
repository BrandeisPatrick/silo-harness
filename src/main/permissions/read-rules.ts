// What the deny and ask rules for Read say of a path that no call names: one a search or a listing meets on its way, an
// @-file, what an instruction file imports. (A call that names its path is judged by ruleVerdict in rules.ts, by the same
// patterns.) Made once for a whole search: where each rule starts is looked up once, the patterns of one place are one
// expression, and a folder that was judged is not judged again for each file in it.

import path from 'node:path';
import { localPart, projectFolder } from '../platform';
import type { AppConfig } from '../../shared/types';
import { compileRules, type PathRule, ruleBases, type RuleVerdict, verdictOf } from './rules';

export interface ReadRules {
  /** The rule that closes a path or asks about it, by its name or by where it really is; null: none */
  of(file: string, real?: string): RuleVerdict | null;
  /** Whether a rule can close something below the root at all (without one, nobody needs to look) */
  below: boolean;
}

/** The rules of one list that start in one folder */
interface Place {
  base: string;
  /** One that covers the folder whole ("Read(~)") */
  whole: PathRule | null;
  rules: PathRule[];
  any: RegExp;
}

const NEVER = /(?!)/;

function placesOf(rules: PathRule[], cwd: string): Place[] {
  const at = new Map<string, PathRule[]>();
  for (const r of rules) {
    for (const base of r.pattern ? ruleBases(r, cwd) : ['/']) at.set(base, [...(at.get(base) ?? []), r]);
  }
  return [...at].map(([base, all]) => {
    const named = all.filter((r) => r.pattern?.rest);
    return { base, whole: all.find((r) => !r.pattern?.rest) ?? null, rules: named, any: named.length ? new RegExp(named.map((r) => `(?:${r.pattern!.re.source})`).join('|'), 's') : NEVER };
  });
}

/** The first rule that matches this very path (of the folders above it: ReadRules.of) */
function ruleAt(places: Place[], file: string): PathRule | null {
  for (const p of places) {
    const inside = p.base === '/' ? file.length > 1 : file.startsWith(p.base) && file[p.base.length] === '/';
    if (p.whole && (inside || file === p.base)) return p.whole;
    if (!inside) continue;
    const rel = file.slice(p.base === '/' ? 1 : p.base.length + 1);
    if (p.any.test(rel)) return p.rules.find((r) => r.pattern!.re.test(rel)) ?? null;
  }
  return null;
}

const holds = (dir: string, p: string): boolean => p === dir || p.startsWith(dir === '/' ? '/' : dir + '/');

/** Whether a rule can match below one of these folders: what it says without a wildcard leads there, or starts there */
function reaches(r: PathRule, cwd: string, roots: readonly string[]): boolean {
  if (!r.pattern) return true;
  const segs = r.pattern.rest.split('/');
  const wild = segs.findIndex((s) => /[*?[]/.test(s));
  const fixed = r.pattern.floating ? [] : segs.slice(0, wild < 0 ? undefined : wild);
  return ruleBases(r, cwd).some((base) => {
    const from = path.join(base, ...fixed);
    return roots.some((root) => holds(root, from) || holds(from, root));
  });
}

/**
 * The rules for Read of a session's folder, or null when there are none. `root`: the folder a call named (as it named it
 * and where it really is): a rule that asks about that one was answered when the call was let through.
 */
export function readRules(cfg: Pick<AppConfig, 'allowRules' | 'permissions'>, folder: string, root: readonly string[] = []): ReadRules | null {
  const all = compileRules(cfg.allowRules?.[projectFolder(folder)], cfg.permissions);
  const cwd = localPart(folder);
  const [deny, asks] = ([all.deny, all.ask] as const).map((list) => list.filter((r): r is PathRule => r.kind === 'path' && r.tool === 'Read'));
  const matches = (r: PathRule, file: string): boolean => find(placesOf([r], cwd), new Map(), file) !== null;
  const ask = asks.filter((r) => !root.some((p) => matches(r, p)));
  if (!deny.length && !ask.length) return null;
  // (an organisation's before yours: compileRules)
  const theirs = (r: PathRule): boolean => cfg.permissions?.managed?.files.some((f) => f.file === r.file) === true;
  const lists = [deny.filter(theirs), deny.filter((r) => !theirs(r)), ask].filter((l) => l.length).map((rules) => ({ places: placesOf(rules, cwd), folders: new Map<string, PathRule | null>() }));
  return {
    of(file, real = file) {
      for (const { places, folders } of lists) {
        const r = find(places, folders, file) ?? (real === file ? null : find(places, folders, real));
        if (r) return verdictOf(r);
      }
      return null;
    },
    below: [...deny, ...ask].some((r) => reaches(r, cwd, root.length ? root : [cwd])),
  };
}

/** (path.dirname takes longer than the rest of the work on a file) */
const folderOf = (p: string): string => p.slice(0, Math.max(p.lastIndexOf('/'), 1));

/** The rule for a path: that of the nearest thing it is in, else its own (gitignore: what matches a folder covers all in it) */
function find(places: Place[], folders: Map<string, PathRule | null>, file: string): PathRule | null {
  const inFolder = (dir: string): PathRule | null => {
    let r = folders.get(dir);
    if (r === undefined) {
      const up = folderOf(dir);
      folders.set(dir, (r = (up === dir ? null : inFolder(up)) ?? ruleAt(places, dir)));
    }
    return r;
  };
  return inFolder(folderOf(file)) ?? ruleAt(places, file);
}
