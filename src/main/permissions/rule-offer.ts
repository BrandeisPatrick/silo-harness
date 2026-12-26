// What a card may offer to allow for good: `npm test`, not all of npm. For a program whose first words say what it does
// (npm, git, docker, kubectl …) those words; for one that runs whatever it is given (node, python, bash, npx …) the script
// or package by name; for any other the program, as ever. Where the words do not say it (docker run, an option nobody
// here knows, another folder), exactly this command; where the text of a program stands in the line (python -c), nothing.
//
// The rule such an answer saves covers a command that would get the same offer, and no other: `npm test` neither
// `npm test --prefix ../other` nor `make test` a `make test deploy`. docs/reference.md#what-a-card-offers lists the programs.

import path from 'node:path';
import { insideCwd, lineFolders, reallyInside } from './paths';
import { isReadOnlyCommand, readsUnknown } from './read-only';
import { allSimpleCommands } from './shell-line';
import { ASSIGNMENT, commandShape, LEADERS, words, WRAPPERS } from './shell-words';

interface Program {
  /**
   * What names what it does. `sub`: a sub-command; `all`: every target (make a b); `path`: the words before the first that
   * is no plain name (gcloud compute instances list); `script`: the file it runs; `starts`: a command the reader of the
   * line lists by itself (xargs rm); `command`: one it does not
   */
  by: 'sub' | 'all' | 'path' | 'script' | 'starts' | 'command';
  /** Options before those words: ones that stand alone, ones with a value. With any other only the exact command is offered */
  flags?: RegExp;
  values?: RegExp;
  /** The text of a program follows (node -e), or its input is one: no wider answer */
  text?: RegExp;
  /** Sub-commands named with the word after them (npm run build), '*' for all; and which program's words follow (docker compose up) */
  two?: string;
  as?: Record<string, string>;
  /** Sub-commands that start another program, whose own words count too (uv run pytest, npm exec eslint) */
  runs?: string;
  /** Sub-commands of which only the exact command is offered: they run what they are given, or reach anything */
  exact?: string;
  /** Options that take it to another folder, project or account, or make it run something: only the exact command */
  moves?: RegExp;
  /** The same for one sub-command alone */
  closer?: Record<string, RegExp>;
  /** Words between the program and what it is told: yarn workspace <name> build */
  skip?: number;
}

const PACKAGES = { flags: /^(-s|--silent|--quiet|-q|-y|--yes|--no-install|--prefer-offline|--offline|-r|--recursive|-w|--workspace-root|--workspaces|--if-present|--bun|--color|--no-color)$/ };
const NPM: Program = { by: 'sub', ...PACKAGES, flags: /^(-s|--silent|--quiet|-q|--workspaces|--if-present|--color|--no-color)$/, values: /^(--prefix|-w|--workspace)$/, two: 'run run-script', runs: 'exec x', exact: 'config set', moves: /^(--prefix|-C|--script-shell|--node-options|--registry|--userconfig|--globalconfig)$/, text: /^(-c|--call)$/ };
const DOCKER: Program = {
  by: 'sub', flags: /^(-D|--debug)$/, values: /^(-H|--host|-c|--context|--config)$/,
  two: 'container image volume network system buildx builder manifest plugin service stack swarm node secret', as: { compose: 'docker-compose' },
  exact: 'run exec context config', closer: { container: /^(run|exec)$/, rm: /^(--force|-[a-zA-Z]*f[a-zA-Z]*)$/ },
};
const COMPOSE: Program = { by: 'sub', flags: /^(--compatibility|--progress=\w+)$/, values: /^(-f|--file|-p|--project-name|--profile|--env-file|--project-directory)$/, exact: 'run exec' };
const MAKE: Program = { by: 'all', flags: /^(-j\d*|--jobs(=\d+)?|-s|--silent|--quiet|-k|--keep-going|-B|--always-make|-n|--dry-run|-w|--no-print-directory)$/ };
const GRADLE: Program = { by: 'all', values: /^(--tests|-x|--exclude-task)$/, flags: /^(-q|--quiet|-i|--info|-s|--stacktrace|--no-daemon|--daemon|--offline|--parallel|--build-cache|--no-build-cache|--rerun-tasks|--continue)$/ };
const MAVEN: Program = { by: 'all', flags: /^(-q|--quiet|-B|--batch-mode|-ntp|--no-transfer-progress|-o|--offline|-U|-e|-T\S+)$/ };
const TERRAFORM: Program = { by: 'sub', values: /^-chdir$/, two: 'state workspace providers' };
const NODE: Program = { by: 'script', text: /^(-$|-e|-p|-pe|--eval|--print)/, flags: /^(--test|--watch|--no-warnings|--enable-source-maps|--trace-\S+|--inspect(-brk)?|--max-old-space-size=\d+|--experimental-(strip|transform)-types|--env-file(-if-exists)?=\S+)$/ };
const PYTHON: Program = { by: 'script', text: /^(-$|-[a-zA-Z]*c)/, flags: /^-[uBOsSIEq]+$/, as: { '-m': 'python -m' } };
const SHELL: Program = { by: 'script', text: /^(-$|-[a-zA-Z]*[cs])/, flags: /^(-[aefhnuvx]+|-l|--login|--posix)$/ };
const PACKAGE: Program = { by: 'command', flags: PACKAGES.flags, text: /^(-c|--call|--shell-mode)$/, runs: '' };

const PROGRAMS: Record<string, Program> = {
  npm: NPM,
  pnpm: { ...NPM, flags: PACKAGES.flags, values: /^(-C|--dir|--filter|-F)$/, runs: 'exec dlx', moves: /^(-C|--dir|--script-shell|--config\.\S+|--registry)$/ },
  yarn: { ...NPM, values: /^--cwd$/, two: 'run workspaces', runs: 'exec dlx', as: { workspace: 'yarn workspace', node: 'node' }, moves: /^(--cwd|--registry)$/ },
  bun: { ...NPM, flags: /^(--watch|--hot|--bun|--silent|-b)$/, values: /^(--cwd|--filter)$/, runs: 'x', exact: '', moves: /^(--cwd|--preload|-r|--config)$/, text: /^(-$|-e|-p|--eval|--print)/ },
  npx: PACKAGE, pnpx: PACKAGE, bunx: PACKAGE, uvx: PACKAGE,
  uv: { by: 'sub', flags: /^(-q|--quiet|--offline|--no-progress)$/, values: /^(--directory|--project)$/, two: 'pip tool python cache self', runs: 'run', moves: /^(--directory|--project)$/, closer: { tool: /^run$/ } },
  pip: { by: 'sub', flags: /^(-q|--quiet|--disable-pip-version-check)$/, exact: 'config', moves: /^(--target|-t|--prefix|--root)$/ },
  poetry: { by: 'sub', flags: /^(-q|--quiet|-n|--no-interaction)$/, runs: 'run', two: 'self env cache source', exact: 'config', moves: /^(-C|--directory|-P|--project)$/ },
  pipenv: { by: 'sub', runs: 'run' },
  bundle: { by: 'sub', runs: 'exec', exact: 'config' },
  gem: { by: 'sub', exact: 'exec' },
  brew: { by: 'sub', flags: /^(-q|--quiet|-v|--verbose)$/, two: 'services bundle', exact: 'sh ruby', closer: { bundle: /^exec$/ } },
  apt: { by: 'sub', flags: /^(-y|--yes|-q|-qq)$/ }, 'apt-get': { by: 'sub', flags: /^(-y|--yes|-q|-qq)$/ },
  git: {
    by: 'sub', flags: /^(--no-pager|-P|-p|--paginate|--no-optional-locks|--literal-pathspecs|--no-replace-objects)$/, values: /^(-C|--git-dir|--work-tree|--namespace)$/,
    two: 'remote stash worktree submodule notes lfs reflog maintenance sparse-checkout flow', exact: 'config filter-branch bisect difftool mergetool',
    moves: /^(--upload-pack|--receive-pack|--exec)$/, closer: { submodule: /^foreach$/, rebase: /^-x/, push: /^(-f|--force\S*|--mirror|--delete|-d|\+\S+|:\S+)$/, clone: /^(-u|-c|--config|--template)$/ },
  },
  gh: {
    by: 'sub', two: 'pr issue repo run workflow release gist label project ruleset search secret variable cache codespace auth org gpg-key ssh-key',
    exact: 'api alias extension config', moves: /^(-R|--repo|--hostname)$/,
  },
  cargo: { by: 'sub', flags: /^(\+[\w.-]+|-q|--quiet|-v|--verbose|--locked|--offline|--frozen)$/, moves: /^(--manifest-path|--config|-C|-Z)$/ },
  go: { by: 'sub', two: 'mod work run tool', exact: 'env', moves: /^--?(C|exec|toolexec|vettool|overlay|modfile)$/ },
  docker: DOCKER, podman: DOCKER, 'docker-compose': COMPOSE,
  kubectl: {
    by: 'sub', values: /^(--context|--kubeconfig|-n|--namespace|--cluster)$/, two: 'config rollout set create auth top certificate plugin get describe delete edit patch scale label annotate',
    exact: 'exec run debug attach cp', moves: /^(--context|--kubeconfig|--cluster|-s|--server|--as|-n|--namespace)$/,
  },
  helm: { by: 'sub', values: /^(--kube-context|--kubeconfig|-n|--namespace)$/, two: 'repo plugin dependency registry get show', moves: /^(--kube-context|--kubeconfig|--post-renderer|-n|--namespace)$/ },
  terraform: TERRAFORM, tofu: TERRAFORM,
  make: MAKE, gmake: MAKE, ninja: MAKE, just: MAKE, task: MAKE, rake: MAKE, turbo: MAKE, fastlane: MAKE,
  gradle: GRADLE, gradlew: GRADLE, mvn: MAVEN, mvnw: MAVEN,
  xcrun: { by: 'sub', two: 'simctl' }, coverage: { by: 'sub', two: 'run' },
  bazel: { by: 'sub', two: 'run' }, nx: { by: 'sub', two: 'run' },
  dotnet: { by: 'sub', two: 'tool nuget sln', exact: 'exec' },
  mix: { by: 'sub', exact: 'run' }, rails: { by: 'sub', exact: 'runner r console c' }, composer: { by: 'sub', two: 'run-script run', exact: 'config global exec' },
  swift: { by: 'sub', two: 'package' },
  aws: { by: 'sub', two: '*', values: /^(--profile|--region|--output)$/, flags: /^--no-cli-pager$/, exact: 'configure', moves: /^(--profile|--endpoint-url|--cli-input-\w+)$/ },
  gcloud: { by: 'path', values: /^(--project|--account|--configuration)$/, moves: /^(--project|--account|--configuration|--impersonate-service-account|--flags-file|--command)$/ },
  az: { by: 'path', moves: /^--subscription$/ }, flyctl: { by: 'path' }, fly: { by: 'path' }, heroku: { by: 'path', moves: /^(-a|--app|-r|--remote)$/ },
  vercel: { by: 'path', moves: /^(--cwd|--token|-S|--scope)$/ }, netlify: { by: 'path' }, wrangler: { by: 'path' }, firebase: { by: 'path', moves: /^(-P|--project)$/ }, pulumi: { by: 'path', moves: /^(-C|--cwd|-s|--stack)$/ },

  node: NODE, tsx: { ...NODE, as: { watch: 'node' } }, 'ts-node': NODE,
  deno: { by: 'sub', runs: 'run', two: 'task', text: /^(-$|eval$|repl$)/ },
  python: PYTHON, python3: PYTHON,
  sh: SHELL, bash: SHELL, zsh: SHELL, dash: SHELL, ksh: SHELL, fish: SHELL, source: { by: 'script' }, '.': { by: 'script' },
  perl: { by: 'script', text: /^(-$|-[a-zA-Z0-9]*[eEnp])/, flags: /^-[wTt]+$/ }, ruby: { by: 'script', text: /^(-$|-[a-zA-Z0-9]*[enp])/, flags: /^-w$/ },
  php: { by: 'script', text: /^(-$|-[rBRE]|--run)/ }, osascript: { by: 'script', text: /^(-$|-e)/ },
  // (their first word is a program itself; one that only reads never gets here)
  awk: { by: 'script', text: /^/ }, gawk: { by: 'script', text: /^/ }, mawk: { by: 'script', text: /^/ }, eval: { by: 'script', text: /^/ },
  xargs: { by: 'starts' }, timeout: { by: 'starts' }, gtimeout: { by: 'starts' },
  // What changes what the rest of the line runs, or runs what follows in a way the reader does not list
  ...Object.fromEntries('export alias declare typeset set setopt shopt trap function watch parallel nodemon concurrently cross-env dotenv direnv op aws-vault doppler hyperfine strace stdbuf setsid script flock chroot entr tmux screen vim nvim emacs timeit cProfile profile pdb trace runpy'.split(' ').map((p) => [p, { by: 'command' } satisfies Program])),
};
// Words that stand for a program's own table above
const INNER: Record<string, Program> = { ...PROGRAMS, 'yarn workspace': { ...NPM, skip: 1 }, 'python -m': { by: 'command', runs: '' } };

/** Loops and the like: they run nothing themselves, so a card does not name them */
const SYNTAX = new Set(['for', 'select', 'case', 'esac', 'done', 'fi']);
/** Where the system keeps its programs: /usr/bin/git is git, ./git is a file of the project's */
const SYSTEM_FOLDERS = new Set(['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/local/bin', '/opt/homebrew/bin']);
/** Variables that change how a program talks, not what it does: a rule for `npm test` covers `CI=1 npm test` */
const HARMLESS = /^(CI|NODE_ENV|DEBUG|PORT|TZ|TERM|COLORTERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|CLICOLOR(_FORCE)?|LANG|LANGUAGE|LC_[A-Z]+|RUST_BACKTRACE|RUST_LOG|GOOS|GOARCH|CGO_ENABLED|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE)$/;
/** Ones every shell has, or that a program loads code by: set on their own (PATH=./x; npm test) they change all that follows */
const TURNS = /^(PATH|HOME|SHELL|ENV|BASH\w*|ZDOTDIR|IFS|CDPATH|FPATH|OLDPWD|PWD|TMPDIR|PS4|EDITOR|VISUAL|PAGER|MAKEFLAGS|(LD|DYLD|NODE|NPM|npm|YARN|PNPM|BUN|PYTHON|PIP|UV|PERL5?|RUBY|GEM|BUNDLE|GIT|GH|JAVA|JDK|MAVEN|GRADLE|DOCKER|KUBE\w*|AWS|CLOUDSDK|GOOGLE|TF|CARGO|RUST\w*|GO)(_\w+|PATH|OPT|LIB|HOME|FLAGS|CONFIG|STARTUP)?|JAVA_TOOL_OPTIONS)$/;
/** A word that is the same with and without its quotes, and is no pattern of a rule's */
const PLAIN = /^[\w@%+=:,./~-]+$/;
const MAX_WORDS = 80;
const MAX_EXACT = 300;
const MAX_LABEL = 60;

/** `text`: the words the offer is about. `exact`: that command alone, not what begins with it */
export interface Offer {
  text: string;
  exact?: true;
}

const has = (list: string | undefined, word: string): boolean => !!list && list.split(' ').includes(word);
const optionName = (word: string): string => word.split('=')[0];

/** How many of the words name what it does; 'exact': only all of them do; null: no wider answer */
function reach(argv: string[], at: number, p: Program | undefined, simple: string): number | 'exact' | null {
  if (!p) return at + 1;
  if (p.by === 'starts') return allSimpleCommands(simple).length > 1 ? at + 1 : 'exact';
  let i = at + 1 + (p.skip ?? 0);
  const textAhead = () => p.by === 'script' && argv.slice(i).some((w) => p.text?.test(w));
  for (; argv[i]?.startsWith('-') || argv[i]?.startsWith('+'); i++) {
    if (p.text?.test(argv[i])) return null;
    if (p.as?.[argv[i]]) break;
    if (p.flags?.test(argv[i])) continue;
    if (!p.values?.test(optionName(argv[i]))) return textAhead() ? null : 'exact';
    if (!argv[i].includes('=')) i++;
  }
  const word = argv[i];
  // (a script is missing: it is read from what comes in)
  if (word === undefined) return p.by === 'script' && !argv.includes('--test') ? null : 'exact';
  if (p.text?.test(word)) return null;
  const moved = (from: number) => argv.slice(from).some((w) => p.moves?.test(optionName(w)) || (p.closer?.[word] && p.closer[word].test(w)));
  const n = named(argv, i, word, p, simple);
  return typeof n === 'number' && moved(n) ? 'exact' : n;
}

function named(argv: string[], i: number, word: string, p: Program, simple: string): number | 'exact' | null {
  const inner = (at: number): number | 'exact' | null => {
    if (argv[at] === '--') at++;
    if (argv[at] === undefined) return 'exact';
    if (argv[at].startsWith('-')) return p.text?.test(argv[at]) ? null : 'exact';
    return reach(argv, at, PROGRAMS[path.basename(argv[at])], simple);
  };
  if (p.runs === '') return inner(i);
  if (p.as?.[word]) return reach(argv, i, INNER[p.as[word]], simple);
  if (p.by === 'script') return i + 1;
  if (p.by === 'command' || has(p.exact, word)) return 'exact';
  if (p.by === 'all') {
    let last = i;
    for (let k = i; k < argv.length; k++) {
      if (argv[k].startsWith('-')) {
        if (p.values?.test(argv[k])) k++;
        else if (!p.flags?.test(argv[k])) return 'exact';
      } else if (argv[k].includes('=')) return 'exact';
      else last = k;
    }
    return last + 1;
  }
  if (p.by === 'path') {
    let k = i;
    while (/^[a-z][a-z0-9:-]*$/.test(argv[k] ?? '')) k++;
    return k > i ? k : 'exact';
  }
  if (has(p.runs, word)) return inner(i + 1);
  if (p.two === '*' || has(p.two, word)) {
    // (npm run --silent deploy: what follows the option may be the name, and git stash alone says nothing of git stash drop)
    const next = argv[i + 1];
    return next === undefined || next.startsWith('-') || p.closer?.[word]?.test(next) ? 'exact' : i + 2;
  }
  return i + 1;
}

/** Something stands before it: a variable, or env with an option */
const led = (simple: string): boolean => commandShape(simple).assigns || words(simple).includes('env');

/** The line sets a variable that may make every command after it another one */
export const turned = (parts: readonly string[]): boolean =>
  parts.some((s) => !commandShape(s).argv.length && words(s).some((w) => ASSIGNMENT.test(w) && TURNS.test(w.slice(0, w.search(/[[+=]/)))));

/** What stands before a command changes nothing about it: CI=1 npm test, not env -C ../other npm test */
export function plainVariables(simple: string): boolean {
  const first = commandShape(simple).argv[0];
  for (const w of words(simple)) {
    if (w === first) return true;
    if (ASSIGNMENT.test(w) ? !HARMLESS.test(w.slice(0, w.search(/[[+=]/))) : !LEADERS.has(w) && !WRAPPERS.has(w)) return false;
  }
  return false;
}

/** The command with the variables it is given, for a rule that names them too (Bash(API=x npm test)); null when words of it are no plain text */
export function wholeText(simple: string): string | null {
  const { argv, writes } = commandShape(simple);
  const all = led(simple) ? words(simple) : argv;
  const text = all.join(' ');
  return !writes.length && all.every((w) => PLAIN.test(w)) && text.length <= MAX_EXACT ? text : null;
}

/** What may be allowed of one command, or null: this time alone */
export function offerOf(simple: string): Offer | null {
  const { argv } = commandShape(simple);
  if (!argv.length) return null;
  const base = path.basename(argv[0]);
  const program = SYSTEM_FOLDERS.has(path.dirname(argv[0])) ? base : argv[0];
  if (program === 'cd' || program === 'pushd') return argv.length === 2 && PLAIN.test(argv[1]) && argv[1] !== '-' ? { text: `${program} ${argv[1]}` } : null;
  const n = reach(argv, 0, Object.hasOwn(PROGRAMS, base) ? PROGRAMS[base] : undefined, simple);
  if (n === null) return null;
  const lead = n === 'exact' ? [] : [program, ...argv.slice(1, n)];
  // (a variable nobody here knows may be what makes it run something else)
  if (n === 'exact' || (led(simple) && lead.length + (program.includes('/') ? 1 : 0) > 1 && !plainVariables(simple))) {
    const text = wholeText(simple);
    return text ? { text, exact: true } : null;
  }
  const text = lead.join(' ');
  return lead.every((w) => PLAIN.test(w)) && text.length <= MAX_WORDS ? { text } : null;
}

/** An offer as it is kept, for the session and in the project's saved rules: `npm test`, or `=docker run x` for exactly that */
export const offerKey = (o: Offer): string => (o.exact ? `=${o.text}` : o.text);

/** The rule an offer stands for, in the format of rules */
export const offerRule = (o: Offer): string => (o.exact ? `Bash(${o.text})` : `Bash(${o.text}:*)`);

/** True when the command's own words say what it does: nothing the program alone would open */
export const namesMore = (key: string): boolean => key.startsWith('=') || key.includes(' ');

/** Every `cd` of the line leads to a folder the session works in: what runs there is what would run here */
export function cdStays(line: string, cwd: string, folders: readonly string[] = []): boolean {
  const at = lineFolders(line, cwd);
  return !at.unknown && at.dirs.every((d) => insideCwd(d, cwd, folders) && reallyInside(d, cwd, folders));
}

/** What a part of a line needs no yes for: a variable, one that only reads, a `cd` that stays (`stays`, of the whole line) */
export const needsNone = (simple: string, line: string, stays: boolean): boolean => {
  const program = commandShape(simple).argv[0];
  return !program || (stays && program === 'cd') || (isReadOnlyCommand(simple) && !readsUnknown(line, simple));
};

/** What a card can offer for a whole line, each once; null: this time alone. `stays`: its `cd`s lead nowhere else */
export function offersFor(line: string, stays: boolean): Offer[] | null {
  const parts = allSimpleCommands(line);
  if (turned(parts)) return null;
  const asks = parts.filter((s) => !needsNone(s, line, stays));
  const out = new Map<string, Offer>();
  for (const simple of asks.length ? asks : parts.filter((s) => commandShape(s).argv.length)) {
    const o = offerOf(simple);
    if (!o) return null;
    out.set(offerKey(o), o);
  }
  return out.size ? [...out.values()] : null;
}

/** The offers in words, for "Allow … for this session": "npm test, tee", "exactly this command", "npm run build, mkdir and 3 more" */
export function offerWords(offers: readonly Offer[]): string {
  if (offers.length === 1 && offers[0].exact) return 'exactly this command';
  const named = offers.map((o) => o.text).filter((t) => !SYNTAX.has(t));
  let n = named.length;
  while (n > 1 && named.slice(0, n).join(', ').length > MAX_LABEL) n--;
  const text = named.slice(0, n).join(', ');
  if (!text) return 'this command';
  const first = text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text;
  return n < named.length ? `${first} and ${named.length - n} more` : first;
}
