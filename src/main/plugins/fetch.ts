// Getting a plugin's files: a shallow fetch of one commit, or a folder as it is, and a copy of the plugin's own part of
// it. Links in it are followed only within what was fetched; nothing outside it gets into the copy, and no code runs.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeGit } from '../platform';
import { PluginError } from '../workspace';
import { goodRef, type PluginSource } from './source';

const FETCH_TIMEOUT_MS = 180_000;
const MAX_FILES = 20_000;
const MAX_BYTES = 200 * 1024 * 1024;
const MAX_DEPTH = 40;

/** What was fetched: the files, the commit ('' for a folder), and the source with its branch and folder told apart */
export interface Fetched {
  root: string;
  commit: string;
  src: PluginSource;
}

const say = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Fetches `src` into the new folder `into` (a folder on this Mac is used where it is). */
export async function fetchSource(src: PluginSource, into: string): Promise<Fetched> {
  if (src.kind === 'folder') {
    if (!fs.statSync(src.url, { throwIfNoEntry: false })?.isDirectory()) throw new PluginError(`${src.url} is not a folder.`);
    return { root: src.url, commit: '', src };
  }
  fs.mkdirSync(into, { recursive: true });
  const git = (...args: string[]) => safeGit(args, into, FETCH_TIMEOUT_MS);
  try {
    const at = src.tree ? await splitTree(src, git) : src;
    await git('init', '-q', '--template=', '.');
    await git('fetch', '-q', '--depth', '1', '--no-tags', '--no-recurse-submodules', '--', at.url, at.ref ?? 'HEAD');
    await git('checkout', '-q', '--detach', 'FETCH_HEAD');
    const commit = (await git('rev-parse', 'HEAD')).trim();
    return { root: into, commit, src: at };
  } catch (err) {
    if (err instanceof PluginError) throw err;
    throw new PluginError(friendly(src, say(err)));
  }
}

/** A branch may have a "/" in its name, so the longest one the link starts with is it, and the rest is the folder */
async function splitTree(src: PluginSource, git: (...args: string[]) => Promise<string>): Promise<PluginSource> {
  const parts = src.tree!.split('/');
  let ref = parts[0];
  if (parts.length > 1) {
    const names = new Set((await git('ls-remote', '--heads', '--tags', '--', src.url)).split('\n').map((l) => l.split('\t')[1]?.replace(/^refs\/(heads|tags)\//, '').replace(/\^\{\}$/, '')));
    for (let n = parts.length; n > 0; n--) {
      const name = parts.slice(0, n).join('/');
      if (!names.has(name)) continue;
      ref = name;
      break;
    }
  }
  if (!goodRef(ref)) throw new PluginError(`"${ref}" is not a branch, a tag or a commit.`);
  const rest = src.tree!.slice(ref.length + 1);
  return { kind: 'git', url: src.url, ref, ...(rest ? { path: rest } : {}) };
}

/** Git's words for the usual three, said plainly */
function friendly(src: PluginSource, message: string): string {
  if (/couldn't find remote ref|not our ref|no such ref|unadvertised object/i.test(message)) return `${src.url} has no branch, tag or whole commit "${src.ref ?? src.tree ?? ''}".`;
  if (/could not read Username|Authentication failed|terminal prompts disabled|Permission denied|Repository not found|repository .* not found|HTTP 40[134]|error: 40[134]/i.test(message)) return `Can't reach ${src.url}: it does not exist, or it is private. For a private one use its SSH link (git@…).`;
  if (/Could not resolve host|unable to access|Connection|timed out/i.test(message)) return `Can't reach ${src.url}: ${message.replace(/^git \w+ failed: /, '')}`;
  return `Couldn't fetch ${src.url}: ${message}.`;
}

/** A folder within what was fetched; throws when it is not there, or leads out of it */
export function folderIn(root: string, rel: string | undefined): string {
  if (!rel) return root;
  const at = path.resolve(root, rel);
  try {
    const [home, real] = [fs.realpathSync(root), fs.realpathSync(at)];
    if ((real === home || real.startsWith(home + path.sep)) && fs.statSync(real).isDirectory()) return at;
  } catch {
    /* said below */
  }
  throw new PluginError(`There is no folder ${rel} there.`);
}

/** The file at the top of a plugin that says who signed its others (signature.ts) */
export const SIGNATURE = '.silo-signature.json';

/**
 * Copies a plugin's folder. `home` is what was fetched: a link that leads somewhere in it is copied as what it leads
 * to, any other is left out. Gives the copy's hash (names, contents, which files are programs), the same for the same
 * files, and that without the signature, which is what is signed.
 */
export async function copyPlugin(from: string, to: string, home: string): Promise<{ hash: string; signable: string; left: string[] }> {
  const inside = fs.realpathSync(home);
  const hash = createHash('sha256');
  const signable = createHash('sha256');
  const left: string[] = [];
  let files = 0;
  let bytes = 0;
  const count = (size: number) => {
    bytes += size;
    if (++files > MAX_FILES || bytes > MAX_BYTES) throw new PluginError(`The plugin is too big: more than ${files > MAX_FILES ? `${MAX_FILES.toLocaleString('en-US')} files` : `${MAX_BYTES / 1024 / 1024} MB`}.`);
  };
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw new PluginError('The plugin\'s folders are too deep.');
    count(0); // folders too: links can make few files into very many
    await fs.promises.mkdir(path.join(to, rel), { recursive: true });
    const names = (await fs.promises.readdir(dir)).sort();
    for (const name of names) {
      if (name === '.git' || name === '.DS_Store') continue;
      const at = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      let real = at;
      if ((await fs.promises.lstat(at)).isSymbolicLink()) {
        real = await fs.promises.realpath(at).catch(() => '');
        if (!real || !real.startsWith(inside + path.sep) || real.slice(inside.length).split(path.sep).includes('.git')) {
          left.push(r);
          continue;
        }
      }
      const st = await fs.promises.stat(real);
      if (st.isDirectory()) await walk(real, r, depth + 1);
      else if (st.isFile()) {
        count(st.size);
        const data = await fs.promises.readFile(real);
        const program = (st.mode & 0o111) !== 0;
        await fs.promises.writeFile(path.join(to, r), data, { mode: program ? 0o755 : 0o644 });
        for (const h of r === SIGNATURE ? [hash] : [hash, signable]) h.update(`${r}\0${program ? 'x' : '-'}\0${data.length}\0`).update(data);
      }
    }
  };
  await walk(from, '', 0);
  return { hash: hash.digest('hex'), signable: signable.digest('hex'), left };
}

/** Why a folder is no plugin, and what it is instead when that is plain */
export function notOne(root: string, where: string): string {
  if (fs.existsSync(path.join(root, 'mod.json'))) return `${where} is a mod: add it in Settings → Mods.`;
  return `There is no plugin at ${where}: no plugin.json, no marketplace.json, and no skills, commands, agents, hooks or MCP servers in the usual places.`;
}
