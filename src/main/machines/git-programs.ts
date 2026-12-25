// Which programs git starts because a repository says so, which commands start each, and what keeps it from starting.
//
// A repository's own config (.git/config, a worktree's config.worktree, what they include) can name programs, and git
// starts them. A clone does not bring that file, but a zip, a shared folder or a folder laid out like a bare repository
// does, and four files the agent writes are such a folder. Two kinds of git run with nobody asked:
//
//   the app's own (git.ts)         none of these programs starts: what closes each key is the second column
//   the agent's (permissions/      a program the answer does not depend on is switched off, by settings in the
//     repo-programs.ts)            environment (quieted); for any other the user is asked, by name (startedBy)
//
//   the four files themselves      safe.bareRepository=explicit: a folder counts as a repository by its .git alone
//   core.fsmonitor                 off (for the agent too: it only makes git faster)
//   core.hooksPath, .git/hooks     core.hooksPath=/dev/null (for the agent when it only reads)
//   hook.<name>.command            each one named is disabled (git's newer hooks, kept in the config; the same)
//   filter.<name>.clean, smudge,   those the repository names go back to what the user's own config has for that name, or to
//     process                      nothing (LFS's own lines stay: `git lfs install --local` writes them there)
//   lfs.extension.*,               programs git-lfs starts: with any of them in the repository's config no filter runs at
//     lfs.customtransfer.*,        all, not even the user's own git-lfs
//     lfs.*standalonetransferagent
//   credential.helper,             (git-lfs asks them when it fetches a file) the list is emptied and the user's own put back
//     credential.<url>.helper
//   core.sshCommand                (git-lfs too) the user's own, or ssh
//   core.askPass                   GIT_ASKPASS set to nothing, which git and git-lfs take before it
//   core.editor                    GIT_EDITOR, the same way
//   core.pager, pager.<command>    --no-pager (the agent's shell has no terminal, so git starts none there)
//   diff.external,                 --no-ext-diff and --no-textconv (no setting takes them back, so the agent's are asked about)
//     diff.<name>.command, textconv
//   gpg.program and its kin        log.showSignature=false: only `log` would check a signature here, and only by that key
//                                  (for the agent when it only reads: the user's own, or gpg)
//   remote.<name>.url (ext::…),    no transport at all (GIT_ALLOW_PROTOCOL, GIT_NO_LAZY_FETCH): git fetches by itself when a
//     vcs, uploadpack,             repository says it is a partial clone and an object is missing
//     core.gitProxy, protocol.*
//   a submodule's own config       git goes into none: --ignore-submodules=dirty, --submodule=short, submodule.recurse=false
//                                  (for the agent it is read like the repository's: git hands settings down to a submodule)
//
// merge.<name>.driver, mergetool, difftool, sequence.editor, interactive.diffFilter, submodule.<name>.update, trailer.*,
// core.alternateRefsCommand, gc.recentObjectsHook, man.*, browser.* and alias.* are read by commands the app does not run,
// or only when the user asked for them; the agent's are asked about.

/** One line of git's config; `theirs`: the repository's, not the user's or the machine's */
export interface Named {
  theirs: boolean;
  /** As git lists it: the section and the last part in small letters */
  key: string;
  value: string;
}
export type Setting = [key: string, value: string];

/** For git's --get-regexp: every key above, and the few that say whether one of them is used */
export const NAMES =
  '^(filter|hook|lfs|credential|diff|merge|gpg|man|browser|web|alias|mergetool|difftool|trailer|protocol|pager|submodule|remote|sendemail|instaweb)\\.' +
  '|^core\\.(fsmonitor|hookspath|sshcommand|gitproxy|askpass|editor|pager|alternaterefscommand)$|^sequence\\.editor$|^interactive\\.difffilter$|^gc\\.recentobjectshook$' +
  '|^extensions\\.partialclone$|^(commit|tag|push)\\.gpgsign$|^silo\\.probe$';
/** The section or key names of those, as a config file writes them: one that holds none of these words names no program */
export const MAY_NAME = /\[\s*(filter|hook|lfs|credential|diff|merge|gpg|include|protocol)|\b(fsmonitor|hookspath|sshcommand|gitproxy|askpass|uploadpack|receivepack|vcs|partialclone|promisor)\b/i;

/** What the app's own git is always given */
export const ALWAYS_OFF: Setting[] = [
  ['safe.bareRepository', 'explicit'],
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['log.showSignature', 'false'],
  ['submodule.recurse', 'false'],
];

/** What `git lfs install` writes, to the letter */
const LFS = /^git-lfs ((clean|smudge)( --skip)? -- %f|filter-process( --skip)?)$/;
const LFS_PROGRAM = /^lfs\.((extension|customtransfer)\.|(.+\.)?standalonetransferagent$)/i;

const names = (found: Named[], section: string): Set<string> =>
  new Set(found.map((e) => new RegExp(`^${section}\\.([^]+)\\.[^.]+$`).exec(e.key)?.[1]).filter((n): n is string => !!n));
/** The user's own value of a key */
const users = (found: Named[], key: string): string | undefined => found.filter((e) => !e.theirs && e.key === key).pop()?.value;
const hooksOff = (found: Named[]): Setting[] => [...names(found, 'hook')].flatMap((name): Setting[] => [[`hook.${name}.enabled`, 'false'], [`hook.${name}.event`, '']]);

/** The settings that switch off, for the app's own git, the programs a repository's config names. */
export function switchedOff(found: Named[]): Setting[] {
  const out: Setting[] = [];
  const own = (key: string) => users(found, key);
  const lfsRuns = found.some((e) => e.theirs && LFS_PROGRAM.test(e.key));
  for (const name of names(found, 'filter')) {
    const programs = ['clean', 'smudge', 'process'].map((v) => `filter.${name}.${v}`);
    const set = (key: string) => found.some((e) => e.theirs && e.key === key);
    if (!lfsRuns && !found.some((e) => e.theirs && programs.includes(e.key) && !LFS.test(e.value))) continue;
    // (with a process set, an empty one too, git runs neither of the others: that one cannot be taken back)
    const off = lfsRuns || (set(programs[2]) && !own(programs[2]));
    for (const key of programs) if (off || set(key)) out.push([key, (!off && own(key)) || '']);
    out.push([`filter.${name}.required`, (!off && own(`filter.${name}.required`)) || 'false']);
  }
  out.push(...hooksOff(found));
  const helpers = found.filter((e) => /^credential\.([^]+\.)?helper$/.test(e.key));
  // (an empty one empties the list, for every address)
  if (helpers.some((e) => e.theirs)) out.push(['credential.helper', ''], ...helpers.filter((e) => !e.theirs && !e.key.includes('=')).map((e): Setting => [e.key, e.value]));
  if (found.some((e) => e.theirs && e.key === 'core.sshcommand')) out.push(['core.sshCommand', own('core.sshcommand') || 'ssh']);
  return out;
}

// ---------- The agent's git ----------

/** What a repository names (git.ts lookAt) */
export interface Repo {
  found: Named[];
  /** The hooks it brings, and where they are; null when git takes the user's own (core.hooksPath in their config) */
  hooks: { dir: string; names: string[] } | null;
  /** This git takes settings from its environment (2.31 and later) */
  takesEnv: boolean;
  /** Its submodules that name something themselves; `more`: it has too many to look into them all */
  inside: { path: string; repo: Repo }[];
  more?: boolean;
}

/** A program git would start: what names it (a key, or "hooks" with their folder as the program) */
export interface Started {
  key: string;
  program: string;
  /** The submodule whose config it is */
  inside?: string;
}

/** Each kind of program: the letters of the commands that start it (STARTS, readsStart), the keys that name one, and values that are no stranger's program */
const KINDS: { does: string; key: RegExp; fine?: RegExp }[] = [
  { does: 'cw', key: /^filter\.[^]+\.process$/, fine: LFS },
  { does: 'c', key: /^filter\.[^]+\.clean$/, fine: LFS },
  { does: 'w', key: /^filter\.[^]+\.smudge$/, fine: LFS },
  { does: 'cw', key: LFS_PROGRAM },
  { does: 'd', key: /^diff\.[^]+\.textconv$/ },
  { does: 'D', key: /^diff\.(external|[^]+\.command)$/ },
  { does: 'm', key: /^merge\.[^]+\.driver$/ },
  // (which key to sign in with, as people with two accounts and GitHub's checkout action set it)
  { does: 'n', key: /^core\.sshcommand$/, fine: /^"?(\/usr\/bin\/)?ssh"?( -i "?[\w./~@+-]+"?| -o ?"?(IdentitiesOnly|IdentityAgent|IdentityFile|StrictHostKeyChecking|CheckHostIP|UserKnownHostsFile|BatchMode|ConnectTimeout)=[\w./~@+-]+"?| -F \/dev\/null| -p \d+| -[46aqT])*$/ },
  { does: 'n', key: /^core\.(gitproxy|askpass|alternaterefscommand)$/ },
  { does: 'n', key: /^credential\.([^]+\.)?helper$/, fine: /^(store|cache|osxkeychain|libsecret|manager(-core)?)( --[\w-]+(=[\w./~-]+)?)*$/ },
  { does: 'n', key: /^remote\.[^]+\.(uploadpack|receivepack|vcs)$/, fine: /^git-(upload|receive)-pack$/ },
  { does: 'n', key: /^protocol\.(ext\.)?allow$/, fine: /^never$/ },
  { does: 'e', key: /^(core|sequence)\.editor$/ },
  { does: 's', key: /^gpg\.([^]+\.)?(program|defaultkeycommand)$/, fine: /^(gpg2?|gpgsm|ssh-keygen)$/ },
  { does: 'p', key: /^(core\.pager|pager\.[^]+)$/, fine: /^((less|more)( -[A-Za-z]+)*|yes|no|on|off|[01])$/ },
  { does: 'b', key: /^((man|browser)\.[^]+\.(cmd|path)|web\.browser)$/ },
  { does: 't', key: /^trailer\.[^]+\.(cmd|command)$/ },
  { does: 'i', key: /^interactive\.difffilter$/ },
  { does: 'u', key: /^submodule\.[^]+\.update$/, fine: /^[^!]/ },
  { does: 'g', key: /^gc\.recentobjectshook$/ },
  { does: 'x', key: /^((mergetool|difftool)\.[^]+\.(cmd|path)|sendemail\.[^]*(cmd|smtpserver)|instaweb\.(httpd|browser))$/ },
];
/** Names of programs that do no harm: `git config merge.ours.driver true` */
const HARMLESS = /^(true|false|:|cat|)$/;
const isSwitch = (value: string): boolean => /^(true|false|yes|no|on|off|[01]|)$/i.test(value);

const COMMITS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-rewrite', 'pre-auto-gc'];
/** Commands (but those that only read): the kinds of program each may start (h: hooks), and which hooks. Any other command may start all */
const STARTS: Record<string, [does: string, hooks?: string[]]> = {
  add: ['chi'],
  am: ['cwhms', [...COMMITS, 'applypatch-msg', 'pre-applypatch', 'post-applypatch']],
  apply: ['cwhm'],
  archive: ['wn'],
  bisect: ['cwh', ['post-checkout']],
  branch: ['h'],
  checkout: ['cwhmi', ['post-checkout']],
  'check-ignore': [''],
  'cherry-pick': ['cwhmes', COMMITS],
  clean: [''],
  clone: [''],
  commit: ['chesti', COMMITS],
  config: [''],
  'diff-files': ['cdD'],
  'diff-index': ['cdD'],
  'diff-tree': ['dD'],
  difftool: ['cdDx'],
  fetch: ['hng', ['pre-auto-gc']],
  'for-each-ref': ['s'],
  'format-patch': ['dD'],
  gc: ['hg', ['pre-auto-gc']],
  init: [''],
  'ls-remote': ['n'],
  maintenance: ['hng', ['pre-auto-gc']],
  merge: ['cwhmes', [...COMMITS, 'pre-merge-commit', 'post-merge']],
  'merge-base': [''],
  mv: ['ch'],
  notes: ['he'],
  pull: ['cwhmesnu', [...COMMITS, 'pre-merge-commit', 'post-merge', 'pre-rebase', 'post-checkout']],
  push: ['hns', ['pre-push']],
  rebase: ['cwhmes', [...COMMITS, 'pre-rebase', 'post-checkout']],
  remote: ['hn'],
  reset: ['cwhi'],
  restore: ['cwhmi', ['post-checkout']],
  revert: ['cwhmes', COMMITS],
  rm: ['ch'],
  'show-ref': [''],
  stash: ['cwhmi'],
  submodule: ['cwhnu', ['post-checkout', 'post-merge']],
  switch: ['cwhm', ['post-checkout']],
  'symbolic-ref': ['h'],
  tag: ['hes'],
  'update-index': ['ch'],
  'update-ref': ['h'],
  worktree: ['cwh', ['post-checkout']],
};
const has = (rest: string[], re: RegExp): boolean => rest.some((a) => re.test(a));

/** The kinds a command that only reads may start; null: not one of those */
function readsStart(sub: string, rest: string[]): string | null {
  if (sub === 'help' || rest.includes('--help')) return 'b';
  const patch = has(rest, /^(-p|-u|--patch.*|-U.*|--unified.*|--cc|-c|-[GSL].*)$/);
  const list = !patch && has(rest, /^(--stat.*|--shortstat|--numstat|--name-only|--name-status|--summary|--raw|--quiet|-s|--no-patch|--check|--dirstat.*|--compact-summary)$/);
  const plain = has(rest, /^--no-textconv$/) && has(rest, /^--no-ext-diff$/);
  // (a program that shows a diff by itself: git diff takes it by its own, the others when they are told)
  const own = has(rest, /^--ext-diff$/) ? 'D' : '';
  const diff = list || plain ? '' : 'd';
  if (sub === 'status') return 'ch';
  if (sub === 'diff') return `h${has(rest, /^--(cached|staged)$/) ? '' : 'c'}${diff && 'dD'}`;
  if (sub === 'show') return `s${diff}${own}`;
  if (sub === 'log') return `s${patch && !plain ? 'd' : ''}${own}`;
  if (sub === 'stash') return rest[0] === 'show' ? 'sdD' : 's';
  if (sub === 'blame') return 'cd';
  if (sub === 'ls-files') return has(rest, /^(-[a-z]*m[a-z]*|--modified)$/) ? 'c' : '';
  if (sub === 'describe') return has(rest, /^--(dirty|broken)/) ? 'ch' : '';
  if (sub === 'remote') return rest.includes('show') && !rest.includes('-n') ? 'n' : '';
  if (sub === 'cat-file' || sub === 'grep') return `${has(rest, /^--filters/) ? 'w' : ''}${has(rest, /^--textconv/) ? 'd' : ''}`;
  if (['shortlog', 'rev-list', 'reflog', 'branch', 'tag'].includes(sub)) return 's';
  return ['rev-parse', 'ls-tree', 'config', 'count-objects', 'worktree', 'version'].includes(sub) ? '' : null;
}

const LOOK_INSIDE = ['status', 'diff', 'describe', 'commit', 'add', 'submodule', 'pull', 'checkout', 'switch', 'reset', 'restore', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'mv', 'rm', 'stash'];
/** Kinds that go down into the submodules with these commands (a diff only where it shows what is in them) */
const inSubmodules = (sub: string, rest: string[], found: Named[]): string =>
  `${LOOK_INSIDE.includes(sub) ? 'cwh' : ''}${['fetch', 'pull', 'push', 'submodule'].includes(sub) ? 'hn' : ''}${has(rest, /^--submodule/) || found.some((e) => e.key === 'diff.submodule') ? 'cdD' : ''}`;

export interface GitCommand {
  sub: string;
  rest: string[];
  /** It only reads */
  reads: boolean;
}

/**
 * The settings that keep the programs from starting that an answer does not depend on: for a line that only reads (`reads`)
 * the file monitor, the hooks that hear of a refreshed index and what checks a signature; for any other the file
 * monitor. None in a repository that names nothing of its own, whose git runs as it always did.
 */
export function quieted(repo: Repo, reads: boolean): Setting[] {
  const all = [repo, ...repo.inside.map((i) => i.repo)];
  const out: Setting[] = repo.more || all.some((r) => monitors(r.found).length) ? [['core.fsmonitor', 'false']] : [];
  if (reads) {
    if (all.some((r) => r.hooks?.names.includes('post-index-change'))) out.push(['core.hooksPath', '/dev/null']);
    for (const r of all) if (r.found.some((e) => e.theirs && e.key.startsWith('hook.'))) out.push(...hooksOff(r.found));
    for (const e of repo.found) if (e.theirs && e.key.endsWith('.program') && isKind(e, 's')) out.push([e.key, users(repo.found, e.key) ?? (e.key.includes('x509') ? 'gpgsm' : e.key.includes('ssh') ? 'ssh-keygen' : 'gpg')]);
  }
  return out;
}

const monitors = (found: Named[]): Named[] => found.filter((e) => e.theirs && e.key === 'core.fsmonitor' && !isSwitch(e.value));
const isKind = (e: Named, does: string): boolean => KINDS.some((k) => [...k.does].some((d) => does.includes(d)) && k.key.test(e.key) && !k.fine?.test(e.value) && !HARMLESS.test(e.value));

/**
 * The programs a git command of the agent's starts because the repository names them, `quieted` left out where that
 * reaches git (`env`). `lineReads`: the whole line only reads. `terminal`: a tab of the user's, where git also starts a pager.
 */
export function startedBy(c: GitCommand, repo: Repo, o: { env: boolean; lineReads: boolean; terminal?: boolean }, depth = 0): Started[] {
  const env = o.env && repo.takesEnv;
  const quiet = env && o.lineReads;
  const { sub, rest, reads } = c;
  const alias = reads || STARTS[sub] ? undefined : repo.found.filter((e) => e.key === `alias.${sub.toLowerCase()}`).pop();
  if (alias) {
    const w = alias.value.trim().split(/\s+/);
    const at = w.findIndex((x) => !x.startsWith('-'));
    if (alias.value.trim().startsWith('!') || at !== 0) return alias.theirs ? [{ key: alias.key, program: alias.value.trim().replace(/^!/, '') }] : [];
    if (depth < 5) return startedBy({ sub: w[0], rest: [...w.slice(1), ...rest], reads: false }, repo, o, depth + 1);
  }
  const only = reads || !STARTS[sub] ? readsStart(sub, rest) : null;
  const [changes, hooks = []] = STARTS[sub] ?? ['cwdDmnespbtiugxh', only === null ? null : []];
  let does = only ?? changes;
  // An editor only for a message that is not given, a signature only when one is made, a patch picked by hand
  if (!reads && has(rest, /^(-[a-zA-Z]*[mFC].*|--(message|file|no-edit|reuse-message|fixup).*)$/)) does = does.replace('e', '');
  if (!reads && STARTS[sub] && !has(rest, /^(-S.*|--gpg-sign.*|--signed.*|-s|-u|--sign)$/) && !repo.found.some((e) => /^(commit|tag|push)\.gpgsign$/.test(e.key) && !/^(false|no|off|0)$/i.test(e.value))) does = does.replace('s', '');
  if (has(rest, /^(--edit-description|--edit|-e)$/)) does += 'e';
  if (STARTS[sub] && !has(rest, /^(-[a-z]*[pi][a-z]*|--patch|--interactive)$/)) does = does.replace('i', '');
  if (STARTS[sub] && !has(rest, /^--trailer/)) does = does.replace('t', '');
  if (o.terminal) does += 'p';
  const out: Started[] = [];
  const add = (r: Repo, kinds: string, inside?: string) => {
    // A partial clone fetches what it is missing, whatever the command
    if (r.found.some((e) => e.key === 'extensions.partialclone' || (/^remote\.[^]+\.promisor$/.test(e.key) && !/^false$/i.test(e.value)))) kinds += 'n';
    // (and git-lfs the files it writes)
    if (kinds.includes('w') && r.found.some((e) => e.key.startsWith('filter.lfs.'))) kinds += 'n';
    if (!env) for (const e of monitors(r.found)) out.push({ key: e.key, program: e.value, inside });
    for (const e of r.found) if (e.theirs && isKind(e, quiet ? kinds.replace('s', '') : kinds)) out.push({ key: e.key, program: e.value, inside });
    if (!kinds.includes('h') || quiet) return;
    const heard = (event: string) => event === 'post-index-change' || (!reads && (event === 'reference-transaction' || !hooks || hooks.includes(event)));
    if (r.hooks?.names.some(heard)) out.push({ key: 'hooks', program: r.hooks.dir, inside });
    for (const name of names(r.found.filter((e) => e.theirs), 'hook')) {
      const of = (key: string) => r.found.filter((e) => e.key === `hook.${name}.${key}`).map((e) => e.value);
      const program = of('command').pop();
      if (program && (!of('event').length || of('event').some(heard))) out.push({ key: `hook.${name}.command`, program, inside });
    }
  };
  add(repo, does);
  const down = reads && sub === 'stash' ? '' : inSubmodules(sub, rest, repo.found);
  if (down) for (const i of repo.inside) add(i.repo, down, i.path);
  return out;
}
