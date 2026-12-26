// The one reader of shell text, with shell-commands.ts: here every quote and expansion of zsh and bash, one inside the
// other, as those shells read them. Whatever looks for the end of a quote, of a command or of a line asks these two. A
// quote that ends one character early or late hides a command; so what cannot be followed to its end is said to be so
// (`closed`), and a line with such a place is not run (unreadReason in shell-line.ts). They read, and judge nothing.

/** Whose rules: 'sh' is a plain one (no $'…'), 'tab' the zsh of a terminal tab, where a # starts no comment */
export type Dialect = 'zsh' | 'bash' | 'sh' | 'tab';

/** Where a place is: among a command's words; in "…"; in ${…}, outside double quotes and inside; in $((…)); in a here-document */
export type Place = 'code' | 'double' | 'brace' | 'quotedBrace' | 'sum' | 'body';

export interface Piece {
  /** 'command' $(…), 'process' <(…) >(…) =(…), 'name' $x, 'param' ${…}, 'sum' $((…)) and ((…)); 'text' stands for itself */
  kind: 'text' | 'escape' | 'single' | 'ansi' | 'double' | 'command' | 'tick' | 'process' | 'name' | 'param' | 'sum';
  at: number;
  end: number;
  /** What stands between its quotes or brackets */
  from: number;
  to: number;
  /** How that is read on; null when nothing in it means anything */
  inner: Place | null;
  /** Its end is there, and the end of everything in it */
  closed: boolean;
  /** The commands of a $(…) or <(…) */
  code?: Code;
  docs?: Doc[];
}

/** A here-document, by where it is in the text */
export interface Doc {
  /** Its name, as it is written and as the line that ends it says it */
  from: number;
  to: number;
  name: string;
  /** Its name is in quotes (<<'EOF'): the shell puts nothing into it */
  literal: boolean;
  /** <<-: the tabs its lines start with do not count */
  tabs: boolean;
  /** Its text, and where the line goes on after the name that ends it */
  at: number;
  end: number;
  after: number;
  /** The line that ends it is there */
  closed: boolean;
}

/** A sign without its other half: a quote, a bracket, <<EOF, case */
export interface Opened {
  at: number;
  sign: string;
}

/** A simple command: the operator before it, where it starts, and its text, which comments and here-documents cut in pieces */
export interface Command {
  op: string;
  at: number;
  spans: [number, number][];
  /** It is what follows a && or || in a [[ … ]], and no command to zsh and bash */
  test: boolean;
}

export interface Code {
  end: number;
  closed: boolean;
  /** What has no end in it, or closes nothing, and where */
  open?: Opened;
  commands: Command[];
  docs: Doc[];
}

/**
 * A line may be of any length, and somebody else wrote it. What reads it counts its steps (not the time: the same line
 * always gets the same answer), and gives up when there were too many: the line is not run then.
 */
class TooManySteps extends Error {}
let stepsLeft = Infinity;
export function spend(steps: number): void {
  stepsLeft -= steps;
  if (stepsLeft < 0) throw new TooManySteps();
}
/** What `work` gives, or `beyond` when it takes more than so many steps (or goes deeper than the program can). `steps.left`: what others leave for the next */
export function within<T>(steps: { left: number }, work: () => T, beyond: T): T {
  const had = stepsLeft;
  stepsLeft = steps.left;
  try {
    return work();
  } catch (e) {
    if (e instanceof TooManySteps || e instanceof RangeError) return beyond;
    throw e;
  } finally {
    steps.left = Math.max(0, stepsLeft);
    stepsLeft = had;
  }
}

/** Quotes and brackets inside each other: more than this is not followed */
const DEEPEST = 100;
/** Runs of characters that mean nothing in a place */
const PLAIN: Record<Place, RegExp> = {
  code: /[^\s\\'"`$<>=;&|(){}#[!^]+/y,
  double: /[^\\"`$!]+/y,
  brace: /[^\\'"`$<>={}!]+/y,
  quotedBrace: /[^\\'"`$}!]+/y,
  sum: /[^\\'"`$()[\]!]+/y,
  body: /[^\\`$]+/y,
};
/** What may stand before the = of an =(…) that zsh runs: x==(cmd), ${x:+=(cmd)}. But x+=(a b) is a list */
const BEFORE_PROCESS = /[\s=;|&({<>:+?-]/;
/** Other ways zsh puts a value in: $~x as a pattern, $=x as words, $^x once for each part of what stands around it */
const ANOTHER_WAY = /[~=^]+/y;
/** What a sticky expression matches at `i`, or '' */
export function matchAt(re: RegExp, s: string, i: number): string {
  re.lastIndex = i;
  return re.exec(s)?.[0] ?? '';
}

const ANSI: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
/** What $'…' says */
const ansiText = (s: string): string =>
  s.replace(/\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|c([\s\S])|([\s\S]))/g, (_, x, u, U, o, c, one) => {
    if (one !== undefined) return ANSI[one] ?? one;
    if (c !== undefined) return String.fromCharCode(c.charCodeAt(0) & 31);
    const code = o !== undefined ? parseInt(o, 8) & 255 : parseInt(x ?? u ?? U, 16);
    return code > 0x10ffff ? '\ufffd' : String.fromCodePoint(code);
  });

/** A text, and how one shell reads its quotes; what its commands are is for the class that extends it (shell-commands.ts) */
export abstract class QuoteReader {
  /** zsh and bash read it differently, or may */
  odd = false;
  /** A comment in it is more than words to a terminal's zsh */
  commented = false;
  /** A terminal's zsh puts an earlier command into it, for a ! or a ^ */
  recalls = false;
  /** There is a | in the brackets of a pattern, which ends no command: *.(js|map) */
  patterns = false;
  readonly zsh: boolean;
  private deep = 0;
  private readonly codes = new Map<number, Code>();
  private readonly sums = new Map<number, number>();
  /** What `around` found, by its kind of place and where it starts */
  private readonly found = new Map<string, Piece>();

  constructor(
    readonly s: string,
    readonly dialect: Dialect = 'zsh',
  ) {
    this.zsh = dialect === 'zsh' || dialect === 'tab';
  }

  /** The commands from `from` up to the ) that ends the $(…) they are in */
  protected abstract commandsFrom(from: number): Code;

  /** What stands at `i`, whole: a quote, an expansion, or plain characters */
  piece(i: number, place: Place): Piece {
    const { s } = this;
    spend(1);
    const run = matchAt(PLAIN[place], s, i).length;
    if (run) return this.text(i, run);
    const c = s[i];
    const next = s[i + 1];
    const quoted = place !== 'code' && place !== 'brace';
    if (c === '\\') {
      const end = Math.min(i + 2, s.length);
      return { kind: 'escape', at: i, end, from: i + 1, to: end, inner: null, closed: end === i + 2 || this.dialect !== 'tab' };
    }
    if (c === '`') return this.plain('tick', i, i + 1, '`', true);
    if (c === '$') return this.dollar(i, place, quoted);
    if (c === "'" && !quoted) return this.plain('single', i, i + 1, "'", false);
    if ((c === "'" && place === 'quotedBrace') || ((c === "'" || c === '"') && place === 'sum')) {
      // "${x:-'}'}", $(( "1" )): a quote to bash, though it runs a $(…) in it; to zsh a character like others
      this.odd = true;
      // (a " between '…' in x['…']=1 and $(('…')) is one like others)
      if (!this.zsh) return this.around('double', i, i + 1, c === "'" && place === 'sum' ? 'body' : 'double', c);
    } else if (c === '"' && place !== 'body') return this.around('double', i, i + 1, 'double', '"');
    if (next === '(' && !quoted && this.dialect !== 'sh' && (c === '<' || c === '>' || c === '=')) {
      if (place === 'brace') this.odd = true;
      if (c === '=' ? i === 0 || (BEFORE_PROCESS.test(s[i - 1]) && !(place === 'code' && s[i - 1] === '+')) : place === 'code' || !this.zsh) return this.commandsIn('process', i, i + 2);
    }
    if (c === '!' || c === '^') this.recall(i);
    return this.text(i, 1);
  }

  private text(i: number, length: number): Piece {
    return { kind: 'text', at: i, end: i + length, from: i, to: i + length, inner: null, closed: true };
  }

  /** A ! that a terminal's zsh takes for "the last command that …", or a ^ for "the last command with …" */
  private recall(i: number): void {
    const next = this.s[i + 1];
    if (this.dialect === 'tab' && (this.s[i] === '!' ? next !== undefined && !/[\s;=(']/.test(next) : i === 0 || this.s[i - 1] === '\n')) this.recalls = true;
  }

  /** A quote that nothing else ends, whatever stands in it; `escapes`: but not after a backslash */
  private plain(kind: 'single' | 'ansi' | 'tick', at: number, from: number, close: string, escapes: boolean): Piece {
    const { s } = this;
    let j = from;
    while (j < s.length && s[j] !== close) {
      if (s[j] === '!' && kind === 'tick') this.recall(j);
      j += escapes && s[j] === '\\' ? 2 : 1;
    }
    const closed = j < s.length;
    return { kind, at, end: closed ? j + 1 : s.length, from, to: Math.min(j, s.length), inner: kind === 'tick' ? 'code' : null, closed };
  }

  /** What is read as `inner` until `close` */
  private around(kind: 'double' | 'param' | 'sum', at: number, from: number, inner: Place, close: string): Piece {
    const { s } = this;
    const key = `${inner} ${close} ${at}`;
    const had = this.found.get(key);
    if (had) return had;
    const out: Piece = { kind, at, end: s.length, from, to: s.length, inner, closed: false };
    if (this.deep >= DEEPEST) return out;
    this.found.set(key, out);
    this.deep++;
    let closed = true;
    let braces = 0;
    for (let j = from; j < s.length; ) {
      const c = s[j];
      if (c === close && !braces) {
        Object.assign(out, { end: j + 1, to: j, closed });
        break;
      }
      // $[ a[1] ]
      if (inner === 'sum' && (c === '[' || c === ']')) {
        braces += c === '[' ? 1 : -1;
        j++;
        continue;
      }
      if (inner === 'brace' && (c === '{' || c === '}')) {
        // ${x:-{a}}: zsh counts them, for bash the first } ends it
        this.odd = true;
        if (this.zsh) braces += c === '{' ? 1 : -1;
        j++;
        continue;
      }
      const p = this.piece(j, inner);
      if (p.docs) (out.docs ??= []).push(...p.docs);
      closed &&= p.closed;
      // (plain characters go on past a ' that ends this)
      const stop = p.kind === 'text' && close === "'" ? s.indexOf(close, j) : -1;
      j = stop >= 0 && stop < p.end ? stop : p.end;
    }
    this.deep--;
    return out;
  }

  private commandsIn(kind: 'command' | 'process', at: number, from: number): Piece {
    const code = this.code(from);
    const found = this.s[code.end] === ')';
    return { kind, at, end: code.end + (found ? 1 : 0), from, to: code.end, inner: 'code', closed: code.closed && found, code, ...(code.docs.length ? { docs: code.docs } : {}) };
  }

  private dollar(i: number, place: Place, quoted: boolean): Piece {
    const { s } = this;
    const next = s[i + 1];
    if (next === '(') return (s[i + 2] === '(' && this.sumAt(i, i + 2)) || this.commandsIn('command', i, i + 2);
    if (next === '{') {
      const p = this.around('param', i, i + 2, quoted ? 'quotedBrace' : 'brace', '}');
      // ${x@P}: bash alone runs what is in x
      if (s.startsWith('@P', p.to - 2)) this.odd = true;
      return p;
    }
    if (this.dialect !== 'sh') {
      if (next === '[') return this.around('sum', i, i + 2, 'sum', ']');
      if (next === "'" && place === 'quotedBrace') this.odd = true;
      if (next === "'" && (!quoted || (place === 'quotedBrace' && !this.zsh))) return this.plain('ansi', i, i + 2, "'", true);
    }
    if (next === '"' && !quoted) return this.around('double', i, i + 2, 'double', '"');
    if (next === '$') {
      // $$'…': to bash the shell's number before a '…', to zsh a $ before a $'…'
      const differ = /['"({[$]/.test(s[i + 2] ?? '');
      this.odd ||= differ;
      if (differ && this.zsh) return this.text(i, 1);
    }
    // (git push$~x and git push$~ are git push to zsh)
    const from = i + 1 + (this.zsh ? matchAt(ANOTHER_WAY, s, i + 1).length : 0);
    // ($12 is one variable to zsh, and to the others $1 and a 2)
    const name = matchAt(this.zsh ? /[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[?#@*!$-]/y : /[A-Za-z_][A-Za-z0-9_]*|[0-9?#@*!$-]/y, s, from);
    if (name === '!') this.recall(from);
    const end = from + name.length;
    return end > i + 1 ? { kind: 'name', at: i, end, from, to: end, inner: null, closed: true } : this.text(i, 1);
  }

  /** The arithmetic of a $((…)) or ((…)) at `at`, whose second ( is at `open`; null when it is two brackets: ((a); (b)) */
  sumAt(at: number, open: number): Piece | null {
    const to = this.sumEnd(open);
    if (to < 0 || this.s[to + 1] !== ')') return null;
    // $(( '`a' )); rm x; echo $(( '`a' )): where a ` of it stands in quotes, zsh may find no sum and take two brackets.
    // When those end elsewhere, nobody can tell which it is
    const text = this.zsh ? this.s.slice(open, to) : '';
    const differ = text.includes('`') && /['"]/.test(text) && this.commandsIn('command', at, open).end !== to + 2;
    const docs = this.s.slice(open, to).includes('<<') ? this.pieces(open + 1, to, 'sum').flatMap((p) => p.docs ?? []) : [];
    return { kind: 'sum', at, end: to + 2, from: open + 1, to, inner: 'sum', closed: !differ, ...(docs.length ? { docs } : {}) };
  }

  /** The ) that closes the ( at `open` in arithmetic; -1 without one */
  private sumEnd(open: number): number {
    const known = this.sums.get(open);
    if (known !== undefined) return known;
    if (this.deep >= DEEPEST) return -1;
    this.deep++;
    // `level`: how many [ stand open there; `low`: the fewest since
    const opens: { at: number; level: number; low: number }[] = [];
    let level = 0;
    for (let j = open; j < this.s.length; ) {
      // (to zsh a \( is a bracket too)
      if (this.zsh && this.s[j] === '\\' && this.s[j + 1] === '(') {
        this.odd = true;
        j++;
      }
      if (this.s[j] === '(') opens.push({ at: j++, level, low: level });
      else if (this.s[j] === ')') {
        const { at, level: from, low } = opens.pop()!;
        // $(( ] ⏎ cmd ⏎ )): with a [ or a ] too many, zsh takes it for a command
        const whole = level === from && low === from;
        if (!whole) this.odd = true;
        this.sums.set(at, whole || !this.zsh ? j : -1);
        j++;
        if (!opens.length) break;
        opens[opens.length - 1].low = Math.min(opens[opens.length - 1].low, low);
      } else {
        const p = this.piece(j, 'sum');
        if (!p.closed) break;
        if (p.kind === 'text' && this.s[j] === '[') level++;
        else if (p.kind === 'text' && this.s[j] === ']') opens[opens.length - 1].low = Math.min(opens[opens.length - 1].low, --level);
        j = p.end;
      }
    }
    this.deep--;
    for (const o of opens) this.sums.set(o.at, -1);
    return this.sums.get(open) ?? -1;
  }

  /** The commands of a $(…) that starts before `from`, up to the ) that ends it */
  private code(from: number): Code {
    const had = this.codes.get(from);
    if (had) return had;
    if (this.deep >= DEEPEST) return { end: this.s.length, closed: false, commands: [], docs: [] };
    this.deep++;
    const code = this.commandsFrom(from);
    this.deep--;
    this.codes.set(from, code);
    return code;
  }

  /** Everything from one place to another, in order */
  pieces(from: number, to: number, place: Place): Piece[] {
    const out: Piece[] = [];
    for (let i = from; i < to; i = out[out.length - 1].end) out.push(this.piece(i, place));
    return out;
  }

  /** What a piece without an end leaves open: the innermost of what is in it */
  opened(p: Piece, deep = 0): Opened {
    if (p.code?.open) return p.code.open;
    const inner = p.inner && !p.code && deep < DEEPEST ? this.pieces(p.from, p.to, p.inner).find((q) => !q.closed) : undefined;
    return inner ? this.opened(inner, deep + 1) : { at: p.at, sign: this.s.slice(p.at, p.from) };
  }

  /** `visit` for each piece from one place to another, and for those inside one while it answers true */
  walk(visit: (p: Piece, place: Place) => boolean, place: Place = 'code', from = 0, to = this.s.length, deep = 0): void {
    if (deep > DEEPEST) return;
    for (const p of this.pieces(from, to, place)) {
      if (!visit(p, place) || !p.inner) continue;
      // (a comment in a $(…) is none of its words)
      if (p.code) for (const c of p.code.commands) for (const [a, b] of c.spans) this.walk(visit, 'code', a, b, deep + 1);
      else this.walk(visit, p.inner, p.from, p.to, deep + 1);
    }
  }

  /** What a piece says once its quotes are gone; an expansion stays as it is written */
  value(p: Piece, place: Place = 'code'): string {
    const { s } = this;
    const written = s.slice(p.at, p.end);
    if (p.kind === 'escape') {
      const c = s.slice(p.from, p.to);
      // (git push\ with nothing behind it: zsh drops the \ and runs git push)
      return c === '\n' || !c ? '' : place === 'code' ? c : /[$`"\\]/.test(c) ? c : written;
    }
    if (p.kind === 'single') return s.slice(p.from, p.to);
    if (p.kind === 'ansi') return ansiText(s.slice(p.from, p.to));
    if (p.kind === 'double') return this.pieces(p.from, p.to, 'double').map((q) => this.value(q, 'double')).join('');
    if (p.kind === 'name') return p.to > p.from ? `$${s.slice(p.from, p.to)}` : '';
    if (p.kind === 'param' && this.zsh) return written.replace(/^\$\{[~=^]+/, '${');
    return written;
  }

  /** … in a word that may go on: "$x"'y' says ${x}y, not $xy */
  said(p: Piece): string {
    const value = this.value(p);
    const goesOn = (p.kind === 'name' || p.kind === 'double') && matchAt(/["'\\]*\w/y, this.s, p.end);
    return goesOn ? value.replace(/\$(\w+)$/, '${$1}') : value;
  }

  /** The text of a `…`, as the shell runs it; `quoted`: it stands in double quotes */
  tickText(p: Piece, quoted: boolean): string {
    return this.s.slice(p.from, p.to).replace(quoted ? /\\([\\`$"])/g : /\\([\\`$])/g, '$1');
  }

  /** The text of a here-document that starts at `i`, up to the line with its name; gives where the line goes on. `nested`: in a $(…) */
  body(doc: Doc, i: number, nested: boolean): number {
    const { s } = this;
    const n = s.length;
    Object.assign(doc, { at: i, end: n, after: n });
    for (let row = i; row <= n && !doc.closed; ) {
      const lineAt = (from: number): string => s.slice(from, s.indexOf('\n', from) < 0 ? n : s.indexOf('\n', from));
      let last = lineAt(row);
      let end = row + last.length;
      let line = last;
      // Without quotes around its name a backslash at the end of a line joins the next one to it
      if (!doc.literal && joins(last)) {
        const lines: string[] = [];
        for (; end < n && joins(last); end += 1 + last.length) {
          lines.push(last.slice(0, -1));
          last = lineAt(end + 1);
        }
        line = lines.join('') + last;
      }
      const said = doc.tabs ? line.replace(/^\t+/, '') : line;
      // $(cat <<EOF … EOF): bash takes a line that starts with the name when a ) comes on it, zsh does not
      const early = nested && said !== doc.name && said.startsWith(doc.name) && said.includes(')', doc.name.length);
      if (early) this.odd = true;
      if (said === doc.name) Object.assign(doc, { end: row, after: Math.min(end + 1, n), closed: true });
      else if (early && !this.zsh) Object.assign(doc, { end: row, after: row + line.length - said.length + doc.name.length, closed: true });
      row = end + 1;
    }
    return doc.after;
  }
}

/** What stands before the first word of a command: blanks, and line breaks after a backslash */
export const LEAD = /^(?:[ \t\n]|\\\n)*/;
/** A command without the blanks around it. A \ with the line break after it is one, a blank after a \ is none */
export function trimmed(command: string): string {
  let to = command.length;
  for (;;) {
    while (to && /\s/.test(command[to - 1])) to--;
    if (!joins(command, to)) break;
    if (command[to] !== '\n') {
      to = Math.min(to + 1, command.length);
      break;
    }
    to--;
  }
  return command.slice(0, to).replace(LEAD, '');
}

/** True for a line that ends (at `to`) in a backslash that is not itself after one */
function joins(line: string, to = line.length): boolean {
  let n = 0;
  while (n < to && line[to - 1 - n] === '\\') n++;
  return n % 2 === 1;
}
