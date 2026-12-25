// The files of another machine: SFTP version 3, as every sshd speaks it, over an ssh child's stdin and stdout. Only what the
// file tools and the Diff pane need. Requests go out without waiting for each other and are matched by their number.

import type { ChildProcess } from 'node:child_process';

export interface Attrs {
  size: number;
  mtimeMs: number;
  kind: 'file' | 'dir' | 'other';
}

/** An answer that says no; `code` as node's errors have it */
export class SftpError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

const INIT = 1, VERSION = 2, OPEN = 3, CLOSE = 4, READ = 5, WRITE = 6, FSETSTAT = 10, OPENDIR = 11, READDIR = 12, REMOVE = 13, MKDIR = 14, REALPATH = 16, STAT = 17;
const STATUS = 101, HANDLE = 102, DATA = 103, NAME = 104, ATTRS = 105;
const OPEN_READ = 1, OPEN_WRITE = 2, OPEN_CREAT = 8;
const CHUNK = 32 * 1024;
/** Chunks on the way at once: a megabyte per round trip */
const WINDOW = 32;
const MAX_PACKET = 1024 * 1024;
const WHY: Record<number, [string, string]> = { 2: ['ENOENT', 'no such file or directory'], 3: ['EACCES', 'permission denied'], 4: ['EFAIL', 'it failed there'], 6: ['ENOTCONN', 'no connection'], 7: ['ENOTCONN', 'connection lost'], 8: ['ENOTSUP', 'not supported there'] };

const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const u64 = (n: number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
const str = (s: string | Buffer): Buffer => {
  const b = typeof s === 'string' ? Buffer.from(s, 'utf8') : s;
  return Buffer.concat([u32(b.length), b]);
};
const NO_ATTRS = u32(0);

class Reader {
  at = 0;
  constructor(readonly b: Buffer) {}
  u32(): number {
    this.at += 4;
    return this.b.readUInt32BE(this.at - 4);
  }
  bytes(): Buffer {
    const n = this.u32();
    this.at += n;
    if (this.at > this.b.length) throw new SftpError('a broken answer', 'EPROTO');
    return this.b.subarray(this.at - n, this.at);
  }
  attrs(): Attrs {
    const flags = this.u32();
    const a: Attrs = { size: 0, mtimeMs: 0, kind: 'other' };
    if (flags & 1) {
      a.size = Number(this.b.readBigUInt64BE(this.at));
      this.at += 8;
    }
    if (flags & 2) this.at += 8;
    if (flags & 4) {
      const type = this.u32() & 0o170000;
      a.kind = type === 0o100000 ? 'file' : type === 0o040000 ? 'dir' : 'other';
    }
    if (flags & 8) {
      this.at += 4;
      a.mtimeMs = this.u32() * 1000;
    }
    if (flags & 0x80000000) for (let n = this.u32(); n > 0; n--) this.bytes(), this.bytes();
    return a;
  }
}

interface Answer {
  type: number;
  r: Reader;
}

export class Sftp {
  private next = 1;
  private readonly open = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void }>();
  private buf: Buffer[] = [];
  private have = 0;
  private over: SftpError | null = null;
  private hello: ((ok: boolean) => void) | null = null;

  private constructor(private readonly child: ChildProcess, private readonly host: string) {
    child.stdin!.on('error', () => undefined);
    child.stdout!.on('data', (d: Buffer) => this.take(d));
    child.stderr!.resume();
    child.on('error', () => this.end());
    child.on('close', () => this.end());
  }

  static start(child: ChildProcess, host: string): Promise<Sftp> {
    const s = new Sftp(child, host);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => s.hello?.(false), 20_000);
      s.hello = (ok) => {
        clearTimeout(timer);
        s.hello = null;
        if (ok) return resolve(s);
        s.close();
        reject(new SftpError(`${host} has no SFTP, which Silo reads and writes files with.`, 'ENOTSUP'));
      };
      child.stdin!.write(Buffer.concat([u32(5), Buffer.from([INIT]), u32(3)]));
    });
  }

  /** Something was asked and is not answered yet */
  get busy(): boolean {
    return this.open.size > 0;
  }

  close(): void {
    this.child.stdin?.end();
    this.child.kill();
    this.end();
  }

  private end(): void {
    if (this.over) return;
    this.over = new SftpError(`the connection to ${this.host} was lost`, 'ENOTCONN');
    this.hello?.(false);
    for (const p of this.open.values()) p.reject(this.over);
    this.open.clear();
  }

  private take(d: Buffer): void {
    this.buf.push(d);
    this.have += d.length;
    while (this.have >= 4) {
      let b = this.buf.length === 1 ? this.buf[0] : Buffer.concat(this.buf);
      const n = b.readUInt32BE(0);
      // (a login script that prints to stdout ends up here: not SFTP)
      if (n < 1 || n > MAX_PACKET) return this.close();
      if (b.length < n + 4) return void (this.buf = [b]);
      const packet = b.subarray(4, n + 4);
      b = b.subarray(n + 4);
      this.buf = b.length ? [b] : [];
      this.have = b.length;
      const type = packet[0];
      const r = new Reader(packet);
      r.at = 1;
      if (type === VERSION) {
        this.hello?.(true);
        continue;
      }
      const id = r.u32();
      const p = this.open.get(id);
      this.open.delete(id);
      p?.resolve({ type, r });
    }
  }

  private ask(type: number, ...parts: Buffer[]): Promise<Answer> {
    if (this.over) return Promise.reject(this.over);
    const id = this.next++;
    const body = Buffer.concat([Buffer.from([type]), u32(id), ...parts]);
    return new Promise((resolve, reject) => {
      this.open.set(id, { resolve, reject });
      this.child.stdin!.write(Buffer.concat([u32(body.length), body]));
    });
  }

  /** The answer of the type wanted, or its refusal as an error that names `what`; null at the end of a file or folder */
  private async want(type: number, what: string, asked: Promise<Answer>): Promise<Reader | null> {
    const a = await asked;
    if (a.type === type) {
      if (type === STATUS && a.r.u32() !== 0) {
        a.r.at -= 4;
        throw this.refusal(a.r, what);
      }
      return a.r;
    }
    if (a.type !== STATUS) throw new SftpError(`${what}: a broken answer`, 'EPROTO');
    if (a.r.u32() === 1) return null;
    a.r.at -= 4;
    throw this.refusal(a.r, what);
  }

  private refusal(r: Reader, what: string): SftpError {
    const n = r.u32();
    const said = r.at < r.b.length ? r.bytes().toString('utf8') : '';
    const [code, words] = WHY[n] ?? ['EFAIL', said || 'it failed there'];
    return new SftpError(`${code}: ${n === 4 && said && said !== 'Failure' ? said : words}, ${what}`, code);
  }

  async real(p: string): Promise<string> {
    const r = await this.want(NAME, p, this.ask(REALPATH, str(p)));
    r!.u32();
    return r!.bytes().toString('utf8');
  }

  /** Follows symlinks; null when nothing is there */
  async stat(p: string): Promise<Attrs | null> {
    try {
      return (await this.want(ATTRS, p, this.ask(STAT, str(p))))?.attrs() ?? null;
    } catch (err) {
      if (err instanceof SftpError && err.code === 'ENOENT') return null;
      throw err;
    }
  }

  private async handle(what: string, asked: Promise<Answer>): Promise<{ h: Buffer; close: () => Promise<unknown> }> {
    const h = str(Buffer.from((await this.want(HANDLE, what, asked))!.bytes()));
    return { h, close: () => this.ask(CLOSE, h).catch(() => undefined) };
  }

  async read(p: string, max = Infinity): Promise<Buffer> {
    const { h, close } = await this.handle(p, this.ask(OPEN, str(p), u32(OPEN_READ), NO_ATTRS));
    /** All of one chunk, or up to the file's end: a server may answer with less than it was asked for */
    const chunk = async (from: number, len: number): Promise<Buffer> => {
      const got: Buffer[] = [];
      let n = 0;
      while (n < len) {
        const r = await this.want(DATA, p, this.ask(READ, h, u64(from + n), u32(len - n)));
        const d = r?.bytes();
        if (!d?.length) break;
        got.push(d);
        n += d.length;
      }
      return got.length === 1 ? got[0] : Buffer.concat(got);
    };
    try {
      const parts: Buffer[] = [];
      // The first chunk alone: most files are no larger
      for (let at = 0, wide = 1; at < max; wide = WINDOW) {
        const lens = Array.from({ length: wide }, (_, i) => Math.min(CHUNK, max - at - i * CHUNK)).filter((n) => n > 0);
        const got = await Promise.all(lens.map((len, i) => chunk(at + i * CHUNK, len)));
        for (const [i, d] of got.entries()) {
          parts.push(d);
          at += d.length;
          if (d.length < lens[i]) return Buffer.concat(parts);
        }
      }
      return Buffer.concat(parts);
    } finally {
      await close();
    }
  }

  /**
   * Writes the file over what is there, then cuts it to its length: a connection lost on the way never leaves it empty, and
   * the file keeps its owner, its mode and its links.
   */
  async write(p: string, data: Buffer): Promise<void> {
    const { h, close } = await this.handle(p, this.ask(OPEN, str(p), u32(OPEN_WRITE | OPEN_CREAT), NO_ATTRS));
    try {
      for (let at = 0; at < data.length; at += CHUNK * WINDOW) {
        const sent: Promise<unknown>[] = [];
        for (let from = at; from < Math.min(data.length, at + CHUNK * WINDOW); from += CHUNK) sent.push(this.want(STATUS, p, this.ask(WRITE, h, u64(from), str(data.subarray(from, from + CHUNK)))));
        await Promise.all(sent);
      }
      await this.want(STATUS, p, this.ask(FSETSTAT, h, u32(1), u64(data.length)));
    } finally {
      await close();
    }
  }

  async list(dir: string): Promise<{ name: string; attrs: Attrs; link: boolean }[]> {
    const { h, close } = await this.handle(dir, this.ask(OPENDIR, str(dir)));
    const out: { name: string; attrs: Attrs; link: boolean }[] = [];
    try {
      for (;;) {
        const r = await this.want(NAME, dir, this.ask(READDIR, h));
        if (!r) break;
        for (let n = r.u32(); n > 0; n--) {
          const name = r.bytes().toString('utf8');
          const long = r.bytes();
          const attrs = r.attrs();
          if (name !== '.' && name !== '..') out.push({ name, attrs, link: long[0] === 0x6c });
        }
      }
    } finally {
      await close();
    }
    return out;
  }

  async mkdir(dir: string): Promise<void> {
    await this.want(STATUS, dir, this.ask(MKDIR, str(dir), NO_ATTRS));
  }

  async remove(p: string): Promise<void> {
    await this.want(STATUS, p, this.ask(REMOVE, str(p)));
  }
}
