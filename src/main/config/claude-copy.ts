// What Claude Code's settings files (claude-settings.ts) hold that would loosen something here or run it: allow rules, the
// mode sessions start in, hooks, variables, more folders. None of it is taken by itself. Settings says it is there, on
// the page it belongs to, and a copy that shows each thing in full puts it where such a thing always is here: an allow
// rule with the project's saved rules, a project's hooks in its settings.json, what is yours in yours.

import type { AppConfig, PermissionMode } from '../../shared/types';
import type { ClaudeFound } from '../../shared/settings-info';
import { hookNames, hooksIn, type FoundHook, withHooks } from '../hooks';
import { fromClaude, modeNamed, modeWords, parseRule, storedLists } from '../permissions';
import { isRecord, readJson } from '../platform';
import type { ClaudeFile } from './claude-settings';
import { policy } from './policy';
import { visible } from './project-changes';
import { projectEnvProblem } from './project-scope';
import type { SettingsLayer } from './settings';
import { contentHash, trustKey } from './settings-file';

type Change = (data: Record<string, unknown>) => void;

/** What a copy does */
export interface ClaudeCopy {
  found: ClaudeFound;
  /** Allow rules for the project's saved ones */
  rules: string[];
  mode?: PermissionMode;
  /** Changes of your settings.json and of the project's */
  user: Change[];
  project: Change[];
}

/** What is here already */
interface AlreadyHere {
  /** The project's folder */
  folder: string;
  config: AppConfig;
  /** Your settings.json and the project's, as they are ({} where there is none) */
  user: Record<string, unknown>;
  project: Record<string, unknown>;
}

const permissionsOf = (f: ClaudeFile): Record<string, unknown> => (isRecord(f.data?.permissions) ? f.data.permissions : {});
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const YOURS = 'For every project, in your settings.json';
const ITS = "Into the project's .silo-harness/settings.json";

/** One page's, put together: what is copied by where it goes, and what stays */
class Page {
  readonly copies = new Map<string, string[]>();
  readonly leaves: string[] = [];
  readonly counts: string[] = [];
  readonly out: Omit<ClaudeCopy, 'found'> = { rules: [], user: [], project: [] };
  constructor(private readonly page: ClaudeFound['page']) {}
  copy(to: string, items: string[]): void {
    if (items.length) this.copies.set(to, [...(this.copies.get(to) ?? []), ...items]);
  }
  done(): ClaudeCopy[] {
    if (!this.counts.length) return [];
    const said = { page: this.page, text: this.counts.join(', '), copies: [...this.copies].map(([to, items]) => ({ to, items })), leaves: this.leaves };
    return [{ ...this.out, found: { ...said, stamp: contentHash(JSON.stringify(said)) } }];
  }
}

function permissions(files: readonly ClaudeFile[], here: AlreadyHere): ClaudeCopy[] {
  const page = new Page('permissions');
  const saved = new Set([...storedLists(here.config.allowRules?.[here.folder]).allow, ...texts(isRecord(here.user.permissions) ? here.user.permissions.allow : [])]);
  let rules = 0;
  let folders: string[] = [];
  const modes: string[] = [];
  for (const f of files) {
    const mine = f.info.scope === 'user';
    const take: string[] = [];
    for (const text of new Set(texts(permissionsOf(f).allow))) {
      const said = fromClaude(text);
      const r = 'error' in said ? { error: 'Silo has no such tool' } : parseRule(said.text, 'allow');
      if ('rule' in r && saved.has(r.rule.text)) continue;
      rules++;
      if ('error' in r) {
        page.leaves.push(`${visible(text)}: ${r.error}`);
        continue;
      }
      saved.add(r.rule.text);
      take.push(r.rule.text);
    }
    page.copy(mine ? YOURS : 'For this project', take.map(visible));
    if (!mine) page.out.rules.push(...take);
    else if (take.length) page.out.user.push((data) => void (data.permissions = { ...(isRecord(data.permissions) ? data.permissions : {}), allow: [...texts(isRecord(data.permissions) ? data.permissions.allow : []), ...take] }));

    const asked = permissionsOf(f).defaultMode;
    if (typeof asked === 'string' && asked) {
      const mode = modeNamed(asked);
      if (mode && mode === here.config.permissionMode) continue;
      const no = !mode ? 'Silo has no such mode' : policy.why('mode', mode) ?? (!mine && (mode === 'auto' || mode === 'bypass') ? 'a project may not start in it; choose it above if you want it' : null);
      modes.push(asked);
      if (no) page.leaves.push(`The mode ${visible(asked)}: ${no}`);
      else if (mine) {
        page.out.mode = mode;
        page.copy('For every project', [`Default mode: ${modeWords(mode!).name}`]);
      } else {
        page.out.project.push((data) => void (data.permissionMode = mode));
        page.copy(ITS, [`Default mode: ${modeWords(mode!).name}`]);
      }
    }
    folders = [...folders, ...texts(permissionsOf(f).additionalDirectories)];
  }
  const no = rules ? policy.why('rule') : null;
  if (no) {
    page.leaves.push(no);
    page.copies.delete(YOURS);
    page.copies.delete('For this project');
    page.out.rules.length = page.out.user.length = 0;
  }
  if (rules) page.counts.push(count(rules, 'allow rule'));
  if (modes.length) page.counts.push(count(modes.length, 'default mode'));
  if (folders.length) {
    page.counts.push(count(folders.length, 'more folder'));
    for (const d of new Set(folders)) page.leaves.push(`${visible(d)}: a session works in another folder once you type /add-dir ${visible(d)}`);
  }
  return page.done();
}

function hooks(files: readonly ClaudeFile[], here: AlreadyHere): ClaudeCopy[] {
  const page = new Page('hooks');
  const have = { user: hookNames(here.user), project: hookNames(here.project) };
  let n = 0;
  for (const f of files) {
    const to = f.info.scope === 'user' ? 'user' : 'project';
    const { found, problems } = hooksIn(f.data?.hooks);
    const take: FoundHook[] = [];
    for (const h of found) {
      if (have[to].has(h.name)) continue;
      have[to].add(h.name);
      take.push(h);
    }
    n += take.length + problems.length;
    page.leaves.push(...problems.map(visible));
    if (!take.length) continue;
    page.copy(to === 'user' ? YOURS : ITS, take.map((h) => `${visible(h.run)} (${visible(h.when)})`));
    page.out[to].push(withHooks(take));
  }
  const no = page.copies.size ? policy.why('hook') : null;
  if (no) {
    page.leaves.push(no);
    page.copies.clear();
    page.out.user.length = page.out.project.length = 0;
  }
  if (n) page.counts.push(count(n, 'hook'));
  return page.done();
}

/** What only Claude Code reads */
const ITS_OWN = /^(CLAUDE_\w+|DISABLE_[A-Z_]+|BASH_(DEFAULT|MAX)_\w+|MAX_(THINKING|MCP)_\w+|MCP_(TOOL_)?TIMEOUT)$/;

function environment(files: readonly ClaudeFile[], here: AlreadyHere): ClaudeCopy[] {
  const page = new Page('environment');
  const has = (of: Record<string, unknown>, name: string) => isRecord(of.env) && Object.hasOwn(of.env, name);
  let n = 0;
  for (const f of files) {
    const mine = f.info.scope === 'user';
    const env = isRecord(f.data?.env) ? f.data.env : {};
    const take: [string, string][] = [];
    for (const [name, value] of Object.entries(env)) {
      if (ITS_OWN.test(name) || (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')) continue;
      if (has(mine ? here.user : here.project, name)) continue;
      n++;
      // (settings.local.json is for one person, and git is to leave it out: what is in it does not go into a file the project shares)
      const no = f.info.scope === 'local' ? `it is in .claude/settings.local.json, which is for one person alone; write it in your own settings.json` : mine ? null : projectEnvProblem(name, String(value));
      if (no) page.leaves.push(`${visible(name)}: ${no}`);
      else take.push([name, String(value)]);
    }
    if (!take.length) continue;
    // (yours may be keys: by name. A repository's is read before it counts)
    page.copy(mine ? YOURS : ITS, take.map(([name, value]) => visible(mine ? name : `${name}=${value}`)));
    page.out[mine ? 'user' : 'project'].push((data) => void (data.env = { ...(isRecord(data.env) ? data.env : {}), ...Object.fromEntries(take) }));
  }
  if (n) page.counts.push(count(n, 'variable'));
  return page.done();
}

/** What a settings file holds; {} for none, or for one that says itself what is wrong with it */
function jsonAt(file: string): Record<string, unknown> {
  try {
    const data = readJson(file);
    return isRecord(data) ? data : {};
  } catch {
    return {};
  }
}

/** What the files hold that is not in use here, a page's each, for the folder the layer was last computed for */
export function claudeCopies(layer: SettingsLayer, config: AppConfig): ClaudeCopy[] {
  const files = layer.claudeFound();
  if (!files.length) return [];
  const folder = trustKey(config.workingDirectory);
  const here = { folder, config, user: jsonAt(layer.userFile()), project: jsonAt(layer.projectFile(folder)) };
  return [...permissions(files, here), ...hooks(files, here), ...environment(files, here)];
}
