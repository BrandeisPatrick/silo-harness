// What "~" stands for in a path the window shows: the user's home folder, as the app reports it (preload: oc.homeDir).
// Where that is not known (a module loaded on its own in a test), any /Users/<name> counts, and /home/<name> when a
// path is being resolved rather than shown.
let home = clean((globalThis as { oc?: { homeDir?: unknown } }).oc?.homeDir);

function clean(dir: unknown): string {
  const s = typeof dir === 'string' ? dir.replace(/\/+$/, '') : '';
  return s.startsWith('/') ? s : '';
}

/** For tests, and for a home folder learned later */
export function setHomeDir(dir: string | undefined): void {
  home = clean(dir);
}

/** The home folder. When it is not known: the one a path inside it (`hint`, the working directory) points at, or ''. */
export function homeDir(hint = ''): string {
  return home || (/^\/(?:Users|home)\/[^/]+/.exec(hint)?.[0] ?? '');
}

/** A folder on another machine, /ssh:<host>:/home/me/app (platform/machine-path.ts in the main process); null for one on this Mac */
export function machineOf(p: string): { host: string; dir: string } | null {
  const m = /^\/ssh:([^/:]+):(\/.*)$/.exec(p);
  return m && { host: m[1], dir: m[2] };
}

/** "/Users/me/src/app" → "~/src/app"; a path outside the home folder is returned as it is */
export function tilde(p: string): string {
  const s = String(p ?? '');
  const there = machineOf(s);
  if (there) return `${there.host}:${there.dir}`;
  if (!home) return s.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
  if (s === home) return '~';
  return s.startsWith(home + '/') ? '~' + s.slice(home.length) : s;
}

/** tilde() without a trailing slash ("/" stays) */
export function shortDir(p: string): string {
  return tilde(p).replace(/(.)\/+$/, '$1');
}

/** "~/Documents/silo-harness"; long paths keep the root and the last two folders: "~/…/audit/playground". */
export function shortPath(p: string): string {
  const short = tilde(p);
  if (short.length <= 40) return short;
  const parts = short.split('/');
  return parts.length > 4 ? `${parts[0]}/…/${parts.slice(-2).join('/')}` : short;
}

/** The git worktree a folder is in (<project>/.claude/worktrees/<name>), and the folder of the project it is a copy of; null elsewhere */
export function worktreeOf(dir: string): { name: string; project: string } | null {
  const m = /^(.*?)\/\.claude\/worktrees\/([^/]+)(\/.*)?$/.exec(String(dir ?? '').replace(/\/+$/, ''));
  return m ? { name: m[2], project: `${m[1]}${m[3] ?? ''}` || '/' } : null;
}

/** A project as a form names it: its folder's name (in a git worktree, that of the project it is a copy of) */
export function projectName(dir: string): string {
  const p = shortDir(worktreeOf(dir)?.project ?? dir);
  return p.split('/').pop() || p;
}
