// A Word document as text, a line for each paragraph: headings with #, lists with the numbers Word shows, tables, and in
// the text the marks for what was added and deleted, for comments, notes and pictures.

import { asMarked, changed, dayOf, drawnText, flatRow, macroLine, oneLine, Pictures, plural, properties, type Rel, related, relsOf, struck, tableText, tree } from './parts';
import { attr, below, els, first, isEl, textIn, type El } from './xml';
import type { Zip } from './zip';

// ---------- Styles and list numbers ----------

interface Style {
  name: string;
  based?: string;
  pPr?: El;
}

export class Styles {
  private readonly byId = new Map<string, Style>();
  private readonly usual: string | undefined;

  constructor(root: El | undefined) {
    for (const s of els(root, 'w:style')) {
      if (attr(s, 'type') !== 'paragraph' && attr(s, 'type') !== undefined) continue;
      this.byId.set(attr(s, 'styleId') ?? '', { name: (attr(first(s, 'w:name'), 'val') ?? '').toLowerCase(), based: attr(first(s, 'w:basedOn'), 'val'), pPr: first(s, 'w:pPr') });
    }
    this.usual = attr(els(root, 'w:style').find((s) => attr(s, 'type') === 'paragraph' && /^(1|true|on)$/.test(attr(s, 'default') ?? '')), 'styleId');
  }

  /** A paragraph's style, then those it builds on */
  private chain(p: El): { id: string; style: Style }[] {
    const out: { id: string; style: Style }[] = [];
    let id = attr(first(p, 'w:pPr', 'w:pStyle'), 'val') ?? this.usual;
    while (id !== undefined && out.length < 20) {
      const style = this.byId.get(id);
      if (!style) break;
      out.push({ id, style });
      id = style.based;
    }
    return out;
  }

  /** 1 to 9 for a heading, 0 for any other text */
  heading(p: El): number {
    const own = attr(first(p, 'w:pPr', 'w:outlineLvl'), 'val');
    if (own !== undefined) return Number(own) < 9 ? Number(own) + 1 : 0;
    for (const { style } of this.chain(p)) {
      const m = /^heading (\d)$/.exec(style.name);
      if (m) return Number(m[1]);
      if (style.name === 'title') return 1;
      const lvl = attr(first(style.pPr, 'w:outlineLvl'), 'val');
      if (lvl !== undefined) return Number(lvl) < 9 ? Number(lvl) + 1 : 0;
    }
    return 0;
  }

  /** The list a paragraph is in, by itself or by its style */
  list(p: El): { num: string; level?: number; style?: string } | null {
    const own = first(p, 'w:pPr', 'w:numPr');
    const chain = this.chain(p).map(({ id, style }) => ({ numPr: first(style.pPr, 'w:numPr'), id }));
    for (const { numPr, id } of [{ numPr: own, id: '' }, ...chain]) {
      const num = attr(first(numPr, 'w:numId'), 'val');
      if (num === undefined) continue;
      const level = attr(first(own, 'w:ilvl') ?? first(numPr, 'w:ilvl'), 'val');
      return num === '0' ? null : { num, level: level === undefined ? undefined : Number(level), style: id };
    }
    return null;
  }
}

const roman = (n: number): string => {
  let out = '';
  for (const [v, s] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const) for (; n >= v && out.length < 40; n -= v) out += s;
  return out;
};
function countIn(fmt: string, n: number): string {
  if (/Letter$/.test(fmt)) {
    const s = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.min(10, Math.floor((n - 1) / 26) + 1));
    return n < 1 ? '' : fmt.startsWith('upper') ? s.toUpperCase() : s;
  }
  if (/Roman$/.test(fmt)) return fmt.startsWith('upper') ? roman(n).toUpperCase() : roman(n);
  return fmt === 'decimalZero' ? String(n).padStart(2, '0') : fmt === 'none' ? '' : String(n);
}

interface Level {
  start: number;
  fmt: string;
  text: string;
  style?: string;
  legal: boolean;
}

/** Counts the lists of a document as Word does, so that "see 4.2" can be found */
class Lists {
  private readonly levels = new Map<string, Level[]>();
  private readonly nums = new Map<string, { abstract: string; starts: Map<number, number> }>();
  private readonly counts = new Map<string, number[]>();
  private readonly started = new Set<string>();

  constructor(root: El | undefined) {
    for (const a of els(root, 'w:abstractNum')) {
      const levels: Level[] = [];
      for (const l of els(a, 'w:lvl')) {
        const of = (tag: string) => attr(first(l, tag), 'val');
        levels[Number(attr(l, 'ilvl') ?? 0)] = { start: Number(of('w:start') ?? 1), fmt: of('w:numFmt') ?? 'decimal', text: of('w:lvlText') ?? '', style: of('w:pStyle'), legal: Boolean(first(l, 'w:isLgl')) };
      }
      this.levels.set(attr(a, 'abstractNumId') ?? '', levels);
    }
    for (const n of els(root, 'w:num')) {
      const starts = new Map<number, number>();
      for (const o of els(n, 'w:lvlOverride')) {
        const at = attr(first(o, 'w:startOverride'), 'val');
        if (at !== undefined) starts.set(Number(attr(o, 'ilvl') ?? 0), Number(at));
      }
      this.nums.set(attr(n, 'numId') ?? '', { abstract: attr(first(n, 'w:abstractNumId'), 'val') ?? '', starts });
    }
  }

  /** The mark before the next paragraph of a list: "-", "3.", "4.2" */
  next(list: { num: string; level?: number; style?: string }): { level: number; mark: string } | null {
    const num = this.nums.get(list.num);
    const levels = num && this.levels.get(num.abstract);
    if (!num || !levels) return null;
    const level = list.level ?? Math.max(0, levels.findIndex((l) => l?.style !== undefined && l.style === list.style));
    const def = levels[level];
    if (!def) return null;
    const counts = this.counts.get(num.abstract) ?? [];
    this.counts.set(num.abstract, counts);
    if (!this.started.has(list.num)) {
      this.started.add(list.num);
      for (const [l, at] of num.starts) counts[l] = at - 1;
    }
    for (let l = 0; l < level; l++) counts[l] ??= levels[l]?.start ?? 1;
    counts[level] = counts[level] === undefined ? def.start : counts[level] + 1;
    counts.length = level + 1;
    if (def.fmt === 'bullet') return { level, mark: '-' };
    return { level, mark: def.text.replace(/%(\d)/g, (_, d: string) => countIn(def.legal ? 'decimal' : (levels[Number(d) - 1]?.fmt ?? 'decimal'), counts[Number(d) - 1] ?? 0)).trim() };
  }
}

// ---------- The text ----------

/** A piece of a paragraph's text: as it stands, or added or deleted by somebody who has not been agreed with yet */
interface Piece {
  change: '' | 'ins' | 'del';
  by: string;
  text: string;
}
interface Comment {
  by: string;
  day: string;
  text: string;
  done: boolean;
  /** Said to another one */
  answers: boolean;
  on: string;
}

/** A word with how it is said over it */
export const rubyOf = (el: El): { base: string; said: string } => {
  const words = (tag: string) => below(first(el, tag), 'w:t').map(textIn).join('');
  return { base: words('w:rubyBase'), said: words('w:rt') };
};
const rubyText = (el: El): string => {
  const { base, said } = rubyOf(el);
  return said ? `${base}(${said})` : base;
};

/** What an old form's box or list shows. Word keeps it beside the text, not in it */
function oldFieldText(fldChar: El): string {
  const data = first(fldChar, 'w:ffData');
  const box = first(data, 'w:checkBox');
  if (box) return ON(first(box, 'w:checked') ?? first(box, 'w:default')) ? '☑' : '☐';
  const list = first(data, 'w:ddList');
  return attr(els(list, 'w:listEntry')[Number(attr(first(list, 'w:result') ?? first(list, 'w:default'), 'val') ?? 0)], 'val') ?? '';
}

/** A few of the signs that Word keeps as a letter of a picture font */
export const SIGNS: Record<string, string> = { FC: '✓', FB: '✗', A8: '☐', FE: '☑', FD: '☒', B7: '•', A7: '▪', E0: '→' };
const ON = (el: El | undefined): boolean => Boolean(el) && !/^(0|false|off)$/.test(attr(el, 'val') ?? '');

/** A cell; `under`: it is one with the cell above it. A wide one is shown with empty cells behind it */
export interface TableCell {
  tc: El;
  under: boolean;
  wide: number;
}
/** Also those that a content control or a tracked change is around */
const inTable = (el: El, tag: string): El[] => els(el).flatMap((k) => (k.tag === tag ? [k] : /^w:(sdt|sdtContent|ins|del|customXml|tr)$/.test(k.tag) ? inTable(k, tag) : []));
export const rowsOf = (table: El): TableCell[][] =>
  inTable(table, 'w:tr').map((tr) =>
    inTable(tr, 'w:tc').map((tc) => {
      const down = first(tc, 'w:tcPr', 'w:vMerge');
      return { tc, under: Boolean(down) && attr(down, 'val') !== 'restart', wide: Math.max(1, Math.min(100, Number(attr(first(tc, 'w:tcPr', 'w:gridSpan'), 'val') ?? 1) || 1)) };
    }),
  );
/** One column is a frame around text, and is shown as the text */
export const isTable = (rows: TableCell[][]): boolean => rows.some((r) => r.length > 1);

export interface DocxText {
  /** What to know of the document as a whole, a line each */
  head: string[];
  lines: string[];
  pictures: Pictures;
  /** Who made its tracked changes. One alone is named in `head`, several after each mark: {++45++}(Ann) */
  editors: string[];
}

/** `signs`: with those that no text can hold (parts.ts) where a model reads ~~, {++, {-- and the lines of a table */
export function readDocx(zip: Zip, main: string, signs = false): DocxText {
  const doc = tree(zip, main);
  const rels = relsOf(zip, main);
  const styles = new Styles(related(zip, rels, 'styles'));
  const lists = new Lists(related(zip, rels, 'numbering'));
  const pictures = new Pictures();
  const comments = readComments(zip, rels);
  const notes = { footnote: related(zip, rels, 'footnotes'), endnote: related(zip, rels, 'endnotes') };
  const noteRels = { footnote: relsOf(zip, rels.find((r) => r.type === 'footnotes')?.target ?? '-'), endnote: relsOf(zip, rels.find((r) => r.type === 'endnotes')?.target ?? '-') };
  const editors = new Set<string>();
  const others = rels.filter((r) => /^(header|footer|footnotes|endnotes)$/.test(r.type) && !r.external).map((r) => tree(zip, r.target));
  for (const root of [doc, ...others]) for (const c of root ? below(root, 'w:ins', 'w:del', 'w:moveFrom', 'w:moveTo') : []) if (attr(c, 'author')) editors.add(attr(c, 'author')!);
  const open = new Set<string>();
  let noteCount = 0;
  /** What comes on lines of its own after the paragraph it is about: comments, notes, text boxes, charts */
  let after: string[] = [];

  const pieces = (el: El, from: Rel[], change: Piece['change'], by: string): Piece[] => {
    const out: Piece[] = [];
    const add = (text: string) => {
      if (!text) return;
      if (change !== 'del') for (const id of open) if (comments.has(id)) comments.get(id)!.on += asMarked(text, signs);
      const last = out[out.length - 1];
      if (last && last.change === change && last.by === by) last.text += text;
      else out.push({ change, by, text });
    };
    for (const k of el.kids) {
      if (!isEl(k)) continue;
      switch (k.tag) {
        case 'w:r':
          add(runText(k, from, change === 'del'));
          break;
        case 'w:ins':
        case 'w:moveTo':
          out.push(...pieces(k, from, change === 'del' ? 'del' : 'ins', attr(k, 'author') ?? ''));
          break;
        case 'w:del':
        case 'w:moveFrom':
          out.push(...pieces(k, from, 'del', attr(k, 'author') ?? ''));
          break;
        case 'w:hyperlink': {
          const inside = pieces(k, from, change, by);
          const to = from.find((r) => r.id === attr(k, 'id'));
          const words = inside.map((p) => p.text).join('');
          if (!to?.external || !words.trim() || words.trim() === to.target.replace(/^mailto:/, '')) out.push(...inside);
          else if (inside.length === 1) out.push({ ...inside[0], text: `[${words}](${to.target})` });
          // (changes inside of it have their marks there)
          else out.push({ change: '', by: '', text: '[' }, ...inside, { change: '', by: '', text: `](${to.target})` });
          break;
        }
        case 'w:commentRangeStart':
          open.add(attr(k, 'id') ?? '');
          break;
        case 'w:commentRangeEnd':
          open.delete(attr(k, 'id') ?? '');
          break;
        case 'm:oMath':
        case 'm:oMathPara':
          add(below(k, 'm:t').map(textIn).join(''));
          break;
        case 'w:sdt':
          out.push(...pieces(first(k, 'w:sdtContent') ?? k, from, change, by));
          break;
        case 'mc:AlternateContent':
          out.push(...pieces(first(k, 'mc:Choice') ?? k, from, change, by));
          break;
        case 'w:pPr':
          break;
        default:
          out.push(...pieces(k, from, change, by));
      }
    }
    return out;
  };

  const runText = (r: El, from: Rel[], deleted: boolean): string => {
    let out = '';
    for (const k of els(r)) {
      switch (k.tag) {
        case 'w:t':
        case 'w:delText':
          out += textIn(k);
          break;
        case 'w:tab':
          out += '\t';
          break;
        case 'w:br':
        case 'w:cr':
          out += attr(k, 'type') ? '' : '\n';
          break;
        case 'w:noBreakHyphen':
          out += '-';
          break;
        case 'w:sym':
          out += SIGNS[(attr(k, 'char') ?? '').slice(-2).toUpperCase()] ?? '□';
          break;
        case 'w:ruby':
          // How it is said, over the word: 東京(とうきょう)
          out += rubyText(k);
          break;
        case 'w:fldChar':
          out += oldFieldText(k);
          break;
        case 'w:footnoteReference':
        case 'w:endnoteReference': {
          if (deleted) break;
          const kind = k.tag === 'w:footnoteReference' ? 'footnote' : 'endnote';
          const note = els(notes[kind]).find((n) => attr(n, 'id') === attr(k, 'id'));
          noteCount++;
          out += `[^${noteCount}]`;
          const at = noteCount;
          after.push(`[^${at}]: ${oneLine(note ? els(note, 'w:p').map((p) => joined(pieces(p, noteRels[kind], '', ''))).join(' ') : '')}`);
          break;
        }
        case 'w:commentReference': {
          const id = attr(k, 'id') ?? '';
          const c = comments.get(id);
          if (!c || deleted) break;
          const n = [...comments.keys()].indexOf(id) + 1;
          out += `[comment ${n}]`;
          const on = oneLine(c.on);
          after.push(`> [comment ${n}${c.by ? ` by ${c.by}` : ''}${c.day ? `, ${c.day}` : ''}${on && !c.answers ? `, on "${on.length > 100 ? `${on.slice(0, 100)}…` : on}"` : ''}${c.answers ? ', an answer' : ''}${c.done ? ', resolved' : ''}] ${c.text}`);
          break;
        }
        case 'mc:AlternateContent': {
          const inside = first(k, 'mc:Choice') ?? first(k, 'mc:Fallback');
          if (inside) out += drawn(inside, from);
          break;
        }
        case 'w:drawing':
        case 'w:pict':
        case 'w:object':
          out += drawn(k, from);
          break;
      }
    }
    const look = first(r, 'w:rPr');
    if (ON(first(look, 'w:strike')) || ON(first(look, 'w:dstrike'))) out = struck(out);
    return out && ON(first(look, 'w:vanish')) ? `{hidden: ${out}}` : out;
  };

  const drawn = (el: El, from: Rel[]): string => {
    after.push(...drawnText(zip, el, from));
    for (const box of below(el, 'w:txbxContent')) {
      const mine = after;
      after = [];
      const inside = blocks(box, from);
      after = [...mine, ...inside.filter((l) => l.trim()).map((l) => `[text box] ${l}`)];
    }
    return pictures.mark(el, from);
  };

  const joined = (list: Piece[]): string => {
    const own: Piece[] = [];
    for (const p of list) {
      const last = own[own.length - 1];
      if (last?.change === p.change && last.by === p.by) last.text += p.text;
      else own.push({ ...p });
    }
    return own
      .map(({ change, by, text }) => {
        const out = asMarked(text, signs);
        if (!change) return out;
        if (signs) return changed(out, change, [...editors].indexOf(by));
        const mark = change === 'ins' ? '++' : '--';
        return `{${mark}${out}${mark}}${editors.size > 1 ? `(${by || 'somebody'})` : ''}`;
      })
      .join('');
  };

  const paragraph = (p: El, from: Rel[]): string[] => {
    const text = joined(pieces(p, from, '', '')).replace(/[ \t]+$/, '');
    const list = styles.list(p);
    const mark = list && lists.next(list);
    const level = styles.heading(p);
    let line = text;
    if (text.trim()) {
      if (level) line = `${'#'.repeat(Math.min(level, 6))} ${mark && mark.mark !== '-' ? `${mark.mark} ` : ''}${text.trim()}`;
      else if (mark) line = `${'  '.repeat(mark.level)}${mark.mark || '-'} ${text}`;
    }
    const out = [line, ...after];
    after = [];
    return out;
  };

  const table = (t: El, from: Rel[]): string[] => {
    const rows = rowsOf(t);
    if (!isTable(rows)) return rows.flatMap((r) => r.flatMap(({ tc }) => blocks(tc, from)));
    const extra: string[] = [];
    const cells = rows.map((r) =>
      r.flatMap(({ tc, under, wide }) => {
        const lines = blocks(tc, from).filter((l) => l.trim());
        const own = lines.filter((l) => !/^(> \[comment|\[\^\d+\]: )/.test(l));
        extra.push(...lines.filter((l) => !own.includes(l)));
        return [under ? '' : own.join('\n'), ...Array.from({ length: wide - 1 }, () => '')];
      }),
    );
    return cells.length ? ['', ...tableText(cells, signs), '', ...extra] : [];
  };

  const blocks = (el: El, from: Rel[]): string[] =>
    els(el).flatMap((k) => {
      switch (k.tag) {
        case 'w:p':
          return paragraph(k, from);
        case 'w:tbl':
          return table(k, from);
        case 'mc:AlternateContent':
          return blocks(first(k, 'mc:Choice') ?? k, from);
        case 'w:altChunk':
          return ['[another file is embedded here; it is not shown]'];
        case 'w:tcPr':
        case 'w:sectPr':
          return [];
        default:
          return blocks(k, from);
      }
    });

  const body = first(doc, 'w:body');
  // A blank paragraph is a blank line, several are one
  const lines = (body ? blocks(body, rels) : []).join('\n').split('\n').filter((l, i, all) => l.trim() || (i > 0 && all[i - 1].trim()));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();

  const edges = (['header', 'footer'] as const).flatMap((type) => {
    const texts = rels.filter((r) => r.type === type && !r.external).map((r) => {
      const root = tree(zip, r.target);
      return root ? oneLine(blocks(root, relsOf(zip, r.target)).filter((l) => l !== '\x06').map(flatRow).join(' ')) : '';
    });
    return [...new Set(texts.filter(Boolean))].map((t) => `${type === 'header' ? 'Header' : 'Footer'}: ${t}`);
  });
  const { title, author } = properties(zip);
  const head = [
    `${[title && `"${title}"`, author && `by ${author}`].filter(Boolean).join(' ')}`,
    editors.size ? `Tracked changes: {++added++} and {--deleted--}, by ${[...editors].join(', ')}. The text without the marks is what was there and what is proposed, not what was agreed.` : '',
    comments.size ? `${plural(comments.size, 'comment')}.` : '',
    pictures.list.length ? `${plural(pictures.list.length, 'image')}.` : '',
    macroLine(zip),
    ...edges,
  ].filter(Boolean);
  return { head, lines, pictures, editors: [...editors] };
}

function readComments(zip: Zip, rels: Rel[]): Map<string, Comment> {
  const more = new Map(els(related(zip, rels, 'commentsExtended')).map((e) => [attr(e, 'paraId'), { done: attr(e, 'done') === '1', answers: Boolean(attr(e, 'paraIdParent')) }]));
  return new Map(
    els(related(zip, rels, 'comments'), 'w:comment').map((c) => {
      const about = els(c, 'w:p').map((p) => more.get(attr(p, 'paraId'))).find(Boolean);
      return [attr(c, 'id') ?? '', { by: attr(c, 'author') ?? '', day: dayOf(attr(c, 'date')), text: oneLine(els(c, 'w:p').map((p) => below(p, 'w:t').map(textIn).join('')).join(' ')), done: about?.done ?? false, answers: about?.answers ?? false, on: '' }];
    }),
  );
}
