// A run nobody watches (`silo run`): an action that would show a card is refused (approvals.ts), and the run tells which
// permission rules would have let it through. The rules offered are the narrowest that read well, each set checked by the
// same decision that refused the action, so what the user is told to add works.

import path from 'node:path';
import { commandArgv, isReadOnlyCommand, splitCommands } from '../permissions';

/** Programs that run whatever they are given: a rule for the program alone would allow everything, so none is offered */
const RUNS_ANYTHING = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'python', 'python3', 'node', 'deno', 'bun', 'bunx', 'npx', 'uvx', 'perl', 'ruby', 'php', 'osascript', 'env', 'xargs']);
/** Second words that only say "run this": the rule names the word after them too (npm run build) */
const RUN_WORDS = new Set(['run', 'exec', 'x', 'compose', '-m']);
const MAX_RULE = 80;

/** `git push:*` for `git push origin main`: the program and its words up to the first that is no option */
function narrow(argv: string[]): string | null {
  const out = [argv[0]];
  for (const word of argv.slice(1)) {
    out.push(word);
    if (!word.startsWith('-') && !RUN_WORDS.has(word)) break;
  }
  const text = out.join(' ');
  return /^[\w@%+=:,./ -]+$/.test(text) && text.length <= MAX_RULE ? `Bash(${text}:*)` : null;
}

function commandRules(command: string): string[][] {
  const parts = splitCommands(command).filter((c) => !isReadOnlyCommand(c)).map(commandArgv).filter((argv) => argv.length);
  const close = parts.map(narrow);
  const whole = parts.map((argv) => (RUNS_ANYTHING.has(path.basename(argv[0])) ? null : `Bash(${path.basename(argv[0])}:*)`));
  return [close, whole].filter((set): set is string[] => set.length > 0 && set.every(Boolean)).map((set) => [...new Set(set)]);
}

/**
 * The allow rules that would have let the action run without asking, or [] when no rule does (sudo, a protected file, a
 * secret: those are always the user's own answer). `works` decides the action again with the rules given.
 */
export function rulesThatAllow(name: string, detail: string, target: string | undefined, cwd: string, works: (allow: string[]) => boolean): string[] {
  let sets: string[][] = [];
  if (name === 'bash') sets = commandRules(detail);
  else if (name === 'write_file' || name === 'edit_file') sets = [['Edit'], ...(target ? [[`Edit(/${path.resolve(cwd, target)})`]] : [])];
  else if (name.startsWith('mcp__')) sets = [[name]];
  return sets.find(works) ?? [];
}
