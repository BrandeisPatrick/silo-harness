// What a command does through the silo command itself, whose words name no path: work in another space (docs/spaces.md)
// and sign for a person (docs/flows.md). By its text, as the rest of the guard: npx, a full path and node bin/silo.js are
// it too, and so is its line in the text another program is given.

import path from 'node:path';
import { spaceName } from '../platform';
import { codeOf } from './shell-line';
import { spelledCommands } from './shell-values';
import { argvOf } from './shell-words';

const SILO = /^(silo|silo\.js|silo-harness|silo harness(\.app)?|electron)(@[\w.^~-]+)?$/i;
/** A word nobody can read before the line runs: a variable the line does not set, a substitution */
const open = (w: string): boolean => /[$`]/.test(w);

/** What the silo command is given in a simple command, or null when it runs none */
function siloArgs(words: string[]): string[] | null {
  const at = words.findIndex((w) => SILO.test(path.basename(w)));
  return at < 0 ? null : words.slice(at + 1);
}

/** Every value of an option: --space x, --space=x (the command takes the last one) */
function valuesOf(args: string[], option: string): string[] {
  return args.flatMap((a, i) => (a === option ? [args[i + 1] ?? ''] : a.startsWith(`${option}=`) ? [a.slice(option.length + 1)] : []));
}

/** Programs that print or keep the text they are given, and run none of it, unless the line hands it to a shell */
const TEXT_PROGRAMS = new Set(['git', 'gh', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'echo', 'printf', 'sed', 'awk']);
const onlyText = (prog: string, line: string): boolean => TEXT_PROGRAMS.has(prog) && !/\|\s*(?:\S*\/)?(?:sh|bash|zsh|dash|ksh|xargs)\b/.test(line);

/**
 * True when a simple command works in another space than this process's, or in none from inside one, through the silo
 * command or its variable. `others`: the names of the spaces there are, in lower case, this one left out. (A name nobody
 * can read counts as another's.) `line`: the whole line it stands in.
 */
export function siloReaches(words: string[], prog: string, others: string[], line: string): boolean {
  const own = spaceName()?.toLowerCase();
  const foreign = (name: string): boolean => open(name) || (name !== '' && name.toLowerCase() !== own);
  const args = siloArgs(words);
  for (const w of words) {
    const m = /^SILO_SPACE=(.*)$/s.exec(w);
    if (m && (m[1].trim() ? foreign(m[1].trim()) : !!own)) return true;
  }
  // Out of the space it is in, to what is yours
  if (own && words.some((w, i) => (w === 'SILO_SPACE' && (/^(-u|--unset|unset|-n)$/.test(words[i - 1] ?? '') || prog === 'unset')) || w === '-uSILO_SPACE' || w === '--unset=SILO_SPACE')) return true;
  if (args && own && words.some((w, i) => path.basename(w) === 'env' && words.slice(i + 1).some((a) => a === '-i' || a === '-' || a === '--ignore-environment'))) return true;
  // (a commit message that names a space is only words)
  if (onlyText(prog, line)) return false;
  // (any program that is told to work in a space there is: a copy or another name of the command)
  if (valuesOf(words, '--space').some((v) => (args ? foreign(v) : others.includes(v.toLowerCase())))) return true;
  if (args) {
    if (args.some(open) && args.some((a) => others.includes(a.toLowerCase()))) return true;
    const pos = args.filter((a, i) => !a.startsWith('-') && !['--space', '--receipt'].includes(args[i - 1]));
    if (/^spaces?$/.test(pos[0] ?? '')) {
      const [, sub, ...names] = pos;
      if (sub === undefined || sub === 'list') return others.length > 0;
      if (sub !== 'new' && names.some(foreign)) return true;
    }
  }
  return words.some((w) => saysSpace(w, others));
}

/** True for a text that has its line in it: node -e "execSync('silo --space globex audit')" */
export const saysSpace = (text: string, others: string[]): boolean =>
  [...text.toLowerCase().matchAll(/(?:--space|silo_space)\W{1,8}([a-z0-9][\w-]*)/g)].some((m) => others.includes(m[1]));

/** … or its answer to a sign-off */
function saysSigns(text: string): boolean {
  const at = text.search(/\bsilo\b/i);
  return at >= 0 && /--(approve|send-back)\b/i.test(text.slice(at));
}

/**
 * True when a command answers the sign-off a run of a flow waits with (`silo run --resume <run> --approve`, or
 * --send-back): what is signed there carries the user's name, and an agent has none to sign with.
 */
export function signsForPerson(command: string): boolean {
  return codeOf(command).some(saysSigns) || spelledCommands(command).some((simple) => {
    const { argv, lexed } = argvOf(simple);
    const args = siloArgs(lexed.words);
    if (args) {
      if (args.some((a) => /^--(approve|send-back)(=|$)/.test(a))) return true;
      // (a word that may be one of them: not the value of an option)
      if (args.some((a) => /^--resume(=|$)/.test(a)) && args.some((a, i) => /^(\$|`)/.test(a) && !/^--(?!json|stream|quiet|yes|sandbox)[a-z-]+$/.test(args[i - 1] ?? ''))) return true;
    }
    if (onlyText(path.basename(argv[0] ?? ''), command)) return false;
    return lexed.words.some(saysSigns);
  });
}
