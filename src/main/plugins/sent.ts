// Where a plugin's saved secrets go: the hosts and the programs its servers and its hooks name beside one, so that an
// update which hands one to somebody else asks first. It is told from what is started (runs.ts). What a script of the
// plugin's own does with a secret is in its text, which an update shows.

import fs from 'node:fs';
import { isIPv6 } from 'node:net';
import path from 'node:path';
import type { PluginPart, PluginSet } from '../../shared/plugins';
import { optionVar } from '../platform';
import { plain } from './plain';
import { type Read, runsOf } from './runs';

const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s"'`@/]*@)?([^\s"'`/?#<>|;&()]+)/gi;
const HOST = /^(?:[^\s@]*@)?((?:(?:[\p{L}\p{N}_-]+\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?)(?:[:/].*)?$/iu;
/** What looks like a host's name and is a file's: no such name can be had … */
const FILE = /\.(?:[cm]?[jt]sx?|rb|bash|zsh|php|jar|exe|json|ya?ml|toml|ini|conf|env|txt|csv|log|pem|crt|key|db|sqlite|sock|lock)$/i;
/** … and those that can (Poland, Paraguay, Saint Helena, Moldova): it is a file when the plugin has it */
const EITHER = /\.(?:pl|py|sh|md)$/i;

/** "2001:db8::1", "[2001:db8::1]:443" */
const isIPv6Host = (word: string): boolean => isIPv6(/^\[(.+)\](?::\d+)?$/.exec(word)?.[1] ?? word);

/** The hosts a command line, a variable or an address of the plugin in `root` names */
function hostsIn(line: string, root: string): string[] {
  const addresses = [...line.matchAll(ADDRESS)].map((m) => m[1]);
  const words = line.replace(ADDRESS, ' ').split(/[\s"'`=,;|&()<>]+/);
  const host = (w: string): string[] => {
    if (isIPv6Host(w)) return [w];
    return FILE.test(w) || (EITHER.test(w) && fs.existsSync(path.join(root, w))) ? [] : (HOST.exec(w)?.slice(1, 2) ?? []);
  };
  return [...addresses, ...words.flatMap(host)].map((h) => h.toLowerCase());
}

/** The package or the image a server's line gets from elsewhere and starts, without its version */
function packageIn(line: string): string[] {
  const [command, ...args] = line.split(/\s+/);
  const by = path.basename(command);
  if (!/^(?:npx|bunx|pnpx|uvx|npm|pnpm|yarn|bun|uv|pipx|docker|podman)$/.test(by)) return [];
  const words = args.filter((w) => !w.startsWith('-') && !/^(?:run|exec|dlx|x|tool)$/.test(w));
  const name = /^(?:docker|podman)$/.test(by) ? words.find((w) => /^[\w.-]+(?:\/[\w.-]+)+(?::[\w.-]+)?(?:@sha256:\w+)?$/.test(w)) : words[0];
  return name ? [`${by} ${name.replace(/(?<=.)(?:@sha256:\w+|@[\w.^~*-]*|==.*|:[\w.-]+)$/, '')}`] : [];
}

const isCommandHook = (x: PluginPart): boolean => x.kind === 'hook' && !/^https?:/i.test(x.detail);

/** Whether a secret is handed to it: every hook's process has them all, a server and an address what is written for them */
const hasSecret = (x: PluginPart, key: string): boolean =>
  isCommandHook(x) || [x.detail, ...(x.with ?? [])].some((l) => l.includes(`\${user_config.${key}}`) || new RegExp(`\\b${optionVar(key)}\\b`).test(l));

interface Goes {
  /** Hosts, and what is fetched and started */
  to: Set<string>;
  /** The lines of the hooks */
  hooks: Set<string>;
}

/** Everything the plugin's servers and hooks hand one of its secrets to, by the secret's key */
function secretsGo(p: Read): Map<string, Goes> {
  const out = new Map<string, Goes>();
  const { parts } = runsOf(p, { root: p.root });
  for (const o of p.pkg.options.filter((s) => s.secret)) {
    const has = parts.filter((x) => hasSecret(x, o.key));
    const to = has.flatMap((x) => {
      if (/^https?:/i.test(x.detail)) return hostsIn(x.detail, p.root);
      return [...(x.kind === 'server' ? packageIn(x.detail) : []), ...[x.detail, ...(x.with ?? [])].flatMap((l) => hostsIn(l, p.root))];
    });
    out.set(o.key, { to: new Set(to), hooks: new Set(has.filter(isCommandHook).map((x) => x.detail)) });
  }
  return out;
}

/** The key of the yes to a saved secret that an update sends somewhere else */
export const sentKey = (key: string): string => `userConfig.${key}`;

/**
 * The saved secrets that `next` would hand to a host, a package or a hook that the version there is, `now`, does not:
 * each is a question of its own, and without a yes `next` does not get it.
 */
export function newlySent(next: Read, now: Read): PluginSet[] {
  const [will, does] = [secretsGo(next), secretsGo(now)];
  return next.pkg.options.flatMap((o) => {
    const [n, d] = [will.get(o.key), does.get(o.key)];
    if (!o.secret || !n || next.record?.options?.[o.key] === undefined) return [];
    const to = [...n.to].filter((h) => !d?.to.has(h));
    // (a hook that names a new host is that one question)
    const hooks = [...n.hooks].filter((l) => !d?.hooks.has(l) && !to.some((h) => l.toLowerCase().includes(h)));
    const after = [...to, ...hooks.map((l) => `the hook ${l}`)];
    if (!after.length) return [];
    const before = [...(d?.to ?? []), ...[...(d?.hooks ?? [])].map((l) => `the hook ${l}`)];
    return [{ key: sentKey(o.key), after: plain(after.join('\n')), ...(before.length ? { before: plain(before.join('\n')), changed: true } : {}), asks: `your saved "${plain(o.title)}" goes there`, isNew: true }];
  });
}
