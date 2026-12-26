// The other half of the one reader of shell text (shell-quotes.ts): how a line falls into its simple commands. It knows the
// brackets, the words a shell knows itself (case, function, [[ …), comments and here-documents, whose text is no part of
// the line. A name of a command that stands where none of those rules puts one would be missed, so where in doubt it splits.

import { type Code, type Command, type Dialect, type Doc, matchAt, type Opened, type Piece, QuoteReader, trimmed } from './shell-quotes';

/** The most of an x[…]= that is read ahead */
const SUBSCRIPT = 2000;
const REDIRECT = /&>>?[|!]?|<<<|<<-?|<>|<&|<|>>?&?[|!]?/y;
/** A pattern for numbers in zsh */
export const NUMBERS = /<\d*-\d*>/y;
/** x= and x[1]+=, at the start of a word; to zsh 1= too, for what is $1 */
const SETS = /^(?:[A-Za-z_][A-Za-z0-9_]*|\d+)(?:\[[^\]]*\])?\+?=/;
/** … when a list of its own can follow: x=(a b), not x=y=(a b) */
export const LIST = /^(?:[A-Za-z_][A-Za-z0-9_]*|\d+)(?:\[[^\]]*\])?\+?=$/;
/** Words after which another command starts */
const LEADING = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time', 'coproc']);
/** Words that end a group of commands; after one of them these and `then`, `do` … are the shell's own again: { a; } then */
const CLOSING = new Set(['}', 'fi', 'done', 'esac']);
/** What bash takes for the start of a command after `coproc name` and `function name` */
const COMPOUND = new Set(['{', 'if', 'while', 'until', 'for', 'select', 'case', '[[']);

/** Stands among the parts of a command for a blank that is not in the text */
const BLANK: [number, number] = [-1, -1];
/** Words after which bash takes a ( for a bracket of its own, a blank between them or not: if(cmd) then */
const BEFORE_GROUP = new Set([...LEADING, 'for', 'select']);

/** An open bracket, or a `case`: before its `in`, where a pattern may stand, in the commands of one */
interface Frame {
  at: number;
  /** 'commands' ( … ) as a command, 'group' any other: *(N), (a|b); 'list' x=(…), 'loop' for i (…) */
  kind: 'commands' | 'group' | 'list' | 'loop' | 'case';
  /** Where the word it is part of starts */
  word: number;
  /** A command could start where it did */
  first: boolean;
  state?: 'head' | 'pattern' | 'run';
  words?: number;
  braces?: boolean;
}

/** A text, read by one shell's rules */
export class ShellReader extends QuoteReader {
  protected commandsFrom(from: number): Code {
    return new CommandReader(this, from, true).read();
  }

  /**
   * Where the ] of x[a b]=1 is, for the [ at `i`: to bash what is between them is one word, a blank or a ; in it too.
   * 0 for any other [, -1 when it is too far away to be looked for.
   */
  subscript(i: number): number {
    let j = i + 1;
    while (j < this.s.length && this.s[j] !== ']' && j < i + SUBSCRIPT) j = this.piece(j, 'sum').end;
    if (j >= i + SUBSCRIPT) return /\]\+?=/.test(this.s.slice(j, j + 100_000)) ? -1 : 0;
    return /^\]\+?=/.test(this.s.slice(j, j + 3)) && /[\s<>;&|()'"\\]/.test(this.s.slice(i, j)) ? j : 0;
  }
}

/** Splits a text into its simple commands: once, from `i` on */
class CommandReader {
  private readonly s: string;
  private readonly out: Code;
  private readonly frames: Frame[] = [];
  private cur: Command;
  /** Where the part of it that is not in `cur` yet starts */
  private span: number;
  /** Here-documents whose text starts on the next line */
  private waiting: Doc[] = [];
  /** Where the word being read starts; -1 between two */
  private word = -1;
  /** Where the last } ends that is no part of a ${x} or a text in quotes */
  private brace = -1;
  /** The next word is a program's name, or one the shell itself knows */
  private first = true;
  /** The next word is a file: > x */
  private target = false;
  /** What stood before the program: x=1, > x. `case` after the first is a program of that name; to bash after the second too */
  private set = false;
  private sent = false;
  /** The next word starts another command, though no operator says so: after f(), after the ]] of `if [[ x ]] cmd` */
  private split = false;
  /** The word that says how the next ones are read: function, for, repeat, } */
  private after = '';
  /** … and how many came after it */
  private names = 0;
  /** In a [[ … ]]; `known`: that is the shell's own there, not a program of that name (x=1 [[ a && b ]]) */
  private test = false;
  private known = false;

  /** `joins`: what stands in the brackets of a pattern is one word: *.(js|map) */
  constructor(
    private readonly r: ShellReader,
    private i: number,
    private readonly nested: boolean,
    private readonly joins = false,
  ) {
    this.s = r.s;
    this.out = { end: this.s.length, closed: true, commands: [], docs: [] };
    this.cur = { op: '', at: i, spans: [], test: false };
    this.span = i;
  }

  read(): Code {
    const { s, r, out } = this;
    while (this.i < s.length) {
      const { i } = this;
      const c = s[i];
      const next = s[i + 1];
      const f = this.top();
      if (f?.state === 'pattern' && this.word < 0) this.pattern();
      else if (c === '\\' && next === '\n') this.i += 2;
      else if (c === ' ' || c === '\t') {
        this.wordEnd();
        this.i++;
      } else if (c === '#' && this.word < 0 && r.dialect !== 'tab' && f?.kind !== 'group') this.comment();
      else if (c === '\n') this.newLine();
      else if (c === '(') this.open();
      else if (c === ')') {
        if (!this.close()) break;
      } else if (c === ';' || c === '|' || (c === '&' && (next !== '>' || r.dialect === 'sh'))) this.operator();
      else if (c === '<' && matchAt(NUMBERS, s, i)) this.numbers();
      else if (c === '&' || ((c === '<' || c === '>') && next !== '(')) this.redirect();
      else this.inWord();
    }
    this.wordEnd();
    const f = this.top();
    if (f) this.fail(f.at, f.kind === 'case' ? 'case' : '(');
    else if (this.waiting.length) this.failDoc(this.waiting[0]);
    if (this.nested && this.i >= s.length) out.closed = false;
    out.end = Math.min(this.i, s.length);
    this.endCommand('', out.end, out.end);
    return out;
  }

  /** The text is no whole one: `sign` has no other half */
  private fail(at: number, sign: string): void {
    this.out.closed = false;
    this.out.open ??= { at, sign };
  }

  private failDoc(doc: Doc): void {
    this.fail(doc.from, `<<${doc.name}`);
  }

  private top(): Frame | undefined {
    return this.frames[this.frames.length - 1];
  }

  /** Leaves what stands between two places out of the command */
  private cut(from: number, to: number): void {
    if (from > this.span) this.cur.spans.push([this.span, from]);
    this.span = to;
  }

  /** The shell starts another word here, though no blank says so */
  private gap(): void {
    this.r.odd = true;
    this.cut(this.i, this.i);
    this.cur.spans.push(BLANK);
  }

  private endCommand(op: string, from: number, to: number): void {
    this.cut(from, to);
    this.out.commands.push(this.cur);
    this.cur = { op, at: to, spans: [], test: this.test && this.known };
    this.word = -1;
    this.first = !this.test;
    this.target = this.split = this.set = this.sent = false;
    this.reads('');
  }

  /** Something other than an operator starts here */
  private begin(): void {
    if (this.after === 'function' && /[{(]/.test(this.s[this.i])) this.split = true;
    if (this.after === 'coproc' && this.names === 1 && this.s[this.i] === '(') {
      this.r.odd = true;
      this.split = !this.r.zsh;
    }
    if (this.split) this.endCommand(';', this.i, this.i);
  }

  private take(p: Piece): void {
    if (p.docs) this.out.docs.push(...p.docs);
    if (!p.closed) {
      const { at, sign } = this.r.opened(p);
      this.fail(at, sign);
    }
    this.i = p.end;
  }

  private inWord(): void {
    const { s, r, i } = this;
    if (this.word < 0) {
      this.begin();
      this.word = i;
      // {cmd}: to zsh the brace is a word of its own, unless it makes words: {a,b}
      if (s[i] === '{' && this.first && r.zsh && /[^\s}]/.test(s[i + 1] ?? ' ') && !matchAt(/\{[^\s{}]*(?:,|\.\.)/y, s, i)) {
        if (s[i + 1] === '#') r.odd = true;
        this.word = -1;
        this.i++;
        return;
      }
    } else if (s[i] === '[' && this.first && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s.slice(this.word, i))) {
      const end = r.subscript(i);
      if (end) r.odd = true;
      if (end < 0 && !r.zsh) this.fail(i, '[');
      if (end > 0 && !r.zsh) {
        this.i = end;
        return;
      }
    }
    const p = r.piece(i, 'code');
    if (s[i] === '}' && p.kind === 'text') this.brace = p.end;
    this.take(p);
  }

  /** <1-9>: to zsh a pattern for numbers, to bash a file to read and one to write */
  private numbers(): void {
    const { s, r, i } = this;
    r.odd = true;
    if (!r.zsh) return this.redirect();
    if (this.word < 0) {
      this.begin();
      this.word = i;
    }
    this.i += matchAt(NUMBERS, s, i).length;
  }

  /** The word before this place is whole: what it says about the next one */
  private wordEnd(): void {
    if (this.word < 0) return;
    const written = this.s.slice(this.word, this.i);
    const raw = written.replaceAll('\\\n', '');
    // (b}\⏎ cmd: such a } ends a group to zsh, though none is open)
    const ends = this.r.zsh && /\}(?:\\\n)+$/.test(written) && raw.split('}').length > raw.split('{').length;
    if (ends) this.split = true;
    const f = this.top();
    const { after } = this;
    const own = !this.target && !this.test && f?.state !== 'head' && !['list', 'group', 'loop'].includes(f?.kind ?? '') && this.startsAgain(raw);
    // ({ a; } then b; for x do b: what follows is a command, though no operator says so)
    if (own) this.endCommand(';', this.word, this.word);
    else if (after) this.names++;
    this.word = -1;
    // ({ a} always { b }: to zsh the } is a word of its own)
    const shuts = this.r.zsh && this.brace === this.i && raw !== '}' && !this.test && f?.state !== 'head' && !['list', 'group'].includes(f?.kind ?? '') && raw.split('}').length > raw.split('{').length;
    if (this.test && /(?:^|\))\]\]\}*$/.test(raw)) {
      // ([[ (a)]] needs no blank before it, and zsh none behind it in {[[ a ]]}. One taken for the end too early is harmless:
      // what follows counts as commands)
      this.test = this.target = false;
      this.split = true;
    } else if (this.target) {
      this.target = false;
      this.sent = true;
    } else if (f?.state === 'head') {
      if (f.words && (raw === 'in' || (raw === '{' && this.r.zsh))) Object.assign(f, { state: 'pattern', words: 0, braces: raw === '{' });
      else f.words!++;
    } else if (this.test) {
      return;
    } else if (raw === '}' || (this.first && CLOSING.has(raw))) {
      // ({ a }: to bash the } is a word of a)
      if (!this.first) this.r.odd = true;
      this.reads(raw);
      this.first = false;
      if (raw === 'esac' && f?.state === 'run') this.frames.pop();
    } else if (after === 'repeat' || (after === '}' && raw === 'always')) this.split = true;
    else if (this.first && !LEADING.has(raw) && !SETS.test(raw)) {
      this.first = false;
      if (raw === 'case' && this.sent) this.r.odd = true;
      if (raw === 'case' && !this.set && (this.r.zsh || !this.sent)) this.frames.push({ kind: 'case', at: this.i - raw.length, word: -1, first: false, state: 'head', words: 0 });
      else if (raw === '[[') {
        this.test = true;
        this.known = !this.set && !this.sent && this.r.dialect !== 'sh';
      }
      else if (['function', 'for', 'select', 'foreach', 'repeat'].includes(raw)) this.reads(raw);
    } else if (this.first && raw === 'coproc') this.reads(raw);
    else if (this.first && SETS.test(raw)) this.set = true;
    if (!shuts) return;
    this.r.odd = true;
    this.first = false;
    this.reads('}');
  }

  private reads(after: string): void {
    this.after = after;
    this.names = 0;
  }

  /** True for a word that starts a command of its own where others only go on */
  private startsAgain(word: string): boolean {
    const { after, names } = this;
    if (CLOSING.has(after)) return !names && (LEADING.has(word) || CLOSING.has(word));
    if (after === 'for' || after === 'select' || after === 'foreach') return names === 1 && word === 'do';
    if ((after !== 'coproc' && after !== 'function') || names !== 1 || !COMPOUND.has(word)) return false;
    // (coproc name { a; }, function f if a: to zsh these are words like others)
    if (word !== '{' || after === 'coproc') this.r.odd = true;
    return !this.r.zsh;
  }

  private comment(): void {
    const { s, i } = this;
    const stop = s.indexOf('\n', i);
    const end = stop < 0 ? s.length : stop;
    // (on a line of its own, plain words after a # are the arguments of a program that is not there)
    const alone = !this.cur.spans.length && !s.slice(this.span, i).trim();
    if ((alone ? /['"`\\$<>;&|(){}!]/ : /\S/).test(s.slice(i + 1, end))) this.r.commented = true;
    this.cut(i, end);
    this.i = end;
  }

  private newLine(): void {
    if (this.goesOn()) return;
    this.wordEnd();
    const f = this.top();
    this.i++;
    if (f?.kind !== 'list' && f?.state !== 'head' && f?.state !== 'pattern') this.endCommand('\n', this.i - 1, this.i);
    if (!this.waiting.length) return;
    const at = this.i;
    for (const doc of this.waiting) {
      this.i = this.r.body(doc, this.i, this.nested);
      if (!doc.closed) this.failDoc(doc);
    }
    this.waiting = [];
    this.cut(at, this.i);
    if (this.cur.at === at) this.cur.at = this.i;
  }

  private open(): void {
    const { s, r, i, after } = this;
    const raw = this.word < 0 ? '' : s.slice(this.word, i);
    if (LIST.test(raw)) {
      this.frames.push({ kind: 'list', at: i, word: this.word, first: this.first });
      this.word = -1;
      this.first = false;
      this.i++;
      return;
    }
    const none = matchAt(/\([ \t]*\)/y, s, i).length;
    if (raw && !none && ((this.first && BEFORE_GROUP.has(raw)) || after === 'function' || after === 'coproc')) {
      r.odd = true;
      if (!r.zsh) {
        this.gap();
        return this.wordEnd();
      }
    }
    if (none || (raw === 'in' && this.top()?.state === 'head')) {
      if (raw === 'in' && !none) return this.wordEnd();
      // f(): the next word starts what it does
      if (this.word < 0) this.begin();
      this.word = -1;
      this.after = '';
      this.split = true;
      this.i += none;
      return;
    }
    if (this.word < 0) {
      this.begin();
      const loop = after === 'for' || after === 'select' || after === 'foreach';
      const sum = s[i + 1] === '(' && r.dialect !== 'sh' && !this.test && (this.first || loop) ? r.sumAt(i, i + 1) : null;
      if (sum) {
        this.take(sum);
        this.split = true;
        return;
      }
      if (!this.test && (this.first || loop)) {
        this.frames.push({ kind: this.first ? 'commands' : 'loop', at: i, word: -1, first: false });
        this.i++;
        return;
      }
      this.word = i;
    }
    this.frames.push({ kind: 'group', at: i, word: this.word, first: this.first });
    this.i++;
  }

  /** At a ): false when it ends the $(…) this is in */
  private close(): boolean {
    if (this.top()?.kind !== 'group') this.wordEnd();
    const f = this.top();
    if (!f && this.nested) return false;
    // One that closes nothing, or stands in a `case` before its esac: no shell runs that
    if (!f || f.kind === 'case') this.fail(this.i, ')');
    if (f?.kind === 'case') {
      this.frames.pop();
      return true;
    }
    this.i++;
    if (!f) return true;
    this.frames.pop();
    this.first = f.first;
    this.word = f.word;
    if (f.kind === 'commands' || f.kind === 'loop') this.split = true;
    if (f.kind === 'list') {
      this.set = true;
      // x=()# a comment, x=(a)rm b: to zsh the bracket ends the word
      const on = /[^\s;&|<>)]/.test(this.s[this.i] ?? ' ');
      if (on) this.r.odd = true;
      if (this.r.zsh) {
        this.word = -1;
        if (on) this.gap();
      }
    }
    return true;
  }

  /** True for a | or a line end that is taken for a part of the pattern it stands in: x=(a|b), y=a(⏎b) */
  private goesOn(): boolean {
    if (this.top()?.kind !== 'group') return false;
    this.r.patterns = true;
    if (this.joins) this.i++;
    return this.joins;
  }

  private operator(): void {
    const { s, r, i } = this;
    const f = this.top();
    if (s[i] === '|' && this.goesOn()) return;
    this.wordEnd();
    if (f?.kind === 'list') {
      // x=(a; b): zsh takes the ; for a blank, and nothing else of the kind may stand there
      if (s[i] !== ';' || !r.zsh) this.fail(f.at, '(');
      this.i++;
      return;
    }
    const ends = f?.state === 'run' ? matchAt(/;;&|;[;&|]/y, s, i).length : 0;
    if (ends) f!.state = 'pattern';
    const op = ends ? ';' : matchAt(/&&|\|\||\|&|&[|!]|[;&|]/y, s, i);
    this.i += ends || op.length;
    // (no test goes on behind one)
    if (op === ';' || (op[0] === '&' && op !== '&&')) this.test = false;
    this.endCommand(op === '|&' ? '|' : op[0] === '&' && op !== '&&' ? '&' : op, i, this.i);
  }

  private redirect(): void {
    const { s, r, i } = this;
    // (2> and {out}>: what goes somewhere, no word)
    const before = this.word < 0 ? '' : s.slice(this.word, i);
    // (2\⏎>x: to zsh the 2 is a word)
    const joined = before.includes('\\\n');
    const named = joined ? before.replaceAll('\\\n', '') : before;
    const numbered = /^(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(named);
    // (nor does it know a number of two digits: 10>x)
    const word = joined || /^\d\d/.test(named);
    if (numbered && word) r.odd = true;
    if (numbered && !(word && r.zsh)) this.word = -1;
    else this.wordEnd();
    // (f() >x cmd, function >x cmd: what the function does starts here)
    if (this.after === 'function') this.split = true;
    if (this.split) this.begin();
    const list = this.top();
    if (list?.kind === 'list') this.fail(list.at, '(');
    let op = matchAt(REDIRECT, s, i);
    if (op.endsWith('!')) {
      // >! cmd: to bash the ! is the file
      r.odd = true;
      if (!r.zsh) op = op.slice(0, -1);
    }
    // >>(cmd): to zsh a > into a >(cmd)
    if (op === '>>' && s[i + 2] === '(' && r.zsh) op = '>';
    this.i += op.length;
    this.target = true;
    if (op !== '<<' && op !== '<<-') return;
    this.target = false;
    while (/[ \t]/.test(s[this.i] ?? '') || s.startsWith('\\\n', this.i)) this.i += s[this.i] === '\\' ? 2 : 1;
    const doc: Doc = { from: this.i, to: this.i, name: '', literal: false, tabs: op === '<<-', at: -1, end: -1, after: -1, closed: false };
    while (this.i < s.length && !/[ \t\n;|&<>()]/.test(s[this.i])) {
      const p = r.piece(this.i, 'code');
      if (p.kind === 'double' && s[p.at] === '$') {
        // <<$"EOF": zsh keeps the $
        r.odd = true;
        if (r.zsh) doc.name += '$';
      }
      doc.name += r.value(p);
      doc.literal ||= ['escape', 'single', 'ansi', 'double'].includes(p.kind) && s[p.from] !== '\n';
      this.take(p);
    }
    doc.to = this.i;
    // (one that was taken out before has its number there)
    if (s[doc.from] === '\ue000') return;
    if (doc.to === doc.from) this.fail(i, op);
    else {
      this.waiting.push(doc);
      this.out.docs.push(doc);
    }
  }

  /** At the next pattern of a `case`, or at its end */
  private pattern(): void {
    const { s, r } = this;
    const f = this.top()!;
    const c = s[this.i];
    // (;;; esac: another ; before it says nothing to zsh)
    if (c === ' ' || c === '\t' || (c === ';' && r.zsh)) this.i++;
    else if (s.startsWith('\\\n', this.i)) this.i += 2;
    else if (c === '\n') this.newLine();
    else if (c === '#' && r.dialect !== 'tab') this.comment();
    else if (c === ')' || matchAt(/esac(?![^\s;|&()<>])/y, s, this.i) || (c === '}' && f.braces)) {
      if (c === ')') this.fail(this.i, ')');
      // (the word esac itself ends it: wordEnd)
      if (c === 'e') f.state = 'run';
      else this.frames.pop();
      this.first = c === 'e';
      if (c !== ')') this.inWord();
    } else this.patternAt(f);
  }

  private patternAt(f: Frame): void {
    const { s, r } = this;
    const at = this.i;
    let lead = s[at] === '(';
    if (lead) this.i++;
    for (let depth = 0; ; ) {
      const c = s[this.i];
      if (c === undefined) {
        this.fail(f.at, 'case');
        break;
      }
      if (c !== '(' && c !== ')') {
        this.take(r.piece(this.i, 'code'));
        continue;
      }
      this.i++;
      if (c === '(') depth++;
      else if (depth) depth--;
      else {
        // (a)b): the first ) closes the ( the pattern starts with. To bash that ends it; zsh reads on
        const on = lead && /[^\s;]/.test(s[this.i] ?? ' ');
        if (on) r.odd = true;
        if (!on || !r.zsh) break;
        lead = false;
      }
    }
    f.state = 'run';
    // A pattern is no command, but for what is run in it. The first goes with the `case`
    const runs = !f.words || /[$`]|[<>=]\(/.test(s.slice(at, this.i));
    f.words!++;
    if (runs) this.endCommand(';', this.i, this.i);
    else {
      this.cut(at, this.i);
      this.cur.at = this.i;
      this.first = true;
    }
  }
}

/** A here-document that was taken out of a text */
export interface HereDoc {
  body: string;
  /** Where its text is; -1 for one inside a quoted text, which is read on its own */
  at: number;
  end: number;
  /** Its name is in quotes (<<'EOF'): the shell puts nothing into it */
  literal: boolean;
  /** The line that ends it is there */
  closed: boolean;
}

/** Stands after << for a here-document that was taken out of the line: its number, between two characters no command has */
const docMark = (n: number): string => `\ue000${n}\ue001`;

interface Said {
  cmd: string;
  op: string;
  at: number;
  test: boolean;
}

export interface Reading {
  /** The simple commands and the operator before each, without comments and the text of here-documents; `at`: where one starts, `test`: see Command */
  commands: Said[];
  docs: HereDoc[];
  /** Every quote, bracket and here-document in it has its end */
  closed: boolean;
  /** The first that has none */
  open?: Opened;
  /** See ShellReader */
  odd: boolean;
  commented: boolean;
  recalls: boolean;
  patterns: boolean;
}

/** The commands that hold a word. After a |, && or || the next one may stand on another line: a |⏎ b (to zsh behind a ; too) */
function said(all: Said[]): Said[] {
  let waits = '';
  return all.flatMap((c) => {
    const op = (c.op === '\n' || c.op === ';') && waits ? waits : c.op;
    waits = !c.cmd && ['|', '&&', '||'].includes(op) ? op : '';
    return c.cmd ? [{ ...c, op }] : [];
  });
}

/** A text as one shell splits it into commands. `numbered`: how many here-documents have a number already. `joins`: see CommandReader */
export function readCommands(text: string, dialect: Dialect = 'zsh', numbered = 0, joins = false): Reading {
  const r = new ShellReader(text, dialect);
  const code = new CommandReader(r, 0, false, joins).read();
  const docs = code.docs.sort((a, b) => a.from - b.from);
  // The name of a here-document gives way to its number, and its text goes, where it is in a $(…) of a command
  const cuts = docs.flatMap((d, n): [number, number, string][] => [[d.from, d.to, docMark(numbered + n)], [d.at, d.after, '']]).sort((x, y) => x[0] - y[0]);
  let next = 0;
  const written = ([from, to]: [number, number]): string => {
    if (from < 0) return ' ';
    let out = '';
    let at = from;
    for (; next < cuts.length && cuts[next][0] < to; next++) {
      const [start, end, instead] = cuts[next];
      if (start < at) continue;
      out += text.slice(at, start) + instead;
      at = end;
    }
    return out + text.slice(at, to);
  };
  return {
    commands: said(code.commands.map((c) => ({ cmd: trimmed(c.spans.map(written).join('')), op: c.op, at: c.at, test: c.test }))),
    docs: docs.map((d) => ({ body: text.slice(d.at, d.end), at: d.at, end: d.end, literal: d.literal, closed: d.closed })),
    closed: code.closed,
    open: code.open,
    odd: r.odd,
    commented: r.commented,
    recalls: r.recalls,
    patterns: r.patterns,
  };
}
