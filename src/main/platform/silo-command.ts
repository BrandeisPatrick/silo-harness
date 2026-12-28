// The commands that the app and the command line print for somebody to paste into a terminal. Pasted, each has to do what
// the text beside it says, in zsh and in bash, whatever terminal it is.

import { spaceName } from './paths';

/** One word of a command. In single quotes when it needs any: between double ones a shell reads $1 as a variable of its own */
export const shellWord = (text: string): string => (/^[\w./@%+,:-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`);

/** siloCommand('run --resume last'): "silo run --resume last", and in a space "silo --space acme run --resume last" */
export function siloCommand(rest: string): string {
  const space = spaceName();
  return `silo ${space ? `--space ${space} ` : ''}${rest}`;
}
