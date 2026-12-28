// What a command does through the silo command itself, whose words name no path: work in another space (docs/spaces.md)
// and sign for a person (docs/flows.md). The command counts where a program stands: first, or after what starts it (npx,
// node bin/silo.js, a full path). `gh pr review --repo acme/silo --approve` is not it. Its line in the text another
// program runs counts too, one that is only kept or looked for does not (only-text.ts).

import path from 'node:path';
import { spaceName } from '../platform';
import { namingWords } from './only-text';
import { operands } from './paths';
import { codeOf, type Simple } from './shell-line';
import { spelledLine } from './shell-values';

const SILO = /^(?:npm:)?(silo|silo\.js|silo-harness|silo harness(\.app)?|electron)(@[\w.^~-]+)?$/i;
const isSilo = (word: string): boolean => SILO.test(path.basename(word));
/** What the command is told to do */
const DOES = new Set(['run', 'acp', 'flow', 'provider', 'config', 'plugin', 'plugins', 'audit', 'usage', 'doctor', 'space', 'spaces']);
/** What starts a program that is a word or a file after it, with its options that take a value and the words that may come between */
const STARTS_SCRIPT = new Set(['node', 'nodejs', 'bun', 'deno', 'electron', 'tsx', 'ts-node']);
const STARTS_PACKAGE = new Set(['npx', 'bunx', 'pnpx', 'npm', 'pnpm', 'yarn']);
const TAKES_VALUE = ['--require', '--import', '--loader', '--experimental-loader', '--conditions', '--package', '--workspace', '--prefix', '--filter', '--title'];
const BETWEEN = new Set(['run', 'run-script', 'exec', 'x', 'dlx']);
/** A word nobody can read before the line runs: a variable the line does not set, a substitution */
const open = (w: string): boolean => /[$`]/.test(w);

/** What the silo command is given in a simple command (`args`: its words but those that are only text), or null when it runs none */
function siloArgs(prog: string, argv: string[], args: string[]): string[] | null {
  if (isSilo(argv[0] ?? '')) return args;
  if (prog === 'open') {
    const app = args.findIndex(isSilo);
    return app < 0 ? null : args.slice(app + 1);
  }
  if (STARTS_SCRIPT.has(prog) || STARTS_PACKAGE.has(prog)) {
    const { ops } = operands(args, prog === 'npx' ? 'pw' : STARTS_SCRIPT.has(prog) ? 'rC' : 'w', TAKES_VALUE);
    const script = BETWEEN.has(ops[0]) ? ops[1] : ops[0];
    if (script !== undefined && isSilo(script)) return args.slice(args.indexOf(script) + 1);
  }
  // After a program that is not known here: silo, or a variable for it, and what it is told to do
  const at = [argv[0] ?? '', ...args].findIndex((w, i, all) => (isSilo(w) || /^\$\{?\w+\}?$/.test(w)) && DOES.has(toldNext(all.slice(i + 1))));
  return at < 0 ? null : args.slice(at);
}

/** The first of some words that is no option of the silo command */
function toldNext(words: string[]): string {
  let i = 0;
  while (words[i]?.startsWith('-')) i += words[i] === '--space' ? 2 : 1;
  return words[i] ?? '';
}

/** Every value of an option, and the word after it: --space x, --space=x (the command takes the last one) */
function valuesOf(args: string[], option: string): { value: string; next: string }[] {
  return args.flatMap((a, i) => (a === option ? [{ value: args[i + 1] ?? '', next: args[i + 2] ?? '' }] : a.startsWith(`${option}=`) ? [{ value: a.slice(option.length + 1), next: args[i + 1] ?? '' }] : []));
}

/**
 * True when a simple command works in another space than this process's, or in none from inside one, through the silo
 * command or its variable. `others`: the names of the spaces there are, in lower case, this one left out. (A name nobody
 * can read counts as another's.)
 */
export function siloReaches(c: Simple, others: string[]): boolean {
  const { prog, argv } = c;
  const own = spaceName()?.toLowerCase();
  const foreign = (name: string): boolean => open(name) || (name !== '' && name.toLowerCase() !== own);
  const { words, args: named } = namingWords(c);
  const args = siloArgs(prog, argv, named);
  for (const w of words) {
    const m = /^SILO_SPACE=(.*)$/s.exec(w);
    if (m && (m[1].trim() ? foreign(m[1].trim()) : !!own)) return true;
  }
  // Out of the space it is in, to what is yours
  if (own && words.some((w, i) => (w === 'SILO_SPACE' && (/^(-u|--unset|unset|-n)$/.test(words[i - 1] ?? '') || prog === 'unset')) || w === '-uSILO_SPACE' || w === '--unset=SILO_SPACE')) return true;
  if (args && own && words.some((w, i) => path.basename(w) === 'env' && words.slice(i + 1).some((a) => a === '-i' || a === '-' || a === '--ignore-environment'))) return true;
  // (a program that is told to work in a space there is may be a copy of the command: ./x --space globex, or any that is
  // told what silo is told. `cf target --space globex` is neither)
  const copy = (argv[0] ?? '').includes('/') || open(argv[0] ?? '') || STARTS_SCRIPT.has(prog);
  if (valuesOf(args ?? named, '--space').some(({ value, next }) => (args ? foreign(value) : others.includes(value.toLowerCase()) && (copy || DOES.has(next))))) return true;
  if (args) {
    // (the audit log of a space that was removed)
    if (args.some((a) => a === '--removed' || a.startsWith('--removed='))) return true;
    if (args.some(open) && args.some((a) => others.includes(a.toLowerCase()))) return true;
    const pos = args.filter((a, i) => !a.startsWith('-') && !['--space', '--receipt', '--removed', '--month'].includes(args[i - 1]));
    // (the names of the spaces alone say nothing of what is in them; what they cost does)
    if (/^spaces?$/.test(pos[0] ?? '') && pos[1] === 'cost' && !pos[2]) return true;
    if (/^spaces?$/.test(pos[0] ?? '') && !['new', 'list', undefined].includes(pos[1]) && pos.slice(2).some(foreign)) return true;
  }
  // (what it is given to run later is not read as commands: at now <<< '…')
  return [...words, ...c.given].some((w) => saysSpace(w, others));
}

/** True for a text that has its line in it: node -e "execSync('silo --space globex audit')" */
export const saysSpace = (text: string, others: string[]): boolean =>
  [...text.toLowerCase().matchAll(/(?:--space|silo_space)\W{1,8}([a-z0-9][\w-]*)/g)].some((m) => others.includes(m[1]));

/** What answers for a person: it signs, tries again what could not be done, or ends the run */
const ANSWERS = /^--(approve|send-back|again|end)(=|$)/;
/** … or its answer to a sign-off */
function saysSigns(text: string): boolean {
  /** What follows the first match, or ''. One look after the other: somebody else wrote this text, and it may be long */
  const after = (s: string, word: RegExp): string => {
    const at = s.search(word);
    return at < 0 ? '' : s.slice(at);
  };
  const told = after(text, /\bsilo\b/i);
  return /--(approve|send-back)\b/i.test(told) || /--(again|end)\b/i.test(after(told, /--resume\b/i));
}

/**
 * True when a command answers what a run of a flow waits with (`silo run --resume <run> --approve`, --send-back,
 * --again or --end): what is signed there carries the user's name, and an agent has none to sign with.
 */
export function signsForPerson(command: string): boolean {
  if (codeOf(command).some(saysSigns)) return true;
  return [...spelledLine(command).distinct].some((c) => {
    const { words, args: named } = namingWords(c);
    const args = siloArgs(c.prog, c.argv, named);
    if (args) {
      // (--approve$x, which is --approve where there is no x)
      if ([...args, ...(c.bare ?? [])].some((a) => ANSWERS.test(a))) return true;
      // (a word that may be one of them: not the value of an option)
      if (args.some((a) => /^--resume(=|$)/.test(a)) && args.some((a, i) => /^(\$|`)/.test(a) && !/^--(?!json|stream|quiet|yes|sandbox)[a-z-]+$/.test(args[i - 1] ?? ''))) return true;
    }
    // The command under a name of its own, a copy or an alias, is known by what it is told
    if (named.includes('run') && named.some((a) => /^--resume(=|$)/.test(a)) && named.some((a) => ANSWERS.test(a))) return true;
    return [...words, ...c.given].some(saysSigns);
  });
}
