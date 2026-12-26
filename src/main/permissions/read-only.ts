import path from 'node:path';
import { isAwsRead } from './aws';
import { gitWords, leadingCd, lineFolders, searchWalk } from './paths';
import { kept, readLine, type Simple, splitCommands } from './shell-line';
import { spelledLine } from './shell-values';
import { ShellReader } from './shell-commands';
import { type Piece, type Place, trimmed } from './shell-quotes';
import { argvOf, lex, NULL_DEVICES, substitutions } from './shell-words';

const READ_ONLY_PROGRAMS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'ag', 'find', 'fd', 'pwd', 'which', 'whereis', 'type', 'echo', 'printf', 'tree', 'du', 'df', 'stat', 'file',
  'date', 'uname', 'sw_vers', 'hostname', 'whoami', 'id', 'true', 'false', 'test', '[', 'sort', 'uniq', 'cut', 'awk', 'tr', 'diff', 'cmp', 'md5', 'shasum', 'jq', 'yq',
  'basename', 'dirname', 'realpath', 'readlink', 'column', 'nl', 'bat', 'sed', 'git', 'npm', 'pnpm', 'yarn', 'node', 'python3', 'python', 'pip', 'pip3',
  'cargo', 'go', 'rustc', 'java', 'ruby', 'php', 'perl', 'swift', 'xcodebuild', 'cmake', 'tsc', 'mdfind',
  'comm', 'strings', 'xxd', 'unzip', 'tar',
]);
const GIT_READ_ONLY = new Set(['status', 'log', 'diff', 'show', 'blame', 'rev-parse', 'ls-files', 'ls-tree', 'describe', 'shortlog', 'reflog', 'cat-file', 'grep', 'remote', 'config', 'rev-list', 'count-objects', 'branch', 'tag', 'stash', 'worktree', 'help', 'version']);
const PKG_READ_ONLY = new Set(['ls', 'list', 'view', 'info', 'outdated', 'audit', 'why', 'explain', 'show', 'search', 'help', 'version', '-v', '--version', 'config']);
/** A package as the registry names it (name, @scope/name, name@version) or a field of it (dist.tarball): no URL, path or git spec */
const PKG_SPEC = /^(@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+(@[A-Za-z0-9._~^<>=*|-]*)?$/;
/** Git's global options that set config, or point it at other code or another repository */
const GIT_UNSAFE_GLOBAL = /^(-c|--config-env|--exec-path|--git-dir|--work-tree)(=|$)/;

/** A short-option cluster (-abc, not --long) that holds one of `letters` */
const shortHas = (a: string, letters: string): boolean => /^-[^-]/.test(a) && [...a.slice(1)].some((c) => letters.includes(c));
/** Options that are whole although a longer one starts with them (git diff --text, rev-list --filter) */
const WHOLE = new Set(['--text', '--filter', '--global']);
/** An option given as `--name` or `--name=value`, or cut short as GNU's programs, git and npm take it: --outp=x for --output */
const longIs = (a: string, ...names: string[]): boolean => {
  const given = a.split('=')[0];
  return given.length > 2 && given.startsWith('--') && names.some((n) => n === given || (n.startsWith(given) && !WHOLE.has(given)));
};

/** Where a [ ] of a pattern ends: [^]a], [[:alpha:]b]; at the end of the text when nothing closes it */
function afterSet(s: string, from: number): number {
  let i = from + 1;
  if (s[i] === '^') i++;
  if (s[i] === ']') i++;
  while (i < s.length && s[i] !== ']') {
    const end = s[i] === '[' && /[:.=]/.test(s[i + 1] ?? '') ? s.indexOf(']', i + 2) : i;
    if (end < 0) return s.length;
    i = end + 1;
  }
  return Math.min(i + 1, s.length);
}

/**
 * True when a sed script only prints or edits the stream: no w/W/e/r/R commands, no s///w or s///e flag. Anything it
 * cannot read is false.
 */
export function sedScriptReadOnly(script: string): boolean {
  const s = script;
  let i = 0;
  let unsure = false;
  // Skips a delimited part from i (at the delimiter) and returns the index after its closing delimiter. `pattern`: what
  // is in [ ] is no end of it, which not every sed reads alike
  const delimited = (from: number, delim: string, pattern = true): number => {
    let j = from + 1;
    while (j < s.length && s[j] !== delim) {
      if (pattern && s[j] === '[') {
        const from = j;
        j = afterSet(s, from);
        const set = s.slice(from, j);
        unsure ||= set.includes(delim) || set.includes('\n');
      } else j += s[j] === '\\' ? 2 : 1;
    }
    return j + 1;
  };
  while (i < s.length) {
    while (i < s.length && /[\s;{}!]/.test(s[i])) i++;
    if (i >= s.length) break;
    // addresses: 1, $, /re/, \cREc, ranges, steps
    while (i < s.length) {
      const c = s[i];
      if (/[0-9$,~+\s]/.test(c)) i++;
      else if (c === '/') i = delimited(i, '/');
      else if (c === '\\' && i + 1 < s.length) i = delimited(i + 1, s[i + 1]);
      else break;
      if (s[i] === 'I' || s[i] === 'M') i++;
    }
    while (i < s.length && /[\s!]/.test(s[i])) i++;
    const cmd = s[i];
    if (cmd === undefined) break;
    if (cmd === '{' || cmd === '}' || cmd === ';') {
      i++;
      continue;
    }
    if (cmd === 's' || cmd === 'y') {
      const delim = s[i + 1];
      if (!delim || delim === '\\' || delim === '\n') return false;
      i = delimited(i + 1, delim, cmd === 's') - 1;
      i = delimited(i, delim, false);
      if (cmd === 's') {
        const flags = /^[gpiImMe0-9w]*/.exec(s.slice(i))?.[0] ?? '';
        if (/[we]/.test(flags)) return false;
        i += flags.length;
      }
      continue;
    }
    if ('pPdDnNgGhHxlz=Fv'.includes(cmd)) {
      i++;
      continue;
    }
    if (cmd === 'q' || cmd === 'Q') {
      i++;
      while (i < s.length && /[0-9]/.test(s[i])) i++;
      continue;
    }
    if ('bt:T'.includes(cmd) || cmd === '#' || 'aic'.includes(cmd)) {
      // a label, a comment or text: to the end of the line (or the ; for a label)
      const stop = 'bt:T'.includes(cmd) ? /[;\n]/ : /\n/;
      i++;
      while (i < s.length && !stop.test(s[i])) i++;
      continue;
    }
    return false; // w W e r R, or something this does not know
  }
  return !unsure;
}

/** True when an awk program text only reads: no system(), pipes, output redirection or getline, no other file or extension, no function called by a name it makes up. */
export function awkTextReadOnly(text: string): boolean {
  return !/system|\||>|getline|@\s*(load|include)\b|@\s*\w+\s*\(/.test(text);
}

/** False when a read-only program's arguments make it write or run something. */
function readOnlyArgs(prog: string, argv: string[]): boolean {
  const args = argv.slice(1);
  const flags = args.filter((a) => a.startsWith('-'));
  const targets = args.filter((a) => !a.startsWith('-'));
  switch (prog) {
    case 'sed': {
      // (-l takes a number on Linux and none on a Mac, so that it does not show which word is the script)
      if (flags.some((f) => longIs(f, '--in-place', '--file', '--line-length') || shortHas(f, 'ifIl'))) return false;
      const scripts: string[] = [];
      let sawE = false;
      for (let i = 0; i < args.length; i++) {
        if (longIs(args[i], '--expression') || /^-[^-]*e$/.test(args[i]) || args[i] === '-e') {
          sawE = true;
          scripts.push(args[i].includes('=') ? args[i].slice(args[i].indexOf('=') + 1) : (args[++i] ?? ''));
        } else if (/^-[^-]*e./.test(args[i])) {
          sawE = true;
          scripts.push(args[i].slice(args[i].indexOf('e') + 1));
        }
      }
      if (!sawE) scripts.push(targets[0] ?? '');
      return scripts.every(sedScriptReadOnly);
    }
    case 'awk':
      // (after -F or -v the rest of the word is its value; gawk's -l, -o, -p, -d and -D load, write and debug)
      if (flags.some((f) => shortHas(f.replace(/^(-[^-Fv]*)[Fv].*/s, '$1'), 'fiElopdD') || longIs(f, '--file', '--include', '--exec', '--load', '--pretty-print', '--profile', '--dump-variables', '--debug'))) return false;
      return args.every(awkTextReadOnly);
    case 'sort':
      return !flags.some((f) => /^-[^-]*o/.test(f) || longIs(f, '--output', '--compress-program', '--files0-from'));
    // (a second name is where it writes to)
    case 'xxd':
      return !flags.some((f) => /r/.test(f)) && args.filter((a, i) => !a.startsWith('-') && !/^-(?:l|len|s|seek|skip|c|cols|g|groupsize|o|offset|n|name)$/.test(args[i - 1] ?? '')).length < 2;
    // What is in an archive, not the files out of it. One with a : is on another machine, and tar starts a shell there
    case 'unzip':
      return flags.length > 0 && flags.every((f) => /^-(?:[lv]|Z[12sml]?)$/.test(f)) && args[0] === flags[0];
    case 'tar':
      return /^-?[zjJvf]*t[zjJvf]*$/.test(args[0] ?? '') && flags.every((f) => /^-[tzjJvf]+$/.test(f)) && !targets.some((t) => t.includes(':'));
    // (a file that names the files it reads: nobody can tell which)
    case 'wc':
    case 'du':
      return !flags.some((f) => longIs(f, '--files0-from'));
    case 'tree':
      return !flags.some((f) => shortHas(f, 'oR'));
    case 'uniq': {
      let operands = 0;
      for (let i = 0; i < args.length; i++) {
        if (['-f', '-s', '-w'].includes(args[i])) i++;
        else if (!args[i].startsWith('-') || args[i] === '-') operands++;
      }
      return operands < 2;
    }
    case 'find':
      return !args.some((a) => ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(a));
    case 'fd':
      return !flags.some((f) => shortHas(f, 'xX') || longIs(f, '--exec', '--exec-batch'));
    case 'bat':
      return !flags.some((f) => longIs(f, '--pager')) && targets[0] !== 'cache';
    case 'ag':
      return !flags.some((f) => longIs(f, '--pager'));
    case 'yq':
      return !flags.some((f) => longIs(f, '--inplace', '--split-exp', '--split-exp-file', '--security-enable-system-operator') || shortHas(f, 'is'));
    case 'file':
      return !flags.some((f) => shortHas(f, 'Cf') || longIs(f, '--compile', '--files-from'));
    case 'hostname':
      return targets.length === 0;
    case 'mdfind':
      return !args.includes('-live');
    case 'rg':
      return !flags.some((f) => longIs(f, '--pre', '--pre-glob', '--hostname-bin'));
    case 'tsc':
      // (its options in any case, with one dash or two; @file holds more of them)
      if (!flags.includes('--noEmit') || args[args.indexOf('--noEmit') + 1] === 'false' || args.some((a) => a.startsWith('@'))) return false;
      return !flags.some((f) => ['generatetrace', 'generatecpuprofile', 'build', 'b', 'watch', 'w', 'init', 'tsbuildinfofile', 'outfile', 'outdir'].includes(f.replace(/^--?/, '').toLowerCase()));
    case 'git': {
      const { sub, rest, globals } = gitWords(argv);
      if (globals.some((g) => GIT_UNSAFE_GLOBAL.test(g))) return false;
      if (!GIT_READ_ONLY.has(sub)) return false;
      if (rest.some((a) => longIs(a, '--output', '--ext-diff', '--textconv', '--filters'))) return false;
      if (sub === 'grep' && rest.some((a) => longIs(a, '--open-files-in-pager') || /^-O/.test(a) || shortHas(a, 'O'))) return false;
      if (sub === 'help' && rest.some((a) => a === '-w' || longIs(a, '--web'))) return false;
      // creating, deleting, renaming; what it follows; its description, which opens the editor
      if (sub === 'branch' && rest.some((a) => /^-[a-zA-Z]*[dDmMcCu]/.test(a) || !a.startsWith('-') || longIs(a, '--set-upstream-to', '--unset-upstream', '--edit-description'))) return false;
      if (sub === 'tag' && rest.some((a) => !a.startsWith('-') || /^-[a-zA-Z]*[dfa]/.test(a))) return false;
      if (sub === 'stash' && rest[0] !== 'list' && rest[0] !== 'show') return false;
      if (sub === 'remote' && !['', 'show', 'get-url'].includes(rest.find((a) => !a.startsWith('-')) ?? '')) return false;
      if (sub === 'config' && !rest.some((a) => a === '--get' || a === '--list' || a === '-l' || a === '--get-all')) return false;
      if (sub === 'worktree' && rest[0] !== 'list') return false;
      // (reflog expire and reflog delete drop entries)
      if (sub === 'reflog' && rest.some((a) => a === 'expire' || a === 'delete')) return false;
      return true;
    }
    case 'npm':
    case 'pnpm':
    case 'yarn': {
      const sub = targets[0] ?? flags[0] ?? '';
      if (!PKG_READ_ONLY.has(sub)) return false;
      // Another registry, proxy, config file or shell: the request, and what runs, would no longer be the user's own
      if (flags.some((f) => longIs(f, '--registry', '--userconfig', '--globalconfig', '--proxy', '--https-proxy', '--noproxy', '--cafile', '--ca', '--script-shell', '--shell', '--node-options'))) return false;
      // …or the files that yarn and pnpm run would be those of another folder, or named here
      if (prog !== 'npm' && flags.some((f) => longIs(f, '--use-yarnrc', '--cwd', '--pnpmfile', '--global-pnpmfile', '--dir') || f.startsWith('--config.') || f === '-C')) return false;
      // view reads a package from the registry by name; a URL, a path or a git spec is fetched (and may be built)
      if (['view', 'info', 'show'].includes(sub) && !targets.slice(targets[0] === sub ? 1 : 0).every((t) => PKG_SPEC.test(t))) return false;
      if (sub === 'config') return ['get', 'list', 'ls'].includes(targets[1] ?? '');
      if (sub === 'audit') return !args.some((a) => a === 'fix' || a === '--fix');
      if (sub === 'version') return prog === 'npm' && args.length === 1;
      return true;
    }
    case 'pip':
    case 'pip3': {
      const sub = targets[0] ?? flags[0] ?? '';
      if (!['list', 'show', 'freeze', '--version', '-V', 'check'].includes(sub)) return false;
      // --log writes a file, --python runs another interpreter, the rest send the request somewhere else
      if (flags.some((f) => longIs(f, '--log', '--python', '--cache-dir', '--index-url', '--extra-index-url', '--proxy', '--find-links', '--trusted-host', '--cert', '--client-cert', '--keyring-provider'))) return false;
      // -i is --index-url; -f is --find-links everywhere but in `pip show`, where it lists the package's files
      return !flags.some((f) => shortHas(f, sub === 'show' ? 'i' : 'if'));
    }
    case 'cargo': {
      const sub = targets[0] ?? flags[0] ?? '';
      if (!['tree', 'metadata', 'version', '--version', '-V', 'search'].includes(sub)) return false;
      if (flags.some((f) => longIs(f, '--config'))) return false;
      return !(sub === 'search' && flags.some((f) => longIs(f, '--registry', '--index')));
    }
    case 'go': {
      const sub = targets[0] ?? flags[0] ?? '';
      if (!['version', 'env', 'list', 'doc'].includes(sub)) return false;
      // (Go's options take one dash or two)
      const given = (re: string) => args.some((a) => new RegExp(`^--?(${re})(=|$)`).test(a));
      if (sub === 'list') return !given('toolexec|exec|export|compiled|vettool|modfile|overlay') && !(given('mod') && !args.some((a) => /^--?mod=(readonly|vendor)$/.test(a)));
      return !(sub === 'env' && given('w|u')) && !(sub === 'doc' && given('http'));
    }
    case 'node':
    case 'python3':
    case 'python':
    case 'ruby':
    case 'php':
    case 'perl':
    case 'java':
    case 'swift':
    case 'rustc':
      return args.every((a) => /^(-v|--version|-V|-version)$/.test(a));
    case 'xcodebuild':
      return flags.includes('-list') || flags.includes('-version') || flags.includes('-showsdks');
    case 'cmake':
      return args.length === 1 && args[0] === '--version';
    default:
      return true;
  }
}

/**
 * True when every simple command in the line only reads (plan mode runs these without asking). False for any
 * substitution ($(…), backticks, <(…)), a redirection into a file, a leading VAR=value, a program outside the list,
 * a listed program with a flag that writes or runs something (sed -i, sort -o, git -c, rg --pre …), or an aws
 * command isAwsRead does not recognise. False as well for anything zsh could read differently from the lexers here
 * or expand into code or into other words (plainForShell), and for a wildcard that a file's name could turn into an
 * option or a second operand (namesStayNames). A line that starts with `cd <dir> &&` (leadingCd: one plain literal
 * folder, joined by && and | only) is judged by the rest, as if the shell had started in <dir>; the guard
 * (guardCommand) reads its paths at that folder, and asks "reads secrets" for a folder that is a secret path itself.
 * The whole line, the cd included, has to be plain for the shell first.
 */
export function isReadOnlyCommand(command: string): boolean {
  try {
    return onlyReads(command);
  } catch {
    // (what cannot be read is no plain read)
    return false;
  }
}

function onlyReads(command: string): boolean {
  const raw = trimmed(command);
  if (!raw) return false;
  if (!plainForShell(raw)) return false;
  const cd = leadingCd(raw);
  return readOnlyLine(cd ? cd.rest : raw);
}

/**
 * isReadOnlyCommand for a tool call. A leading cd is seen through only for bash, whose shell this app starts itself:
 * not interactive, with no cd search path (shell.ts), and back in its own folder on the next call. In a terminal tab
 * (terminal_run) a cd moves the user's own shell, which may search cdpath or run hooks on it, so that line keeps its
 * check. So does one that sets a variable there, which bash forgets.
 */
export function isReadOnlyCall(name: string, command: string): boolean {
  try {
    return name !== 'bash' ? !leadingCd(command) && onlyReads(command) : onlyReads(command) || readsWithItsOwn(command);
  } catch {
    return false;
  }
}

/** Variables that mean something to the shell itself, to what it starts or to how it finds it */
const SHELL_VARIABLE = /^(?:IFS|.*PATH|.*path|ENV|BASH.*|Z.*|PS\d|R?PROMPT.*|SPROMPT|.*NULLCMD|TMP.*|HOME|PWD|OLDPWD|HIST.*|hist.*|FIGNORE|GLOB.*|LC_.*|LANG.*|LD_.*|DYLD_.*|GIT_.*|[A-Z]*GID|E?UID|USERNAME|SHLVL|SECONDS|RANDOM|LINENO|OPT.*|WORDCHARS|KEYTIMEOUT|TMOUT|TRAP.*|POSTEDIT|DIRSTACK.*|FUNC.*|CHAR.*|psvar|argv|status|pipestatus|signals|options|.*aliases|functions.*|commands|builtins|modules|parameters|reswords|reply|REPLY|match|mbegin|mend|M(?:ATCH|BEGIN|END)|userdirs|nameddirs|widgets|keymaps|jobstates|jobdirs|jobtexts|history|historywords|watch|WATCH.*|LOG.*|TERM.*|COLUMNS|LINES|STTY|CPUTYPE|HOST|MACHTYPE|OSTYPE|VENDOR|ERRNO|PPID|CORRECT.*|READNULLCMD|SAVEHIST|LISTMAX|MAIL.*|REPORT.*)$/;
/** … and those that change what a program does, should they be exported already: on another machine nobody here can tell */
const PROGRAM_VARIABLE = /^(?:.*(?:OPTS?|OPTIONS|FLAGS|ARGS|PAGER|EDITOR|VISUAL|STARTUP|CONFIG|COMMAND|PRELOAD|PROXY|_proxy|SHELL|INPUTRC|WGETRC|NETRC|CURLRC|HOOK|URL|ENDPOINT|HOST|PROFILE)|(?:NODE|NPM|npm|PNPM|YARN|BUN|DENO|PYTHON|PIP|RUBY|GEM|BUNDLE|PERL|JAVA|JDK|CARGO|RUST|GO|PHP|COMPOSER|LUA|AWS|AZURE|GOOGLE|GCP|CLOUDSDK|KUBE|DOCKER|SSH|GPG|XDG|SILO|OPEN_HARNESS|CLAUDE|RIPGREP|GREP|LESS|AWK|JQ|LS|CC|CXX|SWIFT|XCODE|DEVELOPER)(?:_.*|[A-Z0-9]*))$/;
/** A value that is a plain word: nothing in it is put in or opened up */
const PLAIN_VALUE = /^(?:[\w@%+:,./-]*|'[\w@%+:,./ -]*'|"[\w@%+:,./ -]*")$/;

/**
 * True for a line that sets variables of its own to plain words and else only reads, with those words put in too:
 * F=src/a.ts; cat $F. One that is there for programs already would reach them, one of the shell's own changes how it reads.
 */
function readsWithItsOwn(command: string): boolean {
  const raw = trimmed(command);
  const { parts, unread } = readLine(raw);
  if (unread || !parts[0]?.assigns || !plainForShell(raw)) return false;
  const { ways } = spelledLine(raw);
  let reads = 0;
  for (const p of parts) {
    if (p.op && !['&&', ';', '\n', '|'].includes(p.op)) return false;
    if (p.assigns && !p.argv.length) {
      const plain = p.op !== '|' && p.lexed.words.length > 0 && p.lexed.raw.every((r) => {
        const [name, ...value] = r.split('=');
        return /^[A-Za-z_]\w*$/.test(name) && !SHELL_VARIABLE.test(name) && !PROGRAM_VARIABLE.test(name) && process.env[name] === undefined && PLAIN_VALUE.test(value.join('='));
      });
      if (!plain || p.lexed.writes.length) return false;
      continue;
    }
    const put = (ways.get(p.text) ?? []).map((w) => w.parts.map((c) => c.text));
    if (![p.text, ...put.flat()].every(isReadOnlyCommand) || put.some((w) => w.length !== 1)) return false;
    reads++;
  }
  return reads > 0;
}

/** Programs on the list that open none of the files their words may name */
const OPENS_NOTHING = new Set(['echo', 'printf', 'pwd', 'which', 'whereis', 'type', 'date', 'uname', 'sw_vers', 'hostname', 'whoami', 'id', 'true', 'false', 'test', '[', 'basename', 'dirname', 'tr', 'npm', 'pnpm', 'yarn', 'node', 'python3', 'python', 'pip', 'pip3', 'cargo', 'go', 'rustc', 'java', 'ruby', 'php', 'perl', 'swift', 'xcodebuild', 'cmake', 'mdfind', 'aws']);
/** … and those whose first word is a pattern or a program text, unless an option gave it */
const PATTERN_FIRST = new Set(['grep', 'rg', 'ag', 'fd', 'sed', 'awk', 'jq', 'yq']);

/**
 * True when a read in the line is of a file nobody can tell before it runs: cat "$X/notes" where the line does not set X
 * to something that can be read, or a name after a cd that cannot be followed. Such a read is no plain one: what the
 * guard would have said of the file, a key or another customer's folder, it cannot say. A variable the line sets, a
 * loop's too, is read with its values. `part`: only that command of the line.
 */
export function readsUnknown(line: string, part?: string): boolean {
  const found = unknownReads(line);
  return part === undefined ? found.size > 0 : found.has(part);
}

/** The commands of a line, by their text, that read a file nobody can tell */
const unknownReads = kept((line: string): Set<string> => {
  const lost = lineFolders(line, '/').unknown;
  const { ways } = spelledLine(line);
  const found = new Set<string>();
  for (const s of readLine(line).all) {
    if (found.has(s.text)) continue;
    const put = (ways.get(s.text) ?? []).flatMap((w) => w.parts);
    if ((put.length ? put : [s]).some((way) => opensUnknown(way, lost))) found.add(s.text);
  }
  return found;
});

/** `lost`: the line may be in a folder nobody can tell */
function opensUnknown({ text, argv, prog, lexed }: Simple, lost: boolean): boolean {
  const args = argv.slice(1);
  if (!READ_ONLY_PROGRAMS.has(prog)) return false;
  const written = writtenWords(text).filter((w) => w.open).map((w) => lex(w.text));
  const unknown = new Set(written.flatMap((w) => [...w.words, ...w.reads]).filter((w) => w.replace(/\$(?:HOME\b|\{HOME\})/g, '').includes('$')));
  if (lexed.reads.some((r) => unknown.has(r))) return true;
  if (OPENS_NOTHING.has(prog)) return false;
  let files = args;
  // (git reads what the repository holds, unless it is told where)
  if (prog === 'git') files = args.includes('--no-index') ? args : gitWords(argv).before.filter((_, i, all) => all[i - 1] === '-C');
  else if (prog === 'find') files = searchWalk(prog, args)?.roots ?? [];
  else if (PATTERN_FIRST.has(prog) && !args.some((a) => /^(-e|-f|--regexp|--file|--files|--expression|--from-file)(=|$)/.test(a))) files = args.filter((_, i) => i !== args.findIndex((a) => !a.startsWith('-')));
  // (head -n $N: a number)
  if (prog === 'head' || prog === 'tail') files = args.filter((_, i) => !/^-[nc]$/.test(args[i - 1] ?? ''));
  if (files.some((f) => unknown.has(f) && !/^-[^=/]*$/.test(f))) return true;
  const named = files.filter((f) => !f.startsWith('-'));
  return lost && prog !== 'git' && (named.length ? named.some((f) => !/^[/~$]/.test(f)) : ['ls', 'tree', 'du', 'find', 'fd', 'rg', 'ag'].includes(prog));
}

/** isReadOnlyCommand for a line as it is, a leading cd included (cd is not a read-only program) */
function readOnlyLine(raw: string): boolean {
  if (!plainForShell(raw)) return false;
  if (substitutions(raw).found) return false;
  const { parts, commands, unread } = readLine(raw);
  // (a command inside another: printf -v 'a[$(rm x)]')
  if (unread || commands.length !== parts.length) return false;
  for (const { text: simple, argv, assigns, lexed } of parts) {
    if (assigns) return false;
    if (lexed.writes.some((t) => !NULL_DEVICES.has(t))) return false;
    const prog = path.basename(argv[0] ?? '');
    if (!prog) continue;
    if (prog === 'aws') {
      if (!isAwsRead(simple)) return false;
      continue;
    }
    if (!READ_ONLY_PROGRAMS.has(prog)) return false;
    if (!namesStayNames(prog, simple)) return false;
    if (!readOnlyArgs(prog, argv)) return false;
  }
  return true;
}

/**
 * False when zsh, which runs the command, could read the line differently from the lexers here, or turn a word into
 * code or into other words. Outside single quotes, and not after a backslash:
 *  - a control character other than a tab or a new line;
 *  - a backtick, and a $ that starts anything but $NAME, ${NAME} or a positional or special parameter: so $(…),
 *    $((…)) and $[…] (arithmetic evaluates subscripts, which may hold a substitution inside quotes), ${…} with a flag,
 *    a default, an assignment or another expansion in it, $~x $=x $^x $+x (a value read again as a pattern or as
 *    words), $x[…], and $'…' / $"…" (quoted by other rules than '…' and "…");
 * and, outside double quotes as well:
 *  - ( or ): a glob qualifier runs code (ls *(e:'cmd':)), as do subshells, functions and =(…) <(…) >(…);
 *  - { or }, except a literal {word} with no comma and no .. (HEAD@{1}): brace expansion makes words, so
 *    sort {-o,out} f is sort -o out f;
 *  - # at the start of a word: a comment, in which the lexers would read a quote and zsh would not;
 *  - << that is not <<<: a here-document's body is expanded whatever quotes it holds.
 * False too for an unclosed quote and a trailing backslash.
 */
export function plainForShell(s: string): boolean {
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(s)) return false;
  let plain = true;
  new ShellReader(s).walk((p, place) => {
    plain &&= p.closed && plainPiece(s, p, place);
    return plain;
  });
  return plain;
}

/** The longest {word} that is looked at */
const LONG_BRACE = 200;

function plainPiece(s: string, p: Piece, place: Place): boolean {
  const written = s.slice(p.at, p.end);
  switch (p.kind) {
    case 'single':
      return true;
    case 'double':
      return written[0] === '"';
    case 'escape':
      return written.length === 2;
    case 'name':
      // ($~x: zsh takes the value for a pattern, and one like *(e:ls:) runs a command)
      return !/^.[~=^]/.test(written) && (s[p.end] !== '[' || !/^\$[A-Za-z_]/.test(written));
    case 'param':
      return /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(written);
    case 'sum':
      // Arithmetic on numbers alone ($((1 + 2))): no name in it, so nothing is looked up or evaluated twice
      return /^\$\(\([0-9\s+*/%()-]*\)\)$/.test(written);
    case 'text':
      // A $ starts an expansion this does not read, or stands for itself ("a$|b")
      if (written === '$') return !/['~=^+]/.test(s[p.end] ?? '');
      if (place !== 'code') return true;
      if (/[()]/.test(written)) return false;
      if (written === '{') return /^\{(?![^}]*\.\.)[A-Za-z0-9_^~./-]*\}/.test(s.slice(p.at, p.at + LONG_BRACE));
      if (written === '}') return /\{[A-Za-z0-9_^~./-]*$/.test(s.slice(Math.max(0, p.at - LONG_BRACE), p.at));
      if (written === '#') return p.at > 0 && !/[\s;|&]/.test(s[p.at - 1]);
      return !(written === '<' && s[p.end] === '<' && s[p.end + 1] !== '<' && s[p.at - 1] !== '<');
    default:
      return false;
  }
}

/** Programs no file name can turn against the user: none of their options writes a file or runs a program */
const NAME_SAFE_PROGRAMS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'echo', 'printf', 'stat', 'du', 'basename', 'dirname', 'realpath', 'readlink', 'md5', 'shasum', 'cmp', 'nl', 'column', 'cut', 'tr', 'grep', 'test', '[']);
/** Programs that read every word after `--` as a file or a pattern, never as an option */
const HONOURS_DASH_DASH = new Set(['sort', 'sed', 'rg', 'git', 'diff', 'awk']);

/**
 * The words of a simple command as written, each with what a wildcard in it could become: `glob` when it holds an
 * unquoted * ? or [, and `prefix`, the fixed text before the first one (quotes removed, $NAME left out since it may
 * be empty). `open`: the shell puts a variable's value into it. zsh puts every matching file name in the word's place,
 * so with an empty prefix, or one that starts with -, a file named like an option becomes one (sort * with a file
 * called -oout is sort -oout).
 */
function writtenWords(simple: string): { text: string; glob: boolean; prefix: string; open: boolean }[] {
  const out: { text: string; glob: boolean; prefix: string; open: boolean }[] = [];
  const r = new ShellReader(simple);
  let word: (typeof out)[number] | null = null;
  const add = (w: (typeof out)[number], p: Piece, place: Place): void => {
    if (p.kind === 'double') for (const q of r.pieces(p.from, p.to, 'double')) add(w, q, 'double');
    else if (['name', 'param', 'command', 'tick', 'process', 'sum'].includes(p.kind)) w.open ||= p.kind !== 'name' || /^[A-Za-z_0-9@*]/.test(simple.slice(p.from, p.to));
    else {
      const wild = p.kind === 'text' && place === 'code' ? simple.slice(p.at, p.end).search(/[*?[]/) : -1;
      if (!w.glob) w.prefix += wild < 0 ? r.value(p, place) : simple.slice(p.at, p.at + wild);
      w.glob ||= wild >= 0;
    }
  };
  for (const p of r.pieces(0, simple.length, 'code')) {
    if (p.kind === 'text' && /\s/.test(simple[p.at])) {
      word = null;
      continue;
    }
    if (!word) out.push((word = { text: '', glob: false, prefix: '', open: false }));
    word.text += simple.slice(p.at, p.end);
    add(word, p, 'code');
  }
  return out;
}

/**
 * False when a wildcard could hand a read-only program something other than the file names it looks like it names:
 * a word whose wildcard has no fixed text before it, or only text that starts with - (sort *, sort -*, sort ?x),
 * for any program with an option that writes or runs something, unless the program reads every word after -- as a
 * name and the word comes after one; and any wildcard at all for uniq and xxd, whose second file name is the file they write.
 */
function namesStayNames(prog: string, simple: string): boolean {
  if (NAME_SAFE_PROGRAMS.has(prog)) return true;
  let namesOnly = false;
  for (const w of writtenWords(simple)) {
    if (!w.glob) {
      if (w.text === '--' && HONOURS_DASH_DASH.has(prog)) namesOnly = true;
      continue;
    }
    if (prog === 'uniq' || prog === 'xxd') return false;
    // (--include=*.ts stays what it is: the option's name is fixed before the wildcard)
    if (!namesOnly && (w.prefix === '' || (w.prefix.startsWith('-') && !/^--[A-Za-z0-9-]+=/.test(w.prefix)))) return false;
  }
  return true;
}
