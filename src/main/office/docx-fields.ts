// The fields of a Word document that a form has (content controls): which are locked, which show only what to write
// there, and which take their text from data in the file, as a customer's name or the document's title. Word reads that
// data again whenever it opens the file, so a change of such a field is a change of the data too.

import { type Own, whatItSays } from './docx-check';
import type { Package } from './package';
import { attr, below, type El, els, first, isEl, setAttr } from './xml';
import { OfficeError } from './zip';

/** What Word knows its own data by: the title and author, the company */
const OWN_DATA: Record<string, string> = { '{6C3C8BC8-F283-45AE-878A-BAB7291924A1}': 'core-properties', '{6668398D-A668-4E3E-A5EB-62B293D839F1}': 'extended-properties' };

/** The words in an element, as they are when its tracked changes are accepted */
const wordsIn = (el: El, own?: Own): string => whatItSays([{ tag: '', raw: '', attrs: [], kids: [{ tag: 'w:p', raw: '', attrs: [], kids: [el] }] }], own).words.filter(Boolean).join('\n');

const LOCKED = /^(contentLocked|sdtContentLocked)$/;
/** The locked field that each paragraph and run is in, where it is in one */
export function lockedIn(roots: El[]): Map<El, El> {
  const out = new Map<El, El>();
  /** `by`: the field it is in. A group is locked but for the fields in it */
  const walk = (el: El, by: El | null, group: boolean) => {
    for (const k of els(el)) {
      if (by && (k.tag === 'w:p' || k.tag === 'w:r')) out.set(k, by);
      const pr = k.tag === 'w:sdt' ? first(k, 'w:sdtPr') : undefined;
      if (LOCKED.test(attr(first(pr, 'w:lock'), 'val') ?? '')) walk(k, k, false);
      else if (first(pr, 'w:group')) walk(k, k, true);
      else walk(k, pr && group ? null : by, group && !pr);
    }
  };
  for (const root of roots) walk(root, null, false);
  return out;
}

const nameOf = (field: El): string => {
  const pr = first(field, 'w:sdtPr');
  return attr(first(pr, 'w:alias'), 'val') || attr(first(pr, 'w:tag'), 'val') || '';
};
/** "the field "Customer"" */
export const fieldWords = (field: El): string => (nameOf(field) ? `the field "${nameOf(field)}"` : 'a field');

interface Field {
  field: El;
  was: string;
}
/** Where a field's text comes from: a part of the file, and the way to it there */
interface Binding {
  part: string;
  /** null: a way that is not followed here */
  steps: Step[] | null;
}
interface Step {
  name: string;
  /** Its namespace, where the field says it */
  space?: string;
  /** The how manieth of this name */
  n: number;
  isAttr: boolean;
}

/** (w15:dataBinding is the one of fields with several paragraphs) */
const isBinding = (k: El): boolean => /(^|:)dataBinding$/.test(k.tag);

export class Fields {
  private readonly all: Field[];

  constructor(
    private readonly file: Package,
    private readonly main: string,
    roots: El[],
  ) {
    this.all = roots.flatMap((r) => below(r, 'w:sdt')).map((field) => ({ field, was: wordsIn(field) }));
  }

  /**
   * After a change: a field that was filled is no placeholder any more, and data that a field shows is changed with it.
   * `own`: the tracked changes so far. `put` writes a text into a field; it is called for the others that show the same
   * data. Returns what to say of it.
   */
  settle(own: () => Own | undefined, tracked: boolean, put: (field: El, text: string) => void): string[] {
    const notes: string[] = [];
    const now = (field: El) => wordsIn(field, own());
    const told = new Map<string, string>();
    for (const { field, was } of this.all) {
      const text = now(field);
      if (text === was) continue;
      this.filled(field);
      ticked(field, text);
      const from = this.bindingOf(field);
      if (!from) continue;
      if (!text) {
        // Its words were taken out here, not in the other places: it stays empty, and the data as it is
        const pr = first(field, 'w:sdtPr')!;
        pr.kids = pr.kids.filter((k) => !isEl(k) || !isBinding(k));
        continue;
      }
      const key = JSON.stringify(from);
      if (told.has(key) && told.get(key) !== text) throw new OfficeError(`was not changed: ${fieldWords(field)} stands in several places with one text for all. Give all of them the same new text, with all`);
      if (told.has(key)) continue;
      told.set(key, text);
      this.setData(field, from, text);
      const others = this.all.filter((o) => o.field !== field && JSON.stringify(this.bindingOf(o.field)) === key && now(o.field) !== text && now(o.field) === o.was);
      for (const o of others) {
        put(o.field, text);
        this.filled(o.field);
      }
      const name = fieldWords(field);
      notes.push(`${name[0].toUpperCase()}${name.slice(1)} shows data of the document, which has the new text now${others.length ? `, and so ${others.length === 1 ? 'has the other place that shows it' : `have the ${others.length} other places that show it`}` : ''}${tracked ? '. Rejecting the change in Word does not bring the old text back there' : ''}.`);
    }
    return notes;
  }

  /** No placeholder any more: its text is text, without the grey of one */
  private filled(field: El): void {
    const pr = first(field, 'w:sdtPr');
    if (!first(pr, 'w:showingPlcHdr')) return;
    pr!.kids = pr!.kids.filter((k) => !isEl(k) || k.tag !== 'w:showingPlcHdr');
    const walk = (el: El) => {
      for (const k of els(el)) {
        if (k.tag === 'w:del') continue;
        if (k.tag === 'w:rPr') k.kids = k.kids.filter((x) => !isEl(x) || x.tag !== 'w:rStyle');
        else walk(k);
      }
    };
    walk(first(field, 'w:sdtContent') ?? field);
  }

  private bindingOf(field: El): Binding | null {
    const pr = first(field, 'w:sdtPr');
    const b = els(pr).find(isBinding);
    const id = attr(b, 'storeItemID')?.toUpperCase();
    if (!b || !id) return null;
    const part = OWN_DATA[id] ? this.file.rels('').find((r) => r.type === OWN_DATA[id])?.target : this.file.rels(this.main).filter((r) => r.type === 'customXml' && !r.external).map((r) => r.target).find((t) => {
      const props = this.file.rels(t).find((r) => r.type === 'customXmlProps')?.target;
      return props && this.file.zip.has(props) && attr(this.file.tree(props), 'itemID')?.toUpperCase() === id;
    });
    // (data that is not in the file changes nothing: Word shows what stands in the field)
    if (!part || !this.file.zip.has(part)) return null;
    const spaces = new Map([...(attr(b, 'prefixMappings') ?? '').matchAll(/xmlns:([\w.-]+)\s*=\s*['"]([^'"]*)['"]/g)].map((m) => [m[1], m[2]]));
    const path = attr(b, 'xpath') ?? '';
    const steps = path.split('/').slice(1).map((s) => /^(@?)(?:([\w.-]+):)?([\w.-]+)(?:\[(\d+)\])?$/.exec(s));
    if (!/^\/./.test(path) || steps.some((s) => !s)) return { part, steps: null };
    return { part, steps: steps.map((s) => ({ name: s![3], space: s![2] === undefined ? '' : spaces.get(s![2]), n: Number(s![4] ?? 1), isAttr: Boolean(s![1]) })) };
  }

  /** Writes the text where the field takes it from, or says why the field cannot be changed here */
  private setData(field: El, { part, steps }: Binding, text: string): void {
    const no = (why: string) => new OfficeError(`was not changed: ${fieldWords(field)} shows data of the document, ${why}. Ask the user to change it in Word`);
    const pr = first(field, 'w:sdtPr');
    if (first(pr, 'w:date')) throw no('and that is a date, which is not changed here');
    if (text.includes('\n')) throw new OfficeError(`was not changed: ${fieldWords(field)} shows data of the document and takes one line. Give new_text without a line break`);
    const list = first(pr, 'w:dropDownList') ?? first(pr, 'w:comboBox');
    const choice = els(list, 'w:listItem').find((i) => (attr(i, 'displayText') ?? attr(i, 'value')) === text);
    if (list?.tag === 'w:dropDownList' && !choice) throw new OfficeError(`was not changed: ${fieldWords(field)} takes only ${els(list, 'w:listItem').map((i) => `"${attr(i, 'displayText') ?? attr(i, 'value')}"`).join(', ')}`);
    const value = (choice && attr(choice, 'value')) ?? text;

    const root = this.file.tree(part);
    if (!steps) throw no('which was not found');
    let at: El = { tag: '', raw: '', attrs: [], kids: [root] };
    for (const [i, { name, space, n, isAttr }] of steps.entries()) {
      const local = (raw: string) => raw.replace(/^.*:/, '');
      if (isAttr) {
        const a = at.attrs.find(([k]) => local(k) === name);
        if (!a) throw no('which was not found');
        a[1] = value;
        this.file.put(part, root);
        return;
      }
      const spaceOf = (k: El) => spacesOf(root, k).get(k.raw.includes(':') ? k.raw.split(':')[0] : '') ?? '';
      let next = els(at).filter((k) => local(k.raw) === name && (space === undefined || spaceOf(k) === space))[n - 1];
      if (!next) {
        // A title that the document has not had yet
        if (i !== steps.length - 1 || !i || n > 1) throw no('which was not found');
        const own = [...spacesOf(root, at)].find(([, address]) => address === (space ?? ''))?.[0];
        next = { tag: name, raw: own ? `${own}:${name}` : name, attrs: own === undefined ? [['xmlns', space ?? '']] : [], kids: [] };
        at.kids.push(next);
      }
      at = next;
    }
    if (els(at).length) throw no('which is more than a text');
    at.kids = [value];
    this.file.put(part, root);
  }
}

/** A box to tick shows one of two signs, and keeps beside it which */
function ticked(field: El, sign: string): void {
  const box = els(first(field, 'w:sdtPr')).find((k) => /(^|:)checkbox$/.test(k.tag));
  const state = els(box).find((k) => /(^|:)checked$/.test(k.tag));
  if (state && /^\S$/u.test(sign.trim())) setAttr(state, 'val', sign.trim() === '☐' ? '0' : '1');
}

/** The namespaces an element knows, by the prefix each has there */
function spacesOf(root: El, el: El): Map<string, string> {
  const way = (from: El): El[] | null => {
    if (from === el) return [from];
    for (const k of els(from)) {
      const rest = way(k);
      if (rest) return [from, ...rest];
    }
    return null;
  };
  return new Map((way(root) ?? []).flatMap((e) => e.attrs.filter(([k]) => /^xmlns(:|$)/.test(k)).map(([k, v]): [string, string] => [k.slice(6), v])));
}
