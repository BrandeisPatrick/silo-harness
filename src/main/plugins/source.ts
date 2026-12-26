// What a plugin link means: a Git repository (a whole URL, owner/repo on GitHub, or a link to one of its folders), at a
// branch, tag or commit when the link names one, or a folder on this Mac.

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { entryBrings, PluginError, type PluginRecord, pluginRefused } from '../workspace';

export interface PluginSource {
  kind: 'git' | 'folder';
  /** The repository's URL, or the folder's full path */
  url: string;
  /** A branch, a tag or a whole commit; none for the repository's own default */
  ref?: string;
  /** The folder of the repository */
  path?: string;
  /** "branch/and/folder" of a link copied from the browser: where the one ends is asked of the repository (fetch.ts) */
  tree?: string;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;
const HOW = 'Give a Git link (https://github.com/owner/repo), owner/repo, or the full path of a folder.';

/** A branch, tag or commit git can be handed: nothing it could read as an option or a range */
export function goodRef(ref: string): boolean {
  return /^[A-Za-z0-9_][\w.\/+@-]*$/.test(ref) && ref.length <= 200 && !/\.\.|\/\/|@\{|\/$|\.lock$/.test(ref);
}

/** A folder in a repository: no way out of it */
export function goodPath(p: string): boolean {
  return !!p && !path.isAbsolute(p) && !/[\\\0]/.test(p) && !p.split('/').includes('..');
}

const tidy = (p: string): string => p.split('/').filter((s) => s && s !== '.').join('/');

/** Reads what the user typed or pasted. Throws a PluginError that says what to give instead. */
export function parseSource(input: string): PluginSource {
  // A README's line for Claude Code is as good as the link in it
  const text = String(input ?? '').trim().replace(/^(?:\/|claude\s+)plugins?\s+(?:marketplace\s+add|install)\s+/i, '').trim();
  if (!text) throw new PluginError(HOW);
  if (/^file:\/\//i.test(text)) return { kind: 'folder', url: fileURLToPath(text) };
  if (/^~(?=\/|$)/.test(text)) return { kind: 'folder', url: path.join(os.homedir(), text.slice(1)) };
  if (path.isAbsolute(text)) return { kind: 'folder', url: path.resolve(text) };
  return gitSource(text);
}

/** A Git link alone, as a marketplace may name one: never a folder of this Mac */
export function gitSource(text: string, o: { ref?: string; sha?: string; path?: string } = {}): PluginSource {
  const [link, hash] = [text.replace(/#.*$/, ''), /#(.*)$/.exec(text)?.[1]];
  const src = repository(link.replace(/\/+$/, ''));
  const ref = o.sha || o.ref || hash;
  if (ref) {
    if (!goodRef(ref)) throw new PluginError(`"${ref}" is not a branch, a tag or a commit.`);
    src.ref = ref;
    delete src.tree;
  }
  if (o.path !== undefined) {
    if (!goodPath(o.path)) throw new PluginError(`"${o.path}" is not a folder of the repository.`);
    src.path = tidy(o.path) || undefined;
  }
  return src;
}

function repository(text: string): PluginSource {
  if (/^http:\/\//i.test(text)) throw new PluginError('Use an https link: with http, anyone on the way could change the plugin.');
  if (/^git@[\w.-]+:[^\s:]+$/.test(text)) return { kind: 'git', url: text };
  const short = text.replace(/^github:/i, '');
  if (REPO.test(short) && !/^\.+\//.test(short) && !/^[\w-]+\.(com|org|net|io|dev)\//i.test(short)) return { kind: 'git', url: `https://github.com/${short.replace(/\.git$/, '')}` };
  let u: URL;
  try {
    u = new URL(/^[\w.-]+\.[a-z]{2,}\/\S+$/i.test(text) ? `https://${text}` : text);
  } catch {
    throw new PluginError(HOW);
  }
  if (u.protocol === 'ssh:') return { kind: 'git', url: text };
  if (u.protocol !== 'https:') throw new PluginError(HOW);
  if (u.username || u.password) throw new PluginError('Leave the name and the password out of the link: it is kept with the plugin.');
  const parts = u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  if (/^(www\.)?github\.com$/i.test(u.hostname)) {
    if (parts.length < 2) throw new PluginError(`${text} is not a repository.`);
    const url = `https://github.com/${parts[0]}/${parts[1].replace(/\.git$/, '')}`;
    if (parts.length === 2) return { kind: 'git', url };
    if (parts[2] !== 'tree' || parts.length < 4) throw new PluginError(`Give the link of the repository (${url}) or of a folder in it.`);
    return tree(url, parts.slice(3).join('/'));
  }
  // GitLab's links to a folder
  const lab = parts.indexOf('-');
  if (lab > 1 && parts[lab + 1] === 'tree' && parts.length > lab + 2) return tree(`${u.origin}/${parts.slice(0, lab).join('/')}`, parts.slice(lab + 2).join('/'));
  if (!parts.length) throw new PluginError(`${text} is not a repository.`);
  return { kind: 'git', url: `${u.origin}/${parts.map(encodeURIComponent).join('/')}` };
}

function tree(url: string, rest: string): PluginSource {
  if (!goodRef(rest.split('/')[0]) || !goodPath(rest)) throw new PluginError(`"${rest}" is not a branch and a folder.`);
  return { kind: 'git', url, tree: rest };
}

/** "github.com/acme/tools/plugins/format @ v2", or the folder with ~ for home */
export function showSource(s: Pick<PluginSource, 'url' | 'ref' | 'path'>): string {
  const home = os.homedir();
  const at = path.isAbsolute(s.url) ? (s.url === home || s.url.startsWith(home + path.sep) ? `~${s.url.slice(home.length)}` : s.url) : s.url.replace(/^https:\/\/(www\.)?/i, '').replace(/^ssh:\/\/(git@)?|^git@/i, '').replace(/\.git$/, '');
  return `${at}${s.path ? `/${s.path}` : ''}${s.ref ? ` @ ${/^[0-9a-f]{40}$/.test(s.ref) ? s.ref.slice(0, 7) : s.ref}` : ''}`;
}

/** What to call a plugin that gives no name: its folder's, else its repository's */
export function sourceName(s: PluginSource): string {
  const last = (s.path || s.url).replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop() ?? '';
  return last.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').slice(0, 64);
}

type Origin = Pick<PluginRecord, 'source' | 'pick' | 'path' | 'ref' | 'hash' | 'entry'>;
const sameOrigin = (a: Origin, b: Origin): boolean => a.source === b.source && a.pick === b.pick && a.path === b.path;
/** The very same files, and nothing on top of them from a marketplace. `root`: where they are */
const sameCopy = (a: Origin, b: Origin, root: string): boolean => a.hash === b.hash && (isDeepStrictEqual(a.entry, b.entry) || ![a, b].some((r) => entryBrings(root, r.entry)));

/**
 * Whether `next`, whose files are in `root`, is the plugin that is installed, in whichever version: it is from the same
 * place, or the very copy that is here from another one. What the user filled in, agreed to and changed is for it too.
 */
export const samePlugin = (now: Origin, next: Origin, root: string): boolean => sameOrigin(now, next) || sameCopy(now, next, root);

/** Whether it is the installed version: `same`, or the same from another place or at another branch, so that its updates `moves` there */
export function sameVersion(now: Origin, next: Origin, root: string): { same?: true; moves?: true } {
  if (!sameCopy(now, next, root)) return {};
  if (!sameOrigin(now, next) || now.ref !== next.ref) return { moves: true };
  return isDeepStrictEqual(now.entry, next.entry) ? { same: true } : {};
}

/** Throws why the organisation does not allow a plugin from there */
export function mustAllow(r: Parameters<typeof pluginRefused>[0]): void {
  const no = pluginRefused(r);
  if (no) throw new PluginError(no);
}
