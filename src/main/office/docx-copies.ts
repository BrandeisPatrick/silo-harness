// Words of a Word document that stand in it more than once. A text box is there twice, as Word shows it and in an old
// form for older programs: a change goes into both. Everywhere else, from a picture's description to a workbook inside
// the file, the old words are looked for after a change of every place, so that a name that has to go is not left behind.

import type { Own } from './docx-check';
import type { Package } from './package';
import { attrIn, attrsOf, below, copy, type El, first, scan, write } from './xml';
import { Zip } from './zip';

/** The text boxes of a document that are there in two forms, before a change; the answer copies what changed into the second */
export function boxesOf(roots: El[]): () => void {
  const inside = (el: El | undefined) => below(el, 'w:txbxContent');
  const textOf = (el: El) => inside(first(el, 'mc:Choice')).map(write).join('');
  const all = roots.flatMap((r) => below(r, 'mc:AlternateContent')).filter((el) => first(el, 'mc:Fallback') && inside(first(el, 'mc:Choice')).length).map((el) => ({ el, was: textOf(el) }));
  return () => {
    for (const { el, was } of all) {
      if (textOf(el) === was) continue;
      const [shown, old] = [inside(first(el, 'mc:Choice')), inside(first(el, 'mc:Fallback'))];
      if (shown.length === old.length) old.forEach((box, i) => (box.kids = copy(shown[i]).kids));
      // (it may be a picture of the text, too. Without the old form such a program shows no box)
      else el.kids = el.kids.filter((k) => k !== first(el, 'mc:Fallback'));
    }
  };
}

/** What a part of the file is, for its text and for the values in its tags */
function placeOf(part: string, tag: string): string {
  if (/^docProps\//.test(part)) return `the properties of the document (${tag.replace(/^.*:/, '')})`;
  if (/^customXml\//.test(part)) return 'data in the document';
  if (/\/comments[^/]*$/.test(part)) return 'a comment';
  if (/\/charts\//.test(part)) return 'a chart';
  if (/\/diagrams\//.test(part)) return 'a diagram';
  if (/\/glossary\//.test(part)) return 'a building block';
  return '';
}
function placeOfValue(part: string, tag: string, name: string): string {
  if (/^(descr|title|alt|string)$/.test(name) || /(docPr|cNvPr)$/.test(tag)) return 'the description of a picture or shape';
  if (/^(author|initials|userId|providerId)$/.test(name)) return 'the name at a comment or a tracked change';
  if (/^(alias|tag|placeholder)$/.test(tag.replace(/^.*:/, ''))) return 'the name of a field';
  if (tag === 'w:bookmarkStart' || (tag === 'w:hyperlink' && name === 'anchor')) return 'the name of a bookmark';
  if (tag === 'w:hyperlink') return 'a link';
  return placeOf(part, tag) || `a part of the file that is not shown (${part})`;
}

/** How a text is compared here: a name in capital letters is the same name */
const seen = (s: string): string => s.replace(/[\u00a0\u2007\u202f]/g, ' ').replace(/[‐‑‒–—]/g, '-').replace(/[‘’]/g, "'").toLowerCase();

/** Where these words are still in the file, each place once with how often. `text`: the parts whose text was changed */
function stillIn(zip: Zip, wanted: string, text: Set<string>, own: Own, deep = 0): Map<string, number> {
  const out = new Map<string, number>();
  const found = (where: string) => out.set(where, (out.get(where) ?? 0) + 1);
  const words = seen(wanted);
  for (const part of zip.names()) {
    if (/\/embeddings\/|\.bin$/i.test(part)) {
      if (deep < 3 && isInside(zip.read(part)!, wanted, deep)) found(`the file inside of it, ${part.replace(/^.*\//, '')}`);
      continue;
    }
    if (!/\.(xml|rels)$/i.test(part)) continue;
    const xml = zip.text(part) ?? '';
    const stack: string[] = [];
    let [live, gone, code] = ['', '', ''];
    /** How deep the tracked deletion of this very change is, which is told apart */
    let mine = -1;
    const flush = (tag: string) => {
      if (seen(live).includes(words)) found(text.has(part) ? 'the text, with other capital letters' : placeOf(part, tag) || `a part of the file that is not shown (${part})`);
      if (seen(gone).includes(words)) found('text that somebody deleted as a tracked change');
      if (seen(code).includes(words)) found('the code of a field');
      [live, gone, code] = ['', '', ''];
    };
    scan(xml, {
      open(t, depth) {
        if (!t.empty) stack.push(t.name);
        const id = t.name === 'w:del' && mine < 0 ? Number(attrIn(t.attrs, 'id')) : -1;
        if (id >= own.from && id < own.to) mine = depth;
        if (!t.attrs || /^(rel|ct):/.test(t.name) && !/TargetMode\s*=\s*["']External/.test(t.attrs)) return;
        for (const [name, value] of attrsOf(t.attrs)) if (seen(value).includes(words) && !name.startsWith('xmlns')) found(t.name.startsWith('rel:') ? 'the address of a link' : placeOfValue(part, t.name, name.replace(/^.*:/, '')));
      },
      text(s) {
        const tag = stack[stack.length - 1];
        if (tag === 'w:delText') gone += mine < 0 ? s : '';
        else if (tag === 'w:instrText' || tag === 'w:delInstrText') code += s;
        else live += s;
      },
      close(name, _from, _to, depth) {
        if (stack.length > depth) stack.pop();
        if (mine === depth) mine = -1;
        // (a paragraph, a cell's text: their words are in several pieces)
        if (!/^(w|a|m|x):/.test(name) || /^(w:p|a:p|x:si|x:is|x:c)$/.test(name)) flush(name);
      },
    });
  }
  return out;
}

/** A workbook behind a chart, a document in the document. One of the old kind keeps its text in one of two ways */
function isInside(bytes: Buffer, wanted: string, deep: number): boolean {
  if (bytes.length < 4 || bytes.readUInt32BE(0) !== 0x504b0304) return bytes.includes(wanted) || bytes.includes(Buffer.from(wanted, 'utf16le'));
  try {
    return stillIn(Zip.read(bytes), wanted, new Set(), { from: 0, to: 0 }, deep + 1).size > 0;
  } catch {
    return false;
  }
}

/** What to tell of the words that every place of the text had, when they are in the file still */
export function leftNote(file: Package, parts: string[], old: string, next: string, own: Own): string {
  const wanted = old.trim();
  if (seen(wanted).length < 2) return '';
  const left = stillIn(file.zip, wanted, new Set(parts), own);
  // (they are in the new words, too)
  if (seen(next).includes(seen(wanted))) left.delete('the text, with other capital letters');
  const list = [...left].map(([where, n]) => (n > 1 ? `${where} (${n} times)` : where));
  if (own.to > own.from) list.push('the tracked change itself, until somebody accepts it');
  if (!list.length) return '';
  const pictures = file.zip.names().some((n) => /\/media\//.test(n)) ? ' What a picture shows is not looked at.' : '';
  return `"${wanted.length > 80 ? `${wanted.slice(0, 80)}…` : wanted}" is still in the file, where edit_document does not change it: ${list.join('; ')}.${pictures} Tell the user, if it has to go.`;
}
