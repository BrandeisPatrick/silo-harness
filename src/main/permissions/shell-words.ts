/** A simple command and the operator before it ('' for the first; ';', '\n', '&&', '||', '|', '&'). */
interface Part {
  cmd: string;
  op: string;
  /** Where its text starts in the line (just after the operator before it) */
  at: number;
}

/**
 * Split a command line into simple commands on newlines, ;, &, &&, |, || (quote-aware). It knows nothing of comments and
 * here-documents: here-docs.ts takes those out before. The text of $(…), <(…), >(…) and backticks stays inside its simple
 * command; & and | that belong to a redirection (2>&1, &>f, >|f) do not split.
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
export function closingParen(s: string, open: number): number {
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
  /** What it is given to read as text: <<< "x" */
  strings: string[];
  /** The here-documents it opens, by the number here-docs.ts gave them */
  docs: number[];
}

/** Stands after << for a here-document that was taken out of the line: its number, between two characters no command has */
export const docMark = (n: number): string => `\ue000${n}\ue001`;
const DOC_MARK = /\ue000(\d+)\ue001/g;
/** A command as it is written, without such marks */
export const unmarked = (text: string): string => text.replace(DOC_MARK, '');

const BREAKS = new Set([' ', '\t', '\n', '<', '>', '|', ';', '&']);

export function lex(cmd: string): Lexed {
  const out: Lexed = { words: [], raw: [], writes: [], reads: [], strings: [], docs: [] };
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
      if (op === '<<<') out.strings.push(target);
      if (op === '<<' || op === '<<-') for (const [, number] of target.matchAll(DOC_MARK)) out.docs.push(Number(number));
      if (op.startsWith('<<') || op === '<&') continue;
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
const WRAPPER_VALUE_FLAGS: Record<string, string[]> = { env: ['-u', '-P', '-a', '--unset', '--argv0'], nice: ['-n', '--adjustment'], caffeinate: ['-t', '-w'], time: ['-o', '-f'] };
/** Words that start a command without being its program */
export const LEADERS = new Set(['!', '{', '(', 'do', 'then', 'else', 'elif', 'if', 'while', 'until']);
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;

/** env's options that say where its program runs (-C dir) and that hold its words in one (-S "cat a.txt"): the option and its value, in one word or two */
const ENV_OPTION = /^(?:-[iv0]*([CS])|--(chdir|split-string)(?==|$))=?([\s\S]*)$/;

/**
 * A simple command's program and arguments: leading keywords, env assignments and wrappers (env, nohup, time …) skipped.
 * `into`: the folders env moves to first, one after another.
 */
export function argvOf(simple: string): { argv: string[]; assigns: boolean; lexed: Lexed; into: string[] } {
  const lexed = lex(simple);
  const w = lexed.words.slice();
  if (w[0] && /^[({]./.test(w[0])) w[0] = w[0].replace(/^[({]+/, '');
  let i = 0;
  let assigns = false;
  const into: string[] = [];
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
        const given = w[i] === 'env' ? ENV_OPTION.exec(w[j]) : null;
        if (given) {
          const value = given[3] || (w[j + 1] ?? '');
          w.splice(j, given[3] ? 1 : 2, ...(given[1] === 'S' || given[2] === 'split-string' ? words(value) : []));
          if (given[1] === 'C' || given[2] === 'chdir') into.push(value);
          continue;
        }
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
  return { argv, assigns, lexed, into };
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

/** Redirection targets that write nothing */
export const NULL_DEVICES = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);
