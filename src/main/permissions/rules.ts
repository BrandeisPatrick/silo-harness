// Permission rules in Claude Code's format: `Tool` or `Tool(specifier)`, in three lists, allow, ask and deny.
// Parsing, the old saved shape, and matching. Pure but for the file system's real paths (symlinks).
//
//   Bash(npm run test:*)   Bash(git * main)   Bash(npm test)   Bash
//   Read(~/notes/**)  Edit(//tmp/scratch.txt)  Edit(src/**)  Write
//   WebFetch(domain:example.com)  WebSearch  mcp__github  mcp__github__get_issue  session_spawn (ask and deny only)
//   session_spawn(Explore)  skill(deploy)  mcp__github__delete_*  (ask and deny only)
//
// Deny and ask settle a call before anything else (agent.ts prepareTool, ruleVerdict below): deny refuses in every
// mode, ask shows a card in every mode. Allow rules only widen what permissions.ts decideApproval already lets run:
// they never cover a protected path, sudo, a home-folder scan, a browser card or Plan mode.

import os from 'node:os';
import path from 'node:path';
import { homes, realPlace, tilde } from '../platform';
import type { FileRules, StoredRules } from '../../shared/types';
import { fromClaude } from './claude-rules';
import { gitWords, judgedCommand } from './paths';
import { cdStays, namesMore, needsNone, offerKey, offerOf, onlyCounts, plainVariables, turned, wholeText } from './rule-offer';
import { readLine, type Simple } from './shell-line';
import { trimmed } from './shell-quotes';
import { spelledLine } from './shell-values';
import { NULL_DEVICES, programName, substitutions, words } from './shell-words';
import { escapeRegex } from './sandbox-profile';

export type RuleListName = 'allow' | 'ask' | 'deny';
export const RULE_LISTS: RuleListName[] = ['deny', 'ask', 'allow'];

/** How much a Bash allow rule says (decideApproval weighs it): see bashAllow. */
export type BashStrength = 'broad' | 'program' | 'pattern' | 'strong' | 'exact';

type BashSpec =
  | { type: 'any' }
  | { type: 'exact'; text: string; first: string }
  | { type: 'pattern'; matches: (text: string) => boolean; bare: string | null; strong: boolean; program: string | null; firstWild: boolean; first?: string };

interface PathPattern {
  anchor: 'abs' | 'home' | 'cwd';
  /** The pattern after its anchor, without a trailing / ('' : the anchor itself and all under it) */
  rest: string;
  re: RegExp;
  /** Has *, ? or [ */
  wild: boolean;
  /** It matches at any depth below its anchor */
  floating: boolean;
  /** Anchored at //, ~/ or / with a first segment that has no wildcard */
  anchoredLiteral: boolean;
}

/** `file`: where a rule that is not yours is from: the project's own settings.json, one of Claude Code's or an organisation's managed settings, or "the plugin <name>", with that name in `plugin` */
export type Rule = { text: string; list: RuleListName; file?: string; plugin?: string } & (
  | { kind: 'bash'; spec: BashSpec }
  | { kind: 'path'; tool: 'Read' | 'Edit'; pattern: PathPattern | null }
  | { kind: 'webfetch'; domain: string | null }
  | { kind: 'websearch' }
  | { kind: 'mcp'; server: string; tool: string | null; like?: (name: string) => boolean }
  | { kind: 'tool'; name: string; only?: (given: string) => boolean }
);

export type PathRule = Rule & { kind: 'path' };

export const BASH_TOOLS: ReadonlySet<string> = new Set(['bash', 'terminal_run']);
export const READ_TOOLS: ReadonlySet<string> = new Set(['read_file', 'grep', 'glob', 'list_directory']);
/** (all of them name the file they write as `path`) */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(['write_file', 'edit_file', 'write_document', 'edit_document']);

/** The tools whose rule may name what they start: the argument that says which */
const STARTS: Record<string, string> = { session_spawn: 'agent', skill: 'name' };

const DOCS = 'see docs/reference.md#permission-rules';

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** A literal piece of a Bash rule as a command is matched: quotes taken out as the command's words are, spaces collapsed */
const literal = (s: string): string => s.replace(/\s+/g, ' ').replace(/["']/g, '');

/**
 * A text with * for any run of characters, given as the pieces between them: the first begins it, the last ends it, and
 * the others are found in turn. (A regular expression with many .* can take minutes, and a repository may hold rules.)
 */
function wildcard(pieces: string[]): (text: string) => boolean {
  const [first, last] = [pieces[0], pieces[pieces.length - 1]];
  return (text) => {
    const end = text.length - last.length;
    if (end < first.length || !text.startsWith(first) || !text.endsWith(last)) return false;
    let at = first.length;
    for (const piece of pieces.slice(1, -1)) {
      const i = text.indexOf(piece, at);
      if (i < 0 || i + piece.length > end) return false;
      at = i + piece.length;
    }
    return true;
  };
}

function parseBash(spec: string): BashSpec | string {
  let s = spec.trim();
  if (!s) return 'an empty command; write Bash for every command';
  if (s === '*') return { type: 'any' };
  // `:*` at the end is the same as ` *` (Bash(ls:*) = Bash(ls *)); anywhere else the colon is literal
  if (s.endsWith(':*')) {
    s = s.slice(0, -2).trimEnd();
    if (!s) return 'nothing before :*';
    s += ' *';
  }
  if (!s.includes('*')) {
    const text = words(s).join(' ');
    return text ? { type: 'exact', text, first: text.split(' ')[0] } : 'an empty command';
  }
  const tokens = norm(s).split(' ');
  const lead = tokens.findIndex((t) => t.includes('*'));
  const firstWild = lead === 0;
  const parts = norm(s).split('*');
  // A trailing ` *` that is the only wildcard also matches the bare command: Bash(ls *) matches `ls`
  const stars = (s.match(/\*/g) ?? []).length;
  const bare = stars === 1 && norm(s).endsWith(' *') ? literal(norm(s).slice(0, -2)) : null;
  const program = tokens.length === 2 && tokens[1] === '*' && !tokens[0].includes('*') ? literal(tokens[0]) : null;
  return { type: 'pattern', matches: wildcard(parts.map(literal)), bare, strong: lead >= 2, program, firstWild, first: firstWild ? undefined : literal(tokens[0]) };
}

/** A gitignore-style glob as a regular expression over a path relative to its anchor. */
export function globSource(g: string): string | null {
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (g.startsWith('**/', i) && (i === 0 || g[i - 1] === '/')) {
      out += '(?:.*/)?';
      i += 2;
    } else if (g.startsWith('/**', i) && i + 3 === g.length) {
      out += '(?:/.*)?';
      i += 2;
    } else if (g.startsWith('**', i)) {
      out += '.*';
      i += 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const end = g.indexOf(']', i + 2);
      if (end < 0) return null;
      let body = g.slice(i + 1, end);
      if (body.startsWith('!')) body = '^' + body.slice(1);
      out += `[${body.replace(/\\/g, '\\\\')}]`;
      i = end;
    } else out += escapeRegex(c);
  }
  return out;
}

function parsePath(spec: string, list: RuleListName): PathPattern | string {
  const s = spec.trim();
  if (!s) return 'an empty path; write the tool alone for every path';
  if (s.startsWith('!')) return '! patterns are not supported';
  let anchor: PathPattern['anchor'];
  let rest: string;
  if (s.startsWith('//')) [anchor, rest] = ['abs', s.slice(2)];
  else if (s === '~' || s.startsWith('~/')) [anchor, rest] = ['home', s.slice(2)];
  else if (s.startsWith('~')) return 'only ~/ is understood, not ~user';
  else if (s.startsWith('/')) [anchor, rest] = ['cwd', s.slice(1)];
  else [anchor, rest] = ['cwd', s.startsWith('./') ? s.slice(2) : s];
  rest = rest.replace(/(?<!\/)\/+$/, '').replace(/\/{2,}/g, '/');
  if (rest.split('/').some((seg) => seg === '..' || seg === '.')) return 'no . or .. segments; use // or ~/ for a path outside the project';
  const src = globSource(rest);
  if (src === null) return 'an unclosed [ in the pattern';
  const wild = /[*?[]/.test(rest);
  // gitignore: a pattern with no slash matches at any depth; for ask and deny, so does a single folder with /**
  const floating = anchor === 'cwd' && !s.startsWith('/') && (!rest.includes('/') || (list !== 'allow' && /^[^/*?[]+\/\*\*$/.test(rest)));
  const re = rest ? new RegExp(`^${floating ? '(?:.*/)?' : ''}${src}$`, 's') : /^.*$/s;
  const first = rest.split('/')[0] ?? '';
  const anchoredLiteral = (anchor !== 'cwd' || s.startsWith('/')) && !!first && !/[*?[]/.test(first);
  return { anchor, rest, re, wild, floating, anchoredLiteral };
}

/** A skill's or an agent's name as a rule compares it */
const named = (s: string): string => s.trim().replace(/^\//, '').toLowerCase();

function parseDomain(spec: string): { domain: string } | { error: string } {
  const m = /^\s*domain\s*:\s*(\S+)\s*$/.exec(spec);
  if (!m) return { error: 'write WebFetch(domain:example.com)' };
  const d = m[1].toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9*][a-z0-9*.-]*$/.test(d)) return { error: `not a domain: ${m[1]}` };
  return { domain: d };
}

/**
 * Parses one rule string for one list. The error says why it is not a rule; a string that does not parse is never
 * read as a broader rule.
 */
export function parseRule(raw: unknown, list: RuleListName): { rule: Rule } | { error: string } {
  if (typeof raw !== 'string') return { error: 'not a string' };
  const text = raw.trim();
  if (!text) return { error: 'an empty rule' };
  const m = /^([A-Za-z_][A-Za-z0-9_.*-]*)(?:\((.*)\))?$/s.exec(text);
  if (!m) return { error: `write Tool or Tool(specifier); ${DOCS}` };
  const [, tool, spec] = m;
  const base = { text, list };
  if (tool.startsWith('mcp__')) {
    if (spec !== undefined) return { error: 'an MCP rule takes no (…): write mcp__server or mcp__server__tool' };
    const mm = /^mcp__(.+?)(?:__(.+))?$/.exec(tool);
    // One that forbids or asks may say several at once (mcp__*, mcp__github__delete_*); one that allows names its server
    const several = mm && (mm[1].includes('*') || (mm[2] !== '*' && mm[2]?.includes('*')));
    if (several && list !== 'allow') return { rule: { ...base, kind: 'mcp', server: mm[1], tool: mm[2] ?? null, like: wildcard((mm[2] || tool.endsWith('*') ? tool : `${tool}__*`).split('*')) } };
    if (!mm || !mm[1] || mm[1].includes('*')) return { error: 'write mcp__server or mcp__server__tool' };
    const t = mm[2] === '*' ? null : mm[2] ?? null;
    if (t?.includes('*')) return { error: 'only mcp__server__* takes a wildcard' };
    return { rule: { ...base, kind: 'mcp', server: mm[1], tool: t } };
  }
  switch (tool) {
    case 'Bash': {
      if (spec === undefined) return { rule: { ...base, kind: 'bash', spec: { type: 'any' } } };
      const b = parseBash(spec);
      return typeof b === 'string' ? { error: b } : { rule: { ...base, kind: 'bash', spec: b } };
    }
    case 'Read':
    case 'Edit':
    case 'Write': {
      const t = tool === 'Read' ? 'Read' : 'Edit';
      if (spec === undefined || spec.trim() === '*' || spec.trim() === '**') return { rule: { ...base, kind: 'path', tool: t, pattern: null } };
      const p = parsePath(spec, list);
      return typeof p === 'string' ? { error: p } : { rule: { ...base, kind: 'path', tool: t, pattern: p } };
    }
    case 'WebFetch': {
      // A site the agent may visit unasked is approved by its origin in Settings → Browser, so the browser's own
      // approvals stay the only way in
      if (list === 'allow') return { error: 'allow sites in Settings → Browser; WebFetch rules may ask or deny' };
      if (spec === undefined) return { rule: { ...base, kind: 'webfetch', domain: null } };
      const d = parseDomain(spec);
      return 'error' in d ? d : { rule: { ...base, kind: 'webfetch', domain: d.domain } };
    }
    case 'WebSearch':
      if (list === 'allow') return { error: 'web searches are allowed on their card; WebSearch rules may ask or deny' };
      if (spec !== undefined) return { error: 'WebSearch takes no (…)' };
      return { rule: { ...base, kind: 'websearch' } };
  }
  if (/^[a-z][a-z0-9_]*$/.test(tool)) {
    if (list === 'allow') return { error: 'allow rules take Bash, Read, Edit, Write or mcp__…; a tool name may ask or deny' };
    if (spec === undefined) return { rule: { ...base, kind: 'tool', name: tool } };
    if (!STARTS[tool]) return { error: `${tool} takes no (…)` };
    // What it is given to work on is no part of the name: skill(deploy *) is every use of deploy
    const name = named(spec).replace(/\s*:?\*$/, (end) => (/^[\s:]/.test(end) ? '' : end));
    if (!name || /\s/.test(name)) return { error: `write ${tool}(name)` };
    return { rule: { ...base, kind: 'tool', name: tool, only: name.includes('*') ? wildcard(name.split('*')) : (given) => given === name } };
  }
  return { error: `unknown tool ${tool}; ${DOCS}` };
}

/** A rule of one of Claude Code's own files: read by what its tool is called here, and named as the file has it */
export function parseClaudeRule(raw: unknown, list: RuleListName): ReturnType<typeof parseRule> {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const here = text ? fromClaude(text) : { text };
  const r = 'error' in here ? here : parseRule(typeof raw === 'string' ? here.text : raw, list);
  return 'rule' in r ? { rule: { ...r.rule, text } } : r;
}

// ---------- The rule sets ----------

/** A rule that does not parse, where it was read */
export interface InvalidRule {
  list: RuleListName;
  text: string;
  error: string;
  /** project: what you saved for it; global: your settings.json; file: the project's own settings.json, or one of Claude Code's; managed: an organisation's */
  source: 'project' | 'global' | 'file' | 'managed';
}

export interface CompiledRules {
  allow: Rule[];
  ask: Rule[];
  deny: Rule[];
  /** Guard reasons saved by "Always allow … in this project" ("uses sudo") */
  reasons: string[];
  invalid: InvalidRule[];
}

const PLAIN_PROGRAM = /^[A-Za-z0-9_][A-Za-z0-9_.+@-]*$/;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * A project's stored rules in today's shape: allow / ask / deny strings and reasons. The shape before 0.16 (programs,
 * edits, mcp) becomes the same rules: program p → Bash(p:*), edits → Edit, server s → mcp__s. A program or server name
 * the grammar cannot hold stays in its old field (and keeps its old meaning).
 */
export function storedLists(stored: StoredRules | undefined): Required<Pick<StoredRules, 'allow' | 'ask' | 'deny' | 'reasons'>> & Pick<StoredRules, 'programs' | 'mcp'> {
  const s = stored ?? {};
  const allow = [...strings(s.allow)];
  const programs: string[] = [];
  const mcp: string[] = [];
  for (const p of strings(s.programs)) {
    if (PLAIN_PROGRAM.test(p)) allow.push(`Bash(${p}:*)`);
    else programs.push(p);
  }
  if (s.edits === true) allow.push('Edit');
  for (const m of strings(s.mcp)) {
    if (/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(m) && !m.includes('__')) allow.push(`mcp__${m}`);
    else mcp.push(m);
  }
  const out: ReturnType<typeof storedLists> = { allow: [...new Set(allow)], ask: [...new Set(strings(s.ask))], deny: [...new Set(strings(s.deny))], reasons: [...new Set(strings(s.reasons))] };
  if (programs.length) out.programs = programs;
  if (mcp.length) out.mcp = mcp;
  return out;
}

/** The stored rules converted (storedLists), with empty lists left out; undefined when nothing is left. */
export function normalizeStoredRules(stored: StoredRules | undefined): StoredRules | undefined {
  const l = storedLists(stored);
  const out: StoredRules = {};
  for (const k of ['allow', 'ask', 'deny', 'reasons', 'programs', 'mcp'] as const) if (l[k]?.length) out[k] = l[k];
  return Object.keys(out).length ? out : undefined;
}

const cache = new WeakMap<object, WeakMap<object, CompiledRules>>();
const NONE = {};

/**
 * The project's rules and those of the settings files (the user's, the ask and deny rules of the project's own, and an
 * organisation's), parsed. Where only an organisation's allow rules count (managed.only) the others that allow are left
 * out, the saved reasons too; what asks or refuses holds whoever wrote it. Cached per pair of objects.
 */
export function compileRules(stored: StoredRules | undefined, global?: FileRules): CompiledRules {
  const a = (stored ?? NONE) as object;
  const b = (global ?? NONE) as object;
  const hit = cache.get(a)?.get(b);
  if (hit) return hit;
  const out: CompiledRules = { allow: [], ask: [], deny: [], reasons: [], invalid: [] };
  const lists = storedLists(stored);
  const add = (list: RuleListName, texts: string[], source: InvalidRule['source'], from: Pick<Rule, 'file' | 'plugin'> = {}, parse = parseRule) => {
    for (const t of texts) {
      const r = parse(t, list);
      if ('rule' in r) out[list].push({ ...r.rule, ...from });
      else out.invalid.push({ list, text: t, error: r.error, source });
    }
  };
  const theirs = global?.managed?.files ?? [];
  // (first: where a rule of yours says the same, theirs is the one that is named)
  for (const m of theirs) for (const list of ['deny', 'ask'] as const) add(list, m[list], 'managed', { file: m.file });
  const only = global?.managed?.only === true;
  const mine = only ? RULE_LISTS.filter((l) => l !== 'allow') : RULE_LISTS;
  for (const list of mine) add(list, lists[list], 'project');
  // What a card saved of a program (`npm test`, rule-offer.ts), and old names the grammar cannot hold
  for (const p of (!only && lists.programs) || []) out.allow.push({ text: `Bash(${p}:*)`, list: 'allow', kind: 'bash', spec: { type: 'pattern', matches: () => false, bare: null, strong: false, program: p, firstWild: false } });
  for (const m of (!only && lists.mcp) || []) out.allow.push({ text: `mcp__${m}`, list: 'allow', kind: 'mcp', server: m, tool: null });
  out.reasons = only ? [] : lists.reasons;
  if (global) for (const list of mine) add(list, strings(global[list]), 'global');
  const own = global?.project;
  if (own) for (const list of ['deny', 'ask'] as const) add(list, own[list], 'file', { file: own.file });
  for (const c of global?.claude ?? []) for (const list of ['deny', 'ask'] as const) add(list, c[list], 'file', { file: c.file }, parseClaudeRule);
  for (const p of global?.plugins ?? []) for (const list of mine) add(list, p[list], 'global', { file: `the plugin ${p.name}`, plugin: p.name });
  for (const m of theirs) add('allow', m.allow, 'managed', { file: m.file });
  let inner = cache.get(a);
  if (!inner) cache.set(a, (inner = new WeakMap()));
  inner.set(b, out);
  return out;
}

// ---------- Bash ----------

interface Matched {
  /** The program and its arguments, one space apart: in each way the rule may name them */
  ways: string[][];
  assigns: boolean;
  program: string;
  writes: string[];
}

/** What a Bash rule is matched against: the program and its arguments, quotes taken out, one space apart. */
function matchTexts({ argv, assigns, lexed, spread, bare }: Simple, deny: boolean): Matched {
  const writes = lexed.writes.filter((t) => !NULL_DEVICES.has(t));
  const ways = [argv];
  if (deny) {
    // Deny and ask also see `git {push,-f}` as git push -f, `git push$x` and `git -C . push` as git push, and /bin/rm as rm
    if (spread) ways.push(spread);
    if (bare) ways.push(bare);
    for (const w of [...ways]) {
      if (programName(w[0]) !== 'git') continue;
      const { sub, rest, before } = gitWords(w);
      if (before.length && sub) ways.push([w[0], sub, ...rest]);
    }
    for (const w of [...ways]) if (w[0]?.includes('/')) ways.push([path.basename(w[0]), ...w.slice(1)]);
  }
  return { ways, assigns, program: path.basename(argv[0] ?? ''), writes };
}

/** `deny`: a rule that refuses or asks, for which a Mac's RM is rm */
function bashSpecMatches(spec: BashSpec, { ways, program }: Matched, deny: boolean): boolean {
  if (spec.type === 'any') return true;
  const same = (name: string | undefined): name is string => name !== undefined && deny && programName(name) === programName(program) && !name.includes('/');
  const texts = [...ways, ...(spec.first !== program && same(spec.first) ? ways.map((w) => [spec.first!, ...w.slice(1)]) : [])].map((w) => w.join(' '));
  if (spec.type === 'exact') return texts.includes(spec.text);
  if (spec.program !== null && (program === spec.program || same(spec.program))) return true;
  return texts.some((t) => spec.matches(t) || (spec.bare !== null && t === spec.bare));
}

function strengthOf(rule: Rule & { kind: 'bash' }): BashStrength {
  const s = rule.spec;
  if (s.type === 'any') return 'broad';
  if (s.type === 'exact') return 'exact';
  if (s.firstWild) return 'broad';
  if (s.strong) return 'strong';
  return s.program !== null ? 'program' : 'pattern';
}

const RANK: Record<BashStrength, number> = { broad: 0, program: 1, pattern: 2, strong: 3, exact: 4 };

/**
 * True when allow rules cannot see what a command runs: $(…), backticks, <(…), eval, a here-document, an operator with
 * nothing after it, or more commands than the parser follows.
 */
export function opaqueCommand(command: string): boolean {
  const raw = trimmed(command);
  if (!raw || /(&&|\|\||\|)\s*$/.test(raw)) return true;
  const { commands, unread } = readLine(raw);
  if (unread) return true;
  return commands.some((c) => c.prog === 'eval' || c.lexed.docs.length > 0 || substitutions(c.text).found);
}

export interface BashAllow {
  /** The parts no rule covers, which only read, with the line's `cd`s and variables: the caller must find nothing to ask about in them */
  reads: string;
  /** Every command the line runs is covered by an allow rule or a program the session allowed, or only reads (`npm test | tail`) */
  covered: boolean;
  /** Every command matched a rule that names more than the program (or an exact command), with no redirection into a file: it also covers the guard's soft reasons */
  strong: boolean;
  /** …or an answer on a card that did (`kubectl apply`): it covers the reasons that are about the sub-command itself */
  named: boolean;
  /** …and each by an exact command (what a "reads secrets" command needs) */
  exact: boolean;
  /** A command was covered only by bare Bash or a rule that starts with a wildcard (Auto mode still checks) */
  broad: boolean;
}

/**
 * What the allow rules (and what the user allowed for the session: a program, or an offer of rule-offer.ts by its key)
 * say about a shell command: every command it runs (those inside sh -c, xargs and find -exec included) must be covered,
 * but one that only reads, which runs without asking on its own too when the guard has nothing to say about it, and a
 * `cd` within the folders the session works in (`at`). The guard gives one reason for a whole line,
 * so `git push; cat ~/.ssh/id_rsa` reads as a push: `reads` is for judging those parts alone. A command the parser cannot see
 * through is covered by the session's programs alone, as before rules had patterns.
 */
export function bashAllow(command: string, rules: CompiledRules, sessionAllows: (p: string) => boolean, at?: { cwd: string; folders?: readonly string[] }): BashAllow {
  const none: BashAllow = { covered: false, strong: false, named: false, exact: false, broad: false, reads: '' };
  const raw = trimmed(command);
  const line = readLine(raw);
  const simples = line.commands;
  if (!simples.length) return none;
  const allows = rules.allow.filter((r): r is Rule & { kind: 'bash' } => r.kind === 'bash');
  const stays = !!at && /\bcd\b/.test(raw) && cdStays(raw, at.cwd, at.folders);
  const other = turned(line);
  const offered = (simple: Simple): string | null => {
    const o = other ? null : offerOf(simple, raw);
    return o && offerKey(o);
  };
  const bySession = (key: string | null, program: string) => sessionAllows(program) || (key !== null && key !== program && sessionAllows(key));
  if (opaqueCommand(raw)) {
    const parts = simples.map((s) => ({ s, program: path.basename(s.argv[0] ?? '') })).filter((x) => x.program && !(stays && x.program === 'cd'));
    return { ...none, covered: parts.length > 0 && parts.every((x) => bySession(offered(x.s), x.program)) };
  }
  let strong = true;
  let named = true;
  let exact = true;
  let broad = false;
  let readOnly = 0;
  const reads: string[] = [];
  for (const simple of simples) {
    const m = matchTexts(simple, false);
    if (!m.program) {
      // A variable set on its own (S=x; …) is no rule's either; what is read with it is judged with it
      readOnly++;
      if (m.assigns) reads.push(simple.text);
      continue;
    }
    // (arithmetic runs nothing when no text in the line could be put into it as a command)
    if (onlyCounts(simple, raw)) {
      readOnly++;
      continue;
    }
    if (m.program === 'cd') reads.push(simple.text);
    let best: BashStrength | null = null;
    // A whole-program rule matches past any leading VAR=value, as it always did; others past those that change nothing
    // (CI=1 npm test), and an exact one that names the variable itself
    const plain = !m.assigns || plainVariables(simple);
    const whole = wholeText(simple);
    const key = offered(simple);
    let card = false;
    for (const r of allows) {
      if (r.spec.type === 'pattern' && r.spec.program !== null && r.spec.program === key) {
        card = card || namesMore(key);
        best ??= 'program';
      }
      const past = plain || (r.spec.type === 'pattern' && r.spec.program !== null) || (r.spec.type === 'exact' && r.spec.text === whole);
      if (!past || !(bashSpecMatches(r.spec, m, false) || (r.spec.type === 'exact' && r.spec.text === whole))) continue;
      const s = strengthOf(r);
      if (best === null || RANK[s] > RANK[best]) best = s;
    }
    const session = bySession(key, m.program);
    if (best === null && !session) {
      if (!needsNone(simple, raw, stays)) return none;
      readOnly++;
      if (m.program !== 'cd') reads.push(simple.text);
      exact = false;
      continue;
    }
    if (best === null || RANK[best] < RANK.strong || m.writes.length) strong = false;
    if (m.writes.length || !(card || (best !== null && RANK[best] >= RANK.strong) || (key !== null && namesMore(key) && sessionAllows(key)))) named = false;
    if (best !== 'exact' || m.writes.length) exact = false;
    if (!session && best === 'broad') broad = true;
  }
  // (a line that only reads is no rule's: the caller lets it run, or asks what it reads)
  if (readOnly === simples.length) return none;
  return { covered: true, strong, named, exact: exact && strong, broad, reads: readOnly ? reads.join(' && ') : '' };
}

// ---------- Paths ----------

/** Where a path really is, or would be made (platform/real-place.ts) */
export const realPath = realPlace;

export const expandHome = (p: string): string => p.replace(/^~(?=$|\/)/, os.homedir());

/** Where a pattern starts. `~` in a rule that asks or denies is the home folder of each machine; one that allows is about this one */
function anchorBases(p: PathPattern, cwd: string, list: RuleListName): string[] {
  return p.anchor === 'abs' ? ['/'] : p.anchor === 'home' ? (list === 'allow' ? [os.homedir()] : homes()) : [path.resolve(cwd)];
}

function underBase(pattern: PathPattern, base: string, file: string): boolean {
  const rel = path.relative(base, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  if (!pattern.rest) return true;
  if (!rel) return false;
  // gitignore: a rule that matches a folder covers everything in it
  const segs = rel.split(path.sep);
  for (let i = segs.length; i >= 1; i--) if (pattern.re.test(segs.slice(0, i).join('/'))) return true;
  return false;
}

/** Those, each as written and at its real location (/tmp is /private/tmp) */
const basesOf = (p: PathPattern, cwd: string, list: RuleListName): string[] => [...new Set(anchorBases(p, cwd, list).flatMap((base) => [base, realPath(base)]))];
export const ruleBases = (r: PathRule, cwd: string): string[] => (r.pattern ? basesOf(r.pattern, cwd, r.list) : ['/']);

/** One path against a pattern, from each place it starts at */
const pathMatches = (pattern: PathPattern, cwd: string, file: string, list: RuleListName): boolean => basesOf(pattern, cwd, list).some((b) => underBase(pattern, b, file));

/**
 * A path rule against the path a tool will use and its real path (a symlink): allow needs both to match, ask and
 * deny either.
 */
export function pathRuleMatches(rule: Rule & { kind: 'path' }, target: string, cwd: string): boolean {
  if (!rule.pattern) return true;
  const requested = path.resolve(cwd, expandHome(target));
  const real = realPath(requested);
  const m = (f: string) => pathMatches(rule.pattern!, cwd, f, rule.list);
  return rule.list === 'allow' ? m(requested) && m(real) : m(requested) || m(real);
}

export interface PathAllow {
  /** A rule of this tool covers the path (bare Edit, Edit(src/**) …) */
  any: boolean;
  /** …one anchored at //, ~/ or / with a literal first segment (covers "writes outside the working directory") */
  anchored: boolean;
  /** …one with no wildcard (covers "reads secrets") */
  exact: boolean;
}

export function pathAllow(tool: 'Read' | 'Edit', target: string, cwd: string, rules: CompiledRules): PathAllow {
  // The path as the tool names it and its real path must each be matched by an allow rule; a flag holds only when
  // rules with that property match both
  const requested = path.resolve(cwd, expandHome(target));
  const real = realPath(requested);
  const req = { any: false, anchored: false, exact: false };
  const rea = { any: false, anchored: false, exact: false };
  for (const r of rules.allow) {
    if (r.kind !== 'path' || r.tool !== tool) continue;
    for (const [file, out] of [[requested, req], [real, rea]] as const) {
      if (r.pattern && !pathMatches(r.pattern, cwd, file, 'allow')) continue;
      out.any = true;
      if (r.pattern?.anchoredLiteral) out.anchored = true;
      if (r.pattern && !r.pattern.wild) out.exact = true;
    }
  }
  return { any: req.any && rea.any, anchored: req.anchored && rea.anchored, exact: req.exact && rea.exact };
}

// ---------- MCP and domains ----------

/** An MCP rule against a tool name (mcp__server__tool) and the server it belongs to. */
export function mcpRuleMatches(rule: Rule & { kind: 'mcp' }, name: string, server?: string): boolean {
  if (rule.like) return rule.like(name);
  if (rule.tool !== null) return name === `mcp__${rule.server}__${rule.tool}`;
  return name.startsWith(`mcp__${rule.server}__`) || (!!server && server === rule.server);
}

export function domainMatches(pattern: string, host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (pattern === '*') return true;
  if (pattern.startsWith('*.')) return h.endsWith(pattern.slice(1));
  const a = pattern.split('.');
  const b = h.split('.');
  return a.length === b.length && a.every((x, i) => x === b[i] || (x.includes('*') && new RegExp(`^${x.split('*').map(escapeRegex).join('[^.]*')}$`).test(b[i])));
}

// ---------- Deny and ask ----------

export interface RuleVerdict {
  list: 'deny' | 'ask';
  rule: string;
  /** The project's own settings.json, when the rule is from there */
  file?: string;
}

export const verdictOf = (r: Rule): RuleVerdict => ({ list: r.list as RuleVerdict['list'], rule: r.text, ...(r.file ? { file: r.file } : {}) });

const argString = (args: unknown, key: string): string | undefined => {
  const v = args && typeof args === 'object' ? (args as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' ? v : undefined;
};

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

function ruleMatchesCall(rule: Rule, name: string, args: unknown, cwd: string, server?: string): boolean {
  switch (rule.kind) {
    case 'tool':
      return rule.name === name && (!rule.only || rule.only(named(argString(args, STARTS[name]) ?? '')));
    case 'websearch':
      return name === 'web_search';
    case 'webfetch': {
      if (name !== 'web_fetch') return false;
      if (rule.domain === null) return true;
      const host = hostOf(argString(args, 'url'));
      // A URL that does not parse is matched as the widest rule would: deny and ask apply
      return host === null || domainMatches(rule.domain, host);
    }
    case 'mcp':
      return name.startsWith('mcp__') && mcpRuleMatches(rule, name, server);
    case 'path': {
      const reads = READ_TOOLS.has(name);
      const edits = EDIT_TOOLS.has(name);
      // A Read deny rule also refuses writes and edits of the same path, as in Claude Code
      if (!(rule.tool === 'Read' ? reads || (edits && rule.list === 'deny') : edits)) return false;
      const p = argString(args, 'path') ?? (reads && name !== 'read_file' ? '.' : undefined);
      if (p === undefined) return rule.pattern === null;
      return pathRuleMatches(rule, p, cwd);
    }
    case 'bash': {
      if (!BASH_TOOLS.has(name)) return false;
      // bash's path is matched as `cd <path> && <command>`, as its card shows it
      const command = judgedCommand(name, args, cwd) ?? '';
      if (rule.spec.type === 'any') return true;
      // deny and ask look through sudo and doas too (sudo -u root rm x is rm x); allow rules do not
      const { all, unread } = readLine(command);
      // (one that cannot be read is matched as the widest rule would: deny and ask apply)
      if (unread) return true;
      // (as it stands, and with the line's own variables put in: g=git; $g push)
      return [...new Set([...all, ...spelledLine(command).distinct])].some((simple) => bashSpecMatches(rule.spec, matchTexts(simple, true), true));
    }
  }
}

/**
 * What the deny and ask rules say about a tool call, deny first: the first rule that matches, or null. Bash: any
 * command the line runs (in a substitution, sh -c, xargs, find -exec or after sudo too). Paths: the path or its real path.
 */
export function ruleVerdict(rules: CompiledRules, name: string, args: unknown, cwd: string, server?: string): RuleVerdict | null {
  for (const list of ['deny', 'ask'] as const) {
    for (const r of rules[list]) if (ruleMatchesCall(r, name, args, cwd, server)) return verdictOf(r);
  }
  return null;
}

/** Whether a rule counts for every call of this tool, whatever it is given ("Bash", "Read", "mcp__github") */
function isWhole(r: Rule, name: string, server?: string): boolean {
  switch (r.kind) {
    case 'bash':
      return r.spec.type === 'any' && BASH_TOOLS.has(name);
    case 'path':
      // (a Read rule that denies refuses writes too)
      return r.pattern === null && (EDIT_TOOLS.has(name) ? r.tool === 'Edit' || r.list === 'deny' : r.tool === 'Read' && READ_TOOLS.has(name));
    case 'webfetch':
      return name === 'web_fetch' && (r.domain === null || r.domain === '*');
    default:
      return ruleMatchesCall(r, name, null, '/', server);
  }
}

/** The deny rule that refuses every call of this tool, or null. */
export function refusesWhole(rules: CompiledRules, name: string, server?: string): (Omit<RuleVerdict, 'list'> & Pick<Rule, 'plugin'>) | null {
  const r = rules.deny.find((x) => isWhole(x, name, server));
  return r ? { rule: r.text, ...(r.file ? { file: r.file } : {}), ...(r.plugin ? { plugin: r.plugin } : {}) } : null;
}

/** What the rules say of a tool, for its row in Settings: the first that counts for every call, and how many name it at all */
export function rulesOfTool(rules: CompiledRules, name: string, server?: string): { whole?: { list: RuleListName; rule: string; file?: string }; count: number } {
  const all = RULE_LISTS.flatMap((l) => rules[l]);
  const names = (r: Rule): boolean => {
    if (r.kind === 'bash') return BASH_TOOLS.has(name);
    if (r.kind === 'path') return EDIT_TOOLS.has(name) ? r.tool === 'Edit' || r.list === 'deny' : r.tool === 'Read' && READ_TOOLS.has(name);
    if (r.kind === 'webfetch') return name === 'web_fetch';
    return isWhole(r, name, server);
  };
  const w = all.find((r) => isWhole(r, name, server));
  return { ...(w ? { whole: { list: w.list, rule: w.text, ...(w.file ? { file: w.file } : {}) } } : {}), count: all.filter(names).length };
}

/** What the model reads when a deny rule refuses a call. `file`: where the rule is from, when it is not yours (Rule.file). */
export function deniedByRule(rule: string, file?: string): string {
  return `Not permitted: ${file ? `the deny rule ${rule} in ${tilde(file)}` : `the user's deny rule ${rule}`} refuses this. Do not retry it or work around it; continue with other work, or ask the user.`;
}

/** Why a card comes up for a call an ask rule matches */
export function askedByRule(rule: string, file?: string): string {
  return file ? `it matches the ask rule ${rule} in ${tilde(file)}` : `it matches your ask rule ${rule}`;
}

/** The most a project's file may hold in one list, and in one rule */
const FILE_RULES = 500;
const FILE_RULE_LENGTH = 300;
const FILE_WILDCARDS = 4;

/**
 * The ask or deny list of a project's own settings.json (or, with parseClaudeRule, of its .claude/settings.json): the rules to use, and a line on each one left out. The file is
 * someone else's text and holds before you trust it: a rule stays on one line, since the agent reads it in a refusal,
 * and is short, with few wildcards for a path, so that no rule takes long to match.
 */
export function fileRules(list: 'ask' | 'deny', given: unknown[], parse = parseRule): { rules: string[]; problems: { at: number; message: string }[] } {
  const rules: string[] = [];
  const problems: { at: number; message: string }[] = [];
  given.forEach((g, at) => {
    const r = parse(g, list);
    let message = 'error' in r ? r.error : null;
    if ('rule' in r) {
      const { rule } = r;
      if (rules.length >= FILE_RULES) message = `only the first ${FILE_RULES} rules of a project's list are used`;
      else if (rule.text.length > FILE_RULE_LENGTH) message = `longer than ${FILE_RULE_LENGTH} characters`;
      else if (/[\x00-\x1f\x7f\u2028\u2029]/.test(rule.text)) message = 'a rule is one line of text';
      else if (rule.kind === 'path' && (rule.text.match(/\*+/g)?.length ?? 0) > FILE_WILDCARDS) message = `more than ${FILE_WILDCARDS} wildcards`;
      else rules.push(rule.text);
    }
    if (message) problems.push({ at, message });
  });
  return { rules, problems };
}

/** The rule strings an "Always allow … in this project" answer saves */
export function cardRules(kind: 'program' | 'edits' | 'mcp', values: string[]): { allow: string[]; programs: string[]; mcp: string[] } {
  const out = { allow: [] as string[], programs: [] as string[], mcp: [] as string[] };
  if (kind === 'edits') out.allow.push('Edit');
  // (`npm test` stays with the programs: one click opens what the card named and none of the guard's reasons, where a rule
  // somebody wrote by hand means every word of it. `=make` is that very command)
  else if (kind === 'program') {
    for (const p of values) {
      if (p.startsWith('=')) out.allow.push(`Bash(${p.slice(1)})`);
      else if (PLAIN_PROGRAM.test(p)) out.allow.push(`Bash(${p}:*)`);
      else out.programs.push(p);
    }
  } else for (const s of values) (/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s) && !s.includes('__') ? out.allow : out.mcp).push(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s) && !s.includes('__') ? `mcp__${s}` : s);
  return out;
}
