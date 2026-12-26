// An agent's command in a terminal tab that the user opened: how it carries the agent's session (SILO_AGENT_SESSION) for
// that one line, all of it, so that the silo command takes no signature from anything in it. Afterwards the user's shell
// is as it was, also after Ctrl-C.
//
// zsh: the app's startup file sets the variable before the line runs and takes it away before the next prompt
//   (terminal-manager.ts). The app leaves the session in a file for it. So the user sees the line as the agent wrote it.
// bash, sh: SILO_AGENT_SESSION=<id> command eval '<line>'. eval alone would keep the variable in sh and in bash's POSIX
//   mode, and a variable before the line itself would be for its first command only.
// Any other program at the prompt gets the text as it is, and there nothing that signs is typed (terminal.ts).

import { execFile } from 'node:child_process';
import path from 'node:path';
import { quoted } from '../machines';
import { AGENT_SESSION } from '../platform';

const ps = (what: string, pid: string): Promise<string> => new Promise((resolve) => execFile('ps', ['-o', `${what}=`, '-p', pid], { timeout: 3000 }, (err, out) => resolve(err ? '' : out.trim())));

/** The shell that waits at the prompt of the terminal of `pid`; null when something else does: a program, a script, ssh */
export async function shellAtPrompt(pid: number): Promise<string | null> {
  const front = await ps('tpgid', String(pid));
  if (!/^\d+$/.test(front)) return null;
  const [program, ...args] = (await ps('args', front)).split(/\s+/);
  return program && args.every((a) => a.startsWith('-')) ? path.basename(program).replace(/^-/, '') : null;
}

export const isPlainShell = (name: string | null): boolean => name !== null && /^(ba|da)?sh$/.test(name);

/** The line as it is typed in bash or sh */
export const markedLine = (command: string, session: string): string => `${AGENT_SESSION}=${/^[\w:.-]+$/.test(session) ? session : quoted(session)} command eval ${quoted(command)}`;
