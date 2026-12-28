// What Claude Code's own settings files forbid, for this app: `permissions.deny` and `permissions.ask` of a project's
// .claude/settings.json and .claude/settings.local.json, and of ~/.claude/settings.json. They only make things stricter,
// so nobody has to agree to them, as with those of .silo-harness/settings.json, and they are never stored.
// What would loosen something or run it is read here too but taken only by hand (claude-copy.ts).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FileRules, ProjectRules } from '../../shared/types';
import type { ClaudeFileInfo } from '../../shared/settings-info';
import { fileRules, parseClaudeRule } from '../permissions';
import { configDirOverride, isRecord, parseJson, spaceName } from '../platform';
import { stampOf } from './settings-file';

/** One of the files, as it is on disk */
export interface ClaudeFile {
  info: ClaudeFileInfo;
  ask: string[];
  deny: string[];
  /** The rules that could not be read */
  left: { list: 'ask' | 'deny'; text: string; error: string }[];
  /** All it holds; null when it is no JSON object */
  data: Record<string, unknown> | null;
}

/** Longer than anybody's settings: such a file is not read */
const MOST = 1024 * 1024;

/** Yours, for every project */
export const claudeHome = (): string => path.join(os.homedir(), '.claude', 'settings.json');

/**
 * The files that count in `project` (a project's folder: a worktree's is its project's). Yours is left out where your
 * ~/.claude/skills are: in a space, which has settings of its own, and with a config folder set by hand.
 */
export function claudePaths(project: string): { path: string; scope: ClaudeFileInfo['scope'] }[] {
  const yours = claudeHome();
  const its = (name: string) => path.join(project, '.claude', name);
  return [
    // (in the home folder the two are one file, and it is yours)
    ...(its('settings.json') === yours ? [] : [{ path: its('settings.json'), scope: 'project' as const }]),
    { path: its('settings.local.json'), scope: 'local' as const },
    ...(spaceName() || configDirOverride() ? [] : [{ path: yours, scope: 'user' as const }]),
  ];
}

/** Changes when one of them does */
export const claudeStamp = (project: string): string => claudePaths(project).map((f) => stampOf(f.path)).join('|');

/** One file; null when there is none */
function read({ path: file, scope }: ReturnType<typeof claudePaths>[number]): ClaudeFile | null {
  const info: ClaudeFileInfo = { path: file, scope, rules: 0, invalid: [] };
  const out: ClaudeFile = { info, ask: [], deny: [], left: [], data: null };
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  const no = (why: string): ClaudeFile => ({ ...out, info: { ...info, error: why } });
  if (!st.isFile()) return no('is not a file');
  if (st.size > MOST) return no('is too long to be read');
  let data: unknown;
  try {
    data = parseJson(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return no(e instanceof SyntaxError ? `is not valid JSON: ${e.message}` : `could not be read (${(e as NodeJS.ErrnoException).code ?? String(e)})`);
  }
  if (!isRecord(data)) return no('must hold a JSON object ({ … })');
  out.data = data;
  const bad = (key: string, message: string) => info.invalid.push({ key, message });
  const said = data.permissions;
  if (said === undefined) return out;
  if (!isRecord(said)) {
    bad('permissions', 'expected { "allow": [], "ask": [], "deny": [] }');
    return out;
  }
  for (const list of ['ask', 'deny'] as const) {
    const given = said[list];
    if (given === undefined) continue;
    if (!Array.isArray(given)) {
      bad(`permissions.${list}`, 'expected a list of rules');
      continue;
    }
    // (a repository's text is held to what any project's is: short, one line, not too many. settings.local.json too: it is
    // meant to be yours alone, but nothing keeps a repository from bringing one. Only what is yours for certain is not)
    const { rules, problems } = scope === 'user' ? own(list, given) : fileRules(list, given, parseClaudeRule);
    for (const p of problems) {
      const text = String(given[p.at]).slice(0, 120);
      bad(`permissions.${list}[${p.at}]`, `${text}: ${p.message}`);
      out.left.push({ list, text, error: p.message });
    }
    out[list] = rules;
  }
  info.rules = out.ask.length + out.deny.length;
  return out;
}

function own(list: 'ask' | 'deny', given: unknown[]): ReturnType<typeof fileRules> {
  const all = given.map((g) => parseClaudeRule(g, list));
  return { rules: all.flatMap((r) => ('rule' in r ? [r.rule.text] : [])), problems: all.flatMap((r, at) => ('error' in r ? [{ at, message: r.error }] : [])) };
}

/** Those there are, for a project's folder */
export const readClaude = (project: string): ClaudeFile[] => claudePaths(project).flatMap((f) => read(f) ?? []);

/** Their rules as the config carries them (AppConfig.permissions.claude) */
export function claudeRules(files: readonly ClaudeFile[]): FileRules['claude'] {
  const rules = files.filter((f) => f.ask.length + f.deny.length).map((f) => ({ file: f.info.path, ask: f.ask, deny: f.deny }));
  return rules.length ? rules : undefined;
}

/** The same for Settings, each file for itself, with the rules that could not be read */
export function claudeRows(files: readonly ClaudeFile[]): NonNullable<ProjectRules['claude']> {
  const rows = (f: ClaudeFile, list: 'ask' | 'deny') => [...f[list].map((text) => ({ text })), ...f.left.filter((l) => l.list === list).map(({ text, error }) => ({ text, error }))];
  return files.map((f) => ({ file: f.info.path, yours: f.info.scope === 'user', ask: rows(f, 'ask'), deny: rows(f, 'deny') })).filter((f) => f.ask.length + f.deny.length);
}
