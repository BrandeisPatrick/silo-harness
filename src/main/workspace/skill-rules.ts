// What a skill's frontmatter says about tools and files (docs/skills.md). `allowed-tools`: permission rules that hold
// while the skill is in use, once the user agreed to them on a card (agent/skill-use.ts). `paths`: the files the skill
// is for; it is left out of the model's list and offered when the session gets to such a file.

import path from 'node:path';
import { escapeRegex, globSource, parseRule, realPath } from '../permissions';
import type { FmValue } from '../platform';
import type { Skill } from './skills';

/** This app's names (and an old one of Claude Code's) for the tools a permission rule can name */
const RULE_TOOLS: Record<string, string> = { bash: 'Bash', terminal_run: 'Bash', read_file: 'Read', write_file: 'Write', edit_file: 'Edit', write_document: 'Write', edit_document: 'Edit', MultiEdit: 'Edit' };
const TAKES_RULES = new Set(['Bash', 'Read', 'Write', 'Edit']);

/** Splits at the separators that stand outside ( ) and { } */
function splitOutside(s: string, separator: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') depth = Math.max(0, depth - 1);
    if (depth === 0 && separator.test(c)) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  return [...out, cur].map((x) => x.trim()).filter(Boolean);
}

/** A field that holds a list, as a YAML list or as text; null: neither */
export function entriesOf(v: FmValue | undefined, separator: RegExp): string[] | null {
  if (v === undefined || v === null) return [];
  const items = Array.isArray(v) ? v : [v];
  if (!items.every((x): x is string => typeof x === 'string')) return null;
  return items.flatMap((x) => splitOutside(x, separator));
}

/**
 * `allowed-tools` as permission rules: "Bash(git add *) Edit(docs/**)", separated by spaces or commas, or a list. A tool
 * that no allow rule can name (Grep asks for nothing, WebFetch has a card of its own) is left out; a rule that cannot be
 * read is a problem, and never read as a broader one.
 */
export function allowedTools(v: FmValue | undefined, problems: string[]): string[] {
  const entries = entriesOf(v, /[\s,]/);
  if (!entries) {
    problems.push('allowed-tools must be text or a list');
    return [];
  }
  const out = new Set<string>();
  for (const e of entries) {
    // (an unclosed parenthesis runs into the rules after it)
    if (e.split('(').length !== e.split(')').length) {
      problems.push(`allowed-tools: ${e} is not a rule (its parentheses do not match)`);
      continue;
    }
    const tool = /^([A-Za-z_][\w.*-]*)(?=\(.*\)$|$)/s.exec(e)?.[1];
    const name = tool ? (RULE_TOOLS[tool] ?? tool) : '';
    if (tool && !TAKES_RULES.has(name) && !name.startsWith('mcp__')) continue;
    const r = parseRule(tool ? name + e.slice(tool.length) : e, 'allow');
    if ('error' in r) problems.push(`allowed-tools: ${e} is not a rule (${r.error})`);
    else out.add(r.rule.text);
  }
  return [...out];
}

/** {a,b} written out: src/*.{ts,tsx} is src/*.ts and src/*.tsx */
function expandBraces(p: string, max = 64): string[] {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(p);
  if (!m) return [p];
  const out = m[1].split(',').flatMap((x) => expandBraces(p.slice(0, m.index) + x.trim() + p.slice(m.index + m[0].length), max));
  return out.slice(0, max);
}

/** One pattern as a test of a path relative to its folder, or what is wrong with it */
function compile(raw: string): RegExp | string {
  const p = raw.replace(/^(\.\/|\/)+/, '').replace(/\/+$/, '');
  if (!p) return 'it names no file';
  if (p.split('/').some((seg) => seg === '..' || seg === '.')) return 'no . or .. in it';
  const parts: string[] = [];
  for (const one of expandBraces(p)) {
    const src = globSource(one.replace(/[{}]/g, ''));
    if (src === null) return 'an unclosed [';
    // A folder's plain name covers what is in it
    parts.push(/[*?[]/.test(one.slice(one.lastIndexOf('/') + 1)) ? src : `${src}(?:/.*)?`);
  }
  return new RegExp(`^(?:${parts.join('|')})$`, 's');
}

/** `paths`: glob patterns separated by commas, or a list. One that cannot be read is a problem and is left out. */
export function skillPaths(v: FmValue | undefined, problems: string[]): string[] {
  const entries = entriesOf(v, /,/);
  if (!entries) {
    problems.push('paths must be text or a list');
    return [];
  }
  return entries.filter((e) => {
    const re = compile(e);
    if (typeof re === 'string') problems.push(`paths: ${e} is not a pattern (${re})`);
    return typeof re !== 'string';
  });
}

/**
 * Whether a skill's `paths` cover a file: relative to the session's folder, and for a project's skill also to the folder
 * whose .claude/skills (or the like) holds it.
 */
export function skillCovers(skill: Skill, file: string, cwd: string): boolean {
  if (!skill.paths?.length) return false;
  const folders = [cwd, ...(skill.source === 'project' ? [path.resolve(skill.dir, '../../..')] : [])];
  const tests = skill.paths.map(compile).filter((r): r is RegExp => typeof r !== 'string');
  return [...new Set([...folders, ...folders.map(realPath)])].some((folder) =>
    [...new Set([file, realPath(file)])].some((f) => {
      const rel = path.relative(folder, f);
      return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && tests.some((t) => t.test(rel));
    }),
  );
}

// ---------- The note that offers a skill for a file ----------

const NOTE = 'skills_for_file';
/** The notes in a message or a tool result (they are for the model: the transcript leaves them out) */
export const SKILL_NOTE_RE = new RegExp(`\\n*<${NOTE} path="[^"\\n]*">[\\s\\S]*?</${NOTE}>`, 'g');

/** What the model reads with a file that skills with `paths` are for */
export function skillNote(file: string, skills: Skill[]): string {
  const lines = skills.map((s) => `${s.name}: ${s.description.replace(/\s+/g, ' ').trim()}`);
  return `<${NOTE} path="${file.replace(/["\n]/g, '')}">\nSkills for files like this one. If one fits the task, load it with the skill tool before you go on.\n${lines.join('\n')}\n</${NOTE}>`;
}

/** Whether a message already gave the model this skill: named in a note, or loaded */
export function hasSkill(text: string, name: string): boolean {
  if (text.includes(`<skill name="${name}">`)) return true;
  if (!text.includes(`<${NOTE} `)) return false;
  const line = new RegExp(`\\n${escapeRegex(name)}: `);
  return [...text.matchAll(SKILL_NOTE_RE)].some((m) => line.test(m[0]));
}
