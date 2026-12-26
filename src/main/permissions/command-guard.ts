// The auto-mode guard: pure rules that decide which commands and writes still need the user's OK.
// Also: the plan-mode read-only allowlist and the "program" of a command for session allow-lists.
// A heuristic over the command text, not a sandbox: it looks inside $(…), backticks, <(…), sh -c '…', eval, xargs
// and find -exec, at what sudo runs, and at redirections (at every folder a cd in the line may have moved to), but a
// command can still hide what it runs (a script file, a variable).

import path from 'node:path';
import { isAwsRead } from './aws';
import { BROAD_TARGETS, DEEP_REASON, expandHome, gitWords, insideCwd, lineFolders, MANY_REASON, pathArgsOutsideCwd, placements, Places, privacyReason, protectedWrite, reallyInside, SCAN_REASON, scansHome, secretAt, segmentsHold, writesOutside, writesRuleFile, type LineFolders } from './paths';
import { isReadOnlyCommand } from './read-only';
import { MAX_DEPTH, readLine, sudoInner, type Simple } from './shell-line';
import { trimmed } from './shell-quotes';
import { type Lexed, NULL_DEVICES } from './shell-words';

/** Why a shell command asks in every mode: it writes, moves or removes a file that holds permission rules (as far as its text shows), or names more files than were looked up */
export function ruleFileReason(command: string, cwd: string): string | null {
  const raw = trimmed(command);
  const folders = lineFolders(raw, cwd);
  const places = new Places();
  for (const { argv: own, spread, lexed, prog } of readLine(raw).all) {
    const argv = spread ?? own;
    for (const p of new Set(writtenOrLinked(prog, argv.slice(1), lexed))) {
      if (!p || NULL_DEVICES.has(p)) continue;
      if ((placements(p, folders) ?? []).some((abs) => writesRuleFile(abs, cwd, places))) return 'writes a protected file';
      if (places.over) return MANY_REASON;
    }
  }
  return null;
}

/** Programs whose last operand (or -t dir) is where they write: the destination, and the source's name inside it */
const COPY_PROGRAMS = new Set(['cp', 'mv', 'ln', 'rsync', 'install']);

/** The paths a simple command writes as far as its words show: redirections, cp/mv/ln/rsync/install destinations, tee, sed -i and rm operands. */
function writtenPaths(prog: string, args: string[], lexed: Lexed): string[] {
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

/** True for a name that a command takes for the link itself, not for what it leads to: rm link, mv link x */
function takesLink(prog: string, args: string[]): (p: string) => boolean {
  const targets = args.filter((a) => !a.startsWith('-'));
  if (replacesLink(prog, args)) return () => true;
  return (p) => prog === 'rm' || (prog === 'mv' && p !== targets.at(-1) && targets.includes(p));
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
  // (as shell-line.ts gives them, mktemp in the $(…) is a command of its own)
  const others = all.filter((c) => !/^mktemp(?: [\w./@%+=:, -]*)?$/.test(c.text)).flatMap((c) => [...c.lexed.words, ...(c.spread ?? [])]);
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

/** Programs that name a path without reading what is in it */
const NO_READ_PROGRAMS = new Set(['rm', 'rmdir', 'mkdir', 'touch', 'chmod', 'chown', 'chgrp', 'ls', 'stat', 'test', '[', 'du']);
const WRITE_PROGRAMS = new Set(['cp', 'mv', 'rm', 'mkdir', 'touch', 'ln', 'rsync', 'install', 'unzip', 'tar']);

/**
 * Why a shell command should pause for the user in auto mode, or null when it is routine development work
 * (builds, tests, git status/add/commit, file operations inside the working directory, package installs …).
 * Looks at every simple command, those inside substitutions, sh -c and eval strings and xargs / find -exec too.
 */
export function guardCommand(command: string, cwd: string): string | null {
  const raw = trimmed(command);
  if (!raw) return null;
  return guardLine(raw, cwd, lineFolders(raw, cwd), 0, new Places());
}

/**
 * guardCommand for a line, with the folders the whole line may be in. A path the guard can place is checked at every
 * one of them ("inside" is always the session's folder); a write it cannot place counts as outside.
 */
function guardLine(raw: string, cwd: string, folders: LineFolders, depth: number, places: Places): string | null {
  if (readLine(raw).all.some((c) => c.runsLoaded)) return 'pipes a download into a shell';
  if (/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(raw)) return 'fork bomb';

  // A walk of the home folder or a privacy prompt (screen, camera, clipboard): kept until the whole line is read, so
  // a stronger reason anywhere in it (reads secrets, sudo, deletes …) comes first
  let soft: string | null = null;
  // Where a walk with no folder named starts: it follows a `cd` earlier in the line (cd ~ && find . -name x)
  let walkCwd = cwd;
  const temps = madeTemp(raw);
  for (const { text: simple, argv: own, spread, lexed, prog } of readLine(raw).commands) {
    // (rm -rf {~,x} deletes both)
    const argv = spread ?? own;
    const args = argv.slice(1);
    const flags = args.filter((a) => a.startsWith('-'));
    const targets = args.filter((a) => !a.startsWith('-'));
    // a protected file written by a redirection, cp, mv, tee, sed -i, rm, dd of=, or linked to by ln, at every
    // folder the line may be in
    for (const p of new Set(writtenOrLinked(prog, args, lexed))) {
      if (!p || NULL_DEVICES.has(p)) continue;
      if (places.over) break;
      for (const at of [p, ...(placements(p, folders) ?? [])]) {
        const why = protectedWrite(at, cwd, places);
        if (why) return why;
      }
    }
    // redirections: > path, 2> path, &> path, >| path (not 2>&1, >&2, /dev/null)
    if (pathArgsOutsideCwd(lexed.writes, cwd).length || writesOutside(lexed.writes, folders, cwd, undefined, places)) return 'writes outside the working directory';
    if (lexed.reads.some((t) => secretAt(t, folders))) return 'reads secrets';
    if (!prog) continue;

    // What sudo runs is read too: its own reason comes first ("uses sudo" saved as allowed must not wave through
    // sudo rm -rf ~); alwaysAskReason still asks "uses sudo"
    if (prog === 'sudo' || prog === 'doas') {
      const inner = depth < MAX_DEPTH ? sudoInner(argv) : null;
      return (inner && guardLine(inner, cwd, folders, depth + 1, places)) || 'uses sudo';
    }
    if (prog === 'rm') {
      const recursive = flags.some((f) => /^-[a-zA-Z]*[rR]/.test(f) || f === '--recursive');
      if (targets.some((t) => BROAD_TARGETS.has(t) || /^~?\/\*?$/.test(t))) return recursive ? 'recursive delete of a broad path' : 'deletes a broad path';
      const outside = pathArgsOutsideCwd(targets, cwd);
      if (outside.length) return 'deletes outside the working directory';
      if (recursive && targets.some((t) => /^\.\.(\/|$)/.test(t) || t === '~')) return 'recursive delete of a broad path';
      if (writesOutside(targets.filter((t) => !temps.has(t)), folders, cwd, takesLink(prog, args), places)) return 'deletes outside the working directory';
    }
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
    if ((prog === 'chmod' || prog === 'chown' || prog === 'chgrp') && flags.some((f) => /^-[a-zA-Z]*R/.test(f) || f === '--recursive')) {
      if (targets.some((t) => BROAD_TARGETS.has(t)) || pathArgsOutsideCwd(targets, cwd).length || writesOutside(targets.slice(1), folders, cwd, undefined, places)) return 'broad permission change';
    }
    if (prog === 'osascript' || (prog === 'open' && (flags.includes('-a') || flags.includes('-b')))) return 'controls other apps';
    if (['ssh', 'scp', 'sftp', 'telnet'].includes(prog)) return 'remote access';
    if (prog === 'rsync' && targets.some((t) => /^[\w.-]+@[\w.-]+:|^[\w.-]+:[^/]/.test(t))) return 'remote access';
    if ((prog === 'npm' || prog === 'yarn' || prog === 'pnpm') && targets[0] === 'publish') return 'publishes a package';
    if (prog === 'cargo' && targets[0] === 'publish') return 'publishes a package';
    if ((prog === 'twine' && targets[0] === 'upload') || (prog === 'gem' && targets[0] === 'push')) return 'publishes a package';
    if (prog === 'gh' && ((targets[0] === 'release' && targets[1] !== 'list' && targets[1] !== 'view') || (targets[0] === 'pr' && (targets[1] === 'merge' || targets[1] === 'close')) || (targets[0] === 'repo' && targets[1] === 'delete'))) return 'publishes or merges on GitHub';
    // A recognised aws read (isAwsRead) is a plain read only when the whole line is one (isReadOnlyCommand): never
    // inside sh -c, xargs, find -exec or a substitution, nor next to a command that is not a read
    if (prog === 'aws' ? !(isAwsRead(simple) && isReadOnlyCommand(raw)) : ['gcloud', 'az', 'pulumi', 'flyctl', 'heroku', 'vercel', 'netlify'].includes(prog)) return 'cloud or infrastructure change';
    if (prog === 'kubectl' && ['apply', 'delete', 'rollout', 'scale', 'drain', 'cordon', 'patch', 'replace', 'exec'].includes(targets[0] ?? '')) return 'cloud or infrastructure change';
    if (prog === 'terraform' && ['apply', 'destroy', 'import', 'taint'].includes(targets[0] ?? '')) return 'cloud or infrastructure change';
    if (prog === 'helm' && ['install', 'upgrade', 'uninstall', 'delete', 'rollback'].includes(targets[0] ?? '')) return 'cloud or infrastructure change';
    if (prog === 'docker' || prog === 'podman') {
      const sub = targets[0] ?? '';
      if ((sub === 'system' && targets[1] === 'prune') || sub === 'rmi' || (sub === 'volume' && (targets[1] === 'rm' || targets[1] === 'prune')) || (sub === 'rm' && flags.some((f) => /^-[a-zA-Z]*f/.test(f) || f === '--force'))) return 'cloud or infrastructure change';
    }
    if ((prog === 'defaults' && targets[0] === 'write') || ['csrutil', 'spctl', 'tccutil', 'nvram', 'tmutil', 'pmset', 'networksetup', 'scutil', 'dscl'].includes(prog)) return 'changes macOS settings';
    if (prog === 'security' && targets.some((t) => /^(find|dump|export|delete|add)-/.test(t))) return 'reads or changes the keychain';
    if (prog === 'printenv' && !targets.length) return 'reads secrets';
    if (prog === 'env' && !targets.length && !flags.length) return 'reads secrets';
    if (!NO_READ_PROGRAMS.has(prog) && [...new Set(args)].some((a) => pathsIn(a).some((p) => secretAt(p, folders)))) return 'reads secrets';
    if (prog === 'sed' && flags.some((f) => /^-[a-zA-Z]*i/.test(f) || f === '--in-place') && pathArgsOutsideCwd(targets, cwd).length) return 'writes outside the working directory';
    if (WRITE_PROGRAMS.has(prog) && pathArgsOutsideCwd(targets, cwd).length) return 'writes outside the working directory';
    if (prog === 'tee' && pathArgsOutsideCwd(targets, cwd).length) return 'writes outside the working directory';
    // what it writes, relative paths too, at every folder the line may be in (rm said so above)
    if (prog !== 'rm' && writesOutside(writtenOperands(prog, args, lexed), folders, cwd, takesLink(prog, args), places)) return 'writes outside the working directory';
    // (no folder has a longer path)
    if ((prog === 'cd' || prog === 'pushd') && args[0] !== '-' && walkCwd.length < 4096) walkCwd = path.resolve(walkCwd, expandHome(targets[0] ?? '~'));
    soft ??= privacyReason(prog, args) ?? (scansHome(prog, args, walkCwd) ? SCAN_REASON : null);
  }
  // (what a stronger reason above does not say: no shell of the line runs that text, but nobody has read it all)
  if (readLine(raw).deep) return DEEP_REASON;
  return places.over ? MANY_REASON : soft;
}

/** Why a file write should pause for the user, or null when the file is inside the working directory. */
export function guardWrite(absPath: string, cwd: string): string | null {
  const abs = path.resolve(expandHome(absPath));
  if (!insideCwd(abs, cwd) || !reallyInside(abs, cwd)) return 'writes outside the working directory';
  // every .git, at any depth (sub/.git/config), as the shell sandbox refuses it
  if (segmentsHold(path.relative(path.resolve(cwd), abs).split(path.sep), '.git')) return 'modifies the .git directory';
  return null;
}
