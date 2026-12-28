// The settings.json of a plugin: a layer of its own, over Silo's defaults and under everything of yours. Plugins go in
// the order they need each other, so a base comes before the kit that builds on it. plugin-scope.ts says what of it
// applies, what adds to yours and what waits for your yes; the yes is to the value as it reads here (`text`), kept in
// the plugin's record, so an update that says something else asks again.
//
// What a plugin sets is never written to config.json. Where you change such a setting, yours is stored and its path
// goes on the list `overPlugins`: from then on yours is used, whatever the plugin says.
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { AppConfig, FileRules } from '../../shared/types';
import type { PluginOption } from '../../shared/plugins';
import { ENV_NAME, isRecord, kind, OPTION_REF, optionValue } from '../platform';
import { fileRules, parseRule } from '../permissions';
import { byNeeds, fillPluginText, type InstalledPlugin, marksOf, MAX_PART, namesFile, partProblem, pathInside, pluginsOn, pluginText, type PluginRecord, PROMPT_PARTS } from '../workspace';
import { asksFor, isLimit, pluginEnvProblem, pluginRule } from './plugin-scope';
import { addressOf, RUNS_CODE_ENV } from './project-scope';
import { PRESETS, validateProviderEntry } from './provider-presets';
import { checkSetting, getPath, setPath } from './settings-file';

/** One value of a plugin's settings.json */
export interface PluginValue {
  /** "theme", "providers.acme", "env.CI", "permissions.allow" */
  path: string;
  value: unknown;
  /** As it is shown, and agreed to: its settings filled in, a secret one named; a list has a line for each */
  text: string;
  /** Goes with yours instead of standing under it */
  adds?: boolean;
  /** Why it needs a yes of its own */
  asks?: string;
  /** … which it has */
  agreed?: boolean;
  /** It is for a setting of the plugin's that has no value yet: nothing comes of it until then */
  waits?: boolean;
  /** What holds until it has its yes or its value: what the version before it had there */
  held?: unknown;
  /** As the file has it, before its settings are filled in; of a list of rules, each */
  raw: string[];
}

export interface PluginSettings {
  values: PluginValue[];
  /** What cannot be used, and why */
  problems: string[];
}

/** `local`: where your files over it are, for a copy that they do not lie over yet */
type Source = Pick<InstalledPlugin, 'root' | 'data' | 'pkg'> & { name?: string; local?: string; record?: Partial<Pick<PluginRecord, 'options' | 'agreed' | 'held' | 'hash'>> };

/** Claude Code's keys of a plugin's settings.json, which mean nothing here */
const ELSEWHERE = new Set(['agent', 'subagentStatusLine']);
const FOLDERS = /\$\{(?:CLAUDE_)?PLUGIN_(ROOT|DATA)\}/g;
const VARIABLE = /\$\{(?!user_config\.|(?:CLAUDE_)?PLUGIN_(?:ROOT|DATA)\})([^}]*)\}/;

/** As it is shown, and agreed to, that a version sets something no longer */
const NOT_SET = 'not set';

class Skip extends Error {}

/** `value` as it is used, and `shown` as it is agreed to */
interface Filled {
  value: unknown;
  shown: unknown;
  waits?: boolean;
}


/**
 * Fills in ${user_config.key} and the plugin's folders, anywhere in a value. Throws a Skip on what may not be there: a
 * variable of yours, a secret (but as the whole of a key's field), a setting in a shell line (its text would run).
 */
function fill(raw: unknown, p: Source, how: 'value' | 'shell' | 'rule' = 'value'): Filled {
  if (Array.isArray(raw)) {
    const items = raw.map((v) => fill(v, p, how));
    return { value: items.flatMap((i) => i.value), shown: items.flatMap((i) => i.shown), waits: items.some((i) => i.waits) };
  }
  if (isRecord(raw)) {
    const fields = Object.entries(raw).map(([k, v]) => [k, fill(v, p, how)] as const);
    return { value: Object.fromEntries(fields.map(([k, f]) => [k, f.value])), shown: Object.fromEntries(fields.map(([k, f]) => [k, f.shown])), waits: fields.some(([, f]) => f.waits) };
  }
  if (typeof raw !== 'string') return { value: raw, shown: raw };
  const foreign = how === 'value' && VARIABLE.exec(raw);
  if (foreign) throw new Skip(`a plugin may not read your variables (\${${foreign[1]}}): ask for the value as a setting (userConfig)`);
  let waits = false;
  const of = (key: string): string | number | boolean | string[] => {
    const o = option(p, key);
    if (o.secret) throw new Skip(`the secret "${o.title}" may only be the whole of a key's field`);
    if (how === 'shell') throw new Skip('a setting in a shell line is not filled in');
    const v = optionValue(o, p.record?.options);
    waits ||= v === undefined;
    return v ?? named(o);
  };
  const whole = /^\$\{user_config\.([^}]*)\}$/.exec(raw);
  if (whole) return { value: of(whole[1]), shown: of(whole[1]), waits };
  const text = raw.replace(OPTION_REF, (_all, key: string) => [of(key)].flat().join(','));
  // (another file under the same name is another value)
  const marks = marksOf(text, { root: p.root, name: p.name ?? p.pkg.name, hash: p.record?.hash, local: p.local }, how === 'value');
  return { value: text.replace(FOLDERS, (_all, which: string) => (which === 'ROOT' ? p.root : p.data)), shown: marks ? `${text} (${marks})` : text, waits };
}

const named = (o: PluginOption): string => `your setting "${o.title}"`;

function option(p: Source, key: string): PluginOption {
  const o = p.pkg.options.find((x) => x.key === key);
  if (!o) throw new Skip(`it names the setting "${key}", which the plugin does not declare`);
  return o;
}

/** A key's field: a secret setting of the plugin's as its whole value, which you typed. Never a key in the file. */
function fillKey(raw: unknown, p: Source): Filled {
  const key = typeof raw === 'string' && /^\$\{user_config\.([^}]*)\}$/.exec(raw)?.[1];
  const o = key ? option(p, key) : null;
  if (!o?.secret) throw new Skip('a plugin may not hold a key: ask for it with a secret setting (userConfig), and write "${user_config.…}" here');
  const v = optionValue(o, p.record?.options);
  return { value: v, shown: named(o), waits: v === undefined };
}

/** One line for a text: with a line break in it, it could pass for two */
const oneLine = (v: unknown): string => (typeof v === 'string' && !/[\r\n]/.test(v) ? v : JSON.stringify(v));

/** A value as it is shown and agreed to */
export function textOf(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(oneLine).join('\n');
  if (isRecord(v)) return Object.entries(v).map(([k, x]) => `${k}: ${oneLine(x)}`).join('\n');
  return oneLine(v);
}

/** Why a provider's entry needs a yes: where it leads, and whose key goes along. Null for one on this Mac that takes no key. */
function providerAsks(entry: Record<string, unknown>, why: string): string | null {
  const preset = PRESETS[entry.type as keyof typeof PRESETS];
  const to = addressOf(entry.baseURL ?? preset.baseURL);
  const key = entry.apiKey ? '' : ((entry.apiKeyEnv as string | undefined) ?? (preset.keyRequired ? preset.keyEnv : '') ?? '');
  if (to?.mac && !key && !entry.keyCommand) return null;
  return `${to && !to.mac ? why.replace('goes there', `goes to ${to.host}`) : why}${key && !entry.keyCommand ? `, with the key in ${key}` : ''}${entry.keyCommand ? '. Its keyCommand runs on this Mac' : ''}`;
}

/** Whether a plugin sets anything, or the version before it did */
export const hasSettings = (p: Pick<Source, 'pkg' | 'record'>): boolean => p.pkg.settings !== null || Object.keys(p.pkg.prompts).length > 0 || Object.keys(p.record?.held ?? {}).length > 0;

/** Reads a plugin's settings.json and its prompts/<part>.md. `below`: the config under it, Silo's defaults with the plugins it builds on. */
export function readPluginSettings(p: Source, below: AppConfig): PluginSettings {
  const out: PluginSettings = { values: [], problems: [] };
  let raw: unknown = {};
  try {
    if (p.pkg.settings) raw = JSON.parse(fs.readFileSync(p.pkg.settings, 'utf8'));
  } catch {
    /* reading the package said so */
  }
  const given: Record<string, unknown> = isRecord(raw) ? raw : {};
  const bad = (key: string, message: string, from = 'settings.json: ') => void out.problems.push(`${from}${key}: ${message}`);
  const agreed = (key: string, text: string): boolean => p.record?.agreed?.[key]?.includes(text) === true;
  const before = p.record?.held ?? {};
  const had = (key: string): unknown => (Object.hasOwn(before, key) ? noLooser(key, before[key], below) : undefined);
  /** Why it needs a yes: for what holds without the plugin, or for what the version before it had */
  const asksOf = (key: string, value: unknown): string | null => {
    const rule = pluginRule(key)!;
    return asksFor(rule, value, below) ?? (had(key) === undefined || !isLimit(rule) ? null : asksFor(rule, value, setPath(below, key, had(key))));
  };

  /** One field. `check`: what the value must be; `why`: the reason it needs a yes, when the table's is not all */
  const add = (key: string, given: unknown, from: () => Filled, check: (v: unknown) => string | null, why?: (v: unknown, asks: string | null) => string | null): void => {
    const rule = pluginRule(key);
    if (!rule) return bad(key, 'not a setting settings.json can change');
    if (typeof rule === 'object' && 'never' in rule) return bad(key, `a plugin may not set it: ${rule.never}`);
    try {
      const { value, shown, waits } = from();
      const text = textOf(shown);
      if (waits) return void out.values.push({ path: key, value: undefined, text, raw: [JSON.stringify(given)], waits, ...(typeof rule === 'object' ? { asks: rule.asks } : {}), held: had(key) });
      const wrong = check(value);
      if (wrong) return bad(key, wrong);
      const asks = why ? why(value, asksOf(key, value)) : asksOf(key, value);
      out.values.push({ path: key, value, text, raw: [JSON.stringify(given)], ...(rule === 'adds' ? { adds: true } : {}), ...(asks ? { asks, agreed: agreed(key, text), held: had(key) } : {}) });
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
      bad(key, err.message);
    }
  };
  const setting = (key: string, v: unknown): void => {
    // One bad name does not bring the other tools back
    const each = key === 'tools.off' && Array.isArray(v) ? v.map((t) => ({ t: t as unknown, wrong: checkSetting(key, [t]) })) : null;
    for (const x of each ?? []) if (x.wrong) bad(key, x.wrong);
    const good = each ? each.filter((x) => !x.wrong).map((x) => x.t) : v;
    add(key, good, () => (pluginRule(key) === 'key' ? fillKey(good, p) : fill(good, p, key === 'worktrees.setup' ? 'shell' : 'value')), (x) => {
      const wrong = checkSetting(key, x);
      return wrong === 'unknown' ? 'not a setting settings.json can change' : wrong;
    });
  };
  const entries = (key: string, v: unknown, each: (name: string, x: unknown) => void): void => {
    if (!isRecord(v)) bad(key, `expected an object, got ${kind(v)}`);
    else for (const [name, x] of Object.entries(v)) each(name, x);
  };

  /** A part of the system prompt in the plugin's words: the text, or a file of its own ("./prompts/work.md") */
  const part = (id: string, said: unknown, file = ''): void => {
    const key = `prompt.replace.${id}`;
    const no = (message: string) => (file ? bad(file, message, '') : bad(key, message));
    const wrong = partProblem(id) ?? (typeof said === 'string' ? null : `expected a text, got ${kind(said)}`);
    if (wrong) return no(wrong);
    let words = said as string;
    if (namesFile(words)) {
      const at = words.trim().startsWith('./') ? pathInside(p.root, words.trim().slice(2)) : null;
      if (!at) return no('expected the text, or a file of the plugin as "./prompts/work.md"');
      try {
        words = fs.readFileSync(at, 'utf8');
      } catch {
        return no(`there is no file ${words.trim()} in the plugin`);
      }
    }
    const text = fillPluginText(words.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), pluginText(p)).trim();
    if (!text) return no('it is empty; to leave the part out, name it in "prompt.off"');
    if (text.length > MAX_PART) return no(`${text.length} characters; a part takes at most ${MAX_PART}`);
    add(key, words, () => ({ value: text, shown: text }), () => null, () => `the agent is told this in place of Silo's own words on ${PROMPT_PARTS[id].what}`);
  };
  const partsOff = (v: unknown): void => {
    if (!Array.isArray(v)) return bad('prompt.off', `expected a list of parts, got ${kind(v)}`);
    const ids = v.filter((id) => {
      const wrong = partProblem(String(id));
      if (wrong) bad('prompt.off', wrong);
      return !wrong;
    }) as string[];
    if (ids.length) add('prompt.off', v, () => ({ value: ids, shown: ids }), () => null, () => `the agent is no longer told ${ids.map((id) => PROMPT_PARTS[id].what).join('; ')}`);
  };
  const inFile = isRecord(given.prompt) && isRecord(given.prompt.replace) ? given.prompt.replace : {};
  for (const id of Object.keys(p.pkg.prompts)) if (!Object.hasOwn(inFile, id)) part(id, `./prompts/${id}.md`, `prompts/${id}.md`);

  for (const [key, v] of Object.entries(given)) {
    // (its hooks go with the plugin's others)
    if (key === '$schema' || key === 'hooks') continue;
    if (ELSEWHERE.has(key)) out.problems.push(`settings.json: ${key}: not used by this app`);
    else if (key === 'env') {
      entries(key, v, (name, x) => {
        const wrong = ENV_NAME.test(name) ? pluginEnvProblem(name) : 'not a valid variable name (letters, digits and _, not starting with a digit)';
        if (wrong) bad(`env.${name}`, wrong);
        else add(`env.${name}`, x, () => fill(x, p), (s) => (typeof s === 'string' ? null : `expected a string, got ${kind(s)}`), (_v, asks) => (RUNS_CODE_ENV.test(name) ? 'it decides what runs in every command' : asks));
      });
    } else if (key === 'agentModels') entries(key, v, (name, x) => add(`agentModels.${name}`, x, () => fill(x, p), (s) => checkSetting('agentModels', { [name]: s })));
    else if (key === 'providers') {
      entries(key, v, (name, x) => {
        const at = `providers.${name}`;
        if (!isRecord(x)) return bad(at, `expected an object such as { "type": "openrouter" }, got ${kind(x)}`);
        const [value, shown]: Record<string, unknown>[] = [{}, {}];
        let waits = false;
        for (const [f, fv] of Object.entries(x)) {
          try {
            const got = f === 'apiKey' ? fillKey(fv, p) : fill(fv, p, f === 'keyCommand' ? 'shell' : 'value');
            [value[f], shown[f]] = [got.value, got.shown];
            // (without its key it is a provider all the same: you may have one of your own)
            if (got.waits && f === 'apiKey') delete value[f];
            else waits ||= got.waits === true;
          } catch (err) {
            if (!(err instanceof Skip)) throw err;
            bad(`${at}.${f}`, err.message);
            // Without the address or a header it would be another service: then there is none
            if (f !== 'apiKey') return;
          }
        }
        if (waits) return add(at, x, () => ({ value, shown, waits }), () => null);
        const r = validateProviderEntry(name, value, { scope: 'user' });
        for (const pr of r.problems) bad(pr.key, pr.message);
        const entry = r.entry as Record<string, unknown> | null;
        if (entry) add(at, x, () => ({ value: entry, shown: Object.fromEntries(Object.entries(shown).filter(([f]) => f in entry || f === 'apiKey')) }), () => null, (_v, asks) => providerAsks(entry, asks ?? ''));
      });
    } else if (key === 'prompt') {
      entries(key, v, (field, x) => {
        if (field === 'replace') entries('prompt.replace', x, part);
        else if (field === 'off') partsOff(x);
        else setting(`prompt.${field}`, x);
      });
    } else if (key === 'permissions') {
      entries(key, v, (list, x) => {
        const at = `permissions.${list}`;
        if (list !== 'allow' && list !== 'ask' && list !== 'deny') return bad(at, 'not a permissions list (known: allow, ask, deny)');
        if (!Array.isArray(x)) return bad(at, `expected a list of rules, got ${kind(x)}`);
        const rules = x.flatMap((given, i) => {
          try {
            const { value, shown, waits } = fill(given, p, 'rule');
            if (waits) return []; // (the card says which setting it needs)
            const rule = String(value);
            const r = parseRule(typeof given === 'string' ? rule : given, list);
            if (!('error' in r)) return [{ rule, shown: oneLine(shown), raw: JSON.stringify(given) }];
            bad(`${at}[${i}]`, r.error);
          } catch (err) {
            if (!(err instanceof Skip)) throw err;
            bad(`${at}[${i}]`, err.message);
          }
          return [];
        });
        if (list !== 'allow') {
          const r = fileRules(list, rules.map((x) => x.rule));
          for (const pr of r.problems) bad(at, `${rules[pr.at]?.rule ?? ''}: ${pr.message}`);
          if (r.rules.length) add(at, x, () => ({ value: r.rules, shown: rules.filter((x) => r.rules.includes(x.rule)).map((x) => x.shown) }), () => null);
          return;
        }
        // Each rule has a yes of its own: one that an update brings waits, and the others go on
        for (const yes of [true, false]) {
          const some = rules.filter((r) => agreed(at, r.shown) === yes);
          const value = some.map((r) => r.rule);
          if (some.length) out.values.push({ path: at, value, text: some.map((r) => r.shown).join('\n'), raw: some.map((r) => r.raw), asks: asksFor(pluginRule(at)!, value, below) ?? '', agreed: yes });
        }
      });
    } else if (isRecord(v) && pluginRule(key) === undefined) for (const [field, x] of Object.entries(v)) setting(`${key}.${field}`, x);
    else setting(key, v);
  }
  // What the version before it set, and this one does not: then what holds without the plugin holds again
  for (const key of Object.keys(before)) {
    const asks = out.values.some((v) => v.path === key) ? null : asksOf(key, getPath(below, key));
    if (asks) out.values.push({ path: key, value: undefined, text: NOT_SET, raw: [NOT_SET], asks, agreed: agreed(key, NOT_SET), held: had(key) });
  }
  return out;
}

/**
 * Of what a version had in force, that which is no looser than what holds without the plugin, for each field of its own:
 * the rest had a yes to that very value, and a version with another one does not keep it. Undefined: nothing.
 */
function noLooser(key: string, had: unknown, below: AppConfig): unknown {
  const loosens = (v: unknown) => asksFor(pluginRule(key)!, v, below) !== null;
  if (!isRecord(had)) return loosens(had) ? undefined : had;
  const yours = getPath(below, key);
  const out: Record<string, unknown> = isRecord(yours) ? { ...yours } : {};
  const kept = Object.entries(had).filter(([field, v]) => !loosens({ ...out, [field]: v }));
  return kept.length ? Object.assign(out, Object.fromEntries(kept)) : undefined;
}

/** What comes of a value: itself, or what there was before it while it waits; undefined: nothing */
const inForce = (v: PluginValue): unknown => (v.waits || (v.asks && !v.agreed) ? v.held : v.value);

/** What a plugin has in force of what may cost you more, by path: an update that goes above it, or no longer sets it, needs a yes (`held` in its record) */
export function limitsOf(p: Source, below: AppConfig): Record<string, unknown> {
  return Object.fromEntries(readPluginSettings(p, below).values.flatMap((v) => (isLimit(pluginRule(v.path)) && inForce(v) !== undefined ? [[v.path, inForce(v)]] : [])));
}

/** The settings of its settings.json that are one of these values of the user's own */
export function setBy(p: Source, below: AppConfig, keys: readonly string[]): string[] {
  return readPluginSettings(p, below).values.filter((v) => v.raw.some((r) => keys.some((k) => r.includes(`\${user_config.${k}}`)))).map((v) => v.path);
}

/**
 * What a plugin's record keeps for a yes to the settings `keys`, beside those it has. `was`: the same copy before you
 * filled in one of its settings: what you had agreed to there you agree to with the value you typed.
 */
export function agreeTo(p: Source, below: AppConfig, keys: readonly string[], was?: Source): Record<string, string[]> {
  const before = new Set(was ? readPluginSettings(was, below).values.flatMap((v) => (v.agreed ? v.raw.map((r) => `${v.path}\0${r}`) : [])) : []);
  const out: Record<string, string[]> = {};
  for (const v of readPluginSettings(p, below).values) {
    if (!v.asks || v.waits) continue;
    const texts = v.path === 'permissions.allow' ? v.text.split('\n') : [v.text];
    const yes = texts.filter((_t, i) => v.agreed || keys.includes(v.path) || before.has(`${v.path}\0${v.raw[i]}`));
    if (yes.length) out[v.path] = [...(out[v.path] ?? []), ...yes];
  }
  return out;
}

// ---------- The layer ----------

let defaultsOf: (() => AppConfig) | null = null;
let normal: (cfg: AppConfig) => AppConfig = (c) => c;

/** config.ts gives Silo's defaults and its normalising (it imports the layer, so the layer cannot import it) */
export function useDefaults(defaults: () => AppConfig, normalize: (cfg: AppConfig) => AppConfig): void {
  defaultsOf = defaults;
  normal = normalize;
}

type Held = PluginValue & { plugin: string; title: string };

const over = (cfg: AppConfig, v: PluginValue): AppConfig => setPath(cfg, v.path, v.adds ? union(getPath(cfg, v.path), v.value) : v.value);

export interface PluginLayer {
  defaults: AppConfig;
  /** What holds, the lower plugins first: agreed to, or in need of no yes */
  values: Held[];
  env: { name: string; value: string; plugin: string }[];
  rules: NonNullable<FileRules['plugins']>;
  /** What they change of the system prompt (agent/prompt-changes.ts), for those that change something */
  prompt: NonNullable<NonNullable<AppConfig['prompt']>['plugins']>;
  /** The command for a new worktree: read where one is made (worktree-setup.ts), as those of the files are */
  worktree?: { command: string; plugin: string };
}

const NAMES_RULES = ['allow', 'ask', 'deny'] as const;

/** What the settings.json of these plugins come to (default: those that are on), a base before what needs it; null when there are none */
export function pluginLayer(plugins: readonly InstalledPlugin[] = pluginsOn()): PluginLayer | null {
  const with_ = byNeeds(plugins).filter(hasSettings);
  if (!defaultsOf || !with_.length) return null;
  const out: PluginLayer = { defaults: defaultsOf(), values: [], env: [], rules: [], prompt: [] };
  let below = out.defaults;
  for (const p of with_) {
    const words: PluginLayer['prompt'][number] = { name: p.name };
    const rules = { name: p.name, file: p.pkg.settings ?? '', allow: [] as string[], ask: [] as string[], deny: [] as string[] };
    for (const read of readPluginSettings(p, below).values) {
      const value = inForce(read);
      if (value === undefined) continue;
      const v = value === read.value ? read : { ...read, value, text: textOf(value) };
      const list = NAMES_RULES.find((l) => v.path === `permissions.${l}`);
      if (list) rules[list].push(...(v.value as string[]));
      else if (v.path.startsWith('env.')) out.env.push({ name: v.path.slice(4), value: v.value as string, plugin: p.name });
      else if (v.path === 'prompt.off') words.off = v.value as string[];
      else if (v.path.startsWith('prompt.replace.')) words.replace = { ...words.replace, [v.path.slice('prompt.replace.'.length)]: v.value as string };
      else if (v.path === 'worktrees.setup') out.worktree = { command: String(v.value).trim(), plugin: p.name };
      else {
        out.values.push({ ...v, plugin: p.name, title: p.pkg.title });
        below = over(below, v);
      }
    }
    if (NAMES_RULES.some((l) => rules[l].length)) out.rules.push(rules);
    if (words.off || words.replace) out.prompt.push(words);
  }
  return out;
}

/** What holds under this plugin: the defaults, with those of the plugins that are on that come before it */
export function belowPlugin(p: Pick<InstalledPlugin, 'name' | 'pkg'>, plugins: readonly InstalledPlugin[] = pluginsOn()): AppConfig {
  const order = byNeeds([...plugins.filter((x) => x.name !== p.name), p as InstalledPlugin]);
  const layer = pluginLayer(order.slice(0, order.findIndex((x) => x.name === p.name)));
  return (layer?.values ?? []).reduce(over, defaultsOf?.() ?? ({} as AppConfig));
}

const list = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
const union = (a: unknown, b: unknown): string[] => [...new Set([...list(a), ...list(b)])];
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(a, b);

/** A setting that a plugin sets: what it came to, or that yours is used */
export interface Placed {
  plugin: string;
  title?: string;
  yours?: boolean;
  value?: unknown;
  /** Of one that adds to yours: what it added */
  added?: string[];
  /** Of a provider: the plugin's entry, over which fields of yours may stand */
  entry?: Record<string, unknown>;
  /** What you changed of a provider whose plugin is off or gone: kept, and not a provider */
  hidden?: boolean;
}

/** What you changed of a plugin's provider (its model, its key): an entry without a type */
const isPart = (v: unknown): v is Record<string, unknown> => isRecord(v) && v.type === undefined;

/** Whether you set this yourself: in Settings since, or before the plugin was there */
export function isYours(stored: AppConfig, p: string, defaults = defaultsOf?.()): boolean {
  return stored.overPlugins?.includes(p) === true || (!!defaults && !same(getPath(stored, p), getPath(defaults, p)));
}

/**
 * Puts what plugins set into `cfg`, wherever you set nothing. `stored`: config.json's own values; `inFile`: whether
 * your settings.json sets the path.
 */
export function placePlugins(layer: PluginLayer | null, cfg: AppConfig, stored: AppConfig, inFile: (p: string) => boolean): { cfg: AppConfig; placed: Map<string, Placed> } {
  const placed = new Map<string, Placed>();
  let out = cfg;
  const put = (v: Held): void => {
    const from = { plugin: v.plugin, title: v.title };
    if (v.adds) {
      const mine = list(getPath(cfg, v.path));
      const added = union(placed.get(v.path)?.added, v.value).filter((x) => !mine.includes(x));
      placed.set(v.path, { ...from, added });
      out = setPath(out, v.path, [...mine, ...added]);
      return;
    }
    const own = getPath(stored, v.path);
    const entry = v.path.startsWith('providers.') ? (v.value as Record<string, unknown>) : undefined;
    const part = entry && !inFile(v.path) && stored.overPlugins?.includes(v.path) && isPart(own) ? own : null;
    if (!part && (inFile(v.path) || isYours(stored, v.path, layer!.defaults))) {
      placed.set(v.path, { ...from, yours: true });
      return;
    }
    // A provider nobody has would leave you without a model
    if (v.path === 'provider' && !['ollama', 'portkey'].includes(v.value as string) && !out.providers?.[v.value as string]) return;
    placed.set(v.path, { ...from, ...(entry ? { entry } : {}) });
    out = setPath(out, v.path, part ? { ...entry, ...part } : v.value);
  };
  for (const last of [false, true]) for (const v of layer?.values ?? []) if ((v.path === 'provider') === last) put(v);
  for (const p of stored.overPlugins ?? []) {
    if (placed.has(p) || !p.startsWith('providers.') || inFile(p) || !isPart(getPath(stored, p))) continue;
    placed.set(p, { plugin: '', hidden: true });
    out = setPath(out, p, undefined);
  }
  // (as the app will hold them: a change of yours is told by the difference)
  const held = placed.size ? normal(out) : out;
  for (const [p, at] of placed) if (!at.yours && !at.added) at.value = getPath(held, p);
  return { cfg: out, placed };
}

/** `cfg` with a field back to what is stored; a section that was not there goes with its last field */
function putBack(cfg: AppConfig, p: string, stored: AppConfig): AppConfig {
  const out = setPath(cfg, p, getPath(stored, p));
  const section = p.split('.')[0] as keyof AppConfig;
  if (section !== p && stored[section] === undefined && isRecord(out[section]) && !Object.keys(out[section] as object).length) delete (out as Partial<AppConfig>)[section];
  return out;
}

/** `current` without what plugins set in it, and with what you changed of it kept as yours. `owned`: a settings file sets the path, so it is not looked at. */
export function takeOut(current: AppConfig, placed: ReadonlyMap<string, Placed>, stored: AppConfig, owned: (p: string) => boolean): AppConfig {
  let out = current;
  const mineNow = new Set(current.overPlugins);
  for (const [p, at] of placed) {
    if (at.yours || owned(p)) continue;
    const now = getPath(current, p);
    if (at.added) {
      const own = list(getPath(stored, p));
      const mine = list(now).filter((x) => own.includes(x) || !at.added!.includes(x));
      out = same(mine, own) ? putBack(out, p, stored) : setPath(out, p, mine);
    } else if (same(now, at.value)) out = putBack(out, p, stored);
    else {
      mineNow.add(p);
      // Of a provider, the fields you changed are yours and the plugin goes on giving the others
      const whole = !at.entry || !isRecord(now) || now.type !== at.entry.type || Object.keys(at.entry).some((f) => !(f in now));
      const mine = whole ? now : Object.fromEntries(Object.entries(now as object).filter(([f, v]) => !same(v, at.entry![f])));
      if (!whole && !Object.keys(mine as object).length) mineNow.delete(p);
      out = setPath(out, p, !whole && !Object.keys(mine as object).length ? undefined : mine);
    }
  }
  if (mineNow.size || out.overPlugins) out = { ...out, overPlugins: mineNow.size ? [...mineNow] : undefined };
  return out;
}

/** Whether you changed one of the settings plugins set since they were put there */
export function changedAny(current: AppConfig, placed: ReadonlyMap<string, Placed>, owned: (p: string) => boolean): boolean {
  return [...placed].some(([p, at]) => !at.yours && !at.added && !owned(p) && !same(getPath(current, p), at.value));
}

/** `cfg` with the plugin's value used again for a setting you had changed */
export function backToPlugin(cfg: AppConfig, p: string): AppConfig {
  const mine = (cfg.overPlugins ?? []).filter((x) => x !== p);
  return { ...setPath(cfg, p, defaultsOf ? getPath(defaultsOf(), p) : undefined), overPlugins: mine.length ? mine : undefined };
}
