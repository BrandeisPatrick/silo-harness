// Going to another machine: the names the user's own ssh config has for some, and the folder there as a session has it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envVar, machinePath, onMachine, validHost } from '../platform';
import { diskOf } from './disk';
import { MachineError } from './ssh';

/** The machines ~/.ssh/config names (patterns such as *.example.com are left out), in its order; files it includes count too */
export function hostNames(): string[] {
  const dir = path.join(os.homedir(), '.ssh');
  const names: string[] = [];
  const seen = new Set<string>();
  const read = (file: string): void => {
    if (seen.has(file) || seen.size > 50) return;
    seen.add(file);
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    for (const line of text.split('\n')) {
      const m = /^\s*(host|include)(?:\s*=\s*|\s+)(.*?)\s*$/i.exec(line);
      const words = m?.[2].match(/"[^"]*"|\S+/g)?.map((w) => w.replace(/^"|"$/g, '')) ?? [];
      if (m?.[1].toLowerCase() === 'include') for (const w of words) included(w).forEach(read);
      else for (const w of words) if (validHost(w) && !names.includes(w)) names.push(w);
    }
  };
  const included = (w: string): string[] => {
    const full = path.resolve(dir, w.replace(/^~(?=\/)/, os.homedir()));
    if (!/[*?]/.test(path.basename(full))) return [full];
    const like = new RegExp(`^${path.basename(full).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
    try {
      return fs.readdirSync(path.dirname(full)).filter((n) => like.test(n)).sort().map((n) => path.join(path.dirname(full), n));
    } catch {
      return [];
    }
  };
  read(envVar('SSH_CONFIG') ?? path.join(dir, 'config'));
  return names;
}

/** Connects, and gives the folder there as a session has it, its links resolved; throws in plain words when the machine or the folder cannot be had */
export async function openFolder(host: string, folder: string): Promise<string> {
  const name = host.trim();
  if (!name) throw new MachineError('Which machine?');
  if (!validHost(name)) throw new MachineError(`${name} is not a machine's name. Use one from ~/.ssh/config, a host name or user@host.`);
  const { disk } = diskOf(machinePath(name, '/'));
  const home = await disk.home();
  const asked = folder.trim().replace(/^~(?=\/|$)/, home) || home;
  const at = path.posix.resolve(home, asked);
  const st = await disk.stat(at);
  if (st?.kind !== 'dir') throw new MachineError(st ? `${at} on ${name} is not a folder.` : `There is no folder ${at} on ${name}.`);
  // (its real path: what the file tools go by, so that a folder reached through a link is not outside itself)
  return machinePath(name, await disk.real(at));
}

/** "box:~/project" or "box ~/project" as the user writes it, else null */
export function parsePlace(text: string): { host: string; folder: string } | null {
  const there = onMachine(text.trim());
  if (there) return { host: there.host, folder: there.dir };
  const m = /^([^\s:/]+)(?::|\s+|$)(.*)$/.exec(text.trim());
  return m ? { host: m[1], folder: m[2].trim() } : null;
}
