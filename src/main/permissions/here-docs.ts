// The here-documents of a command line (cat > a.md <<EOF … EOF), and its comments. Their text is no part of the line: an
// apostrophe in one opens no quote, and what a document says is run only when something in the line runs it. This file
// takes them out, before the line is split into commands (shell-line.ts); what becomes of each is in doc-use.ts.

import { closingParen, docMark } from './shell-words';

export interface HereDoc {
  body: string;
  /** Where its text is in the line; -1 for one inside a quoted text, which is read on its own */
  at: number;
  end: number;
  /** Its name is in quotes (<<'EOF'): the shell puts nothing into it */
  literal: boolean;
  /** The line that ends it is there */
  closed: boolean;
}

/** Where in a line the reader is: what the shell runs, or in "…", `…`, ${…}, $((…)) */
type Place = 'code' | 'paren' | 'tick' | 'quote' | 'brace' | 'sum';
const RUNS: ReadonlySet<Place> = new Set(['code', 'paren', 'tick']);

/** The end of a '…' (or $'…', where \' does not end it) that starts at `i`: the place after it, or -1 */
function pastQuote(s: string, i: number, escapes: boolean): number {
  for (let j = i + 1; j < s.length; j++) {
    if (escapes && s[j] === '\\') j++;
    else if (s[j] === "'") return j + 1;
  }
  return -1;
}

/** The name after <<, as it is written and without its quotes */
function nameAt(s: string, i: number): { written: string; name: string; quoted: boolean } {
  let name = '';
  let quoted = false;
  let j = i;
  for (; j < s.length && !/[\s;|&<>()]/.test(s[j]); j++) {
    const c = s[j];
    if (c === "'" || c === '"') {
      const end = s.indexOf(c, j + 1);
      if (end < 0) break;
      name += s.slice(j + 1, end);
      quoted = true;
      j = end;
    } else if (c === '\\' && j + 1 < s.length) {
      name += s[++j];
      quoted = true;
    } else name += c;
  }
  return { written: s.slice(i, j), name, quoted };
}

/** True when a comment's text opens a quote or a bracket it does not close, or closes one it did not open */
function opensMore(comment: string): boolean {
  const left = comment.replace(/\\./g, '').replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '');
  let depth = 0;
  for (const c of left) {
    if (c === '(') depth++;
    if (c === ')' && --depth < 0) return true;
  }
  return depth > 0 || /['"`\\]/.test(left);
}

/**
 * The line without the text of its here-documents, which go into `docs`; after << stands the number of each (docMark). A
 * comment stays (in a terminal's zsh a # starts none), but one that would open a quote loses its quotes: what comes on
 * the next line is a command again. `sure`: false when the line could not be followed to its end.
 */
export function takeDocs(line: string, docs: HereDoc[]): { text: string; sure: boolean } {
  if (!line.includes('<<') && !line.includes('#')) return { text: line, sure: true };
  let out = '';
  let sure = true;
  const places: Place[] = ['code'];
  let waiting: { n: number; name: string; tabs: boolean }[] = [];
  let i = 0;
  const take = (n: number): void => {
    out += line.slice(i, i + n);
    i += n;
  };
  while (i < line.length) {
    const c = line[i];
    const next = line[i + 1];
    const place = places[places.length - 1];
    if (c === '\\') take(2);
    else if (c === '`') {
      const open = places.lastIndexOf('tick');
      if (open > 0) places.length = open;
      else places.push('tick');
      take(1);
    } else if (c === '"') {
      if (place === 'quote') places.pop();
      else places.push('quote');
      take(1);
    } else if (c === '$' && next === '(') {
      const sum = line[i + 2] === '(';
      places.push(sum ? 'sum' : 'paren');
      if (sum) places.push('sum');
      take(sum ? 3 : 2);
    } else if (c === '$' && next === '{') {
      places.push('brace');
      take(2);
    } else if (place === 'quote') take(1);
    else if (c === "'") {
      const end = pastQuote(line, i, line[i - 1] === '$');
      if (end < 0) sure = false;
      take((end < 0 ? line.length : end) - i);
    } else if (place === 'brace') {
      if (c === '}') places.pop();
      take(1);
    } else if (c === '(') {
      const sum = place === 'sum' || (next === '(' && /^\s*$|[;|&\n]\s*$/.test(out.slice(-20)));
      places.push(sum ? 'sum' : 'paren');
      take(1);
    } else if (c === ')') {
      if (place === 'paren' || place === 'sum') places.pop();
      take(1);
    } else if (!RUNS.has(place)) take(1);
    else if (c === '#' && (i === 0 || /[\s;|&()]/.test(line[i - 1]))) {
      const end = line.indexOf('\n', i);
      const comment = line.slice(i, end < 0 ? line.length : end);
      out += opensMore(comment) ? comment.replace(/['"`\\()<]/g, ' ') : comment;
      i += comment.length;
    } else if (c === '<' && next === '<' && line[i + 2] === '<') take(3);
    else if (c === '<' && next === '<') {
      const tabs = line[i + 2] === '-';
      take(tabs ? 3 : 2);
      while (line[i] === ' ' || line[i] === '\t') take(1);
      const { written, name, quoted } = nameAt(line, i);
      if (written && !written.startsWith('\ue000')) {
        out += docMark(docs.length);
        waiting.push({ n: docs.length, name, tabs });
        docs.push({ body: '', at: -1, end: -1, literal: quoted, closed: false });
      }
      take(written.length);
    } else if (c === '\n' && waiting.length) {
      take(1);
      for (const { n, name, tabs } of waiting) {
        const at = i;
        let end = line.length;
        let after = line.length;
        for (let from = at; from <= line.length; ) {
          const stop = line.indexOf('\n', from);
          const to = stop < 0 ? line.length : stop;
          const row = line.slice(from, to);
          if ((tabs ? row.replace(/^\t+/, '') : row) === name) {
            end = from;
            after = stop < 0 ? to : to + 1;
            docs[n].closed = true;
            break;
          }
          if (stop < 0) break;
          from = stop + 1;
        }
        Object.assign(docs[n], { body: line.slice(at, end), at, end });
        i = after;
      }
      waiting = [];
    } else take(1);
  }
  // (the ) after a pattern of `case x in` closes no bracket)
  return { text: out, sure: sure && places.length === 1 && !/(?:^|[\s;|&(])case\s+\S+\s+in\s/.test(out) };
}

/** The commands the shell runs in the text of a document before it is given on: $(…) and `…`, whatever quotes stand around them */
export function docCommands(body: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') i++;
    else if (body[i] === '`' || (body[i] === '$' && body[i + 1] === '(' && body[i + 2] !== '(')) {
      const tick = body[i] === '`';
      const start = i + (tick ? 1 : 2);
      const end = tick ? body.indexOf('`', start) : closingParen(body, start - 1);
      out.push(body.slice(start, end < 0 ? body.length : end));
      if (end < 0) break;
      i = end;
    }
  }
  return out;
}
