import path from 'node:path';

/** A simple command and the operator before it ('' for the first; ';', '\n', '&&', '||', '|', '&'). */
interface Part {
  cmd: string;
  op: string;
  /** Where its text starts in the line (just after the operator before it) */
  at: number;
}

/**
 * Split a command line into simple commands on newlines, ;, &, &&, |, || (quote-aware, no heredoc parsing). The text
 * of $(…), <(…), >(…) and backticks stays inside its simple command; & and | that belong to a redirection (2>&1, &>f,
 * >|f) do not split.
 */
export function splitParts(command: string): Part[] {
  const parts: Part[] = [];
  let cur = '';
  let op = '';
  let quote: string | null = null;
  let depth = 0;
  let at = 0;
  let i = 0;
  const push = (next: string) => {
    parts.push({ cmd: cur, op, at });
    cur = '';
    op = next;
    at = i + 1;
  };
  for (; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      cur += c;
      if (c === "'") quote = null;
      continue;
    }
    if (c === '\\' && i + 1 < command.length) {
      cur += c + command[++i];
      continue;
    }
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '(' && (depth > 0 || (i > 0 && '$<>='.includes(command[i - 1])))) {
      depth++;
      cur += c;
      continue;
    }
    if (c === ')' && depth > 0) {
      depth--;
      cur += c;
      continue;
    }
    if (depth > 0) {
      cur += c;
      continue;
    }
    const prev = command[i - 1] ?? '';
    if (c === '\n' || c === ';') {
      push(c);
      continue;
    }
    if (c === '&') {
      // part of a redirection: >&2, <&0, &>file, &>>file
      if (prev === '>' || prev === '<' || command[i + 1] === '>') {
        cur += c;
        continue;
      }
      if (command[i + 1] === '&') {
        i++;
        push('&&');
        continue;
      }
      push('&');
      continue;
    }
    if (c === '|') {
      if (prev === '>') {
        cur += c; // >| clobber
        continue;
      }
      if (command[i + 1] === '|') {
        i++;
        push('||');
        continue;
      }
      if (command[i + 1] === '&') i++; // |& pipes stderr too
      push('|');
      continue;
    }
    cur += c;
  }
  parts.push({ cmd: cur, op, at });
  return parts.map((p) => ({ cmd: p.cmd.trim(), op: p.op, at: p.at })).filter((p) => p.cmd);
}

/** Split a command line into simple commands on newlines, ;, &, &&, |, || (quote-aware, no heredoc parsing). */
export function splitCommands(command: string): string[] {
  return splitParts(command).map((p) => p.cmd);
}

/** Words of a simple command with quotes removed (rough: no variable expansion). */
export function words(cmd: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
      continue;
    }
    if (c === '\\' && i + 1 < cmd.length) {
      cur += cmd[++i];
      has = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
      continue;
    }
    cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}

/** Index of the ) that closes the ( at `open`, quote-aware; the end of the text when there is none. */
function closingParen(s: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return s.length;
}

/**
 * The command texts inside substitutions: $(…), backticks, <(…), >(…) and zsh's =(…). `found` is also true for
 * ${…@P}, ${!…} and zsh's ${(e)…}-style flags, which expand to code or to other variables. $((…)) arithmetic and
 * plain $VAR / ${VAR} are not substitutions here. Text in single quotes is literal.
 */
export function substitutions(s: string): { inner: string[]; found: boolean } {
  const inner: string[] = [];
  let found = false;
  let dq = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === "'" && !dq) {
      const end = s.indexOf("'", i + 1);
      i = end < 0 ? s.length : end;
      continue;
    }
    if (c === '"') {
      dq = !dq;
      continue;
    }
    if (c === '`') {
      let j = i + 1;
      while (j < s.length && s[j] !== '`') j += s[j] === '\\' ? 2 : 1;
      inner.push(s.slice(i + 1, j));
      found = true;
      i = j;
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      if (s[i + 2] === '(') {
        i += 2; // $(( arithmetic: its text is scanned on
        continue;
      }
      const j = closingParen(s, i + 1);
      inner.push(s.slice(i + 2, j));
      found = true;
      i = j;
      continue;
    }
    if (c === '$' && s[i + 1] === '{') {
      const end = s.indexOf('}', i + 2);
      const body = s.slice(i + 2, end < 0 ? s.length : end);
      if (body.startsWith('!') || body.startsWith('(') || /@P/.test(body)) found = true;
      continue;
    }
    if (!dq && (c === '<' || c === '>' || (c === '=' && (i === 0 || /\s/.test(s[i - 1])))) && s[i + 1] === '(') {
      const j = closingParen(s, i + 1);
      inner.push(s.slice(i + 2, j));
      found = true;
      i = j;
    }
  }
  return { inner, found };
}

/** A simple command lexed: its words (quotes removed, redirections left out) and what it redirects into and from. */
export interface Lexed {
  words: string[];
  /** Each of the words as it is written, quotes and all */
  raw: string[];
  /** Files written by > >> >| &> &>> >&file <> */
  writes: string[];
  /** Files read by < and <> */
  reads: string[];
}

const BREAKS = new Set([' ', '\t', '\n', '<', '>', '|', ';', '&']);

export function lex(cmd: string): Lexed {
  const out: Lexed = { words: [], raw: [], writes: [], reads: [] };
  let i = 0;
  const n = cmd.length;
  // One shell word from i: quotes removed, $(…) <(…) >(…) kept whole.
  const word = (): string => {
    let cur = '';
    while (i < n) {
      const c = cmd[i];
      if (c === "'" || c === '"') {
        const end = cmd.indexOf(c, i + 1);
        const stop = end < 0 ? n : end;
        cur += cmd.slice(i + 1, stop);
        i = stop + 1;
        continue;
      }
      if (c === '\\' && i + 1 < n) {
        cur += cmd[i + 1];
        i += 2;
        continue;
      }
      if ((c === '$' || c === '<' || c === '>' || c === '=') && cmd[i + 1] === '(') {
        const j = closingParen(cmd, i + 1);
        cur += cmd.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      if (c === '`') {
        let j = i + 1;
        while (j < n && cmd[j] !== '`') j += cmd[j] === '\\' ? 2 : 1;
        cur += cmd.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      if (BREAKS.has(c)) break;
      cur += c;
      i++;
    }
    return cur;
  };
  const skipSpace = () => {
    while (i < n && /\s/.test(cmd[i])) i++;
  };
  while (i < n) {
    skipSpace();
    if (i >= n) break;
    const m = /^(\d+|&)?(>>|>\||>&|<>|<&|<<<|<<-?|>|<)/.exec(cmd.slice(i));
    if (m && !(cmd[i + m[0].length] === '(' && (m[2] === '>' || m[2] === '<'))) {
      const op = m[2];
      i += m[0].length;
      skipSpace();
      const target = word();
      if (op === '<<' || op === '<<-' || op === '<<<' || op === '<&') continue;
      if (op === '>&') {
        if (!/^(\d+-?|-)$/.test(target)) out.writes.push(target);
        continue;
      }
      if (op === '<') out.reads.push(target);
      else if (op === '<>') {
        out.reads.push(target);
        out.writes.push(target);
      } else out.writes.push(target);
      continue;
    }
    const start = i;
    const w = word();
    if (i === start) {
      i++; // a stray | ; & the splitter left
      continue;
    }
    out.words.push(w);
    out.raw.push(cmd.slice(start, i));
  }
  return out;
}

export const WRAPPERS = new Set(['env', 'nohup', 'time', 'nice', 'exec', 'command', 'builtin', 'caffeinate']);
/** A wrapper's options that take a value */
const WRAPPER_VALUE_FLAGS: Record<string, string[]> = { env: ['-u', '-C', '-S', '-P'], nice: ['-n'], caffeinate: ['-t', '-w'], time: ['-o', '-f'] };
/** Words that start a command without being its program */
export const LEADERS = new Set(['!', '{', '(', 'do', 'then', 'else', 'elif', 'if', 'while', 'until']);
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;

/** A simple command's program and arguments: leading keywords, env assignments and wrappers (env, nohup, time …) skipped. */
export function argvOf(simple: string): { argv: string[]; assigns: boolean; lexed: Lexed } {
  const lexed = lex(simple);
  const w = lexed.words.slice();
  if (w[0] && /^[({]./.test(w[0])) w[0] = w[0].replace(/^[({]+/, '');
  let i = 0;
  let assigns = false;
  while (i < w.length) {
    if (LEADERS.has(w[i])) {
      i++;
      continue;
    }
    if (ASSIGNMENT.test(w[i])) {
      assigns = true;
      i++;
      continue;
    }
    if (WRAPPERS.has(w[i])) {
      let j = i + 1;
      const valued = WRAPPER_VALUE_FLAGS[w[i]] ?? [];
      while (j < w.length && (w[j].startsWith('-') || (w[i] === 'env' && ASSIGNMENT.test(w[j])))) {
        if (ASSIGNMENT.test(w[j])) assigns = true;
        j += valued.includes(w[j]) ? 2 : 1;
      }
      if (j >= w.length) break; // `env` or `time` alone is the program
      i = j;
      continue;
    }
    break;
  }
  const argv = w.slice(i);
  // a subshell or group after a keyword: do (cd x; …)
  if (i > 0 && argv[0] && /^[({]./.test(argv[0])) argv[0] = argv[0].replace(/^[({]+/, '');
  // the ) that closes a subshell: (cd x; rm -rf ~)
  const last = argv.length - 1;
  if (last > 0 && argv[last].endsWith(')') && (argv[last].match(/\)/g) ?? []).length > (argv[last].match(/\(/g) ?? []).length) {
    argv[last] = argv[last].replace(/\)+$/, '');
    if (!argv[last]) argv.pop();
  }
  return { argv, assigns, lexed };
}

/** The program and arguments of a simple command (see argvOf), quotes removed and redirections left out. */
export function commandArgv(simple: string): string[] {
  return argvOf(simple).argv;
}

/**
 * A simple command as the permission rules match it (rules.ts): its program and arguments (see argvOf), whether
 * it starts with a VAR=value assignment, and the files its redirections write.
 */
export function commandShape(simple: string): { argv: string[]; assigns: boolean; writes: string[] } {
  const { argv, assigns, lexed } = argvOf(simple);
  return { argv, assigns, writes: lexed.writes.filter((t) => !NULL_DEVICES.has(t)) };
}

/** The program a simple command runs: env assignments and wrappers like env/nohup/time are skipped; sudo counts as the program. */
export function programOf(simple: string): string {
  return path.basename(argvOf(simple).argv[0] ?? '');
}

/** Programs of every simple command in a command line, those inside substitutions and sh -c strings included, deduplicated, in order. */
export function programsOf(command: string): string[] {
  const seen: string[] = [];
  for (const simple of allSimpleCommands(command)) {
    const p = programOf(simple);
    if (p && !seen.includes(p)) seen.push(p);
  }
  return seen;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** xargs options that take a value as the next word */
const XARGS_VALUE_FLAGS = new Set(['-I', '-J', '-L', '-n', '-P', '-s', '-E', '-d', '-a', '-R', '-S', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--max-lines', '--replace']);

/** A word list back into a command line */
function joinWords(w: string[]): string {
  return w.map((x) => (/^[\w@%+=:,./~-]+$/.test(x) ? x : `'${x.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/** The commands a simple command runs from its arguments: sh -c and eval strings, xargs and find -exec programs, timeout's command. */
function nestedCommands(argv: string[], piped: string | null): string[] {
  const prog = path.basename(argv[0] ?? '');
  const args = argv.slice(1);
  if (SHELLS.has(prog)) {
    const c = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (c >= 0) {
      const script = args.slice(c + 1).find((a) => !a.startsWith('-'));
      return script !== undefined ? [script] : [];
    }
    return [];
  }
  if (prog === 'eval') return [args.join(' ')];
  if (prog === 'timeout' || prog === 'gtimeout') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += args[i] === '-s' || args[i] === '-k' || args[i] === '--signal' || args[i] === '--kill-after' ? 2 : 1;
    return args.length > i + 1 ? [joinWords(args.slice(i + 1))] : [];
  }
  if (prog === 'xargs') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += XARGS_VALUE_FLAGS.has(args[i]) ? 2 : 1;
    const run = args.slice(i);
    if (!run.length) run.push('echo');
    // `echo ~ | xargs rm -rf`: the words echo or printf feeds it are its arguments
    if (piped) {
      const p = argvOf(piped).argv;
      if (p[0] === 'echo' || p[0] === 'printf') run.push(...p.slice(1).filter((a) => !a.startsWith('-')));
    }
    return [joinWords(run)];
  }
  if (prog === 'find') {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[i])) continue;
      const run: string[] = [];
      let j = i + 1;
      while (j < args.length && args[j] !== ';' && args[j] !== '+') run.push(args[j++]);
      if (run.length) out.push(joinWords(run));
      i = j;
    }
    return out;
  }
  return [];
}

export const MAX_DEPTH = 4;
/** The most commands read in one line; what has more is not run at all (readsWhole) */
const MAX_COMMANDS = 5000;

/** The commands of a line, and whether that is all of them */
interface Commands {
  all: string[];
  whole: boolean;
}

function simpleCommands(command: string): Commands {
  const out: Commands = { all: [], whole: true };
  const walk = (text: string, depth: number) => {
    const parts = splitParts(text);
    for (const [k, p] of parts.entries()) {
      if (out.all.length >= MAX_COMMANDS) return void (out.whole = false);
      out.all.push(p.cmd);
      const nested = [...substitutions(p.cmd).inner, ...nestedCommands(argvOf(p.cmd).argv, k > 0 && p.op === '|' ? parts[k - 1].cmd : null)];
      if (nested.length && depth >= MAX_DEPTH) out.whole = false;
      else for (const n of nested) walk(n, depth + 1);
    }
  };
  walk(command.trim(), 0);
  return out;
}

/**
 * Every simple command a command line runs as far as its text shows: the top-level ones, then (to a bounded depth)
 * those inside substitutions, sh/bash/zsh -c and eval strings, and the program xargs or find -exec runs.
 */
export const allSimpleCommands = (command: string): string[] => simpleCommands(command).all;

/** sudo's options that take a value (the rest of the cluster or the next word); doas has -u and -C */
const SUDO_VALUE_SHORT = 'ugpCDrtTUhR';
const SUDO_VALUE_LONG = new Set(['--user', '--group', '--prompt', '--close-from', '--chdir', '--role', '--type', '--command-timeout', '--other-user', '--host', '--chroot']);

/** The command sudo or doas runs, its options and VAR=value words skipped; null when it is not one or runs none (sudo -s, sudo -e). */
export function sudoInner(argv: string[]): string | null {
  const prog = path.basename(argv[0] ?? '');
  if (prog !== 'sudo' && prog !== 'doas') return null;
  const valued = prog === 'sudo' ? SUDO_VALUE_SHORT : 'uC';
  let i = 1;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--') {
      i++;
      break;
    }
    if (a.startsWith('--')) {
      if (a === '--edit') return null;
      i += SUDO_VALUE_LONG.has(a) ? 2 : 1;
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      let next = i + 1;
      for (let j = 1; j < a.length; j++) {
        if (prog === 'sudo' && a[j] === 'e') return null; // sudoedit: edits a file, runs no command
        if (valued.includes(a[j])) {
          if (j + 1 === a.length) next = i + 2;
          break;
        }
      }
      i = next;
      continue;
    }
    if (ASSIGNMENT.test(a)) {
      i++;
      continue;
    }
    break;
  }
  const rest = argv.slice(i);
  return rest.length ? joinWords(rest) : null;
}

function withSudo(command: string): Commands {
  const out: Commands = { all: [], whole: true };
  const walk = (text: string, depth: number) => {
    const read = simpleCommands(text);
    if (!read.whole) out.whole = false;
    for (const s of read.all) {
      if (out.all.length >= MAX_COMMANDS) return void (out.whole = false);
      out.all.push(s);
      const inner = sudoInner(argvOf(s).argv);
      if (inner && depth >= MAX_DEPTH) out.whole = false;
      else if (inner) walk(inner, depth + 1);
    }
  };
  walk(command.trim(), 0);
  return out;
}

/** allSimpleCommands, and after each sudo or doas command the commands it runs (what deny rules and the guard look through). */
export const lineCommands = (command: string): string[] => withSudo(command).all;

/**
 * Whether every command of a line was read: not when there are too many of them, or some too deep inside others. The
 * rules and the guard see only what was read, so such a line is not run in any mode (agent/tool-run.ts).
 */
export const readsWhole = (command: string): boolean => withSudo(command).whole;

/** What the model reads instead */
export const NOT_READ_WHOLE = `Not run: this holds more commands than Silo can check in one call (${MAX_COMMANDS}, or ${MAX_DEPTH} inside each other), so the user's permission rules could not be held to it. Split it into several calls.`;

/** Redirection targets that write nothing */
export const NULL_DEVICES = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);
