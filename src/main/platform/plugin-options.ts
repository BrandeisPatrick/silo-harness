// The settings a plugin asks for (`userConfig` in its manifest, docs/plugins.md#settings-a-plugin-asks-for): what a
// manifest may declare, whether a value fits, and the values where the plugin uses them: ${user_config.key} in its
// servers, in a hook's arguments or its address, and in the text of its skills and agents, and CLAUDE_PLUGIN_OPTION_KEY for its hooks.

import os from 'node:os';
import path from 'node:path';
import type { PluginOption, PluginOptionValue } from '../../shared/plugins';
import { isRecord } from './json';
import { keychainName } from './keychain';

export type OptionValues = Record<string, PluginOptionValue>;

/** What is kept of a plugin's settings: the values by key, and which of them were typed for a secret */
export interface KeptOptions {
  options?: OptionValues;
  secrets?: string[];
}

const TYPES = ['string', 'number', 'boolean', 'directory', 'file'] as const;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_OPTIONS = 60;
const MAX_VALUE = 20_000;
/** ${user_config.key}, wherever a plugin may write it */
export const OPTION_REF = /\$\{user_config\.([^}]*)\}/g;

const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The name of the variable a value is under in a hook's environment */
export const optionVar = (key: string): string => `CLAUDE_PLUGIN_OPTION_${key.toUpperCase()}`;

/** What a manifest's `userConfig` declares; an entry that cannot be used is a problem of the plugin's */
export function readOptions(raw: unknown, problem: (text: string) => void): PluginOption[] {
  if (raw === undefined || raw === null) return [];
  if (!isRecord(raw)) {
    problem('userConfig: must be an object');
    return [];
  }
  const out: PluginOption[] = [];
  for (const [key, o] of Object.entries(raw).slice(0, MAX_OPTIONS)) {
    const type = TYPES.find((t) => isRecord(o) && t === o.type);
    if (!KEY_RE.test(key)) problem(`userConfig: ${JSON.stringify(key)} must be letters, digits and "_"`);
    else if (!isRecord(o) || !type) problem(`userConfig: ${key} needs a "type": ${TYPES.join(', ')}`);
    else if (out.some((x) => optionVar(x.key) === optionVar(key))) problem(`userConfig: ${key} is there twice, in other capitals`);
    else {
      const choices = type === 'string' && o.multiple !== true && o.sensitive !== true && Array.isArray(o.options) ? o.options.filter((c): c is string => typeof c === 'string' && !!c.trim() && c.length <= 64) : [];
      const num = (k: 'min' | 'max') => (type === 'number' && typeof o[k] === 'number' ? { [k]: o[k] } : {});
      const option: PluginOption = {
        key,
        type,
        title: line(o.title, 80) || key,
        description: line(o.description, 400),
        required: o.required === true,
        ...(choices.length ? { choices } : {}),
        ...(type === 'string' && o.multiple === true ? { multiple: true } : {}),
        ...(o.sensitive === true ? { secret: true } : {}),
        ...num('min'),
        ...num('max'),
      };
      if (o.default !== undefined && o.default !== null) {
        const given = checkOption(option, o.default);
        if ('problem' in given) problem(`userConfig: the default of ${key} does not fit: ${given.problem}`);
        else if (namesKey(given.value)) problem(`userConfig: the default of ${key} is not used: a plugin may not name a key of your Keychain`);
        else if (given.value !== undefined) option.default = given.value;
      }
      out.push(option);
    }
  }
  return out;
}

/** A value as it is kept, `undefined` for an empty one, or why it does not fit */
export function checkOption(o: PluginOption, raw: unknown): { value: PluginOptionValue | undefined } | { problem: string } {
  const name = `"${o.title}"`;
  if (raw === undefined || raw === null || raw === '') return { value: undefined };
  if (o.type === 'boolean') {
    const v = typeof raw === 'string' ? { true: true, false: false }[raw.trim().toLowerCase()] : raw;
    return typeof v === 'boolean' ? { value: v } : { problem: `${name} is true or false` };
  }
  if (o.type === 'number') {
    const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
    if (typeof n !== 'number' || !Number.isFinite(n)) return { problem: `${name} must be a number` };
    if (o.min !== undefined && n < o.min) return { problem: `${name} must be at least ${o.min}` };
    if (o.max !== undefined && n > o.max) return { problem: `${name} must be at most ${o.max}` };
    return { value: n };
  }
  if (o.multiple) {
    const items = (Array.isArray(raw) ? raw : String(raw).split('\n')).map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '');
    if (items.some((x) => typeof x !== 'string') || items.join('').length > MAX_VALUE) return { problem: `${name} must be a list of text` };
    return { value: items.length ? (items as string[]) : undefined };
  }
  if (typeof raw !== 'string') return { problem: `${name} must be text` };
  if (raw.length > MAX_VALUE) return { problem: `${name} is too long` };
  const v = raw.trim();
  if (!v) return { value: undefined };
  if (o.choices && !o.choices.includes(v)) return { problem: `${name} must be one of ${o.choices.join(', ')}` };
  if (o.type === 'directory' || o.type === 'file') {
    const at = v.replace(/^~(?=$|\/)/, os.homedir());
    return path.isAbsolute(at) ? { value: at } : { problem: `${name} must be a whole path, from "/" or "~"` };
  }
  return { value: v };
}

/** Whether a value is, or has in it, what stands for a key in the Keychain ("keychain:<name>") */
export const namesKey = (v: unknown): boolean => [v].flat().some((x) => keychainName(x) !== null);

/**
 * What these settings get of the values kept. One typed for a secret goes to a secret alone: a version of the plugin that
 * no longer calls it one would show it, and tell it to a model. A name in the Keychain is a secret's too, however it got there.
 */
export function keptFor(options: readonly PluginOption[], kept: KeptOptions): OptionValues | undefined {
  const secret = (key: string) => options.find((o) => o.key === key)?.secret === true;
  const out = Object.entries(kept.options ?? {}).filter(([key, v]) => secret(key) || (!kept.secrets?.includes(key) && !namesKey(v)));
  return out.length ? Object.fromEntries(out) : undefined;
}

/** The saved value, or the default */
export const optionValue = (o: PluginOption, values: OptionValues | undefined): PluginOptionValue | undefined => (values && Object.hasOwn(values, o.key) ? values[o.key] : o.default);

/** The ones that must have a value and have none */
export const unsetOptions = (options: PluginOption[], values: OptionValues | undefined): PluginOption[] => options.filter((o) => o.required && optionValue(o, values) === undefined);

/** Every value as text, by the option's key ('' for one without) */
export function optionTexts(options: PluginOption[], values: OptionValues | undefined): Record<string, string> {
  return Object.fromEntries(options.map((o) => [o.key, [optionValue(o, values) ?? ''].flat().join(',')]));
}

/** `text` with its ${user_config.key} filled in, for a model to read: a secret is named, not given; one that is not declared stays as written */
export function fillForModel(text: string, options: PluginOption[], values: OptionValues | undefined): string {
  if (!text.includes('${user_config.')) return text;
  const texts = optionTexts(options, values);
  return text.replace(OPTION_REF, (all, key: string) => {
    const o = options.find((x) => x.key === key);
    return !o ? all : o.secret ? `[the plugin's secret "${o.title}"]` : texts[key];
  });
}
