// A row of a table as read_file shows it, "| Nut | 5 | 7 |", as what an edit names. It stands for its cells: each one that
// differs in the new row is a change of its own, in the paragraphs of that cell. So a cell can be changed whose text stands
// in the document in many places.

import { accepted, alike, differing, type Names, sameMarks, settled, short, wordsIn } from './docx-marks';
import { isTable, rowsOf } from './docx-read';
import { below, type El, els, first } from './xml';
import { OfficeError } from './zip';

/** A paragraph and what it says; `boxed`: in a text box */
interface Place {
  p: El;
  text: string;
  boxed: boolean;
}
export interface Change<P> {
  at: P;
  from: number;
  to: number;
  next: string;
}

const ROW = /(?:^| )\|(?: |$)/;
export const isRow = (line: string): boolean => ROW.test(line.trim());
/** The line under the head */
const isRule = (line: string): boolean => /^\s*\|(?: *-{3,} *\|)+\s*$/.test(line);
const cellsOf = (line: string): string[] => line.trim().replace(/^\|\s?/, '').replace(/(?<!\\)\s?\|$/, '').split(' | ').map((c) => c.trim());
export const cellText = (s: string): string => s.replace(/\\\|/g, '|').replace(/<br>/g, '\n');

/** A line of a cell that is text, and how it is shown */
interface Line<P> {
  at: P;
  /** Its place in the paragraph, without the spaces around it */
  from: number;
  to: number;
  shown: string;
  /** What is shown before it and is no text: "- ", "2. ", "## " */
  mark: string;
  /** What a shown line has as text */
  words(shown: string): string;
}
interface Cell<P> {
  /** Its paragraphs; none in one that is merged with the one before or above */
  places: P[];
  /** null: more is in it than lines of text, as a table of its own */
  lines: Line<P>[] | null;
  /** Its lines as they are shown, without tracked changes when it has some */
  shown(cell: string): string[];
}

/** The line that shows this text: as it is, without the marks among its words, or without what is before a heading or in a list */
function lineOf(shown: string, text: string, at: Place, names: Names): Pick<Line<Place>, 'mark' | 'words'> | null {
  const listed = ['w:numPr', 'w:pStyle', 'w:outlineLvl'].some((t) => first(at.p, 'w:pPr', t));
  const marks = ['', ...(at.boxed ? ['[text box] '] : []), ...(listed ? [/^#+ /, /^#+ \S+ /, /^\S+ /].map((m) => m.exec(shown)?.[0] ?? '') : [])];
  for (const mark of marks) {
    for (const words of [(s: string) => s, (s: string) => wordsIn(s, names).trim()]) if (alike(words(shown.slice(mark.length))) === text) return { mark, words };
  }
  return null;
}

/** What is in a cell, if it is the one that is shown so */
function read<P extends Place>(cell: string, places: P[], nested: boolean, names: Names): Cell<P> | null {
  const bare = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
  for (const view of [(s: string) => s, (s: string) => settled(s, names)]) {
    const shown = (s: string) => view(s).split('<br>').map((l) => l.replace(/\\\|/g, '|').trim());
    if (nested) {
      if (bare(alike(wordsIn(shown(cell).join().replaceAll('[text box]', ''), names))) === bare(alike(places.map((at) => at.text).join()))) return { places, lines: null, shown };
      continue;
    }
    const all = shown(cell);
    // (an empty line is not shown in a cell: when one is there, <br> is what somebody typed)
    const whole = cell !== '' && view(cell) === cell;
    const isNone = (s: string) => (s !== '' || !whole) && !wordsIn(s, names).trim();
    const lines: Line<P>[] = [];
    let [i, fits, plain] = [0, true, true];
    for (const at of places) {
      let start = 0;
      for (const line of at.text.split('\n')) {
        const from = start + line.length - line.trimStart().length;
        start += line.length + 1;
        // (<br> may be what somebody typed)
        const typed = alike(line).split('<br>').map((s) => s.trim());
        const [text, n] = [typed.join('<br>'), typed.length];
        if (!text || !fits) continue;
        if (n > 1) plain = false;
        let hit = lineOf(all.slice(i, i + n).join('<br>'), text, at, names);
        // A picture has a line too, which is no text
        for (; !hit && i < all.length && isNone(all[i]); hit = lineOf(all.slice(i, i + n).join('<br>'), text, at, names)) i++;
        if (hit) lines.push({ ...hit, at, from, to: from + line.trim().length, shown: all.slice(i, i + n).join('<br>') });
        else fits = false;
        i += n;
      }
    }
    if (fits && all.slice(i).every(isNone)) return { places, lines: plain ? lines : null, shown };
  }
  return null;
}

/** Every table that is there, those in a cell or in a text box too */
function tablesIn(el: El): El[] {
  return els(el).flatMap((k) => (k.tag === 'mc:Fallback' ? [] : [...(k.tag === 'w:tbl' ? [k] : []), ...tablesIn(k)]));
}

/** The cells of its rows as they are shown; null: an empty one that belongs to a merged cell */
const cellsIn = (table: El): (El | null)[][] => {
  const rows = rowsOf(table);
  return isTable(rows) ? rows.map((r) => r.flatMap(({ tc, under, wide }) => [under ? null : tc, ...Array<null>(wide - 1).fill(null)])) : [];
};

/** What is typed differently in a cell, as the changes of its paragraphs */
function changesOf<P extends Place>(old: string, next: string, { places, lines, shown }: Cell<P>, row: string, names: Names, seen: (s: string) => string): Change<P>[] {
  if (seen(old) === seen(next)) return [];
  if (!places.length) throw new OfficeError(`was not changed: "${row}" has a merged cell. What is in it goes in the first of its cells, the others stay empty`);
  sameMarks(old, next);
  const more = new OfficeError(`was not changed: a cell of "${row}" has more in it than lines of text (${short(old)}). Give the words to change in it as an edit of their own`);
  if (!lines) throw more;
  const isText = (s: string) => Boolean(wordsIn(s, names).trim());
  const news = shown(next).filter(isText);
  if (!lines.length) {
    if (!news.length) return [];
    // (a picture, or a box to tick: the words would go before it)
    if (accepted(old, names).replace(/<br>/g, '').trim()) throw new OfficeError(`was not changed: what is in a cell of "${row}" is no text (${short(old)}), so words cannot be put beside it here. Ask the user to do it in Word`);
    return [{ at: places[0], from: places[0].text.length, to: places[0].text.length, next: news.join('\n') }];
  }

  // The lines that both have at the start and at the end stay; those between are changed one by one
  let [a, z] = [0, 0];
  const least = Math.min(lines.length, news.length);
  while (a < least && seen(lines[a].shown) === seen(news[a])) a++;
  while (z < least - a && seen(lines[lines.length - 1 - z].shown) === seen(news[news.length - 1 - z])) z++;
  const [was, now] = [lines.slice(a, lines.length - z), news.slice(a, news.length - z)];
  const [pairs, uneven] = [Math.min(was.length, now.length), was.length !== now.length];
  const numbered = (l: Line<P>) => /[^#\-\s]/.test(l.mark);
  if (uneven && lines.some(numbered)) throw more;
  const wordsOf = (s: string, l: Line<P>): string => {
    if (l.mark && s.startsWith(l.mark)) return l.words(s.slice(l.mark.length));
    if (numbered(l) && /^\(?\w{1,5}[.)]/.test(s)) throw new OfficeError(`was not changed: "${l.mark.trim()}" is the number of a line in a list, which Word counts. Give new_text with it as it is`);
    return l.words(s);
  };

  const out: Change<P>[] = [];
  for (const [i, l] of was.slice(0, pairs).entries()) {
    const d = differing(l.at.text.slice(l.from, l.to), wordsOf(now[i], l), seen);
    if (d.old !== d.next) out.push({ at: l.at, from: l.from + d.from, to: l.from + d.from + d.old.length, next: d.next });
  }
  if (now.length > pairs) {
    // Each line more is a paragraph, behind the line before it
    const before = lines[a + pairs - 1];
    const by = before ?? lines[0];
    const text = now.slice(pairs).map((s) => wordsOf(s, by)).join('\n');
    out.push({ at: by.at, ...(before ? { from: by.to, to: by.to, next: `\n${text}` } : { from: by.from, to: by.from, next: `${text}\n` }) });
  }
  const gone = new Set(was.slice(pairs));
  for (const at of new Set([...gone].map((l) => l.at))) {
    const its = lines.filter((l) => l.at === at);
    if (its.every((l) => gone.has(l))) out.push({ at, from: 0, to: at.text.length, next: '' });
    else {
      // With the line break that is before it, or behind it when nothing stays before it
      its.forEach((l, i) => {
        if (!gone.has(l)) return;
        const [start, end] = [at.text.lastIndexOf('\n', l.from - 1) + 1, `${at.text}\n`.indexOf('\n', l.to)];
        out.push({ at, ...(its.slice(0, i).some((k) => !gone.has(k)) ? { from: start - 1, to: end } : { from: start, to: end + 1 }), next: '' });
      });
    }
  }
  return out;
}

/**
 * The changes when an edit names rows of a table, one after another, and how many cells have some; null when its text is no
 * such rows. They must stand in the document once, but for `all`.
 */
export function rowChanges<P extends Place>(roots: El[], list: P[], edit: { old_text: string; new_text: string; all?: boolean }, names: Names): { changes: Change<P>[]; places: number } | null {
  const rowsIn = (s: string) => s.trim().split(/\s*\n\s*/).filter((l) => !isRule(l));
  const [from, to] = [rowsIn(edit.old_text), rowsIn(edit.new_text)];
  if (!from.length || !from.every(isRow)) return null;
  const old = from.map(cellsOf);
  const told = new Map(list.map((t) => [t.p, t]));

  const hits: Cell<P>[][][] = [];
  for (const table of roots.flatMap(tablesIn)) {
    const rows = cellsIn(table);
    const width = Math.max(...rows.map((r) => r.length));
    if (width < 2 || old.some((cells) => cells.length !== width)) continue;
    const isIt = (cells: string[], row: (El | null)[]): Cell<P>[] | null => {
      const out: Cell<P>[] = [];
      for (const [i, cell] of cells.entries()) {
        const tc = row[i];
        const there = tc ? read(cell, below(tc, 'w:p').flatMap((p) => told.get(p) ?? []), below(tc, 'w:tbl').length > 0, names) : cell ? null : { places: [], lines: null, shown: () => [] };
        if (!there) return null;
        out.push(there);
      }
      return out;
    };
    for (let at = 0; at + old.length <= rows.length; at++) {
      const found: Cell<P>[][] = [];
      for (const [i, cells] of old.entries()) {
        const row = isIt(cells, rows[at + i]);
        if (!row) break;
        found.push(row);
      }
      if (found.length < old.length) continue;
      hits.push(found);
      // (each row is changed once)
      if (edit.all) at += old.length - 1;
    }
  }
  if (!hits.length) return null;
  const odd = old.findIndex((cells, i) => cellsOf(to[i] ?? '').length !== cells.length);
  if (odd >= 0 || to.length > from.length) throw new OfficeError(`was not changed: "${short(from[Math.max(0, odd)])}" is a row of a table. Give new_text as a row with the same ${old[0].length} cells, an empty one too. Rows and columns are added and taken out in Word: ask the user`);
  if (hits.length > 1 && !edit.all) throw new OfficeError(`was not changed: "${short(from[0])}" is a row that stands in it ${hits.length} times. Give the row before or after it too, the same in both texts, or set all`);

  // (a quote the document has as ’ stays one when the model wrote ', but for a change that is about nothing else)
  for (const seen of [alike, (s: string) => s]) {
    const cells = hits.flatMap((rows) => rows.flatMap((row, i) => row.map((cell, c) => changesOf(old[i][c], cellsOf(to[i])[c], cell, short(from[i]), names, seen)))).filter((c) => c.length);
    if (cells.length) return { changes: cells.flat(), places: cells.length };
  }
  return { changes: [], places: 0 };
}

/** Whether the words of a line are in the cells of a row, one after another */
export function isPartOfRow(roots: El[], list: Place[], line: string, names: Names): boolean {
  if (!isRow(line)) return false;
  const told = new Map(list.map((t) => [t.p, t.text]));
  const old = cellsOf(line).map((c) => cellText(settled(c, names)).split('\n').map((l) => alike(wordsIn(l, names)).trim()).filter(Boolean)).filter((c) => c.length);
  return old.length > 0 && roots.flatMap(tablesIn).flatMap(cellsIn).some((row) => {
    const there = row.map((tc) => alike(tc ? below(tc, 'w:p').map((p) => told.get(p) ?? '').join('\n') : ''));
    let at = 0;
    return old.every((lines) => {
      while (at < there.length && !lines.every((l) => there[at].includes(l))) at++;
      return at++ < there.length;
    });
  });
}
