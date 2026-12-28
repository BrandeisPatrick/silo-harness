// Committing what is on screen in the Diff pane: what there is to commit, the commit itself (the files the user ticked, as
// they are on disk, whatever is staged) and the push of its branch. The project's git hooks run, as they do in a terminal.
// A commit that fails leaves the repository as it was: no new branch, nothing staged that was not. Never forced.

import path from 'node:path';
import type { CommitFile, CommitInfo, CommitRequest } from '../../shared/commit';
import { diskOf } from '../machines';
import { gitNetwork, onMachine, splitLines } from '../platform';
import { forgetGitInfo, gitChangedFiles, gitNumstat, gitTop, textOf, repoFromRemote } from './changes';
import { git, GitError, quiet } from '../machines';

/** Hooks may run the project's tests; a push may be large */
const LONG = 10 * 60_000;
const names = (s: string): string[] => s.split('\0').filter(Boolean);

/** Files that by their name hold keys or passwords, but for the examples a project keeps of them */
export function looksSecret(file: string): boolean {
  const base = path.posix.basename(file).toLowerCase();
  if (/(example|sample|template|\.pub$)/.test(base)) return false;
  return /^\.env(\..+)?$|\.(pem|key|p12|pfx|jks|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)$|^(credentials|secrets?)(\.(json|ya?ml|toml|ini|txt|env))?$|^\.(netrc|npmrc|pypirc)$|^service-?account.*\.json$/.test(base);
}

/** The remote a push of this branch goes to: git's own order, then the only one there is */
async function remoteOf(top: string, branch: string | null): Promise<string | null> {
  const keys = [...(branch ? [`branch.${branch}.pushRemote`] : []), 'remote.pushDefault', ...(branch ? [`branch.${branch}.remote`] : [])];
  const all = ((await quiet(['remote'], top)) ?? '').split('\n').filter(Boolean);
  for (const k of keys) {
    const name = await quiet(['config', '--get', k], top);
    if (name && all.includes(name)) return name;
  }
  return all.includes('origin') ? 'origin' : all.length === 1 ? all[0] : null;
}

/** The repository's main branch: the remote's, as git knows it, else one of the usual names */
async function mainOf(top: string, remote: string | null): Promise<string | null> {
  if (remote) {
    const head = await quiet(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], top);
    if (head) return head.slice(remote.length + 1);
  }
  const has = async (name: string) => (remote && (await quiet(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${name}`], top))) || (await quiet(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], top));
  for (const name of ['main', 'master']) if (await has(name)) return name;
  return null;
}

const UNFINISHED: [file: string, what: string][] = [
  ['MERGE_HEAD', 'a merge'],
  ['rebase-merge', 'a rebase'],
  ['rebase-apply', 'a rebase'],
  ['CHERRY_PICK_HEAD', 'a cherry-pick'],
  ['REVERT_HEAD', 'a revert'],
];

async function unfinishedIn(top: string): Promise<string | null> {
  const at = ((await quiet(['rev-parse', ...UNFINISHED.flatMap(([f]) => ['--git-path', f])], top)) ?? '').split('\n');
  const { disk, at: root } = diskOf(top);
  const there = await Promise.all(UNFINISHED.map((_, i) => (at[i] ? disk.stat(path.resolve(root, at[i])) : null)));
  return UNFINISHED.find((_, i) => there[i])?.[1] ?? null;
}

const branchOf = (top: string): Promise<string | null> => quiet(['symbolic-ref', '--quiet', '--short', 'HEAD'], top).then((b) => b || null);
const rel = (top: string, abs: string): string => path.relative(top, abs).split(path.sep).join('/');

async function changed(top: string): Promise<(CommitFile & { untracked: boolean })[]> {
  const [files, stats] = await Promise.all([gitChangedFiles(top), gitNumstat(top)]);
  const texts = await Promise.all(files.map((f) => (f.untracked ? textOf(f.abs) : undefined)));
  return files
    .map((f, i) => {
      const text = texts[i];
      const s = stats.get(f.abs) ?? { additions: typeof text === 'string' ? splitLines(text).length : 0, deletions: 0 };
      const file = rel(top, f.abs);
      return { path: file, status: f.status, additions: s.additions, deletions: s.deletions, ...(looksSecret(file) ? { secret: true } : {}), untracked: f.untracked };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** The changed files that are hooks of the project: git runs them at a commit, and the agent may have written them */
async function hooksAmong(top: string, files: string[]): Promise<string[]> {
  // (--local: this very command turns the hooks off for itself, with -c)
  const set = await quiet(['config', '--local', '--get', 'core.hooksPath'], top);
  if (!set || path.isAbsolute(set)) return [];
  // husky sets .husky/_ and calls the scripts beside it
  const dir = path.posix.normalize(set.replace(/\/+$/, '')).replace(/\/_$/, '');
  return files.filter((f) => f.startsWith(`${dir}/`));
}

/** A remote's repository as gh takes it: owner/name, with the host before it when that is not github.com */
function ghRepo(url: string): string | null {
  const repo = repoFromRemote(url);
  const host = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([\w.-]+\.[a-z]+)[:/]/i.exec(url)?.[1];
  return repo && host && host.toLowerCase() !== 'github.com' ? `${host}/${repo}` : repo;
}

/** What there is to commit in the repository `cwd` is in, or null outside one */
export async function commitInfo(cwd: string): Promise<Omit<CommitInfo, 'suggests' | 'repositories'> | null> {
  const top = await gitTop(cwd);
  if (!top) return null;
  const branch = await branchOf(top);
  const [files, unfinished, remote] = await Promise.all([changed(top), unfinishedIn(top), remoteOf(top, branch)]);
  const [main, url] = await Promise.all([mainOf(top, remote), remote ? quiet(['remote', 'get-url', remote], top) : null]);
  const base = main && remote ? `refs/remotes/${remote}/${main}` : null;
  const ahead = base ? Number((await quiet(['rev-list', '--count', `${base}..HEAD`], top)) ?? 0) : 0;
  return {
    root: top,
    branch,
    main,
    files: files.map(({ untracked: _, ...f }) => f),
    ahead,
    github: url && /github/i.test(url) ? repoFromRemote(url) : null,
    unfinished,
    hooks: await hooksAmong(top, files.map((f) => f.path)),
  };
}

/** Commits the files as they are on disk, on a new branch when the name is another than the one checked out */
export async function commitFiles(cwd: string, req: CommitRequest): Promise<{ hash: string; branch: string | null; files: number }> {
  const top = await gitTop(cwd);
  if (!top) throw new GitError('This folder is in no git repository.');
  const message = String(req.message ?? '').trim();
  if (!message) throw new GitError('Write a message first.');
  const unfinished = await unfinishedIn(top);
  if (unfinished) throw new GitError(`Git is in the middle of ${unfinished} here. Finish it first.`);
  const now = await changed(top);
  const files = now.filter((f) => req.files.includes(f.path));
  if (!files.length) throw new GitError('None of these files has changes any more.');

  const was = await branchOf(top);
  const branch = String(req.branch ?? '').trim();
  const isNew = !!branch && branch !== was;
  const head = await quiet(['rev-parse', '--verify', '--quiet', 'HEAD'], top);
  if (isNew) {
    if ((await quiet(['check-ref-format', '--branch', branch], top)) === null) throw new GitError(`“${branch}” cannot be a branch's name.`);
    if (await quiet(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], top)) throw new GitError(`There is a branch ${branch} already.`);
    await git(['switch', '--no-track', '-c', branch], top);
  }
  const list = (which: typeof files) => ({ input: which.map((f) => `${f.path}\0`).join('') });
  const FROM_INPUT = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  const fresh = files.filter((f) => f.untracked);
  try {
    // Named to git without their content: a commit of these paths alone takes the content from the disk
    if (fresh.length) await git(['--literal-pathspecs', 'add', '--intent-to-add', ...FROM_INPUT], top, list(fresh));
    await git(['--literal-pathspecs', 'commit', '--only', '-m', message, ...FROM_INPUT], top, { ...list(files), timeout: LONG, asked: true });
  } catch (err) {
    if (fresh.length) await git(['--literal-pathspecs', 'rm', '--cached', '--force', '--quiet', '--ignore-unmatch', ...FROM_INPUT], top, list(fresh)).catch(() => undefined);
    if (isNew) {
      if (was) await quiet(['symbolic-ref', 'HEAD', `refs/heads/${was}`], top);
      else if (head) await quiet(['switch', '--detach', head], top);
      await quiet(['branch', '--delete', '--force', branch], top);
    }
    throw err;
  }
  forgetGitInfo();
  return { hash: (await quiet(['rev-parse', '--short', 'HEAD'], top)) ?? '', branch: await branchOf(top), files: files.length };
}

/** The changes in these files, for a model that names them: each file's part cut to a share of `max` characters */
export async function diffText(cwd: string, wanted: string[], max: number, closed: (file: string) => boolean = () => false): Promise<string> {
  const top = await gitTop(cwd);
  if (!top) return '';
  const { at: root } = diskOf(top);
  const files = (await changed(top)).filter((f) => wanted.includes(f.path)).map((f) => ({ ...f, secret: f.secret || closed(path.join(root, f.path)) }));
  const parts: string[] = [];
  let left = max;
  for (const [i, f] of files.entries()) {
    const share = Math.max(400, Math.floor(left / (files.length - i)));
    let text = `${f.status} ${f.path} (+${f.additions} −${f.deletions})`;
    if (left <= 0) text = `${f.status} ${f.path}`;
    else if (f.untracked && !f.secret) text += `\n${((await textOf(path.join(top, f.path))) ?? '(not text)').slice(0, share)}`;
    else if (!f.secret) text += `\n${((await quiet(['--literal-pathspecs', 'diff', '--no-color', 'HEAD', '--', f.path], top)) ?? '').split('\n').slice(4).join('\n').slice(0, share)}`;
    parts.push(text);
    left -= text.length;
  }
  return parts.join('\n\n');
}

export async function recentSubjects(cwd: string, n = 8): Promise<string[]> {
  return ((await quiet(['log', `-${n}`, '--no-merges', '--format=%s'], cwd)) ?? '').split('\n').filter(Boolean);
}

export interface Pushed {
  top: string;
  branch: string;
  main: string;
  /** owner/name, for a repository on another machine: this Mac's gh opens the pull request, with no checkout to read it from */
  repo: string | null;
  /** For the pull request: the commit's own words, or the latest one's and the list of them */
  title: string;
  body: string;
}

/** Pushes the branch checked out, never the main one and never by force */
export async function pushBranch(cwd: string): Promise<Pushed> {
  const top = await gitTop(cwd);
  if (!top) throw new GitError('This folder is in no git repository.');
  const branch = await branchOf(top);
  const remote = await remoteOf(top, branch);
  const main = await mainOf(top, remote);
  if (!remote) throw new GitError('This repository has no remote to push to.');
  if (!branch) throw new GitError('No branch is checked out.');
  if (!main || branch === main) throw new GitError(`A pull request needs a branch of its own, not ${branch}.`);
  const log = names((await quiet(['log', '-z', '--reverse', '--no-merges', '--format=%s%n%b', `refs/remotes/${remote}/${main}..HEAD`], top)) ?? '').map((c) => c.trim());
  if (!log.length) throw new GitError(`${branch} has no commits that ${main} does not have.`);
  // (another machine has a network of its own)
  const network = onMachine(top) ? null : await gitNetwork(await quiet(['remote', 'get-url', '--push', remote], top), top);
  await git([...(network?.flags ?? []), 'push', '--set-upstream', remote, `HEAD:refs/heads/${branch}`], top, { env: network?.env, timeout: LONG, asked: true });
  const [subject, ...rest] = log[log.length - 1].split('\n');
  const url = onMachine(top) ? await quiet(['remote', 'get-url', remote], top) : null;
  return { top, branch, main, repo: url && ghRepo(url), title: subject, body: log.length === 1 ? rest.join('\n').trim() : log.map((c) => `- ${c.split('\n')[0]}`).join('\n') };
}
