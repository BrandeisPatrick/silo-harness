// What a person agreed to for a project, for a copy of it (workspace/copy.ts). Each agreement is kept by the project's
// folder and stands for the exact text that was agreed to, so it holds for a copy that says the same: its hooks, MCP
// servers, flows and saved rules. In the copy they are read from the copy, never from the project. Nothing of it is stored.

import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../../shared/types';
import { trustKey } from './settings-file';

/** A copy of a project: the project's root and the copy's, and the folder in it that is worked in */
export interface CopyOf {
  root: string;
  dir: string;
  copy: string;
}

const BY_PROJECT = ['settingsTrusted', 'settingsApproved', 'mcpTrusted', 'mcpTrustedEntries', 'mcpProjectValues', 'allowRules', 'worktreeSetup', 'flowsTrusted', 'casesTrusted'] as const;

/** Where a path of the project is in the copy; undefined: it is not in the project */
export function inCopy(of: CopyOf, p: string): string | undefined {
  const root = trustKey(of.root);
  return p === root || p.startsWith(root + path.sep) ? path.join(of.copy, path.relative(root, p)) : undefined;
}

/** A rule that names the project by its whole path holds for the same place in the copy too, beside the project */
function alsoThere(rule: string, of: CopyOf): string[] {
  const root = trustKey(of.root);
  const home = os.homedir();
  const names = [`//${root.slice(1)}`, ...(root.startsWith(home + path.sep) ? [`~${root.slice(home.length)}`] : [])];
  const found = names.find((n) => new RegExp(`\\(${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/)])`).test(rule));
  return found ? [rule, rule.replace(`(${found}`, `(//${of.copy.slice(1)}`)] : [rule];
}

/** Rules in any of the shapes they are kept in (lists by name, files of an organisation), with those of the copy */
export function rulesAsIn<T>(rules: T, of: CopyOf): T {
  if (Array.isArray(rules)) return rules.flatMap((r: unknown) => (typeof r === 'string' ? alsoThere(r, of) : [rulesAsIn(r, of)])) as T;
  if (rules && typeof rules === 'object') return Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, rulesAsIn(v, of)])) as T;
  return rules;
}

/** The stored settings, with what was agreed to for the project agreed to for its copy */
export function agreedInCopy(cfg: AppConfig, of: CopyOf): AppConfig {
  const from = trustKey(of.dir);
  const to = inCopy(of, from) ?? of.copy;
  const out: Record<string, unknown> = { ...cfg };
  for (const key of BY_PROJECT) {
    const all = cfg[key] as Record<string, unknown> | undefined;
    if (all && Object.hasOwn(all, from)) out[key] = { ...all, [to]: key === 'allowRules' ? rulesAsIn(all[from], of) : all[from] };
  }
  // (a skill's tools are agreed to by the skill's file)
  const skills = Object.entries(cfg.skillTools ?? {}).flatMap(([file, tools]) => ((at) => (at ? [[at, tools]] : []))(inCopy(of, file)));
  if (skills.length) out.skillTools = { ...cfg.skillTools, ...Object.fromEntries(skills) };
  return out as unknown as AppConfig;
}
