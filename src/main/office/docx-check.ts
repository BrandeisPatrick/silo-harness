// What a Word document says, to compare it before a change and after: the words of every paragraph, what others deleted
// and may take back, and what stands between the words, as pictures, page breaks, notes and bookmarks. docx-edit.ts reads
// each change back with this, and nothing is written when anything else than the named words came out different.

import { rubyOf } from './docx-read';
import { attr, type El, els, first, textIn, write } from './xml';

export interface Said {
  /** The words, a paragraph each; those of text boxes, which stand inside a paragraph, come after the others */
  words: string[];
  /** What others deleted, as tracked changes */
  taken: string;
  /** What is no text, and how often it is there */
  things: Map<string, number>;
}

/** The tracked changes of one call: their numbers, from the first up to the one before `to` */
export interface Own {
  from: number;
  to: number;
}

/** What only holds words. A change may cut one of these in two, or add one */
const HOLDS = /^w:(document|body|hdr|ftr|footnotes|endnotes|p|r|hyperlink|smartTag|sdt|sdtContent|ins|del|moveTo|moveFrom|proofErr)$/;
/** How something looks, which is not looked at here */
const LOOKS = /^w:(rPr|sdtPr|sdtEndPr)$/;

/** The words an element is; undefined for one that is none */
function wordsOf(k: El): string | undefined {
  if (k.tag === 'w:t' || k.tag === 'w:delText') return textIn(k);
  if (k.tag === 'w:tab') return '\t';
  if (k.tag === 'w:cr' || (k.tag === 'w:br' && !attr(k, 'type'))) return '\n';
  if (k.tag === 'w:noBreakHyphen') return '-';
  if (k.tag === 'w:ruby') return rubyOf(k).base;
  return k.tag === 'w:softHyphen' || k.tag === 'w:lastRenderedPageBreak' ? '' : undefined;
}

/** As the document is with the tracked changes in it that are not rejected; `rejected`: without those of `own` */
export function whatItSays(roots: El[], own: Own = { from: 0, to: 0 }, rejected = false): Said {
  const things = new Map<string, number>();
  const main: string[] = [];
  const boxes: string[] = [];
  let taken = '';
  const mine = (el: El): boolean => Number(attr(el, 'id')) >= own.from && Number(attr(el, 'id')) < own.to;
  /** Our own changes that are not there, seen this way: what was added when they are rejected, what was deleted when not */
  const left = (el: El): boolean => el.tag === (rejected ? 'w:ins' : 'w:del') && mine(el);
  const count = (key: string) => things.set(key, (things.get(key) ?? 0) + 1);

  /** `line`: the paragraph it is in. `open`: words whose paragraph has lost its end, which the next one goes on with */
  const walk = (el: El, line: { text: string } | null, open: { text: string }, deleted: boolean, deep: boolean): void => {
    for (const k of els(el)) {
      if (k.tag === 'mc:Fallback' || LOOKS.test(k.tag) || left(k)) continue;
      if (k.tag === 'w:p') {
        const list = deep ? boxes : main;
        const at = list.push('') - 1;
        const own = { text: '' };
        walk(k, own, { text: '' }, deleted, true);
        open.text += own.text;
        if (els(first(k, 'w:pPr', 'w:rPr')).some(left)) continue;
        list[at] = open.text;
        open.text = '';
        continue;
      }
      if (k.tag === 'w:pPr') {
        for (const s of els(k, 'w:sectPr')) count(write(s));
        continue;
      }
      const words = wordsOf(k);
      if (words !== undefined) {
        if (deleted) taken += words;
        else if (line) line.text += words;
        if (k.tag === 'w:ruby') count(write(k));
        continue;
      }
      if (!HOLDS.test(k.tag)) count(`${deleted ? 'deleted ' : ''}${k.raw} ${k.attrs.join(' ')} ${k.kids.filter((x) => typeof x === 'string').join('').trim()}`);
      const apart = /^w:(tbl|tc|txbxContent)$/.test(k.tag) ? { text: '' } : open;
      walk(k, line, apart, deleted || (/^w:(del|moveFrom)$/.test(k.tag) && !mine(k)), deep);
      if (apart !== open && apart.text) (deep ? boxes : main).push(apart.text);
    }
  };
  for (const root of roots) {
    const open = { text: '' };
    walk(root, null, open, false, false);
    if (open.text) main.push(open.text);
  }
  return { words: [...main, ...boxes], taken, things };
}

/** The first paragraph that says something else, null when all say the same. Empty ones, and spaces at an end, are no words */
export function firstOther(a: string[], b: string[]): string | null {
  const [x, y] = [a, b].map((l) => l.map((s) => s.replace(/^ +| +$/g, '')).filter(Boolean));
  const at = Array.from({ length: Math.max(x.length, y.length) }, (_, i) => i).find((i) => x[i] !== y[i]);
  return at === undefined ? null : (x[at] ?? y[at]);
}

/** Whether everything that is no word is there as before, and what others deleted */
export const sameThings = (a: Said, b: Said): boolean => a.taken === b.taken && a.things.size === b.things.size && [...a.things].every(([k, n]) => b.things.get(k) === n);
