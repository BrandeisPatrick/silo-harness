// The auto-mode guard: pure rules that decide which commands and writes still need the user's OK.
// Also: the plan-mode read-only allowlist and the "program" of a command for session allow-lists.
// A heuristic over the command text, not a sandbox: it looks inside $(…), backticks, <(…), sh -c '…', eval, xargs
// and find -exec, at what sudo runs, and at redirections (at every folder a cd in the line may have moved to), but a
// command can still hide what it runs (a script file, a variable).

import path from 'node:path';
import { isAwsRead } from './aws';
import { BROAD_TARGETS, DEEP_REASON, expandHome, gitWords, insideCwd, isSecretPath, itself, lineFolders, MANY_REASON, pathArgsOutsideCwd, placements, privacyReason, protectedWrite, quotedIn, reallyInside, realish, SCAN_REASON, scansHome, secretAt, segmentsHold, SIGN_REASON, SPACE_REASON, writesOutside, writesRuleFile, type LineFolders } from './paths';
import { isFolder, oneLook, tooMany } from './disk';
import { followsToSecret } from './links';
import { givenWords, namingWords } from './only-text';
import { isReadOnlyCommand } from './read-only';
import { codeOf, MAX_DEPTH, readLine, type Simple, sudoInner } from './shell-line';
import { isLoose, spelledLine } from './shell-values';
import { ShellReader } from './shell-commands';
import { trimmed } from './shell-quotes';
import { type Lexed, NULL_DEVICES } from './shell-words';
import { signsForPerson } from './silo-guard';
import { reachesOtherSpace } from './space-guard';

/** The arguments of a command, without those that are only text to it: sed's script, a commit's message */
const namedArgs = (c: Simple): string[] => namingWords(c).args;

/** Why a shell command asks in every mode: it writes, moves or removes a file that holds permission rules (as far as its text shows), or names more files than were looked up */
export function ruleFileReason(command: string, cwd: string): string | null {
  const raw = trimmed(command);
  return oneLook(() => {
    const folders = lineFolders(raw, cwd);
    const { distinct, loose } = spelledLine(raw);
    const writes = (p: string): boolean => (placements(p, folders) ?? []).some((abs) => writesRuleFile(abs, cwd));
    for (const c of distinct) {
      for (const p of new Set(writtenOrLinked(c.prog, namedArgs(c), c.lexed))) {
        if (!p || NULL_DEVICES.has(p)) continue;
        if (writes(p) || (isLoose(p) && loose.some(writes))) return 'writes a protected file';
        if (tooMany()) return MANY_REASON;
      }
    }
    return null;
  });
}

/** Programs whose last operand (or -t dir) is where they write: the destination, and the source's name inside it */
const COPY_PROGRAMS = new Set(['cp', 'mv', 'ln', 'rsync', 'install']);

/** The paths a simple command writes as far as its words show: redirections, cp/mv/ln/rsync/install destinations, tee, sed -i and rm operands. */
export function writtenPaths(prog: string, args: string[], lexed: Lexed): string[] {
  const out = [...lexed.writes];
  const targets = args.filter((a) => !a.startsWith('-'));
  if (COPY_PROGRAMS.has(prog)) {
    const t = args.findIndex((a) => a === '-t' || a.startsWith('--target-directory'));
    const dest = t >= 0 ? (args[t].includes('=') ? args[t].split('=').slice(1).join('=') : args[t + 1]) : targets[targets.length - 1];
    const sources = t >= 0 ? targets.filter((x) => x !== dest) : targets.slice(0, -1);
    if (dest) {
      out.push(dest);
      for (const src of sources) out.push(path.join(dest, path.basename(src)));
    }
    if (prog === 'mv') out.push(...sources);
  }
  if (prog === 'tee' || prog === 'rm' || prog === 'rmdir' || prog === 'truncate') out.push(...targets);
  if (prog === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) out.push(...targets);
  if (prog === 'dd') for (const a of args) if (a.startsWith('of=')) out.push(a.slice(3));
  // where tar -C and unzip -d unpack: the folder itself (writesRuleFile answers for the folder that holds a rule file)
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (prog === 'tar') {
      if (a.startsWith('--directory=')) out.push(a.slice('--directory='.length));
      else if (a === '--directory' || /^-[A-Za-z]*C$/.test(a)) out.push(args[++i] ?? '');
    } else if (prog === 'unzip') {
      if (a === '-d') out.push(args[++i] ?? '');
      else if (/^-d./.test(a)) out.push(a.slice(2));
    }
  }
  return out;
}

/** writtenPaths, and what ln links to: a link to a rule file or a protected file is a way to write it */
function writtenOrLinked(prog: string, args: string[], lexed: Lexed): string[] {
  const out = writtenPaths(prog, args, lexed);
  if (prog === 'ln') {
    const ops = args.filter((a) => !a.startsWith('-'));
    const t = args.findIndex((a) => a === '-t' || a.startsWith('--target-directory'));
    const dest = t >= 0 ? (args[t].includes('=') ? args[t].split('=').slice(1).join('=') : args[t + 1]) : ops[ops.length - 1];
    out.push(...(t >= 0 ? ops.filter((x) => x !== dest) : ops.slice(0, -1)));
  }
  return out;
}

/** ln -sfn x link puts a new link in the place of the old one, and nothing where that led to */
const replacesLink = (prog: string, args: string[]): boolean => prog === 'ln' && args.some((a) => /^-[a-zA-Z]*[nhT]|^--no-(dereference|target-directory)$/.test(a)) && !args.some((a) => /^(-[a-zA-Z]*t|--target-directory)/.test(a));

/**
 * Where a command writes that takes a link for itself (writesOutside): rm link, mv link x, and ln -sf x link and mv x link,
 * which put another in its place. Unless it leads to a folder: then they put x into that.
 */
function landsAt(prog: string, args: string[]): (p: string, at: string) => string | null {
  if (prog === 'rm' || replacesLink(prog, args)) return (_, at) => itself(at);
  if (prog !== 'mv' && prog !== 'ln') return (_, at) => realish(at);
  const targets = args.filter((a) => !a.startsWith('-'));
  const t = args.findIndex((a) => a === '-t' || a === '--target-directory');
  const last = t < 0 ? targets.at(-1) : args[t + 1];
  // (writtenPaths names x in the last one too, as if that were a folder)
  return (p, at) => (targets.includes(p) ? ((prog === 'mv' && p !== last) || !isFolder(at) ? itself(at) : realish(at)) : isFolder(path.dirname(at)) ? itself(at) : null);
}

/** The operands a simple command writes that the outside check follows when relative: writtenPaths' operands, and mkdir and touch */
function writtenOperands(prog: string, args: string[], lexed: Lexed): string[] {
  const out = writtenPaths(prog, args, { ...lexed, writes: [] });
  if (prog === 'mkdir' || prog === 'touch') out.push(...args.filter((a) => !a.startsWith('-')));
  return replacesLink(prog, args) ? out.filter((p) => args.includes(p)) : out;
}

/** Commands that set the variables they are given */
const SETTERS = new Set(['export', 'typeset', 'declare', 'local', 'readonly', 'integer', 'float', 'read', 'vared', 'getopts', 'mapfile', 'readarray']);
/** True when a command sets a variable, or makes a function, whose name does not show: export $n=x, $f() { … } */
function namesUnseen({ prog, argv, lexed: { words } }: Simple): boolean {
  if (words.includes('function') || words.some((w) => w.endsWith('()'))) return words.some((w) => /[$`*?{]./.test(w));
  const names = SETTERS.has(prog) ? argv.slice(1) : /^print/.test(prog) || prog === 'set' ? argv.slice(1).filter((_, i, all) => /^-[a-zA-Z]*[vA]$/.test(all[i - 1] ?? '')) : [];
  return names.some((w) => /[$`]/.test(w.split('=', 1)[0]));
}

/**
 * $tmp and ${tmp}, for each variable that holds what mktemp made for this line and never anything else: a script may
 * clean up after itself. Not when the line does more with the name than read it, or may have a mktemp of its own: a
 * function, a path or an alias of that name, another PATH, or a name that does not show in a place where one is set.
 */
function madeTemp(raw: string): Set<string> {
  const out = new Set<string>();
  if (!raw.includes('mktemp')) return out;
  const { all } = readLine(raw);
  const texts = all.flatMap((c) => c.lexed.words);
  // (as shell-line.ts gives them, mktemp in the $(…) is a command of its own. A message may say its name: echo "mktemp
  // failed", but echo mktemp () { … } makes one)
  const others = all.filter((c) => !/^mktemp(?: [\w./@%+=:, -]*)?$/.test(c.text) && !(c.kept && !/[$`()]/.test(c.text))).flatMap((c) => [...c.lexed.words, ...(c.spread ?? [])]);
  const made = /^([A-Za-z_]\w*)=\$\(mktemp(?: [\w./@%+=:, -]*)?\)$/;
  const names = new Set(texts.flatMap((w) => made.exec(w)?.[1] ?? []));
  if (all.some((c) => ['eval', 'source', '.', 'alias'].includes(c.prog) || namesUnseen(c)) || others.some((w) => !made.test(w) && /mktemp|^(?:PATH|path)(?![\w./-])|\$\{(?:PATH|path):{0,2}=/.test(w))) return out;
  for (const name of names) {
    const used = new RegExp(`(?<![\\w$]|\\$\\{)${name}(?!\\w)|\\$\\{${name}[^}\\w]`);
    if (!texts.some((w) => !made.test(w) && used.test(w))) out.add(`$${name}`).add(`\${${name}}`);
  }
  return out;
}

/** The paths an argument may name: itself, and what follows `@` or `=` (curl -d @file, -F key=@file, --file=x). */
function pathsIn(arg: string): string[] {
  const out = [arg];
  if (arg.startsWith('@')) out.push(arg.slice(1));
  const eq = arg.indexOf('=');
  if (eq > 0) {
    const v = arg.slice(eq + 1);
    out.push(v.startsWith('@') ? v.slice(1) : v);
  }
  return out.filter(Boolean);
}

/** The arguments of a command that it may read: not the .env it makes (cp .env.example .env), nor the key openssl writes */
function readArgs(c: Simple): string[] {
  const args = namedArgs(c);
  if (c.prog === 'openssl') return args.filter((_, i) => args[i - 1] !== '-keyout' && args[i - 1] !== '-out');
  // (with -t the folder does not come last)
  if (!['cp', 'mv', 'install'].includes(c.prog) || args.length < 2 || args.some((a) => /^-(?:[^-]*t|-t)/.test(a))) return args;
  return /^\.env(?:\.[\w-]+)*$/.test(path.basename(args[args.length - 1])) ? args.slice(0, -1) : args;
}

/** Programs that name a path without reading what is in it */
const NO_READ_PROGRAMS = new Set(['rm', 'rmdir', 'mkdir', 'touch', 'chmod', 'chown', 'chgrp', 'ls', 'stat', 'test', '[', 'du']);
const WRITE_PROGRAMS = new Set(['cp', 'mv', 'rm', 'mkdir', 'touch', 'ln', 'rsync', 'install', 'unzip', 'tar']);

/**
 * Why a shell command should pause for the user in auto mode, or null when it is routine development work
 * (builds, tests, git status/add/commit, file operations inside the working directory, package installs …). `more`:
 * the session's other folders, where it works as in the working directory.
 * Looks at every simple command, those inside substitutions, sh -c and eval strings and xargs / find -exec too.
 */
export function guardCommand(command: string, cwd: string, more: readonly string[] = []): string | null {
  const raw = trimmed(command);
  if (!raw) return null;
  // What is the user's alone comes first, whatever else the line does
  return oneLook(() => (signsForPerson(raw) ? SIGN_REASON : reachesOtherSpace(raw, cwd) ? SPACE_REASON : guardLine(raw, cwd, more, lineFolders(raw, cwd), 0)));
}

/** A variable that holds a secret by its name: OPENAI_API_KEY, GITHUB_TOKEN. Not a loop's $key */
const SECRET_VARIABLE = /^[A-Z][A-Z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD)$/;

/** True when the shell puts such a variable's value into the words of `simple` */
function printsSecret(simple: string): boolean {
  let found = false;
  new ShellReader(simple).walk((p) => {
    if (p.kind === 'name' || p.kind === 'param') found ||= SECRET_VARIABLE.test(/^[!#]?([A-Za-z_][A-Za-z0-9_]*)/.exec(simple.slice(p.from, p.to))?.[1] ?? '');
    return true;
  });
  return found;
}

/** Why a program is asked about for what it is told to do (its sub-command, its options), whatever the place */
function toldTo(prog: string, argv: string[]): string | null {
  const args = argv.slice(1);
  const flags = args.filter((a) => a.startsWith('-'));
  const targets = args.filter((a) => !a.startsWith('-'));
  if (prog === 'git') {
    const { sub, rest } = gitWords(argv);
    if (sub === 'push') return rest.some((a) => a === '-f' || a === '--force' || a.startsWith('--force')) ? 'force-pushes to a remote' : 'pushes to a remote';
    if (sub === 'reset' && rest.includes('--hard')) return 'destructive git (reset --hard)';
    if ((sub === 'checkout' || sub === 'restore') && rest.some((a) => a === '.' || a === '--' ) && rest.some((a) => a === '.')) return 'discards working-tree changes';
    if (sub === 'clean' && rest.some((a) => /^-[a-zA-Z]*f/.test(a) || a === '--force')) return 'discards untracked files (git clean)';
    if (sub === 'branch' && rest.includes('-D')) return 'deletes a branch';
    if (sub === 'stash' && rest.includes('drop')) return 'drops a stash';
  }
  if (['mkfs', 'dd', 'diskutil', 'fdisk', 'parted', 'newfs_hfs', 'newfs_apfs'].includes(prog) || /^mkfs\./.test(prog)) return 'disk operation';
  if (['shutdown', 'reboot', 'halt', 'launchctl', 'systemctl', 'killall', 'pkill'].includes(prog)) return 'system control';
  if (prog === 'crontab' && !(args.length === 1 && args[0] === '-l')) return 'system control';
  if (prog === 'kill' && flags.includes('-9') && targets.includes('-1')) return 'system control';
  if (prog === 'osascript' || (prog === 'open' && (flags.includes('-a') || flags.includes('-b')))) return 'controls other apps';
  if (['ssh', 'scp', 'sftp', 'telnet'].includes(prog)) return 'remote access';
  if (prog === 'rsync' && targets.some((t) => /^[\w.-]+@[\w.-]+:|^[\w.-]+:[^/]/.test(t))) return 'remote access';
  if ((prog === 'npm' || prog === 'yarn' || prog === 'pnpm') && targets[0] === 'publish') return 'publishes a package';
  if (prog === 'cargo' && targets[0] === 'publish') return 'publishes a package';
  if ((prog === 'twine' && targets[0] === 'upload') || (prog === 'gem' && targets[0] === 'push')) return 'publishes a package';
  if (prog === 'gh' && ((targets[0] === 'release' && targets[1] !== 'list' && targets[1] !== 'view') || (targets[0] === 'pr' && (targets[1] === 'merge' || targets[1] === 'close')) || (targets[0] === 'repo' && targets[1] === 'delete'))) return 'publishes or merges on GitHub';
  if (['gcloud', 'az', 'pulumi', 'flyctl', 'heroku', 'vercel', 'netlify'].includes(prog)) return 'cloud or infrastructure change';
  if (prog === 'kubectl' && ['apply', 'delete', 'rollout', 'scale', 'drain', 'cordon', 'patch', 'replace', 'exec'].includes(targets[0] ?? '')) return 'cloud or infrastructure change';
  if (prog === 'terraform' && ['apply', 'destroy', 'import', 'taint'].includes(targets[0] ?? '')) return 'cloud or infrastructure change';
  if (prog === 'helm' && ['install', 'upgrade', 'uninstall', 'delete', 'rollback'].includes(targets[0] ?? '')) return 'cloud or infrastructure change';
  if (prog === 'docker' || prog === 'podman') {
    const sub = targets[0] ?? '';
    if ((sub === 'system' && targets[1] === 'prune') || sub === 'rmi' || (sub === 'volume' && (targets[1] === 'rm' || targets[1] === 'prune')) || (sub === 'rm' && flags.some((f) => /^-[a-zA-Z]*f/.test(f) || f === '--force'))) return 'cloud or infrastructure change';
  }
  if ((prog === 'defaults' && targets[0] === 'write') || ['csrutil', 'spctl', 'tccutil', 'nvram', 'tmutil', 'pmset', 'networksetup', 'scutil', 'dscl'].includes(prog)) return 'changes macOS settings';
  if (prog === 'security' && (flags.some((f) => /^-[^-]*[ip]/.test(f)) || targets.some((t) => /^(find|dump|export|delete|add)-/.test(t)))) return 'reads or changes the keychain';
  return null;
}

/**
 * guardCommand for a line, with the folders the whole line may be in. A path the guard can place is checked at every
 * one of them ("inside" is always the session's folder and its other ones, `more`); a write it cannot place counts as outside.
 */
function guardLine(raw: string, cwd: string, more: readonly string[], folders: LineFolders, depth: number): string | null {
  if (readLine(raw).all.some((c) => c.runsLoaded)) return 'pipes a download into a shell';
  if (/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(raw)) return 'fork bomb';

  // A program in the line itself (python3 - <<EOF) that names such a file
  const code = codeOf(raw).some((text) => quotedIn(text).some((p) => isSecretPath(p, cwd)));

  // A walk of the home folder or a privacy prompt (screen, camera, clipboard): kept until the whole line is read, so
  // a stronger reason anywhere in it (reads secrets, sudo, deletes …) comes first
  let soft: string | null = null;
  // Where a walk with no folder named starts: it follows a `cd` earlier in the line (cd ~ && find . -name x)
  let walkCwd = cwd;
  const { ways, loose } = spelledLine(raw);
  const temps = madeTemp(raw);
  let looseWrite: string | null | undefined;
  const judged = new Set<string>();
  // Each command with the line's own values put in, whose reasons say more, and then as it is written, where a variable
  // is a place nobody knows
  for (const [simple, again] of readLine(raw).commands.flatMap((s) => {
    // (what mktemp made is known by its name alone)
    const own = temps.size > 0 && s.prog === 'rm' && s.argv.slice(1).every((a) => a.startsWith('-') || temps.has(a));
    const put = own ? [] : (ways.get(s.text) ?? []).flatMap((w) => w.commands);
    return [...put.map((w) => [w, false] as const), [s, put.length > 0] as const];
  })) {
    // (zsh and bash may take other words out of the same text)
    const key = `${again} ${walkCwd} ${simple.text}\0${simple.argv.join(' ')}`;
    if (judged.has(key)) continue;
    judged.add(key);
    const { argv, prog, lexed } = simple;
    const args = prog === 'sed' ? namedArgs(simple) : argv.slice(1);
    const flags = args.filter((a) => a.startsWith('-'));
    const targets = args.filter((a) => !a.startsWith('-'));
    // a protected file written by a redirection, cp, mv, tee, sed -i, rm, dd of=, or linked to by ln, at every
    // folder the line may be in
    for (const p of new Set(writtenOrLinked(prog, args, lexed))) {
      if (!p || NULL_DEVICES.has(p)) continue;
      if (tooMany()) break;
      for (const at of [p, ...(placements(p, folders) ?? [])]) {
        const why = protectedWrite(at, cwd, more);
        if (why) return why;
      }
      if (isLoose(p)) looseWrite ??= loose.map((v) => protectedWrite(v, cwd, more)).find(Boolean) ?? null;
      if (looseWrite) return looseWrite;
    }
    // redirections: > path, 2> path, &> path, >| path (not 2>&1, >&2, /dev/null)
    if (pathArgsOutsideCwd(lexed.writes, cwd, more).length || writesOutside(lexed.writes, folders, cwd, more)) return 'writes outside the working directory';
    if ([...lexed.reads, ...givenWords(simple)].some((t) => secretAt(t, folders))) return 'reads secrets';
    if (!prog) continue;

    // What sudo runs is read too: its own reason comes first ("uses sudo" saved as allowed must not wave through
    // sudo rm -rf ~); alwaysAskReason still asks "uses sudo"
    if (prog === 'sudo' || prog === 'doas') {
      const inner = depth < MAX_DEPTH ? sudoInner(argv) : null;
      return (inner && guardLine(inner, cwd, more, folders, depth + 1)) || 'uses sudo';
    }
    if (prog === 'rm') {
      const recursive = flags.some((f) => /^-[a-zA-Z]*[rR]/.test(f) || f === '--recursive');
      if (targets.some((t) => BROAD_TARGETS.has(t) || /^~?\/\*?$/.test(t))) return recursive ? 'recursive delete of a broad path' : 'deletes a broad path';
      const outside = pathArgsOutsideCwd(targets, cwd, more);
      if (outside.length) return 'deletes outside the working directory';
      if (recursive && targets.some((t) => (/^\.\.(\/|$)/.test(t) && !(more.length && !writesOutside([t], folders, cwd, more))) || t === '~')) return 'recursive delete of a broad path';
      if (writesOutside(targets.filter((t) => !temps.has(t)), folders, cwd, more, landsAt(prog, args))) return 'deletes outside the working directory';
    }
    const told = toldTo(prog, argv) ?? (simple.bare ? toldTo(prog, simple.bare) : null);
    if (told) return told;
    if ((prog === 'chmod' || prog === 'chown' || prog === 'chgrp') && flags.some((f) => /^-[a-zA-Z]*R/.test(f) || f === '--recursive')) {
      if (targets.some((t) => BROAD_TARGETS.has(t)) || pathArgsOutsideCwd(targets, cwd, more).length || writesOutside(targets.slice(1), folders, cwd, more)) return 'broad permission change';
    }
    // A recognised aws read (isAwsRead) is a plain read only when the whole line is one (isReadOnlyCommand): never
    // inside sh -c, xargs, find -exec or a substitution, nor next to a command that is not a read
    if (prog === 'aws' && !(isAwsRead(simple.text) && isReadOnlyCommand(raw))) return 'cloud or infrastructure change';
    if (prog === 'printenv' && (!targets.length || targets.some((t) => SECRET_VARIABLE.test(t)))) return 'reads secrets';
    if ((prog === 'set' && !args.length) || (['export', 'declare', 'typeset'].includes(prog) && !targets.length && flags.every((f) => f === '-p' || f === '-x'))) return 'reads secrets';
    // Prints a key: echo $OPENAI_API_KEY (in single quotes it is only its name)
    if ((prog === 'echo' || prog === 'printf' || prog === 'print') && printsSecret(simple.text)) return 'reads secrets';
    if (prog === 'env' && !targets.length && !flags.length) return 'reads secrets';
    if (!NO_READ_PROGRAMS.has(prog) && [...new Set(readArgs(simple))].some((a) => pathsIn(a).some((p) => secretAt(p, folders)))) return 'reads secrets';
    if (followsToSecret(prog, args, folders)) return 'reads secrets';
    if (prog === 'sed' && flags.some((f) => /^-[a-zA-Z]*i/.test(f) || f === '--in-place') && pathArgsOutsideCwd(targets, cwd, more).length) return 'writes outside the working directory';
    if (WRITE_PROGRAMS.has(prog) && pathArgsOutsideCwd(targets, cwd, more).length) return 'writes outside the working directory';
    if (prog === 'tee' && pathArgsOutsideCwd(targets, cwd, more).length) return 'writes outside the working directory';
    // what it writes, relative paths too, at every folder the line may be in (rm said so above)
    if (prog !== 'rm' && writesOutside(writtenOperands(prog, args, lexed), folders, cwd, more, landsAt(prog, args))) return 'writes outside the working directory';
    // (no folder has a longer path)
    if ((prog === 'cd' || prog === 'pushd') && args[0] !== '-' && !again && walkCwd.length < 4096) walkCwd = path.resolve(walkCwd, expandHome(targets[0] ?? '~'));
    soft ??= privacyReason(prog, args) ?? (scansHome(prog, args, walkCwd) ? SCAN_REASON : null);
  }
  if (code || loose.some((v) => secretAt(v, folders))) return 'reads secrets';
  // (what a stronger reason above does not say: no shell of the line runs that text, but nobody has read it all)
  if (readLine(raw).deep) return DEEP_REASON;
  return tooMany() ? MANY_REASON : soft;
}

/** Why a file write should pause for the user, or null when the file is inside the working directory or another folder of the session (`more`). */
export function guardWrite(absPath: string, cwd: string, more: readonly string[] = []): string | null {
  const abs = path.resolve(expandHome(absPath));
  if (!insideCwd(abs, cwd, more) || !reallyInside(abs, cwd, more)) return 'writes outside the working directory';
  // every .git, at any depth (sub/.git/config), as the shell sandbox refuses it
  if ([cwd, ...more].some((f) => insideCwd(abs, f) && segmentsHold(path.relative(path.resolve(f), abs).split(path.sep), '.git'))) return 'modifies the .git directory';
  return null;
}
