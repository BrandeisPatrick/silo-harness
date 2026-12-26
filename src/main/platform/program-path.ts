// Which file a program's name starts. An organisation's list may name a program by its whole path (config/policy-lists.ts),
// and a command may name it another way: from the folder it starts in, or by a name the PATH finds.

import fs from 'node:fs';
import path from 'node:path';

/** What commands run in: zsh, which a Mac always has; on Linux bash where there is no zsh (most CI machines), or sh */
export const COMMAND_SHELL = process.platform === 'darwin' ? '/bin/zsh' : (['/bin/zsh', '/bin/bash'].find((s) => fs.existsSync(s)) ?? '/bin/sh');

const shells = new Set([COMMAND_SHELL]);
/** The shell that commands run in on another machine (machines/ssh.ts) */
export const noteShell = (shell: string): void => void shells.add(shell);
/** True when commands run in a plain sh, here or on one of those machines: it reads some signs as no zsh or bash does */
export const plainShell = (): boolean => [...shells].some((s) => !/^(?:zsh|bash)$/.test(path.basename(s)));

const runs = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The file `command` starts in `cwd`, as the system looks for it; undefined for a name that no folder of the PATH has */
export function programFile(command: string, cwd: string, PATH = ''): string | undefined {
  if (command.includes('/')) return path.resolve(cwd, command);
  return PATH.split(':').map((dir) => path.resolve(cwd, dir, command)).find(runs);
}

/** A program and its arguments as one line for a person: a word with a space in it, or nothing in it, in quotes */
export const commandLine = (words: readonly string[]): string => words.map((w) => (/^$|\s/.test(w) ? JSON.stringify(w) : w)).join(' ');
