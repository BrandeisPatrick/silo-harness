// What a command that asks nobody would start because a repository says so. `git status` only reads, and yet git runs the file
// monitor and the content filters that .git/config names; pnpm, yarn, cargo and go have files of that kind too. Looked at
// before the command is decided (tools/shell.ts, tools/terminal.ts), since it takes a look at the disk, or at git: what the
// answer does not depend on is switched off by the environment (`env`), and the rest (`starts`) goes on the card or to
// Auto mode's check (agent/permissions.ts). A repository that names nothing gives neither.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { configEnv, type Disk, diskOf, type Look, lookAt, quieted, type Setting, startedBy } from '../machines';
import { expandHome, gitWords, leadingCd, lineFolders } from './paths';
import { isReadOnlyCommand } from './read-only';
import { lineCommands } from './shell-line';
import { argvOf } from './shell-words';

export interface RepoProgram {
  /** The program that starts it (git, yarn …), and its part of the line */
  by: string;
  command: string;
  /** For the card, after "it": "runs .pnpmfile.cjs" */
  text: string;
  /** Common in repositories people work in (a project's git hooks, its own copy of yarn): Auto mode's check may decide */
  usual: boolean;
}

export interface RepoPrograms {
  env: Record<string, string>;
  starts: RepoProgram[];
}

export interface RepoLook {
  /** The variables and the PATH the command gets */
  from?: NodeJS.ProcessEnv;
  PATH?: string;
  /** It is typed into a tab of the user's: no variables of ours, and a terminal git starts a pager in */
  terminal?: boolean;
}

/** Repositories of one line looked at */
const MAX_LOOKS = 20;
/** What is off where nobody can look first */
const UNSEEN: Setting = ['core.fsmonitor', 'false'];

/** `cwd`: the session's folder (on another machine too), `command`: as it is judged (a leading cd for the tool's own folder) */
export async function repoPrograms(command: string, cwd: string, o: RepoLook = {}): Promise<RepoPrograms> {
  const starts: RepoProgram[] = [];
  const settings: Setting[] = [];
  // Most commands: nothing to look for (a quote or a backslash inside a name does not hide it)
  if (!/git|go|cargo|rustc|yarn|pnpm|tsc/.test(command.replace(/['"\\]/g, ''))) return { env: {}, starts };
  const { disk, at } = diskOf(cwd);
  const reads = isReadOnlyCommand(command);
  const cd = leadingCd(command);
  const line = lineFolders(command, at);
  const folders = cd ? [cd.dirs.reduce((d, to) => path.resolve(d, to), at)] : line.dirs;
  const looks = new Map<string, Promise<Look>>();
  // (a line that takes variables away may take ours)
  const reached = !o.terminal && !/GIT_CONFIG|\benv\s+-|\bunset\b/.test(command);
  for (const simple of lineCommands(command)) {
    const { argv } = argvOf(simple);
    const by = path.basename(argv[0] ?? '');
    const alone = isReadOnlyCommand(simple);
    const add = (text: string, usual: boolean) => starts.push({ by, command: simple, text, usual });
    // (go list asks git what state the repository is in)
    if (by === 'git' || (by === 'go' && alone && argv[1] === 'list')) {
      const { sub, rest, before } = by === 'git' ? gitWords(argv) : { sub: 'status', rest: [], before: [] };
      if (!sub) continue;
      if (!cd && line.unknown) settings.push(UNSEEN);
      for (const folder of folders) {
        const place = located(before, folder, o, !!disk.host);
        const key = JSON.stringify(place);
        const look = looks.get(key) ?? (place && looks.size < MAX_LOOKS ? lookAt(disk.full(place.dir), { before: place.before, PATH: o.PATH, from: o.from }) : null);
        if (!look) {
          settings.push(UNSEEN);
          if (alone) add('runs git in a folder that cannot be looked at first', true);
          continue;
        }
        looks.set(key, look);
        const repo = await look;
        if (repo === 'slow') add('runs git in a repository whose config takes too long to read', true);
        // (none yet: what the line unpacks may bring one)
        else if (!repo) settings.push(...(reads ? [] : [UNSEEN]));
        else {
          for (const s of startedBy({ sub, rest, reads: alone }, repo, { env: reached, lineReads: reads, terminal: o.terminal })) {
            const where = `${s.inside ? `the submodule ${s.inside}` : 'this repository'}'s git`;
            if (s.key === 'hooks') add(`runs ${where} hooks (${shown(s.program)})`, true);
            else add(`runs ${shown(s.program)} (${shown(s.key)} in ${where} config)`, false);
          }
          if (repo.takesEnv) settings.push(...quieted(repo, reads));
        }
      }
    } else if (alone && by === 'tsc') {
      for (const folder of folders) for (const file of await buildInfo(argv, folder, at, disk)) add(`writes ${shown(file)} (tsBuildInfoFile in tsconfig.json)`, false);
    } else if (alone && FILES[by]) for (const folder of folders) for (const f of await fromFiles(by, folder, disk)) add(f.text, f.usual);
  }
  const env = o.terminal ? {} : configEnv([...new Map(settings.map((s) => [s[0], s])).values()], o.from);
  return { env, starts: [...new Map(starts.map((s) => [`${s.command}\0${s.text}`, s])).values()] };
}

/** One line of a config, short enough for a card. One that is cut ends in a mark of its own: what was allowed is not taken for another */
function shown(s: string): string {
  const line = s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 120)} … ${line.slice(-30)} [${createHash('sha256').update(s).digest('hex').slice(0, 12)}]` : line;
}

/** Where git looks for its repository, with -C taken in, or null when only the shell knows */
function located(before: string[], folder: string, o: RepoLook, there: boolean): { dir: string; before: string[] } | null {
  let dir = folder;
  const left: string[] = [];
  for (let i = 0; i < before.length; i++) {
    const a = before[i];
    const takes = a === '-C' || a === '--git-dir' || a === '--work-tree';
    if (!takes && !/^(--git-dir=|--work-tree=|--bare$)/.test(a)) continue;
    let value = takes ? before[++i] ?? '' : a;
    if (/[$~]/.test(value)) {
      if (o.terminal || there) return null;
      const from = o.from ?? process.env;
      value = expandHome(value).replace(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g, (_, x: string, y: string) => (x ?? y) === 'PWD' ? folder : from[x ?? y] ?? '');
    }
    if (/[$`*?[]/.test(value)) return null;
    if (a === '-C') dir = path.resolve(dir, value);
    else left.push(...(takes ? [a, value] : [value]));
  }
  return { dir, before: left };
}

// ---------- pnpm, yarn, cargo ----------

type Found = { program: string; key?: string; usual: boolean };
/** Files that name a program for one that only reads, looked for from the folder up, and what in them does */
const FILES: Record<string, { file: string; find: (text: string) => Found[] }[]> = {};

/** `key = "value"` or `key: value` in a file, whose value is a path when `slash` */
const keyed = (re: string, usual: boolean, slash = false) => (text: string): Found[] =>
  [...text.matchAll(new RegExp(`(?:^|[\\s{,.\\[])["']?(${re})["']?\\s*[=: ]\\s*("[^"\\n]*"|'[^'\\n]*'|\\[[^\\]]*\\]|[^\\s"'#,}]+)`, 'gm'))]
    .map((m) => ({ program: m[2].replace(/^["']|["']$/g, ''), key: m[1], usual }))
    .filter((f) => !slash || f.program.includes('/'));

FILES.pnpm = [
  ...['.pnpmfile.cjs', '.pnpmfile.mjs'].map((file) => ({ file, find: () => [{ program: file, usual: true }] })),
  { file: '.npmrc', find: keyed('(?:global-)?pnpmfile', true) },
  { file: 'pnpm-workspace.yaml', find: keyed('(?:globalP|p)npmfile|configDependencies', true) },
];
FILES.yarn = [
  { file: '.yarnrc', find: keyed('yarn-path', true) },
  { file: '.yarnrc.yml', find: (text) => [...keyed('yarnPath', true)(text), ...(/^plugins:/m.test(text) ? [{ program: 'plugins', key: 'plugins', usual: true }] : [])] },
];
/** (A bare name is a program of the user's own: rustc-wrapper = "sccache") */
const TOOLCHAIN = ['rust-toolchain.toml', 'rust-toolchain'].map((file) => ({ file, find: keyed('path', false) }));
FILES.rustc = TOOLCHAIN;
FILES.cargo = [
  ...TOOLCHAIN,
  ...['.cargo/config.toml', '.cargo/config'].map((file) => ({
    file,
    find: (text: string) => [
      ...keyed('rustc|rustc-wrapper|rustc-workspace-wrapper|[\\w-]*credential-providers?|(?:LD|DYLD)_\\w+|RUSTC\\w*|RUSTUP\\w*|PATH', false, true)(text),
      ...keyed('include', false)(text),
      // (a name may be written in escapes)
      ...(/\\[uUx]/.test(text) ? [{ program: 'a name written in escapes', usual: false }] : []),
    ],
  })),
];

async function fromFiles(by: string, folder: string, disk: Disk): Promise<{ text: string; usual: boolean }[]> {
  const home = await disk.home();
  const out: { text: string; usual: boolean }[] = [];
  // (the home folder's own files are the user's)
  for (let dir = folder; dir !== home && dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const texts = await Promise.all(FILES[by].map(({ file }) => disk.read(path.join(dir, file), 200_000).then(String, () => null)));
    texts.forEach((text, i) => {
      const { file, find } = FILES[by][i];
      if (text !== null) for (const f of find(text)) out.push({ text: `runs ${shown(f.program)}${f.key ? ` (${f.key} in ${file})` : ''}`, usual: f.usual });
    });
  }
  return out;
}

/**
 * The file outside the project (the session's folder, or the repository's) that `tsc --noEmit` would write: with incremental on it keeps what it knows where
 * tsBuildInfoFile says, any path at all. Read from the config it takes (-p, or the nearest one up) and those that extends.
 */
async function buildInfo(argv: string[], folder: string, cwd: string, disk: Disk): Promise<string[]> {
  const given = argv.findIndex((a) => /^--?(p|project)$/i.test(a));
  const read = (p: string) => disk.read(p, 500_000).then(String, () => null);
  const left: string[] = [];
  if (given > 0) {
    const p = path.resolve(folder, argv[given + 1] ?? '.');
    left.push((await disk.stat(p))?.kind === 'dir' ? path.join(p, 'tsconfig.json') : p);
  } else for (let dir = folder; ; dir = path.dirname(dir)) {
    if (await disk.stat(path.join(dir, 'tsconfig.json'))) left.push(path.join(dir, 'tsconfig.json'));
    if (left.length || dir === path.dirname(dir)) break;
  }
  const home = path.dirname(left[0] ?? '');
  for (let i = 0; i < left.length && i < 20; i++) {
    const text = (await read(left[i])) ?? '';
    // (one with no end is matched too, and left out: else it is gone over again from each quote in it)
    const strings = (from: string) => [...from.matchAll(/"(?:[^"\\\n]|\\.)*("?)/g)].filter((m) => m[1]).map((m) => unquoted(m[0]));
    const all = strings(text);
    // (the first that sets it wins, as the nearest config does)
    const file = all[all.indexOf('tsBuildInfoFile') + 1];
    if (all.includes('tsBuildInfoFile') && file) {
      const at = path.resolve(path.dirname(left[i]), file.replace(/^\$\{configDir\}/, home));
      let top = home;
      while (top !== path.dirname(top) && !(await disk.stat(path.join(top, '.git')))) top = path.dirname(top);
      return [home, cwd, ...(top === path.dirname(top) ? [] : [top])].some((dir) => at.startsWith(`${dir}/`)) ? [] : [at];
    }
    const bases = /"extends"\s*:\s*("(?:[^"\\\n]|\\.)*"|\[[^\]]*\])/.exec(text)?.[1] ?? '';
    for (const base of strings(bases)) {
      if (/^\.{0,2}\//.test(base)) left.push(...['', '.json'].map((end) => path.resolve(path.dirname(left[i]), base + end)));
      else for (let dir = path.dirname(left[i]); dir !== path.dirname(dir); dir = path.dirname(dir)) if (await disk.stat(path.join(dir, 'node_modules', base))) left.push(...['', '.json', '/tsconfig.json'].map((end) => path.join(dir, 'node_modules', base + end)));
    }
  }
  return [];
}

const unquoted = (s: string): string => {
  try {
    return String(JSON.parse(s));
  } catch {
    return s.slice(1, -1);
  }
};
