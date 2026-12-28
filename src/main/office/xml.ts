// XML as the parts of an office file have it: read by going over it once (scan), or as a tree that can be written again
// with nothing lost (parse, write). Elements are told apart by their namespace, whatever prefix the program that wrote the
// file gave it: `w:p` here is a paragraph of a document also where the file says `ns0:p`. A document type, which is where
// entities and links to other files come from, is refused; no part of an office file has one.

import { DAMAGED, OfficeError } from './zip';

/** The end of a namespace's address → the prefix it has here. Both editions of the format, and Microsoft's additions */
const SPACES: [RegExp, string][] = [
  [/\/wordprocessingml\/(?:2006\/)?main$/, 'w'],
  [/\/spreadsheetml\/(?:2006\/)?main$/, 'x'],
  [/\/presentationml\/(?:2006\/)?main$/, 'p'],
  [/\/drawingml\/(?:2006\/)?main$/, 'a'],
  [/\/drawingml\/(?:2006\/)?chart$/, 'c'],
  [/\/drawingml\/(?:2006\/)?diagram$/, 'dgm'],
  [/\/drawingml\/(?:2006\/)?wordprocessingDrawing$/, 'wp'],
  [/\/drawingml\/(?:2006\/)?picture$/, 'pic'],
  [/\/officeDocument\/(?:2006\/)?relationships$/, 'r'],
  [/\/officeDocument\/(?:2006\/)?math$/, 'm'],
  [/\/markup-compatibility\/2006$/, 'mc'],
  [/\/package\/2006\/relationships$/, 'rel'],
  [/\/package\/2006\/content-types$/, 'ct'],
  [/\/2010\/wordprocessingShape$/, 'wps'],
  [/^urn:schemas-microsoft-com:vml$/, 'v'],
  [/\/2018\/threadedcomments$/, 'tc'],
  [/\/purl\.org\/dc\/elements\/1\.1\/$/, 'dc'],
];
const known = new Map<string, string>();
function prefixOf(space: string): string {
  let p = known.get(space);
  if (p === undefined) known.set(space, (p = SPACES.find(([re]) => re.test(space))?.[1] ?? ''));
  return p;
}

const MAX_DEPTH = 1000;
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function unescapeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos));/gi, (whole, hex: string, dec: string, name: string) => {
    if (name) return NAMED[name.toLowerCase()];
    const n = hex ? parseInt(hex, 16) : Number(dec);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });
}

/** Text for between two tags or in an attribute. What XML cannot hold at all (most control characters) goes */
export const escapeXml = (s: string): string =>
  s
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** An opening tag, as scan() meets it */
export interface Tag {
  /** Its name with the prefix it has here, and as the file writes it */
  name: string;
  raw: string;
  /** Between its name and its end, as the file writes it */
  attrs: string;
  /** `<a/>`: no closing tag comes */
  empty: boolean;
  /** Where the tag starts and ends in the text */
  from: number;
  to: number;
}

export interface Handlers {
  open?(tag: Tag, depth: number): void | false;
  close?(name: string, from: number, to: number, depth: number): void | false;
  text?(s: string): void;
  /** A comment or an instruction, as it is */
  other?(raw: string): void;
}

/** Goes over the text once. A handler that returns false ends it there. */
export function scan(xml: string, h: Handlers): void {
  let at = 0;
  const open: { raw: string; name: string }[] = [];
  /** What each prefix stands for, one map for each element that declares some */
  let spaces: { depth: number; map: Map<string, string> }[] = [{ depth: 0, map: new Map() }];
  const nameOf = (raw: string): string => {
    const colon = raw.indexOf(':');
    const prefix = colon < 0 ? '' : raw.slice(0, colon);
    const p = spaces[spaces.length - 1].map.get(prefix);
    // (a namespace that is not on the list keeps the prefix it has)
    return p ? `${p}:${raw.slice(colon + 1)}` : raw;
  };
  for (;;) {
    const lt = xml.indexOf('<', at);
    if (lt < 0) break;
    if (lt > at && open.length) h.text?.(unescapeXml(xml.slice(at, lt)));
    const c = xml.charCodeAt(lt + 1);
    if (c === 33 || c === 63) {
      // <!-- -->, <![CDATA[ ]]>, <? ?>; any other <! is a document type
      const [end, tail] = xml.startsWith('<!--', lt) ? ['-->', 3] : xml.startsWith('<![CDATA[', lt) ? [']]>', 3] : c === 63 ? ['?>', 2] : ['', 0];
      if (!end) throw new OfficeError(DAMAGED);
      const to = xml.indexOf(end as string, lt);
      if (to < 0) throw new OfficeError(DAMAGED);
      if (end === ']]>') h.text?.(xml.slice(lt + 9, to));
      else if (open.length) h.other?.(xml.slice(lt, to + (tail as number)));
      at = to + (tail as number);
      continue;
    }
    let gt = xml.indexOf('>', lt);
    if (gt < 0) throw new OfficeError(DAMAGED);
    if (c === 47) {
      const was = open.pop();
      if (!was || xml.slice(lt + 2, gt).trimEnd() !== was.raw) throw new OfficeError(DAMAGED);
      if (h.close?.(was.name, lt, gt + 1, open.length) === false) return;
      if (spaces[spaces.length - 1].depth > open.length) spaces = spaces.slice(0, -1);
      at = gt + 1;
      continue;
    }
    // A > may stand in an attribute's value
    let quotes = countQuotes(xml, lt, gt);
    while (quotes) {
      gt = xml.indexOf('>', gt + 1);
      if (gt < 0) throw new OfficeError(DAMAGED);
      quotes = countQuotes(xml, lt, gt);
    }
    const empty = xml.charCodeAt(gt - 1) === 47;
    const inside = xml.slice(lt + 1, empty ? gt - 1 : gt);
    const cut = inside.search(/\s/);
    const raw = cut < 0 ? inside : inside.slice(0, cut);
    const attrs = cut < 0 ? '' : inside.slice(cut);
    if (!raw) throw new OfficeError(DAMAGED);
    const depth = open.length;
    if (attrs.includes('xmlns')) {
      const map = new Map(spaces[spaces.length - 1].map);
      for (const [name, value] of attrsOf(attrs)) if (name === 'xmlns' || name.startsWith('xmlns:')) map.set(name.slice(6), prefixOf(value));
      spaces = [...spaces, { depth: depth + 1, map }];
    }
    const name = nameOf(raw);
    if (depth >= MAX_DEPTH) throw new OfficeError(DAMAGED);
    if (h.open?.({ name, raw, attrs, empty, from: lt, to: gt + 1 }, depth) === false) return;
    if (empty) {
      if (h.close?.(name, gt + 1, gt + 1, depth) === false) return;
      if (spaces[spaces.length - 1].depth > depth) spaces = spaces.slice(0, -1);
    } else open.push({ raw, name });
    at = gt + 1;
  }
  if (open.length) throw new OfficeError(DAMAGED);
}

/** 1 while a quote is open between the two places */
function countQuotes(xml: string, from: number, to: number): 0 | 1 {
  let open = 0;
  for (let i = from; i < to; i++) {
    const c = xml.charCodeAt(i);
    if (open) {
      if (c === open) open = 0;
    } else if (c === 34 || c === 39) open = c;
  }
  return open ? 1 : 0;
}

const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
export const attrsOf = (raw: string): [string, string][] => [...raw.matchAll(ATTR)].map((m) => [m[1], unescapeXml(m[2] ?? m[3])]);
/** One attribute of a tag, by its name without the prefix */
export function attrIn(raw: string, name: string): string | undefined {
  // (quicker than reading them all: a sheet has a million cells)
  for (let at = raw.indexOf(name); at >= 0; at = raw.indexOf(name, at + 1)) {
    if (!/[\s:]/.test(raw[at - 1] ?? ' ')) continue;
    const m = /^\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(raw.slice(at + name.length, at + name.length + 40_000));
    if (m) return unescapeXml(m[1] ?? m[2]);
  }
  return undefined;
}

// ---------- The tree ----------

export interface El {
  tag: string;
  raw: string;
  /** As the file names them, with their values */
  attrs: [string, string][];
  kids: Node[];
}
/** A string is text; `other` a comment or an instruction, kept as it is */
export type Node = El | string | { other: string };

export const isEl = (n: Node | undefined): n is El => typeof n === 'object' && 'tag' in n;

export function parse(xml: string): El {
  const top: El = { tag: '', raw: '', attrs: [], kids: [] };
  const stack = [top];
  const push = (n: Node) => stack[stack.length - 1].kids.push(n);
  scan(xml, {
    open(t) {
      const el: El = { tag: t.name, raw: t.raw, attrs: t.attrs ? attrsOf(t.attrs) : [], kids: [] };
      push(el);
      stack.push(el);
    },
    close: () => void stack.pop(),
    text: push,
    other: (raw) => push({ other: raw }),
  });
  const root = top.kids.find(isEl);
  if (!root) throw new OfficeError(DAMAGED);
  return root;
}

function put(n: Node, out: string[]): void {
  if (typeof n === 'string') out.push(escapeXml(n).replace(/&quot;/g, '"'));
  else if (!isEl(n)) out.push(n.other);
  else {
    out.push(`<${n.raw}${n.attrs.map(([k, v]) => ` ${k}="${escapeXml(v).replace(/[\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`)}"`).join('')}`);
    if (!n.kids.length) out.push('/>');
    else {
      out.push('>');
      for (const k of n.kids) put(k, out);
      out.push(`</${n.raw}>`);
    }
  }
}

export const write = (root: El): string => {
  const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'];
  put(root, out);
  return out.join('');
};

export const copy = (el: El): El => ({ ...el, attrs: el.attrs.map(([k, v]) => [k, v]), kids: el.kids.map((k) => (isEl(k) ? copy(k) : k)) });

/** An element's own children, all or those of one name */
export const els = (el: El | undefined, tag?: string): El[] => (el ? (el.kids.filter((k) => isEl(k) && (!tag || k.tag === tag)) as El[]) : []);
export const first = (el: El | undefined, ...path: string[]): El | undefined => path.reduce<El | undefined>((e, tag) => e?.kids.find((k): k is El => isEl(k) && k.tag === tag), el);
/** An attribute by its name without the prefix */
export const attr = (el: El | undefined, name: string): string | undefined => el?.attrs.find(([k]) => k === name || k.endsWith(`:${name}`))?.[1];
export function setAttr(el: El, name: string, value: string): void {
  const at = el.attrs.find(([k]) => k === name || k.endsWith(`:${name}`));
  if (at) at[1] = value;
  else el.attrs.push([name, value]);
}
/** Every element below of one of these names, in the order of the file */
export function below(el: El | undefined, ...tags: string[]): El[] {
  const out: El[] = [];
  const walk = (e: El) => {
    for (const k of e.kids) {
      if (!isEl(k)) continue;
      if (tags.includes(k.tag)) out.push(k);
      walk(k);
    }
  };
  if (el) walk(el);
  return out;
}
export const textIn = (el: El | undefined): string => (el ? el.kids.map((k) => (typeof k === 'string' ? k : isEl(k) ? textIn(k) : '')).join('') : '');
