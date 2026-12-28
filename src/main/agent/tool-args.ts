// A tool call as the model wrote it, made into the call that runs. tidyCall mends only what has one meaning: a tool's
// name as Claude Code spells it (Read), an argument under a name other harnesses use (file_path), "10" for a number, a
// list sent as JSON text, a line break left raw inside the JSON. argsProblem then says what still does not fit the
// tool's schema. Such a call is not run: a tool fills a missing argument with an empty string, and a write_file with
// no content would empty the file. Both run before the call is stored, shown, judged by a rule or seen by a hook, so
// all of them see the call that runs. An MCP server checks its own arguments, so its calls are left as they are;
// a mod's page does not, so its tools are treated as the app's own.

import { claudeToolName, nativeToolInput } from '../hooks';
import { isRecord } from '../platform';
import type { ToolCall } from '../providers';
import type { Tool } from '../tools';

type Schema = Record<string, unknown>;

const serverChecks = (tool: Tool): boolean => !!tool.mcp && !tool.mcp.mod;

/** Argument names other harnesses use for the same thing (hooks/tools.ts has Claude Code's) */
const ALIASES = new Map([['filepath', 'path'], ['filename', 'path'], ['contents', 'content'], ['filetext', 'content'], ['oldstr', 'old_string'], ['newstr', 'new_string'], ['cmd', 'command']]);
/** At most this many problems are listed */
const MAX_PROBLEMS = 5;

/** A name without case, underscores and hyphens: readFile, read_file and Read-File are one name */
const plain = (s: string): string => s.toLowerCase().replace(/[_-]/g, '');

/** The name of the offered tool a call means: its own, Claude Code's for it, or the one tool it spells differently. */
function toolName(name: string, tools: readonly Tool[]): string {
  if (tools.some((t) => t.name === name)) return name;
  const bare = plain(name.replace(/^functions\./, ''));
  const hits = tools.filter((t) => plain(t.name) === bare || plain(claudeToolName(t.name)) === bare);
  return hits.length === 1 ? hits[0].name : name;
}

/** Line breaks and tabs left raw inside a JSON string, escaped (JSON allows them only between its parts). */
function escapeControls(raw: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inString && c === '\\') {
      out += c + (raw[++i] ?? '');
      continue;
    }
    if (c === '"') inString = !inString;
    out += inString && c < ' ' ? JSON.stringify(c).slice(1, -1) : c;
  }
  return out;
}

/** The arguments a call carries, or undefined when they are not JSON even with raw line breaks escaped. */
export function readArgs(raw: string): unknown {
  if (!raw.trim()) return {};
  for (const text of [raw, escapeControls(raw)]) {
    try {
      const v: unknown = JSON.parse(text);
      // The whole object sent as JSON text
      return typeof v === 'string' && v.trim().startsWith('{') ? readArgs(v) : v;
    } catch {
      /* the next reading */
    }
  }
  return undefined;
}

const typesOf = (s: Schema): string[] => (typeof s.type === 'string' ? [s.type] : Array.isArray(s.type) ? s.type.filter((t): t is string => typeof t === 'string') : []);
const propsOf = (s: Schema): Record<string, Schema> => (isRecord(s.properties) ? (s.properties as Record<string, Schema>) : {});
const requiredOf = (s: Schema): string[] => (Array.isArray(s.required) ? s.required.filter((r): r is string => typeof r === 'string') : []);

function fits(v: unknown, type: string): boolean {
  switch (type) {
    case 'string':
    case 'boolean':
      return typeof v === type;
    case 'number':
    case 'integer':
      return typeof v === 'number' && Number.isFinite(v);
    case 'array':
      return Array.isArray(v);
    case 'object':
      return isRecord(v);
    case 'null':
      return v === null;
    default:
      return true; // a type this does not know
  }
}

/** A value in its schema's type where that loses nothing; else the value as it came. */
function coerce(v: unknown, s: Schema): unknown {
  const types = typesOf(s);
  let out = v;
  // One type only: with several, which one was meant is a guess
  if (types.length === 1 && !fits(v, types[0])) {
    const type = types[0];
    if (type === 'string' && (typeof v === 'number' || typeof v === 'boolean')) out = String(v);
    else if (typeof v === 'string') {
      const t = v.trim();
      if ((type === 'number' || type === 'integer') && /^-?\d+(\.\d+)?$/.test(t)) out = Number(t);
      else if (type === 'boolean' && /^(true|false)$/i.test(t)) out = t.toLowerCase() === 'true';
      else if (type === 'array' || type === 'object') {
        const parsed = readArgs(t);
        if (t && fits(parsed, type)) out = parsed;
      }
    }
  }
  if (typeof out === 'string' && Array.isArray(s.enum) && !s.enum.includes(out)) {
    const said = out.trim().toLowerCase();
    out = s.enum.find((e) => typeof e === 'string' && e.toLowerCase() === said) ?? out;
  }
  if (Array.isArray(out) && isRecord(s.items)) return out.map((e) => coerce(e, s.items as Schema));
  if (isRecord(out) && isRecord(s.properties)) return coerceObject(out, s);
  return out;
}

function coerceObject(args: Record<string, unknown>, s: Schema): Record<string, unknown> {
  const props = propsOf(s);
  const byName = new Map(Object.keys(props).map((k) => [plain(k), k]));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(args)) {
    if (key === '__proto__') continue;
    if (Object.hasOwn(props, key)) {
      // null for an argument left out, as strict function calling sends it
      if (v === null && typesOf(props[key]).length && !typesOf(props[key]).includes('null')) continue;
      out[key] = coerce(v, props[key]);
      continue;
    }
    const to = byName.get(plain(key)) ?? ALIASES.get(plain(key));
    // Under another name, when the call does not also give the argument its own
    if (to && Object.hasOwn(props, to) && (args[to] === undefined || args[to] === null) && v !== null) out[to] = coerce(v, props[to]);
    else out[key] = v;
  }
  return out;
}

/** Arguments in the shape the tool's schema asks for, wherever what the model wrote has one meaning. */
export function tidyArgs(tool: Tool, args: unknown): unknown {
  if (serverChecks(tool) || !isRecord(args)) return args;
  return coerceObject(nativeToolInput(tool.name, args), tool.parameters);
}

/** The call with its tool's own name and tidied arguments: the same object when nothing had to change. */
export function tidyCall(call: ToolCall, tools: readonly Tool[]): ToolCall {
  const name = toolName(call.function.name, tools);
  const tool = tools.find((t) => t.name === name);
  const raw = call.function.arguments;
  const read = tool && !serverChecks(tool) ? readArgs(raw) : undefined;
  let args = raw;
  if (tool && read !== undefined) {
    const tidy = JSON.stringify(tidyArgs(tool, read));
    // As the model wrote it (its spacing, its order) unless something changed
    if (tidy !== compact(raw)) args = tidy;
  }
  return name === call.function.name && args === raw ? call : { ...call, function: { ...call.function, name, arguments: args } };
}

/** Raw JSON without its spacing; null when it is not JSON */
function compact(raw: string): string | null {
  try {
    return JSON.stringify(raw.trim() ? JSON.parse(raw) : {});
  } catch {
    return null;
  }
}

const an = (type: string): string => (type === 'null' ? type : /^[aeiou]/.test(type) ? `an ${type}` : `a ${type}`);
const typeText = (s: Schema): string => (Array.isArray(s.enum) ? `one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}` : typesOf(s).join(' or ') || 'any value');
const valueText = (v: unknown): string => {
  if (Array.isArray(v)) return 'an array';
  if (isRecord(v)) return 'an object';
  const text = JSON.stringify(v) ?? 'nothing';
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
};

function problems(v: unknown, s: Schema, at: string, out: string[]): void {
  const types = typesOf(s);
  if (types.length && !types.some((t) => fits(v, t))) {
    out.push(`${at} must be ${types.map(an).join(' or ')}, not ${valueText(v)}${types.includes('string') && (isRecord(v) || Array.isArray(v)) ? ' (send the text itself)' : ''}`);
    return;
  }
  if (Array.isArray(s.enum) && !s.enum.includes(v)) out.push(`${at} must be ${typeText(s)}, not ${valueText(v)}`);
  if (Array.isArray(v) && isRecord(s.items)) for (const [i, e] of v.entries()) problems(e, s.items as Schema, `${at}[${i}]`, out);
  if (isRecord(v)) objectProblems(v, s, `${at}.`, out);
}

function objectProblems(args: Record<string, unknown>, s: Schema, prefix: string, out: string[]): void {
  const props = propsOf(s);
  for (const key of requiredOf(s)) if (args[key] === undefined || args[key] === null) out.push(`${prefix}${key} is missing${props[key] ? ` (${typeText(props[key])})` : ''}`);
  for (const [key, v] of Object.entries(args)) if (Object.hasOwn(props, key) && v !== undefined && v !== null) problems(v, props[key], `${prefix}${key}`, out);
}

/**
 * What the model reads for a call whose arguments do not fit the tool's schema, or null when they fit. A tool that
 * words its own problems (Tool.checksArgs) and an MCP tool are left to say it themselves.
 */
export function argsProblem(tool: Tool, args: unknown): string | null {
  if (serverChecks(tool)) return null;
  if (!isRecord(args)) return `Error: ${tool.name} was not run: its arguments must be a JSON object, not ${valueText(args)}.`;
  if (tool.checksArgs) return null;
  const list: string[] = [];
  objectProblems(args, tool.parameters, '', list);
  if (!list.length) return null;
  const more = list.length > MAX_PROBLEMS ? [`…and ${list.length - MAX_PROBLEMS} more`] : [];
  const unknown = Object.keys(args).filter((k) => !Object.hasOwn(propsOf(tool.parameters), k));
  const required = requiredOf(tool.parameters);
  const takes = Object.keys(propsOf(tool.parameters)).map((k) => (required.includes(k) ? `${k} (required)` : k));
  return [
    `Error: ${tool.name} was not run, and nothing was changed: its arguments do not fit.`,
    ...[...list.slice(0, MAX_PROBLEMS), ...more].map((p) => `- ${p}`),
    ...(unknown.length ? [`Not an argument of ${tool.name}: ${unknown.slice(0, 10).join(', ')}.`] : []),
    `It takes: ${takes.join(', ') || 'no arguments'}. Send the call again with the arguments corrected.`,
  ].join('\n');
}
