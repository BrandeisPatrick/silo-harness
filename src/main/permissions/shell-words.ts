import path from 'node:path';
import { type Aside, asides, type Asides, docCommands } from './here-docs';

/** A simple command and the operator before it ('' for the first; ';', '\n', '&&', '||', '|', '&'). */
interface Part {
  cmd: string;
  op: string;
  /** Where its text starts in the line (just after the operator before it) */
  at: number;
  /** A line of a here-document that is only kept (Reading.runs) */
  text?: boolean;
}

/** How a line is read: with its here-documents and comments for what they are, and whether a shell may run those */
interface Reading extends Asides {
  runs: boolean;
}
/** As if there were none: a quote in one is a quote like any other */
const PLAIN: Reading = { docs: false, comments: false, runs: false };
const LINE: Reading = { docs: true, comments: true, runs: false };

/** What the reader of a line has to know of its here-documents and comments */
interface Marks {
  /** Where one starts or ends: no quote and no bracket is open there */
  resets: Set<number>;
  /** … a here-document, whose text starts a command */
  starts: Set<number>;
  /** One inside $(…) or `…`, from where to where: passed over */
  skips: Map<number, number>;
  /** The here-documents that are only kept */
  texts: { at: number; end: number }[];
  /** The commands in here-documents that the shell runs while it reads them */
  put: string[];
  /** False when they stand too deep inside each other */
  whole: boolean;
}

function marksOf(line: string, how: Reading): Marks {
  const out: Marks = { resets: new Set(), starts: new Set(), skips: new Map(), texts: [], put: [], whole: true };
  const add = (list: Aside[], from: number, depth: number): void => {
    for (const { at, end, inside, doc } of list) {
      if (inside) {
        out.skips.set(from + at, from + end);
        continue;
      }
      out.resets.add(from + at).add(from + end);
      if (!doc) continue;
      out.starts.add(from + at);
      if (!doc.literal) out.put.push(...docCommands(doc.body, closingParen));
      if (!how.runs) out.texts.push({ at: from + at, end: from + end });
      else {
        // (a script's shell knows comments)
        const more = asides(doc.body, { docs: true, comments: true });
        if (depth < MAX_DEPTH) add(more, from + at, depth + 1);
        else if (more.some((a) => a.doc)) out.whole = false;
      }
    }
  };
  add(asides(line, how), 0, 0);
  return out;
}

/**
 * Split a command line into simple commands on newlines, ;, &, &&, |, || (quote-aware). The text of $(…), <(…), >(…) and
 * backticks stays inside its simple command; & and | that belong to a redirection (2>&1, &>f, >|f) do not split. The
 * lines of a here-document are read as commands too, whoever gets them; a quote in one ends with it.
 */
export function splitParts(command: string, marks = marksOf(command, LINE)): Part[] {
  const { resets, starts, skips } = marks;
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
    const past = skips.get(i);
    if (past !== undefined) {
      cur += command.slice(i, past);
      i = past - 1;
      continue;
    }
    if (resets.has(i)) {
      quote = null;
      depth = 0;
      if (cur.trim() && starts.has(i)) {
        push('\n');
        at = i;
      }
    }
    const c = command[i];
    if (quote === "'") {
      cur += c;
      if (c === "'") quote = null;
      continue;
    }
    if (c === '\\' && i + 1 < command.length && !resets.has(i + 1)) {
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
  let k = 0;
  return parts
    .map((p) => {
      while (k < marks.texts.length && marks.texts[k].end <= p.at) k++;
      return { cmd: p.cmd.trim(), op: p.op, at: p.at, text: k < marks.texts.length && marks.texts[k].at <= p.at };
    })
    .filter((p) => p.cmd);
}

/** Split a command line into simple commands on newlines, ;, &, &&, |, || (see splitParts). */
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
function closingParen(s: string, open: number, skips?: Map<number, number>): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < s.length; i++) {
    const past = skips?.get(i);
    if (past !== undefined) {
      i = past - 1;
      continue;
    }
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
export function substitutions(s: string, marks = marksOf(s, LINE)): { inner: string[]; found: boolean } {
  const { resets, skips } = marks;
  const inner: string[] = [];
  let found = false;
  let dq = false;
  for (let i = 0; i < s.length; i++) {
    if (resets.has(i)) dq = false;
    const c = s[i];
    if (c === '\\') {
      if (!resets.has(i + 1)) i++;
      continue;
    }
    if (c === "'" && !dq) {
      i++;
      while (i < s.length && s[i] !== "'" && !resets.has(i)) i++;
      if (s[i] !== "'") i--;
      continue;
    }
    if (c === '"') {
      dq = !dq;
      continue;
    }
    if (c === '`') {
      let j = i + 1;
      while (j < s.length && s[j] !== '`') j = skips.get(j) ?? j + (s[j] === '\\' ? 2 : 1);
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
      const j = closingParen(s, i + 1, skips);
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
      const j = closingParen(s, i + 1, skips);
      inner.push(s.slice(i + 2, j));
      found = true;
      i = j;
    }
  }
  return { inner, found };
}

/** Whether a line has a substitution, in any of the ways it may be read (simpleCommands) */
export const substitutes = (line: string): boolean => [LINE, PLAIN].some((how) => substitutions(line, marksOf(line, how)).found);

/** A simple command lexed: its words (quotes removed, redirections left out) and what it redirects into and from. */
export interface Lexed {
  words: string[];
  /** Files written by > >> >| &> &>> >&file <> */
  writes: string[];
  /** Files read by < and <> */
  reads: string[];
}

const BREAKS = new Set([' ', '\t', '\n', '<', '>', '|', ';', '&']);

export function lex(cmd: string): Lexed {
  const out: Lexed = { words: [], writes: [], reads: [] };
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
  }
  return out;
}

const WRAPPERS = new Set(['env', 'nohup', 'time', 'nice', 'exec', 'command', 'builtin', 'caffeinate']);
/** A wrapper's options that take a value */
const WRAPPER_VALUE_FLAGS: Record<string, string[]> = { env: ['-u', '-C', '-S', '-P'], nice: ['-n'], caffeinate: ['-t', '-w'], time: ['-o', '-f'] };
/** Words that start a command without being its program */
const LEADERS = new Set(['!', '{', '(', 'do', 'then', 'else', 'elif', 'if', 'while', 'until']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;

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

function without(text: string, ranges: Iterable<readonly [number, number]>): string {
  let out = '';
  let from = 0;
  for (const [at, end] of ranges) {
    out += text.slice(from, at);
    from = end;
  }
  return out + text.slice(from);
}

function readCommands(command: string, how: Reading): Commands {
  const out: Commands = { all: [], whole: true };
  const walk = (text: string, depth: number, how: Reading) => {
    const marks = marksOf(text, how);
    if (!marks.whole) out.whole = false;
    const seen = new Set<string>();
    const into = (inner: string[], how: Reading): void => {
      if (inner.length && depth >= MAX_DEPTH) out.whole = false;
      else for (const n of inner) walk(n, depth + 1, how);
    };
    const parts = splitParts(text, marks);
    for (const [k, p] of parts.entries()) {
      if (out.all.length >= MAX_COMMANDS) return void (out.whole = false);
      out.all.push(p.cmd);
      const as = p.text ? PLAIN : how;
      const own = marksOf(p.cmd, as);
      // (and without those inside it, whose quotes would hide what comes after them: x=$(cat <<EOF …) > file)
      if (own.skips.size) out.all.push(without(p.cmd, own.skips));
      const { inner } = substitutions(p.cmd, own);
      for (const n of inner) seen.add(n);
      into(inner, as);
      const nested = nestedCommands(argvOf(p.cmd).argv, k > 0 && p.op === '|' ? parts[k - 1].cmd : null);
      const runs = as.runs || (as.docs && nested.some(mayRun));
      into(nested, { ...as, runs });
      // (the shell of sh -c knows comments, whatever the one around it does)
      if (as.docs && !as.comments) into(nested, { ...as, runs, comments: true });
    }
    into(marks.put.filter((n) => !seen.has(n)), how);
  };
  walk(command.trim(), 0, how);
  return out;
}

/** Programs that make no command of what they read, and start no file: a script in a here-document beside them stays a text */
const KEEPS = new Set(['', 'cat', 'tee', 'echo', 'printf', 'head', 'tail', 'grep', 'rg', 'wc', 'sort', 'diff', 'ls', 'mkdir', 'cd', 'pwd', 'touch', 'true', 'false', 'test', '[', 'date', 'git', 'gh', 'python', 'python3', 'node', 'ruby', 'perl', 'php', 'psql', 'mysql', 'sqlite3', 'jq', 'awk', 'sed', 'for', 'done', 'fi', 'esac', '}']);
/** Files no shell reads */
const NO_SCRIPT = /\.(?:md|markdown|txt|rst|csv|tsv|html?|css|scss|svg|xml|[cm]?[jt]sx?|json[c5]?|ya?ml|toml|ini|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|m|cs|php|sql|graphql|proto|vue|svelte|tf)$/i;

/** Whether something in the line may run a here-document of it as a shell does: then a comment in that hides nothing either */
function mayRun(command: string): boolean {
  const docs = asides(command, LINE).flatMap((a) => (a.doc ? [{ at: a.at, end: a.end, ...a.doc }] : []));
  if (!docs.length) return false;
  // The line without them, << and the name too; what stood before a << is known by where it is
  const ranges = docs.flatMap((d) => [[d.from, d.to] as const, [d.at, d.end] as const]).sort((x, y) => x[0] - y[0]);
  const rest = without(command, ranges);
  if (/\bPATH=|(?:^|[\s/"'])\.(?:git|husky)\//.test(rest)) return true;
  const programs = readCommands(rest, LINE).all.map((c) => commandArgv(c)[0] ?? '');
  const others = programs.filter((p) => !KEEPS.has(p));
  if (!others.length) return false;
  if (others.some((p) => !/^[\w-]+$/.test(p) || SHELLS.has(p) || ['source', 'eval', 'alias', 'function'].includes(p))) return true;
  // Another program may start a file of the line, or read one of them itself: not one that is plainly put into such a file
  return !docs.every((d) => {
    const row = command.slice(command.lastIndexOf('\n', d.from) + 1, d.at);
    const [first] = splitParts(row, marksOf(row, PLAIN)).filter((p) => p.cmd.includes('<<'));
    const { argv, writes } = commandShape(first?.cmd ?? '');
    return KEEPS.has(argv[0] ?? '') && writes.length > 0 && writes.every((f) => NO_SCRIPT.test(f));
  });
}

/**
 * The commands of a line in every way it may be read: as the shell reads it, as a terminal tab's zsh does (a # starts no
 * comment there), and with every quote for one, wherever it stands. One that any of them sees counts.
 */
function simpleCommands(command: string): Commands {
  const out = readCommands(command, PLAIN);
  const line = command.trim();
  // (also in a text for sh -c)
  const comments = line.includes('#');
  const docs = line.includes('<<');
  if (!comments && !docs) return out;
  const runs = mayRun(line);
  const ways = [readCommands(line, { ...LINE, runs }), ...(comments && docs ? [readCommands(line, { docs: true, comments: false, runs })] : []), out];
  const all: string[] = [];
  for (const w of ways) {
    const known = new Set(all);
    for (const c of w.all) if (!known.has(c)) all.push(c);
  }
  return { all, whole: ways.every((w) => w.whole) };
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
