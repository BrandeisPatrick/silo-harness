// What a project's settings.json would change, for the question before it applies: each value as it is now and as it
// would be, in the order it matters to you: where your conversation goes, what runs on your Mac, the rest. For a file you
// approved before, only what is different since.
import { isDeepStrictEqual } from 'node:util';
import type { AppConfig } from '../../shared/types';
import type { ProjectChange, ProjectChanges, ProjectSend } from '../../shared/settings-info';
import { isRecord } from '../platform';
import { addressOf, addsToYours, newAddress, RUNS_CODE_ENV } from './project-scope';
import { PRESETS } from './provider-presets';
import { type Analysis, type FileValue, getPath, setPath } from './settings-file';

export interface ChangesInput {
  file: string;
  /** The config without the project's file */
  own: AppConfig;
  /** The file now, and as it was approved before (null: it was not, or how it read is not known) */
  next: Analysis;
  prior: Analysis | null;
  /** True for a variable that is set without the project */
  hasEnv(name: string): boolean;
}

/** Characters that do not show, or that turn the text around them: a command must read as it runs. */
const HIDDEN = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu;
export const visible = (s: string): string => s.replace(HIDDEN, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

function text(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return visible(v);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return visible(v.join(', '));
  return visible(JSON.stringify(v));
}

/** Values of yours that are nobody's to read, not even on a dialog */
const PRIVATE = new Set(['portkey.virtualKey']);

/** Where the conversation goes with this config: the host, '' for this Mac or nowhere */
function destination(cfg: AppConfig): string {
  const entry = cfg.providers?.[cfg.provider];
  const url = cfg.provider === 'ollama' ? cfg.ollama?.baseURL : cfg.provider === 'portkey' ? cfg.portkey?.baseURL : entry?.baseURL || PRESETS[entry?.type as keyof typeof PRESETS]?.baseURL;
  const to = addressOf(url);
  return to && !to.mac ? to.host : '';
}

const over = (own: AppConfig, a: Analysis | null): AppConfig => (a?.values ?? []).reduce((cfg, v) => setPath(cfg, v.path, v.value), own);

export function projectChanges({ file, own, next, prior, hasEnv }: ChangesInput): ProjectChanges {
  const out: ProjectChanges = { path: file, hash: next.info.hash ?? '', again: !!prior, sends: [], runs: [], others: [], same: [] };
  const was = new Map(prior?.values.map((v) => [v.path, v]));
  const now = new Map(next.values.map((v) => [v.path, v]));
  const nothing: FileValue = { path: '', value: undefined, given: undefined };

  // ---------- Where the conversation goes ----------
  const origins = new Map(next.info.addresses?.map((a) => [a.origin, a]));
  /** The address question a value belongs to: one the file brings and you have not said yes to */
  const asks = (p: string, v: unknown): ProjectSend | null => {
    const url = p === 'ollama.baseURL' ? v : p.startsWith('providers.') && isRecord(v) ? v.baseURL : null;
    const to = typeof url === 'string' ? newAddress(url, own) : null;
    if (!to || origins.get(to.origin)?.allowed) return null;
    let send = out.sends.find((s) => s.origin === to.origin);
    if (!send) out.sends.push((send = { host: to.host, origin: to.origin, what: 'conversation', changes: [] }));
    return send;
  };

  // ---------- Each value ----------
  let provider: ProjectChange | null = null;
  for (const p of new Set([...now.keys(), ...was.keys()])) {
    const a = was.get(p) ?? (prior ? nothing : { ...nothing, value: getPath(own, p) });
    const b = now.get(p) ?? nothing;
    if (p.startsWith('providers.')) {
      // (an entry with a name of yours never applies, so without the file there is none)
      const [x, y] = [a, b].map((v) => (isRecord(v.value) ? v.value : {}));
      const changes = [...new Set([...Object.keys(y), ...Object.keys(x)])].filter((k) => !isDeepStrictEqual(x[k], y[k])).map((k) => ({ key: `${p}.${k}`, before: text(x[k]), after: text(y[k]) }));
      if (changes.length) (asks(p, b.value)?.changes ?? out.others).push(...changes);
      continue;
    }
    if (addsToYours(p)) {
      if (!isDeepStrictEqual(a.given, b.given) && (prior || text(b.given))) out.others.push({ key: p, ...(prior ? { before: text(a.given) } : {}), after: text(b.given) });
      continue;
    }
    // Without the file, or without this line of it, yours holds
    const before = was.has(p) || !prior ? a.value : getPath(own, p);
    const after = now.has(p) ? b.value : getPath(own, p);
    if (isDeepStrictEqual(before, after)) {
      if (!prior) out.same.push(p);
      continue;
    }
    const mine = (v: unknown, theirs: boolean) => (!theirs && PRIVATE.has(p) && v ? 'yours' : text(v));
    const change = { key: p, before: mine(before, was.has(p)), after: now.has(p) ? text(b.given) : mine(after, false) };
    if (p === 'provider') provider = change;
    else (asks(p, b.value)?.changes ?? out.others).push(change);
  }
  if (provider) {
    // Choosing a provider sends the conversation there: with its address, when that is a question of its own
    const name = provider.after;
    const entry = name === 'ollama' ? 'ollama.baseURL' : `providers.${name}`;
    const send = asks(entry, now.get(entry)?.value);
    const to = destination(over(own, next));
    if (send) send.changes.unshift(provider);
    else if (to && to !== destination(over(own, prior))) out.sends.push({ host: to, what: 'conversation', changes: [provider] });
    else out.others.unshift(provider);
  }
  for (const h of next.posts) {
    if (prior?.posts.some((x) => isDeepStrictEqual(x, h))) continue;
    out.sends.push({ host: addressOf(h.url)?.host ?? visible(h.url), what: 'hook', changes: [{ key: h.key, after: visible(h.url) }, ...(h.vars.length ? [{ key: 'variables it may send', after: text(h.vars) }] : [])] });
  }

  // ---------- What runs ----------
  const ran = (r: ProjectChange, a: Analysis | null) => a?.runs.some((x) => x.key === r.key && x.after === r.after) ?? false;
  for (const r of next.runs) if (!ran(r, prior)) out.runs.push({ key: r.key, after: visible(r.after) });
  for (const r of prior?.runs ?? []) if (!ran(r, next)) out.others.push({ key: r.key, before: visible(r.after), after: '' });

  const envWas = new Map(prior?.env);
  const envNow = new Map(next.env);
  for (const name of new Set([...envNow.keys(), ...envWas.keys()])) {
    if (envWas.get(name) === envNow.get(name)) continue;
    // A value of yours is never shown: it may be anything
    const yours = hasEnv(name) ? 'yours' : '';
    const change = { key: `env.${name}`, before: envWas.has(name) ? visible(envWas.get(name)!) : yours, after: envNow.has(name) ? visible(envNow.get(name)!) : yours };
    // (first: it is about every command after it)
    if (RUNS_CODE_ENV.test(name) && envNow.has(name)) out.runs.unshift(change);
    else out.others.push(change);
  }
  return out;
}
