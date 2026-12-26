// A change to the text of a Word document that leaves the rest as it is: as a tracked change with somebody's name, which a
// person accepts or rejects in Word, or at once. The text of a paragraph is in many pieces ("{{na" "me}}"), which the
// words to be found go across; what is put in looks like what stood there.

import { firstOther, type Own, type Said, sameThings, whatItSays } from './docx-check';
import { type Worked, workedIn, workedNote } from './docx-codes';
import { boxesOf, leftNote } from './docx-copies';
import { rubyOf, SIGNS } from './docx-read';
import { Fields, fieldWords, lockedIn } from './docx-fields';
import type { Package } from './package';
import { attr, below, copy, type El, els, first, isEl, parse, setAttr, textIn, write } from './xml';
import { OfficeError } from './zip';

export interface TextEdit {
  old_text: string;
  new_text: string;
  all?: boolean;
}

/** Who changed it, for a tracked change; null: changed at once */
export interface Tracker {
  author: string;
  date: string;
  /** The next number of a change; each has its own in a document */
  id: number;
}

/** A new element that is written like its neighbours, whatever prefix they have */
function like(el: El, name: string, attrs: [string, string][] = [], kids: El['kids'] = []): El {
  const prefix = el.raw.includes(':') ? `${el.raw.split(':')[0]}:` : '';
  // (attributes have a prefix in a document where the elements need none, too)
  return { tag: `w:${name}`, raw: prefix + name, attrs: attrs.map(([k, v]) => [k.includes(':') ? k : `${prefix || 'w:'}${k}`, v]), kids };
}

/** What a piece of a run shows, as docx-read.ts has it */
const shown = (k: El): string => (k.tag === 'w:t' ? textIn(k) : k.tag === 'w:tab' ? '\t' : (k.tag === 'w:br' && !attr(k, 'type')) || k.tag === 'w:cr' ? '\n' : k.tag === 'w:noBreakHyphen' ? '-' : k.tag === 'w:ruby' ? rubyOf(k).base : '');

interface Run {
  run: El;
  parent: El;
  /** Its place in the paragraph's text */
  from: number;
  to: number;
}

/** The runs of a paragraph that are there: not those a tracked change took out, nor those of a text box in it */
function runsOf(p: El): { text: string; runs: Run[] } {
  const runs: Run[] = [];
  let text = '';
  const walk = (el: El) => {
    for (const k of els(el)) {
      if (k.tag === 'w:r') {
        const from = text.length;
        text += els(k).map(shown).join('');
        runs.push({ run: k, parent: el, from, to: text.length });
      } else if (!/^(w:(del|moveFrom|pPr|p|tbl)|mc:Fallback)$/.test(k.tag)) walk(k);
    }
  };
  walk(p);
  return { text, runs };
}

interface Paragraph {
  p: El;
  /** What it is in */
  parent: El;
  /** In a text box, which stands in a paragraph itself */
  boxed: boolean;
}

/** Every paragraph below, in tables and text boxes too */
export function paragraphs(root: El): Paragraph[] {
  const out: Paragraph[] = [];
  const walk = (el: El, boxed: boolean) => {
    for (const k of els(el)) {
      if (k.tag === 'mc:Fallback') continue;
      if (k.tag === 'w:p') out.push({ p: k, parent: el, boxed });
      walk(k, boxed || k.tag === 'w:p');
    }
  };
  walk(root, false);
  return out;
}

/** The text of a run's piece */
function words(run: El, text: string): El['kids'] {
  return text.split(/([\n\t])/).filter(Boolean).map((s) => (s === '\n' ? like(run, 'br') : s === '\t' ? like(run, 'tab') : { ...like(run, 't'), attrs: [['xml:space', 'preserve']], kids: [s] }));
}

/** Makes a run begin at this place of the text */
function splitAt(p: El, at: number): void {
  const hit = runsOf(p).runs.find((r) => r.from < at && at < r.to);
  if (!hit) return;
  const left: El = { ...copy(hit.run), kids: [] };
  const right: El = { ...copy(hit.run), kids: [] };
  let pos = hit.from;
  for (const k of hit.run.kids) {
    if (!isEl(k)) continue;
    if (k.tag === 'w:rPr') {
      left.kids.push(copy(k));
      right.kids.push(copy(k));
      continue;
    }
    const s = shown(k);
    if (pos + s.length <= at && (s || pos < at)) left.kids.push(k);
    else if (pos >= at) right.kids.push(k);
    else {
      left.kids.push(...words(k, s.slice(0, at - pos)));
      right.kids.push(...words(k, s.slice(at - pos)));
    }
    pos += s.length;
  }
  hit.parent.kids.splice(hit.parent.kids.indexOf(hit.run), 1, left, right);
}

/** A piece of a run that is no text, nor a hint for the line it is on */
const isThing = (k: El): boolean => !shown(k) && !/^w:(t|softHyphen|lastRenderedPageBreak)$/.test(k.tag);

/** Gives the pictures, breaks and notes among the words of this place runs of their own: they stay when the words go */
function setApart(p: El, a: number, b: number): void {
  for (const { run, parent, from, to } of runsOf(p).runs) {
    const pieces = els(run).filter((k) => k.tag !== 'w:rPr');
    if (from >= to || from < a || to > b || !pieces.some(isThing)) continue;
    const look = first(run, 'w:rPr');
    const parts: El[] = [];
    pieces.forEach((k, i) => {
      if (!i || isThing(k) !== isThing(pieces[i - 1])) parts.push({ ...copy({ ...run, kids: [] }), kids: look ? [copy(look)] : [] });
      parts[parts.length - 1].kids.push(k);
    });
    parent.kids.splice(parent.kids.indexOf(run), 1, ...parts);
  }
}

const trackedBy = (el: El, name: string, by: Tracker, kids: El['kids'] = []): El => like(el, name, [['id', String(by.id++)], ['author', by.author], ['date', by.date]], kids);

/** The properties of a paragraph, or of its end, made when it has none */
function propertiesOf(p: El): El {
  const has = first(p, 'w:pPr');
  if (has) return has;
  const pPr = like(p, 'pPr');
  p.kids.unshift(pPr);
  return pPr;
}
/** Marks the end of a paragraph, the ¶, as added or deleted */
function markEnd(p: El, name: 'ins' | 'del', by: Tracker): void {
  const pPr = propertiesOf(p);
  let rPr = first(pPr, 'w:rPr');
  if (!rPr) {
    rPr = like(p, 'rPr');
    // (it goes before the section and the record of an earlier change)
    const at = pPr.kids.findIndex((k) => isEl(k) && /^w:(sectPr|pPrChange)$/.test(k.tag));
    pPr.kids.splice(at < 0 ? pPr.kids.length : at, 0, rPr);
  }
  // (somebody else's mark of an addition goes before the one of a deletion)
  rPr.kids.splice(name === 'del' ? rPr.kids.findIndex((k) => isEl(k) && k.tag === 'w:ins') + 1 : 0, 0, trackedBy(p, name, by));
}

/** Where what is in a paragraph begins: behind its properties. (Before them there may be a line break and spaces) */
const startOf = (p: El): number => p.kids.findIndex((k) => isEl(k) && k.tag === 'w:pPr') + 1;

/** Nothing but what holds words, with none in it */
const isEmpty = (el: El): boolean => els(el).every((k) => /Pr$|^w:proofErr$/.test(k.tag) || (/^w:(hyperlink|smartTag|sdt|sdtContent|ins|moveTo)$/.test(k.tag) && isEmpty(k)));

/** Takes out a paragraph that has no words any more. What others left in it, as half a bookmark or a deletion, goes to the one beside it */
function takeOut(p: El, parent: El): void {
  const left = els(p).filter((k) => k.tag !== 'w:pPr' && !isEmpty({ ...p, kids: [k] }));
  const beside = els(parent);
  const [before, after] = [beside[beside.indexOf(p) - 1], beside[beside.indexOf(p) + 1]];
  if (left.length && after?.tag === 'w:p') after.kids.splice(startOf(after), 0, ...left);
  else if (left.length && before?.tag === 'w:p') before.kids.push(...left);
  else if (left.length) return;
  parent.kids.splice(parent.kids.indexOf(p), 1);
}

/**
 * Puts `text` in the place of the characters from `a` to `b`. `parent`: of the paragraph, where new ones go. Returns the
 * paragraph that has the characters before `a` now: another one when it was cut in two. `locked`: runs in a locked field.
 * `behind`: the end of a field that the text goes behind.
 */
function replaceAt(p: El, parent: El, a: number, b: number, text: string, by: Tracker | null, locked: Map<El, El>, behind?: El): El {
  const whole = runsOf(p).text;
  const all = a === 0 && b === whole.length;
  splitAt(p, a);
  splitAt(p, b);
  setApart(p, a, b);
  const { runs } = runsOf(p);
  const gone = runs.filter((r) => r.from >= a && r.to <= b && r.to > r.from);
  const near = gone[0] ?? [...runs].reverse().find((r) => r.to <= a && r.to > r.from) ?? runs[0];
  const look = near && first(near.run, 'w:rPr');
  for (const { run, parent: from } of by ? gone : []) {
    for (const k of els(run, 'w:t')) Object.assign(k, { tag: 'w:delText', raw: k.raw.replace(/t$/, 'delText') });
    from.kids[from.kids.indexOf(run)] = trackedBy(run, 'del', by!, [run]);
  }

  /** New text, looking like the old */
  const made = (s: string): El => {
    const run = like(p, 'r', [], [...(look ? [copy(look)] : [])]);
    run.kids.push(...words(run, s));
    return by ? trackedBy(p, 'ins', by, [run]) : run;
  };
  const [line, ...more] = by || /[\n]/.test(text) ? text.split('\n') : [text];
  /** Whether words come after it, for which the paragraph is cut in two. Spaces at its end are none */
  const rest = /[^ ]/.test(whole.slice(b));

  // Where it goes: behind what was taken out, else behind the text before it, else at the start
  const anchor = gone[gone.length - 1] ?? [...runs].reverse().find((r) => r.to <= a && r.to > r.from);
  let box = p;
  let at = startOf(p);
  if (anchor) {
    // (behind a locked field, not in it)
    const lock = locked.get(anchor.run);
    const mark = lock && !(behind && !holds(lock, behind)) ? lock : (behind ?? anchor.run);
    const way = wayTo(p, mark);
    // An addition cannot stand in somebody's addition: that is cut in two there. So is whatever is around it when the paragraph is
    const cut = more.length && rest ? Math.min(1, way.length - 1) : by ? way.findIndex((el) => /^w:(ins|moveTo)$/.test(el.tag)) : 0;
    box = way[cut > 0 ? cut - 1 : way.length - 1];
    if (cut > 0) {
      const tail = cutBehind(way[cut], mark);
      at = box.kids.indexOf(way[cut]) + 1;
      if (tail) box.kids.splice(at, 0, tail);
    } else at = box.kids.findIndex((k) => isEl(k) && (k === mark || holds(k, mark))) + 1;
  }
  if (line) box.kids.splice(at++, 0, made(line));
  if (!by) {
    for (const { run, parent: from } of gone) {
      from.kids.splice(from.kids.indexOf(run), 1);
      if (from === box) at--;
    }
  }

  if (more.length) {
    const spot = parent.kids.indexOf(p);
    const pPr = first(p, 'w:pPr');
    const plainProperties = (): El[] => {
      if (!pPr) return [];
      const own = copy(pPr);
      own.kids = own.kids.filter((k) => !isEl(k) || !/^w:(sectPr|rPr|pPrChange)$/.test(k.tag));
      return [own];
    };
    if (!rest) {
      // New paragraphs after this one. After a heading they look like the text that follows, not like the heading
      const next = els(parent)[els(parent).indexOf(p) + 1];
      const heading = /head|title|titel|berschrift|titre/i.test(attr(first(pPr, 'w:pStyle'), 'val') ?? '');
      const props = (): El[] => {
        if (!heading) return plainProperties();
        const theirs = next?.tag === 'w:p' ? first(next, 'w:pPr') : undefined;
        const usable = theirs && !first(theirs, 'w:numPr') && !/head|title/i.test(attr(first(theirs, 'w:pStyle'), 'val') ?? '');
        return usable ? [{ ...copy(theirs), kids: copy(theirs).kids.filter((k) => !isEl(k) || !/^w:(sectPr|rPr|pPrChange)$/.test(k.tag)) }] : [];
      };
      const news = more.map((s) => {
        const n = like(p, 'p', [], [...props(), ...(s ? [heading ? stripped(made(s)) : made(s)] : [])]);
        if (by) markEnd(n, 'ins', by);
        return n;
      });
      parent.kids.splice(spot + 1, 0, ...news);
    } else {
      // The paragraph is cut in two here: the first part is the new one, the second keeps the old end
      const start = startOf(p);
      const before = p.kids.splice(start, at - start);
      const heads = [before, ...more.slice(0, -1).map((s) => (s ? [made(s)] : []))].map((kids) => {
        const n = like(p, 'p', [], [...plainProperties(), ...kids]);
        if (by) markEnd(n, 'ins', by);
        return n;
      });
      if (more[more.length - 1]) p.kids.splice(start, 0, made(more[more.length - 1]));
      parent.kids.splice(spot, 0, ...heads);
      return heads[0];
    }
  } else if (all && !text && whole) {
    // Nothing is left of it: the paragraph goes too, but for the last one of a section, and one that ends a cell alone
    const beside = els(parent);
    const [before, after] = [beside[beside.indexOf(p) - 1], beside[beside.indexOf(p) + 1]];
    const ends = (!after || after.tag === 'w:sectPr') && before?.tag !== 'w:p';
    if (ends || first(p, 'w:pPr', 'w:sectPr')) return p;
    if (by) markEnd(p, 'del', by);
    else if (!runsOf(p).runs.some(({ run }) => els(run).some((k) => k.tag !== 'w:rPr'))) takeOut(p, parent);
  }
  return p;
}

const holds = (el: El, inner: El): boolean => el.kids.some((k) => isEl(k) && (k === inner || holds(k, inner)));
/** What a run is in, from the paragraph down */
function wayTo(p: El, run: El): El[] {
  const next = p.kids.find((k): k is El => isEl(k) && holds(k, run));
  return next && next.tag !== 'w:del' ? [p, ...wayTo(next, run)] : [p];
}
/** Cuts an element in two behind a run in it; the second one, when something is left for it */
function cutBehind(el: El, run: El): El | null {
  const i = el.kids.findIndex((k) => isEl(k) && (k === run || holds(k, run)));
  const at = el.kids[i] as El;
  const inner = at === run || at.tag === 'w:del' ? null : cutBehind(at, run);
  const kids = [...(inner ? [inner] : []), ...el.kids.splice(i + 1)];
  return kids.length ? { ...copy({ ...el, kids: [] }), kids } : null;
}
/** Without the look of a heading's own run */
function stripped(el: El): El {
  const run = el.tag === 'w:r' ? el : first(el, 'w:r');
  if (run) run.kids = run.kids.filter((k) => !isEl(k) || k.tag !== 'w:rPr');
  return el;
}

/** Signs a model writes in another way than Word: each is one character on both sides */
const alike = (s: string): string => s.replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[‐‑‒–—]/g, '-').replace(/[\u00a0\u2007\u202f]/g, ' ');
/** Signs that are no letters of the text: a box of a form, a tick from a picture font */
const BOXES = new RegExp(`[${[...new Set([...Object.values(SIGNS), '□'])].join('')}]`, 'g');
/** The text as it is in the paragraph, without the marks read_file put into it. `rubies`: words with how they are said */
const unmarked = (s: string, rubies: { base: string; said: string }[]): string => rubies.reduce((t, r) => t.replaceAll(`${r.base}(${r.said})`, r.base), s).replace(/~~/g, '').replace(BOXES, '').replace(/\[comment \d+\]|\[\^\d+\]/g, '').replace(/\[([^\]]*)\]\((?:https?:|mailto:)[^)\s]*\)/g, '$1').replace(/^(?:#{1,6} |\s*- )/, '');

/** A paragraph and what it says before a change, with the change of its words: the places, and what goes there */
interface Told extends Paragraph {
  text: string;
  changes: { from: number; to: number; next: string }[];
}

/** Where `wanted` stands in a paragraph */
function placesIn({ text }: Told, wanted: string): number[] {
  const [out, seen]: [number[], string] = [[], alike(text)];
  for (let at = seen.indexOf(wanted); at >= 0; at = seen.indexOf(wanted, at + wanted.length)) out.push(at);
  return out;
}

/** What the document is to say after the changes: the same but for them. A new line begins a paragraph */
function expected(list: Told[]): string[] {
  const of = (some: Told[]) => some.flatMap(({ text, changes }) => {
    let [from, out] = [0, ['']];
    const put = (s: string) => void (out[out.length - 1] += s);
    for (const c of changes) {
      put(text.slice(from, c.from));
      const [line, ...more] = c.next.split('\n');
      put(line);
      out = [...out, ...more];
      from = c.to;
    }
    put(text.slice(from));
    return out;
  });
  return [...of(list.filter((t) => !t.boxed)), ...of(list.filter((t) => t.boxed))];
}

/** No change is worth a word that nobody named: nothing is written then */
const spoiled = (word: string | null): OfficeError =>
  new OfficeError(`was not changed: ${word === null ? 'a picture, a note, a page break or somebody else’s change' : `other words ("${short(word)}")`} would have been changed or lost with it. Change fewer words with one edit, or ask the user to make this change in Word`);

/** Whether a place in a text is inside a word, or inside a number as 1,200.50. (Chinese, Japanese and Thai have no spaces: each letter counts) */
const LETTER = '(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}])[\\p{L}\\p{N}]';
const [ENDS_IN, BEGINS_WITH] = [new RegExp(`${LETTER}$`, 'u'), new RegExp(`^${LETTER}`, 'u')];
const inWord = (s: string, i: number): boolean => (ENDS_IN.test(s.slice(Math.max(0, i - 2), i)) && BEGINS_WITH.test(s.slice(i, i + 2))) || (/\d[.,]?$/.test(s.slice(0, i).slice(-2)) && /^[.,]?\d/.test(s.slice(i, i + 2)));

/** The words that differ: what two texts have in common before and after them stays as it is. `seen`: how a text is compared */
function differing(old: string, next: string, seen: (s: string) => string): { from: number; old: string; next: string } {
  const [x, y] = [seen(old), seen(next)];
  let a = 0;
  while (a < x.length && a < y.length && x[a] === y[a]) a++;
  while (a > 0 && (inWord(x, a) || inWord(y, a))) a--;
  let z = 0;
  while (z < x.length - a && z < y.length - a && x[x.length - 1 - z] === y[y.length - 1 - z]) z++;
  while (z > 0 && (inWord(x, x.length - z) || inWord(y, y.length - z))) z--;
  return { from: a, old: old.slice(a, old.length - z), next: next.slice(a, next.length - z) };
}

const toldBy = (roots: El[]): Told[] => roots.flatMap(paragraphs).map((t) => ({ ...t, text: runsOf(t.p).text, changes: [] }));

/** The locked field that a change would be in */
function lockOn({ p, text }: Told, { from, to, next }: Told['changes'][number], locked: Map<El, El>): El | undefined {
  const runs = runsOf(p).runs.filter((r) => r.to > r.from);
  const of = (r: Run | undefined) => (r ? locked.get(r.run) : undefined);
  if (from < to) {
    const hit = of(runs.find((r) => r.from < to && r.to > from && locked.has(r.run)));
    // (a paragraph in one can hold a field that is not locked, but no other paragraph can come beside it)
    return hit ?? (next.includes('\n') || (!next && to - from === text.length) ? locked.get(p) : undefined);
  }
  // An addition is in it when there is some of it on both sides
  const [before, after] = [runs.find((r) => r.from < from && r.to >= from), runs.find((r) => r.from <= from && r.to > from)];
  if (locked.has(p)) return before && !locked.has(before.run) && !next.includes('\n') ? undefined : locked.get(p);
  return of(before) === of(after) ? of(before) : undefined;
}

/** The fields that Word works out itself (docx-codes.ts) which a change is in, or the end of the one it is right behind */
function workedAt({ p }: Told, { from, to }: Told['changes'][number], worked: Map<El, Worked>): { inside: Worked[]; behind?: El } {
  const { runs } = runsOf(p);
  const pieces = runs.flatMap(({ run, from: at }) => els(run).flatMap((k) => (shown(k) ? [{ from: at, to: (at += shown(k).length), by: worked.get(k) }] : [])));
  if (from < to) return { inside: pieces.flatMap((k) => (k.by && k.from < to && k.to > from ? [k.by] : [])) };
  const by = pieces.find((k) => k.from < from && k.to >= from)?.by;
  if (!by) return { inside: [] };
  if (pieces.find((k) => k.from <= from && k.to > from)?.by === by) return { inside: [by] };
  // It is added at the end of what the field shows. (The end may be in another paragraph, or in a run with more words)
  const end = by.end;
  const its = runs.filter((r) => end && (r.run === end || holds(end, r.run)));
  return its.length && its[its.length - 1].to === from ? { inside: [], behind: end } : { inside: [by] };
}

/** Makes the changes that these paragraphs have, and reads the document again. `met`: gets the fields that they are in */
function make(roots: El[], list: Told[], by: Tracker | null, locked: Map<El, El>, met: string[]): void {
  const worked = workedIn(roots);
  for (const t of list) {
    const lock = t.changes.map((c) => lockOn(t, c, locked)).find(Boolean);
    if (lock) throw new OfficeError(`was not changed: "${short(t.text)}" is in ${fieldWords(lock)}, which is locked. Whoever made the form meant it to stay; ask the user, who can unlock it in Word (Developer › Properties)`);
    const said = runsOf(t.p).runs.find((r) => first(r.run, 'w:ruby') && t.changes.some((c) => (c.from < c.to ? r.from < c.to && r.to > c.from : r.from < c.from && r.to > c.from)));
    if (said) throw new OfficeError(`was not changed: ${t.text.slice(said.from, said.to)} has how it is said written over it, which is not changed here. Change the words around it, or ask the user to change it in Word`);
    // From the end, so that the places before stay where they are
    let { p } = t;
    const at = t.changes.map((c) => workedAt(t, c, worked));
    met.push(...at.flatMap(({ inside }) => inside.map((f) => f.name)));
    for (const [i, c] of [...t.changes.entries()].reverse()) p = replaceAt(p, t.parent, c.from, c.to, c.next, by, locked, at[i].behind);
  }
  const other = firstOther(expected(list), whatItSays(roots).words);
  if (other !== null) throw spoiled(other);
}

/** Puts a text into a field, in the place of all of its own */
function fillField(roots: El[], field: El, text: string, by: Tracker | null, met: string[]): void {
  const list = toldBy(roots);
  const its = list.map((t) => ({ t, runs: runsOf(t.p).runs.filter((r) => r.to > r.from && (holds(field, r.run) || holds(field, t.p))) })).filter(({ runs }) => runs.length);
  // (an empty one, or one of several paragraphs, gets it when Word opens the file)
  if (its.length !== 1) return;
  const [{ t, runs }] = its;
  t.changes.push({ from: runs[0].from, to: runs[runs.length - 1].to, next: text });
  make(roots, list, by, new Map(), met);
}

/** A line of a table as read_file shows it (tableText in parts.ts): its cells, each with its lines */
const ROW = /(?<!\\)(?:^| )\|(?: |$)/;
const cellsOf = (line: string): string[][] => line.trim().replace(/^\|\s?/, '').replace(/(?<!\\)\s?\|$/, '').split(/(?<!\\) \| /).map((c) => cellText(c).split('\n').map((l) => l.trim()));
const cellText = (s: string): string => s.replace(/\\\|/g, '|').replace(/<br>/g, '\n');

/** What to do instead when the words of an edit are a row of a table, whose cells have no text in common; null when they are none */
function rowWords(roots: El[], edit: TextEdit): string | null {
  const tell = (s: string) => alike(unmarked(s, []));
  for (const [n, line] of edit.old_text.split('\n').entries()) {
    if (!ROW.test(line.trim())) continue;
    const old = cellsOf(line);
    const isIt = (tr: El): boolean => {
      const there = below(tr, 'w:tc').map((tc) => alike(paragraphs(tc).map(({ p }) => runsOf(p).text).join('\n')));
      let at = 0;
      return old.every((lines) => {
        if (!lines.some(Boolean)) return true;
        while (at < there.length && !lines.every((l) => there[at].includes(tell(l)))) at++;
        return at++ < there.length;
      });
    };
    if (!old.some((lines) => lines.some(Boolean)) || !roots.some((r) => below(r, 'w:tr').some(isIt))) continue;
    const next = cellsOf(edit.new_text.split('\n')[n] ?? '');
    const row = `"${short(line)}" is a row of a table as read_file shows it`;
    if (next.length !== old.length) return `${row}. Each cell is an edit of its own: ${old.flat().filter(Boolean).slice(0, 8).map((l) => `"${short(l)}"`).join(', ')}`;
    const other = old.flatMap((lines, i) => (lines.join('\n') === next[i].join('\n') ? [] : lines.length === next[i].length ? lines.map((l, k) => [l, next[i][k]]).filter(([a, b]) => a !== b) : [[lines[0], '']]));
    if (other.some(([a]) => !a)) return `${row}, and an empty cell of it cannot be filled here. Ask the user to do it in Word`;
    return `${row}. Each cell is an edit of its own: ${other.slice(0, 8).map(([a, b]) => `"${short(a)}"${b ? ` to "${short(b)}"` : ''}`).join(', ')}`;
  }
  return null;
}

/** Makes one change in these trees (the body first, then headers, notes); how many places it had */
function editText(roots: El[], edit: TextEdit, by: Tracker | null, met: string[]): number {
  const list = toldBy(roots);
  let old = alike(edit.old_text.replace(/\r\n/g, '\n'));
  let next = edit.new_text.replace(/\r\n/g, '\n');
  const find = () => list.map((t) => ({ t, at: placesIn(t, old) })).filter(({ at }) => at.length);
  let hits = find();
  if (!hits.length) {
    const rubies = roots.flatMap((r) => below(r, 'w:ruby')).map(rubyOf);
    old = alike(unmarked(edit.old_text, rubies));
    next = unmarked(edit.new_text, rubies);
    hits = old.trim() ? find() : [];
    // Read without them the two would be the same, and the box as it was
    const boxes = (t: string) => (t.match(BOXES) ?? []).join('');
    if (hits.length && boxes(edit.old_text) !== boxes(edit.new_text)) throw new OfficeError(`was not changed: a box or sign (${boxes(edit.old_text + edit.new_text)}) is no text in it, so it is not changed here. Give new_text with the signs of old_text, and ask the user to tick a box in Word`);
  }
  const several = !hits.length && /\n/.test(old.trim());
  const [from, to] = [edit.old_text, edit.new_text].map((s) => s.trim().split(/\n+/));
  if (!hits.length && !(several && from.length === to.length)) {
    const row = rowWords(roots, edit);
    if (row) throw new OfficeError(`was not changed: ${row}`);
  }
  // (the text of one cell has its own marks for a line and for |)
  if (!hits.length && !several && cellText(edit.old_text) !== edit.old_text) return editText(roots, { ...edit, old_text: cellText(edit.old_text), new_text: cellText(edit.new_text) }, by, met);
  if (several) {
    // Several paragraphs, each changed to one: one change in each
    if (from.length !== to.length) throw new OfficeError('was not changed: old_text goes over several paragraphs. Change one paragraph with each edit; new_text may hold several');
    return from.reduce((n, line, i) => n + (line === to[i] ? 0 : editText(roots, { old_text: line, new_text: to[i], all: false }, by, met)), 0);
  }
  if (!hits.length) {
    const marked = /\{(\+\+|--)|(\+\+|--)\}/.test(edit.old_text);
    throw new OfficeError(`was not changed: "${short(edit.old_text)}" is not in it${marked ? '. Give the text without the marks of tracked changes; what somebody deleted cannot be changed' : `. Copy the words as read_file shows them${ROW.test(edit.old_text) ? '; each cell of a table is an edit of its own' : ''}`}`);
  }
  if (next.split('~~').length > edit.old_text.split('~~').length) throw new OfficeError('was not changed: new_text is plain text, so ~~ would stand in it. Nothing is struck out here; a tracked change shows the old words as taken out');
  const places = hits.reduce((n, { at }) => n + at.length, 0);
  if (places > 1 && !edit.all) throw new OfficeError(`was not changed: "${short(edit.old_text)}" is in it ${places} times. Give more of the text around it, or set all`);
  for (const { t, at } of hits) {
    for (const from of at) {
      const there = t.text.slice(from, from + old.length);
      // (a quote the document has as ’ stays one when the model wrote ', but for a change that is about nothing else)
      let d = differing(there, next, alike);
      if (d.old === d.next && next !== edit.old_text) d = differing(there, next, (s) => s);
      if (d.old !== d.next) t.changes.push({ from: from + d.from, to: from + d.from + d.old.length, next: d.next });
    }
  }
  if (!list.some((t) => t.changes.length)) throw new OfficeError(`was not changed: "${short(edit.old_text)}" and "${short(edit.new_text)}" are the same text in it. Marks such as ~~ and [^1] are how read_file shows what is no text`);
  make(roots, list, by, lockedIn(roots), met);
  return places;
}

export interface Edited {
  /** How many places the changes had */
  places: number;
  /** What to say of them besides */
  notes: string[];
}

/**
 * Makes these changes one after another. What comes out is read again as it will be written: it says what it said, but for
 * the words of the changes, and with these rejected it is the document from before.
 */
export function editDocument(file: Package, main: string, edits: TextEdit[], track: { author: string; date: string } | null): Edited {
  const parts = [main, ...file.rels(main).filter((r) => !r.external && /^(header|footer|footnotes|endnotes)$/.test(r.type)).map((r) => r.target)];
  const roots = parts.map((p) => file.tree(p));
  const was = roots.map(write);
  const before = whatItSays(roots);
  const by = track && { ...track, id: nextId(roots) };
  const start = by?.id ?? 0;
  const own = (): Own => ({ from: start, to: by?.id ?? 0 });
  const fields = new Fields(file, main, roots);
  const copyBoxes = boxesOf(roots);

  const met: string[] = [];
  const places = edits.reduce((n, e) => n + editText(roots, e, by, met), 0);
  const notes = fields.settle(own, Boolean(by), (field, text) => fillField(roots, field, text, by, met));

  copyBoxes();
  if (by) numberOnce(roots, start, by);

  const now = whatItSays(roots, own());
  const written = roots.map((r) => parse(write(r)));
  const check = (want: string[], there: Said) => {
    const other = firstOther(want, there.words);
    if (other !== null || !sameThings(before, there)) throw spoiled(other);
  };
  check(now.words, whatItSays(written, own()));
  if (by) check(before.words, whatItSays(written, own(), true));
  parts.forEach((p, i) => write(roots[i]) !== was[i] && file.put(p, roots[i]));
  notes.push(...[workedNote(met)].filter(Boolean), ...edits.filter((e) => e.all).map((e) => leftNote(file, parts, e.old_text, e.new_text, own())).filter(Boolean));
  return { places, notes };
}

/** A document's fields before a template is filled; settle() them after */
export function fieldsOf(file: Package, main: string, roots: El[]): { settle(): void } {
  const fields = new Fields(file, main, roots);
  return { settle: () => void fields.settle(() => undefined, false, (field, text) => fillField(roots, field, text, null, [])) };
}
const short = (s: string): string => (s.length > 80 ? `${s.slice(0, 80)}…` : s).replace(/\s+/g, ' ');

const PLACEHOLDER = /\{\{\s*([^{}\n]{1,80}?)\s*\}\}/g;
export const placeholders = (text: string): string[] => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]);

/** Fills {{name}} everywhere; the names it met that have no value */
export function fillText(root: El, value: (name: string) => string | undefined): Set<string> {
  const open = new Set<string>();
  for (const { p } of paragraphs(root)) {
    for (const m of [...runsOf(p).text.matchAll(PLACEHOLDER)].reverse()) {
      const v = value(m[1]);
      if (v === undefined) open.add(m[1]);
      else {
        const text = v.replace(/\r\n?/g, '\n');
        // A line in a value is a line in the paragraph
        splitAt(p, m.index);
        splitAt(p, m.index + m[0].length);
        const hit = runsOf(p).runs.filter((r) => r.from >= m.index && r.to <= m.index + m[0].length && r.to > r.from);
        hit.forEach(({ run, parent: from }, i) => {
          run.kids = [...run.kids.filter((k) => !isEl(k) || !shown(k)), ...(i ? [] : words(run, text))];
          if (!els(run).some((k) => k.tag !== 'w:rPr')) from.kids.splice(from.kids.indexOf(run), 1);
        });
      }
    }
  }
  return open;
}

/** The paragraph that is nothing but this placeholder */
export const paragraphOf = (root: El, name: string): { p: El; parent: El } | undefined => paragraphs(root).find(({ p }) => new RegExp(`^\\s*\\{\\{\\s*${name}\\s*\\}\\}\\s*$`, 'i').test(runsOf(p).text));

/** The next free number for a tracked change */
function nextId(roots: El[]): number {
  let most = 0;
  const walk = (el: El) => {
    if (/^w:(ins|del|moveFrom|moveTo|rPrChange|pPrChange|bookmarkStart|comment.*)$/.test(el.tag)) most = Math.max(most, Number(attr(el, 'id')) || 0);
    els(el).forEach(walk);
  };
  roots.forEach(walk);
  return most + 1;
}

/** A mark that a later edit cut in two left its number in both: each of ours gets one of its own */
function numberOnce(roots: El[], from: number, by: Tracker): void {
  const seen = new Set<string>();
  const walk = (el: El) => {
    const id = /^w:(ins|del)$/.test(el.tag) ? attr(el, 'id') : undefined;
    if (id !== undefined && Number(id) >= from) {
      if (seen.has(id)) setAttr(el, 'id', String(by.id++));
      else seen.add(id);
    }
    els(el).forEach(walk);
  };
  roots.forEach(walk);
}

/** The same in a plain text; `open` gets the names without a value */
export const fillPlain = (text: string, value: (name: string) => string | undefined, open: Set<string>): string =>
  text.replace(PLACEHOLDER, (all, name: string) => {
    const v = value(name);
    if (v === undefined) open.add(name);
    return v ?? all;
  });
