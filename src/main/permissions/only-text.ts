// The words of a command that are only text to it: a commit's message, the body of a pull request, what grep looks for,
// what echo shows. They may tell of a space's folder or of `silo run --approve` and do neither. What is run of them, or
// taken for a name later in the line, is no such text (doc-use.ts).

import { PRINT } from './doc-use';
import { gitWords, operands, searchOperands } from './paths';
import { awkTextReadOnly, sedScriptReadOnly } from './read-only';
import type { Simple } from './shell-line';

/** git's options whose value is text, for the commands that keep a message and for those that search the history */
const GIT_TEXT: Record<string, string[]> = Object.fromEntries([
  ...['commit', 'tag', 'notes', 'merge', 'stash', 'revert'].map((sub) => [sub, ['-m', '--message', '--trailer', '--author']]),
  ...['log', 'shortlog', 'rev-list', 'show', 'diff', 'reflog'].map((sub) => [sub, ['-S', '-G', '--grep', '--author', '--committer', '--format', '--pretty']]),
]);
const GH_TEXT = ['-b', '--body', '-t', '--title', '-n', '--notes', '--subject', '--description', '--desc', '--raw-field'];
/** These run a text they are given */
const GH_RUNS = new Set(['alias', 'extension', 'ext', 'codespace', 'cs']);
const SEARCH = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);

/** Where the values of some options are: -m x, -mx, -am x, --message=x (that word whole) */
function valuesAt(args: string[], names: string[]): number[] {
  const short = names.filter((n) => /^-\w$/.test(n)).map((n) => n[1]).join('');
  const cluster = short ? new RegExp(`^-[A-Za-z]*?[${short}]([\\s\\S]*)$`) : null;
  return args.flatMap((a, i) => {
    if (a.startsWith('--')) return names.includes(a) ? [i + 1] : names.includes(a.split('=')[0]) ? [i] : [];
    const m = cluster?.exec(a);
    return m ? [m[1] ? i : i + 1] : [];
  });
}

/** What a search looks for: the values of -e, else its first word that is no option */
function patternAt(prog: string, args: string[]): number[] {
  const given = valuesAt(args, ['-e', '--regexp']);
  const { ops, given: elsewhere } = searchOperands(prog, args);
  return given.length ? given : elsewhere || !ops.length ? [] : [args.indexOf(ops[0])];
}

/** The places in `args` that are only text */
function textAt({ prog, argv, kept }: Simple, raw: string[]): number[] {
  const args = argv.slice(1);
  if (PRINT.has(prog)) {
    // (a wildcard outside quotes lists names)
    return kept ? args.flatMap((_, i) => (/^(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*')$/.test(raw[i] ?? '') || !/[*?[(]/.test(raw[i] ?? '') ? [i] : [])) : [];
  }
  if (prog === 'git') {
    const { sub, rest } = gitWords(argv);
    const at = args.length - rest.length;
    return (sub === 'grep' ? patternAt('grep', rest) : GIT_TEXT[sub] ? valuesAt(rest, GIT_TEXT[sub]) : []).map((i) => i + at);
  }
  if (prog === 'gh') return GH_RUNS.has(args[0]) ? [] : valuesAt(args, args[0] === 'api' ? [...GH_TEXT, '-f'] : GH_TEXT);
  if (SEARCH.has(prog)) return patternAt(prog, args);
  if (prog === 'sed' || prog === 'awk') {
    // (only a script that neither runs nor reads anything)
    const plain = prog === 'sed' ? sedScriptReadOnly : awkTextReadOnly;
    const { ops, values } = operands(args, prog === 'sed' ? 'ef' : 'Fvf', ['--expression', '--file', '--field-separator', '--assign']);
    const scripts = prog === 'sed' ? valuesAt(args, ['-e', '--expression']) : [];
    // (a Mac's sed -i '' takes its first word for the ending of a copy)
    const first = args[args.indexOf('-i') + 1] === '' && args.includes('-i') && process.platform === 'darwin' ? ops[1] : ops[0];
    const at = scripts.length || values.has('-f') || values.has('--file') || first === undefined ? scripts : [args.indexOf(first)];
    return at.filter((i) => plain((args[i] ?? '').replace(/^--expression=/, '')));
  }
  return [];
}

/** The words of the texts a command is given to read, and of what it prints for another to read: each may be a path */
export const givenWords = (c: Simple): string[] => [...c.given, ...(PRINT.has(c.prog) && !c.kept ? c.argv.slice(1).filter((a) => /\s/.test(a)) : [])].flatMap((t) => t.split(/\s+/)).filter(Boolean).slice(0, MOST_GIVEN);
const MOST_GIVEN = 500;

/** The words of a command that name something: all but those that are only text to it. `args`: those after its program */
export function namingWords(c: Simple): { words: string[]; args: string[] } {
  const { words, raw } = c.lexed;
  const from = words.findIndex((w) => w === c.argv[0] || w.replace(/^[({]+/, '') === c.argv[0]);
  const args = c.argv.slice(1);
  if (from < 0) return { words, args };
  const text = new Set(textAt(c, raw.slice(from + 1)));
  return text.size ? { words: words.filter((_, i) => !text.has(i - from - 1)), args: args.filter((_, i) => !text.has(i)) } : { words, args };
}
