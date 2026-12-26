// The here-documents of a command line (cat > a.md <<EOF … EOF) and its comments. Their text is no part of the line: an
// apostrophe in one opens no quote. This file says where they are, for the reader of command lines (shell-words.ts).

/** A here-document's text with the line that ends it, or a comment up to the end of its line */
export interface Aside {
  at: number;
  end: number;
  /** Inside $(…), <(…), `…`: a part of one simple command */
  inside: boolean;
  /** Of a here-document: its text, where << and its name stand, and whether the name is in quotes (the shell puts nothing in) */
  doc?: { body: string; from: number; to: number; literal: boolean };
}

/** What counts as one: a # starts no comment in the zsh of a terminal tab */
export interface Asides {
  docs: boolean;
  comments: boolean;
}

/** Where in a line the reader is: what the shell runs (group: in plain brackets), or in "…", ${…}, $((…)) */
type Place = 'code' | 'group' | 'paren' | 'tick' | 'quote' | 'brace' | 'sum';
const RUNS: ReadonlySet<Place> = new Set(['code', 'group', 'paren', 'tick']);
const STARTS_COMMAND = /(?:^|[;|&\n({]|(?:^|\s)(?:if|elif|while|until|then|else|do|!))\s*$/;

/** The place after the '…' that starts at `i` (or $'…', where \' does not end it); -1 when it is not closed */
function pastQuote(s: string, i: number, escapes: boolean): number {
  for (let j = i + 1; j < s.length; j++) {
    if (escapes && s[j] === '\\') j++;
    else if (s[j] === "'") return j + 1;
  }
  return -1;
}

/** The name after <<, without its quotes, and where it ends */
function nameAt(s: string, i: number): { name: string; to: number; literal: boolean } {
  let name = '';
  let literal = false;
  let j = i;
  for (; j < s.length && !/[\s;|&<>()]/.test(s[j]); j++) {
    const c = s[j];
    if (c === "'" || c === '"') {
      const end = s.indexOf(c, j + 1);
      if (end < 0) break;
      name += s.slice(j + 1, end);
      literal = true;
      j = end;
    } else if (c === '\\' && j + 1 < s.length) {
      name += s[++j];
      literal = true;
    } else name += c;
  }
  return { name, to: j, literal };
}

/** The lines that may end a here-document, by their text. Asked from left to right, so each is passed once. */
class Rows {
  private at = new Map<string, number[]>();
  /** Those with a ) in them */
  private closes: number[] = [];

  constructor(private line: string) {
    let at = 0;
    for (const row of line.split('\n')) {
      // (<<- takes the tabs in front away)
      for (const key of [` ${row}`, `\t${row.replace(/^\t+/, '')}`]) {
        const known = this.at.get(key);
        if (known) known.push(at);
        else this.at.set(key, [at]);
      }
      if (row.includes(')')) this.closes.push(at);
      at += row.length + 1;
    }
    for (const list of this.at.values()) list.reverse();
  }

  /** Where the line that ends it starts, and where that ends; null when there is none */
  next(name: string, tabs: boolean, from: number, inside: boolean): { last: number; end: number } | null {
    const list = this.at.get(`${tabs ? '\t' : ' '}${name}`) ?? [];
    while (list.length && list[list.length - 1] < from) list.pop();
    const last = list.length ? list[list.length - 1] : -1;
    // (bash takes `EOF)` for the end too, inside $(…))
    if (inside && name) {
      for (const at of this.closes) {
        if (last >= 0 && at > last) break;
        const row = at + (tabs ? (/^\t*/.exec(this.line.slice(at, at + 99))?.[0].length ?? 0) : 0);
        if (at >= from && this.line.startsWith(name, row) && this.line.indexOf(')', row) < (this.line.indexOf('\n', row) + 1 || Infinity)) return { last: at, end: row + name.length };
      }
    }
    if (last < 0) return null;
    const stop = this.line.indexOf('\n', last);
    return { last, end: stop < 0 ? this.line.length : stop };
  }
}

/**
 * The here-documents and comments of a line, in order. Not a here-document whose last line is missing: nothing comes
 * after it.
 */
export function asides(line: string, which: Asides): Aside[] {
  if (!(which.docs && line.includes('<<')) && !(which.comments && line.includes('#'))) return [];
  const out: Aside[] = [];
  const rows = new Rows(line);
  const places: Place[] = ['code'];
  /** How many of them make what is in them a part of one command */
  let deep = 0;
  const into = (...more: Place[]): void => {
    for (const p of more) {
      places.push(p);
      if (p !== 'group') deep++;
    }
  };
  const outTo = (length: number): void => {
    while (places.length > length) if (places.pop() !== 'group') deep--;
  };
  const back = (): void => outTo(places.length - 1);
  let waiting: { name: string; tabs: boolean; from: number; to: number; literal: boolean }[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    const next = line[i + 1];
    const place = places[places.length - 1];
    if (c === '\\') i += 2;
    else if (c === '`') {
      const open = deep ? places.lastIndexOf('tick') : -1;
      if (open > 0) outTo(open);
      else into('tick');
      i++;
    } else if (c === '"') {
      if (place === 'quote') back();
      else into('quote');
      i++;
    } else if (c === '$' && next === '(') {
      const sum = line[i + 2] === '(';
      if (sum) into('sum', 'sum');
      else into('paren');
      i += sum ? 3 : 2;
    } else if (c === '$' && next === '{') {
      into('brace');
      i += 2;
    } else if (place === 'quote') i++;
    else if (c === "'") {
      const end = pastQuote(line, i, line[i - 1] === '$');
      if (end < 0) break;
      i = end;
    } else if (place === 'brace') {
      if (c === '}') back();
      i++;
    } else if (c === '(') {
      const sum = place === 'sum' || (next === '(' && STARTS_COMMAND.test(line.slice(Math.max(0, i - 20), i)));
      into(sum ? 'sum' : deep || '<>='.includes(line[i - 1] ?? ' ') ? 'paren' : 'group');
      i++;
    } else if (c === ')') {
      if (place === 'paren' || place === 'group' || place === 'sum') back();
      i++;
    } else if (!RUNS.has(place)) i++;
    else if (which.comments && c === '#' && (i === 0 || /[\s;|&()`]/.test(line[i - 1]))) {
      let end = line.indexOf('\n', i);
      if (end < 0) end = line.length;
      const tick = deep && places.includes('tick') ? line.indexOf('`', i) : -1;
      if (tick >= 0 && tick < end) end = tick;
      out.push({ at: i, end, inside: deep > 0 });
      i = end;
    } else if (c === '<' && next === '<' && line[i + 2] === '<') i += 3;
    else if (which.docs && c === '<' && next === '<') {
      const from = i;
      const tabs = line[i + 2] === '-';
      i += tabs ? 3 : 2;
      while (line[i] === ' ' || line[i] === '\t') i++;
      const { name, to, literal } = nameAt(line, i);
      if (to > i) waiting.push({ name, tabs, from, to, literal });
      i = to;
    } else if (c === '\n' && waiting.length) {
      let at = i + 1;
      i = at;
      for (const { name, tabs, from, to, literal } of waiting) {
        const found = rows.next(name, tabs, at, deep > 0);
        if (!found) break;
        out.push({ at, end: found.end, inside: deep > 0, doc: { body: line.slice(at, found.last), from, to, literal } });
        // (on at the end of its last line, which ends a command)
        i = found.end;
        at = i + 1;
      }
      waiting = [];
    } else i++;
  }
  return out;
}

/** The commands the shell runs in the text of a here-document before it is given on: $(…) and `…`, whatever quotes stand around them */
export function docCommands(body: string, closing: (s: string, open: number) => number): string[] {
  const out: string[] = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') i++;
    else if (body[i] === '`' || (body[i] === '$' && body[i + 1] === '(' && body[i + 2] !== '(')) {
      const tick = body[i] === '`';
      const start = i + (tick ? 1 : 2);
      const end = tick ? body.indexOf('`', start) : closing(body, start - 1);
      out.push(body.slice(start, end < 0 ? body.length : end));
      if (end < 0) break;
      i = end;
    }
  }
  return out;
}
