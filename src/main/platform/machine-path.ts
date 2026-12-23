// The folder of a session that works on another machine over SSH, as one string: /ssh:<host>:/home/me/project. It reads
// as an absolute path (join, resolve and relative work on it) that no Mac can have, so whatever looks for local files
// there finds none, and what is kept per folder (rules, recent folders) is kept per machine too. Only what is meant to
// reach the machine takes it apart (src/main/machines).

import os from 'node:os';

export interface MachinePath {
  /** As ssh takes it: a name from ~/.ssh/config, a host name, user@host */
  host: string;
  /** The path there (absolute) */
  dir: string;
}

/** The home folders of the machines connected to in this run */
const homesThere = new Set<string>();
export const noteHome = (dir: string): void => void (dir !== '/' && homesThere.add(dir));
/** This user's home folders, here first: what is secret or protected in one (~/.ssh, the shell's start-up files) is in each */
export const homes = (): string[] => [...new Set([os.homedir(), ...homesThere])];

/** What a host may be called: never an option, never something a shell or this path form would read otherwise */
const HOST = /^(?!-)[\w.@-]{1,200}$/;
const FORM = /^\/ssh:([^/:]+):(\/.*)$/;

export const validHost = (host: string): boolean => HOST.test(host);

export function onMachine(p: string | undefined): MachinePath | null {
  const m = p?.startsWith('/ssh:') ? FORM.exec(p) : null;
  return m && validHost(m[1]) ? { host: m[1], dir: m[2] } : null;
}

export const machinePath = (host: string, dir: string): string => `/ssh:${host}:${dir}`;

/** The path as it is on the machine it is on: what the model, a card and a command name */
export const localPart = (p: string): string => onMachine(p)?.dir ?? p;

/** "box:/home/me/project", as the user reads it; any other path as it is */
export function shownPath(p: string): string {
  const m = onMachine(p);
  return m ? `${m.host}:${m.dir}` : p;
}
