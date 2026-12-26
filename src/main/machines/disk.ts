// Files, here or on another machine, with the same few operations: what the file tools, the Diff pane and rewinding use.
// `diskOf` takes a path as the session has it (platform/machine-path.ts) and gives the disk it is on and its path there.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { machinePath, onMachine, tempDir } from '../platform';
import { machine, MachineError, quoted } from './ssh';
import type { Attrs } from './sftp';

export interface Entry {
  name: string;
  dir: boolean;
  /** A symlink (`dir` is false for one, whatever it leads to) */
  link?: boolean;
}

export interface Disk {
  /** The machine's name; null: this Mac */
  host: string | null;
  /** What ~ is there */
  home(): Promise<string>;
  /** Symlinks resolved; of a path that is not there yet, those of the folders that are */
  real(p: string): Promise<string>;
  stat(p: string): Promise<Attrs | null>;
  /** The first `max` bytes, or all */
  read(p: string, max?: number): Promise<Buffer>;
  /** Folders on the way are made */
  write(p: string, data: string | Buffer): Promise<void>;
  /** Writes `next` (null: removes the file) when the file still holds `was` (null: when there is none); false when it does not */
  swap(p: string, was: Buffer | null, next: Buffer | null): Promise<boolean>;
  /** (nothing there: fine) */
  remove(p: string): Promise<void>;
  list(dir: string): Promise<Entry[]>;
  /** The path as the session has it (diskOf's own way back) */
  full(p: string): string;
}

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException)?.code === 'ENOENT';

function readNow(p: string): Buffer | null {
  try {
    return fs.readFileSync(p);
  } catch (err) {
    if (missing(err)) return null;
    throw err;
  }
}

const here: Disk = {
  host: null,
  home: async () => os.homedir(),
  async real(p) {
    const rest: string[] = [];
    for (let head = path.resolve(p); ; head = path.dirname(head)) {
      try {
        return path.join(fs.realpathSync.native(head), ...rest);
      } catch {
        if (path.dirname(head) === head) return path.resolve(p);
        rest.unshift(path.basename(head));
      }
    }
  },
  stat: (p) => fs.promises.stat(p).then((s) => ({ mtimeMs: s.mtimeMs, size: s.size, kind: s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other' }), () => null),
  async read(p, max) {
    if (max === undefined) return fs.promises.readFile(p);
    const h = await fs.promises.open(p);
    try {
      const { bytesRead, buffer } = await h.read(Buffer.alloc(max), 0, max, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await h.close();
    }
  },
  async write(p, data) {
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    await fs.promises.writeFile(p, data);
  },
  // Read and written in one go: nothing the agent writes meanwhile is lost
  async swap(p, was, next) {
    const now = readNow(p);
    if (was ? !now?.equals(was) : now) return false;
    if (!next) fs.rmSync(p, { force: true });
    else {
      if (!now) fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, next);
    }
    return true;
  },
  remove: async (p) => fs.rmSync(p, { force: true }),
  list: async (dir) => (await fs.promises.readdir(dir, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory(), ...(e.isSymbolicLink() ? { link: true } : {}) })),
  full: (p) => p,
};

/** A file larger than this is not fetched whole */
const MAX_FETCH = 50 * 1024 * 1024;

function there(host: string): Disk {
  const m = machine(host);
  const disk: Disk = {
    host,
    home: async () => (await m.connect()).home,
    async real(p) {
      const f = await m.sftp();
      const rest: string[] = [];
      for (let head = path.posix.normalize(p); ; head = path.posix.dirname(head)) {
        // (a server resolves a path whose last part is missing too, so each is looked at first)
        if (head === '/' || (await f.stat(head))) return path.posix.join(await f.real(head), ...rest);
        rest.unshift(path.posix.basename(head));
      }
    },
    stat: async (p) => (await m.sftp()).stat(p),
    async read(p, max) {
      const f = await m.sftp();
      const st = await f.stat(p);
      if (!st) throw Object.assign(new Error(`ENOENT: no such file or directory, ${p}`), { code: 'ENOENT' });
      if (st.kind === 'dir') throw Object.assign(new Error(`EISDIR: ${p} is a folder`), { code: 'EISDIR' });
      if (max === undefined && st.size > MAX_FETCH) throw new MachineError(`${p} is ${Math.round(st.size / 1048576)} MB, too large to fetch from ${host}. Look into it there with a command.`);
      return f.read(p, max ?? MAX_FETCH);
    },
    async write(p, data) {
      const f = await m.sftp();
      const make: string[] = [];
      for (let d = path.posix.dirname(p); !(await f.stat(d)); d = path.posix.dirname(d)) make.unshift(d);
      // (made by someone else meanwhile: fine)
      for (const d of make) await f.mkdir(d).catch(async (err: unknown) => { if (!(await f.stat(d))) throw err; });
      await f.write(p, Buffer.from(data));
    },
    async swap(p, was, next) {
      const f = await m.sftp();
      const now = (await f.stat(p)) ? await f.read(p) : null;
      if (was ? !now?.equals(was) : now) return false;
      await (next ? disk.write(p, next) : disk.remove(p));
      return true;
    },
    remove: async (p) => (await m.sftp()).remove(p).catch((err: unknown) => { if (!missing(err)) throw err; }),
    async list(dir) {
      const f = await m.sftp();
      // (a link says nothing of what it leads to; this Mac's list shows one as a file too)
      return (await f.list(dir)).map((e) => ({ name: e.name, dir: !e.link && e.attrs.kind === 'dir', ...(e.link ? { link: true } : {}) }));
    },
    full: (p) => machinePath(host, p),
  };
  return disk;
}

export function diskOf(p: string): { disk: Disk; at: string } {
  const m = onMachine(p);
  return m ? { disk: there(m.host), at: m.dir } : { disk: here, at: p };
}

/** The files under a folder of a machine by one `find` there, as paths from it; the folders named `skip` are left out, at any depth */
export async function filesThere(host: string, root: string, skip: Iterable<string>, signal?: AbortSignal): Promise<string[]> {
  const names = [...skip].flatMap((d, i) => [...(i ? ['-o'] : []), '-name', quoted(d)]).join(' ');
  // (NUL between names where find can; a name with a line break in it is then right as well)
  const r = await machine(host).run(`cd ${quoted(root)} && { find . -mindepth 1 \\( ${names} \\) -type d -prune -o ! -type d -print0 2>/dev/null; :; }`, { timeout: 30_000, signal, max: 20 * 1024 * 1024 });
  if (r.lost) throw new MachineError(`The connection to ${host} was lost.`);
  if (r.code !== 0 && !r.stdout) return [];
  return r.stdout.split('\0').filter(Boolean).map((p) => p.replace(/^\.\//, ''));
}

/**
 * A file the window names, as one this Mac's apps can open. One on the machine the session works on is fetched: a copy in the
 * temp folder that cannot be written, so that nobody edits it and thinks the machine has the change.
 */
export async function fileToOpen(p: string, cwd: string | undefined): Promise<string> {
  const m = onMachine(p) ?? (onMachine(cwd) && path.isAbsolute(p) ? { host: onMachine(cwd)!.host, dir: p } : null);
  if (!m) return p;
  const { disk, at } = diskOf(machinePath(m.host, m.dir));
  // (a long command's saved output is a file of this Mac, in such a session too)
  if (!(await disk.stat(at)) && !onMachine(p) && fs.existsSync(p)) return p;
  const data = await disk.read(at);
  const dir = path.join(tempDir(), 'from-machines', createHash('sha256').update(`${m.host}:${path.dirname(at)}`).digest('hex').slice(0, 16));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const copy = path.join(dir, path.basename(at));
  fs.rmSync(copy, { force: true });
  fs.writeFileSync(copy, data, { mode: 0o400 });
  return copy;
}
