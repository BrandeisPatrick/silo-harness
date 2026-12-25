// The zip a .docx, .xlsx or .pptx is: read from memory, one part at a time and only as far as the limits go, and written
// again. A part that nobody changes goes into the new file with the bytes it had. Nothing is ever unpacked to a disk, so a
// name in it leads nowhere.

import { constants, crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/** What is wrong with a file, in words that go on after its name: "… is locked with a password." */
export class OfficeError extends Error {}

export const DAMAGED = 'is damaged: it could not be read';
const TOO_BIG = 'unpacks to more than is read (it may be made to fill the memory)';

const MAX_ENTRIES = 10_000;
/** One part unpacked, and all that are unpacked of one file */
const MAX_PART = 128 * 1024 * 1024;
const MAX_ALL = 256 * 1024 * 1024;

const END = 0x06054b50;
const END_64 = 0x06064b50;
const DIRECTORY = 0x02014b50;
const LOCAL = 0x04034b50;
const FULL = 0xffffffff;

interface Entry {
  name: string;
  method: number;
  crc: number;
  size: number;
  /** As it is in the file, packed */
  data: Buffer;
}

/** A part's name as the format compares them: without the case, and without a slash before it */
const keyOf = (name: string): string => name.replace(/^\//, '').toLowerCase();

export class Zip {
  private readonly entries = new Map<string, Entry>();
  private unpacked = 0;

  static read(bytes: Buffer): Zip {
    const zip = new Zip();
    try {
      zip.load(bytes);
    } catch (err) {
      throw err instanceof OfficeError ? err : new OfficeError(DAMAGED);
    }
    return zip;
  }

  private load(b: Buffer): void {
    let end = b.length - 22;
    const stop = Math.max(0, end - 0xffff);
    while (end >= stop && b.readUInt32LE(end) !== END) end--;
    if (end < stop) throw new OfficeError(DAMAGED);
    let count = b.readUInt16LE(end + 10);
    let at = b.readUInt32LE(end + 16);
    // (some programs write the long form for a small file too)
    if (count === 0xffff || at === FULL) {
      const end64 = Number(b.readBigUInt64LE(end - 20 + 8));
      if (b.readUInt32LE(end64) !== END_64) throw new OfficeError(DAMAGED);
      count = Number(b.readBigUInt64LE(end64 + 32));
      at = Number(b.readBigUInt64LE(end64 + 48));
    }
    if (count > MAX_ENTRIES) throw new OfficeError(TOO_BIG);
    for (let i = 0; i < count; i++) {
      if (b.readUInt32LE(at) !== DIRECTORY) throw new OfficeError(DAMAGED);
      const flags = b.readUInt16LE(at + 8);
      const nameEnd = at + 46 + b.readUInt16LE(at + 28);
      const extraEnd = nameEnd + b.readUInt16LE(at + 30);
      const name = b.toString('utf8', at + 46, nameEnd);
      const wide = longSizes(b, nameEnd, extraEnd, [b.readUInt32LE(at + 24), b.readUInt32LE(at + 20), b.readUInt32LE(at + 42)]);
      const [size, packed, local] = wide;
      if (flags & 1) throw new OfficeError('is locked with a password. Ask the user for a copy without one');
      if (b.readUInt32LE(local) !== LOCAL) throw new OfficeError(DAMAGED);
      const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      if (from + packed > b.length) throw new OfficeError(DAMAGED);
      // Two parts of one name: programs differ in which they show, so what is read here might not be what a person sees
      if (this.entries.has(keyOf(name))) throw new OfficeError(DAMAGED);
      if (!name.endsWith('/')) this.entries.set(keyOf(name), { name, method: b.readUInt16LE(at + 10), crc: b.readUInt32LE(at + 16), size, data: b.subarray(from, from + packed) });
      at = extraEnd + b.readUInt16LE(at + 32);
    }
  }

  names(): string[] {
    return [...this.entries.values()].map((e) => e.name);
  }

  has(name: string): boolean {
    return this.entries.has(keyOf(name));
  }

  /** How large a part says it is, unpacked */
  size(name: string): number {
    return this.entries.get(keyOf(name))?.size ?? 0;
  }

  /** A part's bytes, or null when there is none of that name */
  read(name: string): Buffer | null {
    const e = this.entries.get(keyOf(name));
    if (!e) return null;
    // What it says of its size may be a lie: the unpacking itself stops at the limit
    const room = Math.min(MAX_PART, MAX_ALL - this.unpacked);
    if (e.size > room) throw new OfficeError(TOO_BIG);
    let out: Buffer;
    if (e.method === 0) out = e.data;
    else if (e.method !== 8) throw new OfficeError(DAMAGED);
    else {
      try {
        out = inflateRawSync(e.data, { maxOutputLength: Math.max(1, room) });
      } catch (err) {
        throw new OfficeError((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? TOO_BIG : DAMAGED);
      }
    }
    this.unpacked += out.length;
    return out;
  }

  /** A part as text; UTF-16 says so with its first two bytes */
  text(name: string): string | null {
    const b = this.read(name);
    if (!b) return null;
    if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
    if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2, b.length - (b.length % 2))).swap16().toString('utf16le');
    return b.toString('utf8').replace(/^\uFEFF/, '');
  }

  /** Puts a part in, over the one of that name if there is one */
  set(name: string, content: string | Buffer): void {
    const raw = Buffer.from(content);
    const packed = deflateRawSync(raw, { level: constants.Z_DEFAULT_COMPRESSION });
    const small = packed.length < raw.length;
    this.entries.set(keyOf(name), { name: this.entries.get(keyOf(name))?.name ?? name, method: small ? 8 : 0, crc: crc32(raw), size: raw.length, data: small ? packed : raw });
  }

  delete(name: string): void {
    this.entries.delete(keyOf(name));
  }

  /** The whole file, with the list of its parts' types first, as programs that look at the first bytes expect */
  bytes(): Buffer {
    const list = [...this.entries.values()].sort((a, b) => Number(keyOf(b.name) === '[content_types].xml') - Number(keyOf(a.name) === '[content_types].xml'));
    const out: Buffer[] = [];
    const directory: Buffer[] = [];
    let at = 0;
    for (const e of list) {
      const name = Buffer.from(e.name, 'utf8');
      // (made at the turn of 1980, so that the same content gives the same file)
      const same = Buffer.alloc(26);
      same.writeUInt16LE(20, 0);
      same.writeUInt16LE(0x800, 2);
      same.writeUInt16LE(e.method, 4);
      same.writeUInt16LE(0x21, 8);
      same.writeUInt32LE(e.crc, 10);
      same.writeUInt32LE(e.data.length, 14);
      same.writeUInt32LE(e.size, 18);
      same.writeUInt16LE(name.length, 22);
      const local = Buffer.alloc(4);
      local.writeUInt32LE(LOCAL);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(DIRECTORY, 0);
      central.writeUInt16LE(20, 4);
      same.copy(central, 6);
      central.writeUInt32LE(at, 42);
      out.push(local, same, name, e.data);
      directory.push(central, name);
      at += 30 + name.length + e.data.length;
    }
    const all = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(list.length, 8);
    end.writeUInt16LE(list.length, 10);
    end.writeUInt32LE(all.length, 12);
    end.writeUInt32LE(at, 16);
    return Buffer.concat([...out, all, end]);
  }
}

/** The sizes and the place of an entry, each from the long form's extra field where the short one is full */
function longSizes(b: Buffer, from: number, to: number, short: [number, number, number]): number[] {
  if (!short.includes(FULL)) return short;
  for (let at = from; at + 4 <= to; at += 4 + b.readUInt16LE(at + 2)) {
    if (b.readUInt16LE(at) !== 1) continue;
    let next = at + 4;
    return short.map((n) => {
      if (n !== FULL) return n;
      next += 8;
      return Number(b.readBigUInt64LE(next - 8));
    });
  }
  throw new OfficeError(DAMAGED);
}
