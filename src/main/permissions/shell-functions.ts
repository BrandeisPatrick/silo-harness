// What a function of the line does with the words it is given: run() { "$@"; }; run git push runs git push. Not its other
// commands, which are in the line as they stand. Only what the text shows: not a word it prints for another command to
// run, nor what it is given by a pipe or <<<.

import { ShellReader } from './shell-commands';
import { spend } from './shell-quotes';
import { bare } from './shell-words';

/** One command among those of a line, as far as it is needed here */
interface Part {
  text: string;
  prog: string;
  argv: string[];
}
interface Defined {
  list: Part[];
  /** Where its first command is */
  from: number;
  /** Its commands that name a word it is given, and how many words were shifted away before each; not known while it goes on */
  uses?: { text: string; shifted: number }[];
}

/** Commands put together for one line; what has more calls is not followed further */
const MOST = 500;
const HEAD = /^[!\s]*(?:function\s+([^\s(){}]+)(?:\s*\(\s*\))?|([^\s(){}=$!][^\s(){}=$]*)\s*\(\s*\))$/;
/** A word it is given, in a command: $1, "$@", ${1:-x}, ${@:2}, zsh's $=1 */
const GIVEN = /\$[~=^]*\{?[~=^]*[1-9@*]/;

/** The functions a line defines, met one command after the other */
export class Functions {
  private known = new Map<string, Defined>();
  private made = 0;

  /** The next command of a list, which may start one: `run()` stands alone, its { … } comes after it */
  meets(list: Part[]): void {
    const { text } = list[list.length - 1];
    if (!/\(\s*\)$|^function\s/.test(text)) return;
    const m = HEAD.exec(text);
    if (m) this.known.set(m[1] ?? m[2], { list, from: list.length });
  }

  /** What a call runs of its own words. `raw`: those as they are written, `argv`: the call itself */
  runs({ prog, argv }: Part, raw: string[]): string[] {
    const f = this.known.get(argv[0] ?? '') ?? this.known.get(prog);
    if (!f || !raw.length) return [];
    f.uses ??= usesOf(f);
    const out: string[] = [];
    for (const { text, shifted } of f.uses ?? []) {
      // (a shift may stand in a branch or a loop: with and without it)
      for (const from of new Set([0, Math.min(shifted, raw.length)])) {
        if (this.made++ >= MOST) return out;
        out.push(filled(text, raw.slice(from), argv.slice(1 + from)));
      }
    }
    return out;
  }
}

/** The commands from a { or a ( to its end; undefined when that did not come yet: a call in the function itself */
function usesOf({ list, from }: Defined): Defined['uses'] {
  const uses: NonNullable<Defined['uses']> = [];
  const [open, close] = /^\s*\(/.test(list[from]?.text ?? '') ? ['(', ')'] : ['{', '}'];
  let level = 0;
  let shifted = 0;
  for (let k = from; k < list.length; k++) {
    const { text, prog, argv } = list[k];
    spend(1 + text.length);
    if (GIVEN.test(text)) uses.push({ text, shifted });
    if (prog === 'shift') shifted += Number(argv[1] ?? 1) || 1;
    for (const c of bare(text)) level += c === open ? 1 : c === close ? -1 : 0;
    if (level <= 0) return uses;
  }
  return undefined;
}

/** A command of a function with the words of a call in the place of $1, $@ and $* */
function filled(text: string, raw: string[], words: string[]): string {
  let out = '';
  let at = 0;
  new ShellReader(text).walk((p, place) => {
    if (p.kind !== 'name' && p.kind !== 'param') return true;
    const m = /^[~=^]*([1-9]\d*|[@*])(?::(\d+)(?::(\d+))?|:?[-+=?][^]*)?$/.exec(text.slice(p.from, p.to));
    if (!m || p.at < at) return true;
    const [, name, from, count] = m;
    const quoted = place !== 'code' && place !== 'brace';
    const many = name === '@' || name === '*';
    const first = many ? Math.max(0, Number(from ?? 1) - 1) : Number(name) - 1;
    const end = many ? (count ? first + Number(count) : undefined) : first + 1;
    // (inside double quotes: they end before it and start again after it. "$*" is one word)
    const one = name === '*' && quoted ? [`'${words.slice(first, end).join(' ').replace(/'/g, `'\\''`)}'`] : raw.slice(first, end);
    out += text.slice(at, p.at) + (quoted ? `"${one.join(' ')}"` : one.join(' '));
    at = p.end;
    return false;
  });
  spend(out.length + text.length);
  return out + text.slice(at);
}
