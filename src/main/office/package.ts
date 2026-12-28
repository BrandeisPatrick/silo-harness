// An office file being written: its parts, and the two lists that have to name each of them (the types of the parts, and
// for each part the others it uses).

import { type Rel, relsOf, relsPart } from './parts';
import { attr, els, escapeXml, parse, setAttr, write, type El } from './xml';
import { Zip } from './zip';

export const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPES = '[Content_Types].xml';

/** A picture as a model names it, with its bytes */
export interface Given {
  src: string;
  bytes: Buffer;
}

export class Package {
  constructor(readonly zip: Zip) {}

  static empty(main: string, type: string): Package {
    const zip = new Zip();
    zip.set(TYPES, `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`);
    const file = new Package(zip);
    file.type(main, type);
    file.relate('', 'officeDocument', main);
    return file;
  }

  tree(part: string): El {
    return parse(this.zip.text(part) ?? '');
  }
  put(part: string, root: El): void {
    this.zip.set(part, write(root));
  }

  private type(part: string, type: string): void {
    const types = this.tree(TYPES);
    const own = els(types, 'ct:Override').find((o) => attr(o, 'PartName')?.toLowerCase() === `/${part}`.toLowerCase());
    if (own) setAttr(own, 'ContentType', type);
    else types.kids.push({ tag: 'ct:Override', raw: this.like(types, 'Override'), attrs: [['PartName', `/${part}`], ['ContentType', type]], kids: [] });
    this.put(TYPES, types);
  }
  /** The type of every file with this ending */
  private ending(ext: string, type: string): void {
    const types = this.tree(TYPES);
    if (els(types, 'ct:Default').some((d) => attr(d, 'Extension')?.toLowerCase() === ext)) return;
    types.kids.unshift({ tag: 'ct:Default', raw: this.like(types, 'Default'), attrs: [['Extension', ext], ['ContentType', type]], kids: [] });
    this.put(TYPES, types);
  }
  private like = (root: El, name: string): string => (root.raw.includes(':') ? `${root.raw.split(':')[0]}:${name}` : name);

  /** What is written as .docx or .xlsx is a document: no template (.dotx, .xltx) any more, and without macros, which such a file may not have */
  asDocument(main: string, type: string): void {
    this.remove(main, 'vbaProject');
    this.type(main, type);
  }

  /** Names another part, or an address outside, from this one; the id it has there */
  relate(from: string, type: string, target: string, external = false): string {
    const part = relsPart(from);
    const root = this.zip.has(part) ? this.tree(part) : parse(`<Relationships xmlns="${PACKAGE}/relationships"/>`);
    const ids = new Set(els(root).map((r) => attr(r, 'Id')));
    let n = ids.size + 1;
    while (ids.has(`rId${n}`)) n++;
    const url = type === 'core-properties' ? `${PACKAGE}/relationships/metadata/core-properties` : `${RELATIONS}/${type}`;
    root.kids.push({ tag: 'rel:Relationship', raw: this.like(root, 'Relationship'), attrs: [['Id', `rId${n}`], ['Type', url], ['Target', external ? target : `/${target}`], ...(external ? [['TargetMode', 'External'] as [string, string]] : [])], kids: [] });
    this.put(part, root);
    return `rId${n}`;
  }

  /** A new part that `from` uses */
  add(from: string, type: string, part: string, contentType: string, content: string): string {
    this.zip.set(part, content.startsWith('<?xml') ? content : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${content}`);
    this.type(part, contentType);
    return this.relate(from, type, part);
  }

  /** Takes a part out, and every word of it */
  remove(from: string, type: string): void {
    for (const r of relsOf(this.zip, from).filter((x) => x.type === type)) {
      this.zip.delete(r.target);
      const types = this.tree(TYPES);
      types.kids = types.kids.filter((k) => typeof k !== 'object' || !('tag' in k) || attr(k, 'PartName')?.toLowerCase() !== `/${r.target}`.toLowerCase());
      this.put(TYPES, types);
      const root = this.tree(relsPart(from));
      root.kids = root.kids.filter((k) => typeof k !== 'object' || !('tag' in k) || attr(k, 'Id') !== r.id);
      this.put(relsPart(from), root);
    }
  }

  /** A picture that `from` shows; the same bytes are kept once */
  picture(from: string, folder: string, bytes: Buffer, mime: string): string {
    const ext = mime === 'image/jpeg' ? 'jpeg' : mime.slice(6);
    let n = 1;
    let part = '';
    for (; ; n++) {
      part = `${folder}/media/picture${n}.${ext}`;
      if (!this.zip.has(part)) break;
      if (this.zip.size(part) === bytes.length && this.zip.read(part)?.equals(bytes)) {
        const rel = this.rels(from).find((r) => r.target === part);
        if (rel) return rel.id;
        break;
      }
    }
    this.ending(ext, mime);
    this.zip.set(part, bytes);
    return this.relate(from, 'image', part);
  }

  rels(from: string): Rel[] {
    return relsOf(this.zip, from);
  }

  about(title: string, author: string, date: string): void {
    const of = (tag: string, text: string) => (text ? `<${tag}>${escapeXml(text)}</${tag}>` : '');
    const day = (tag: string) => `<dcterms:${tag} xsi:type="dcterms:W3CDTF">${date}</dcterms:${tag}>`;
    this.add('', 'core-properties', 'docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml', `<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${of('dc:title', title)}${of('dc:creator', author)}${day('created')}${day('modified')}</cp:coreProperties>`);
  }
}

/** Width and height of a picture in points of the screen; null when they are not found */
export function pictureSize(b: Buffer): { w: number; h: number } | null {
  try {
    if (b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b.toString('latin1', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (b.readUInt16BE(0) !== 0xffd8) return null;
    for (let at = 2; at < b.length; at += 2 + b.readUInt16BE(at + 2)) {
      while (b[at + 1] === 0xff) at++;
      const m = b[at + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(at + 7), h: b.readUInt16BE(at + 5) };
    }
  } catch {
    /* it ends too soon */
  }
  return null;
}
