// The Markdown of write_document as blocks, for a Word document (docx-write.ts) and for a page to print (html.ts):
// headings, paragraphs, nested lists, tasks, tables, quotes, code, pictures, links, footnotes ([^1]) and a page break
// (a line with <!-- pagebreak -->).

export interface Span {
  text: string;
  bold?: true;
  italic?: true;
  strike?: true;
  code?: true;
  link?: string;
  /** The words of a footnote, at its mark */
  note?: Span[];
  image?: { src: string; alt: string };
}
export type Align = '' | 'left' | 'center' | 'right';
export type Block =
  | { is: 'heading'; level: number; text: Span[] }
  | { is: 'text'; text: Span[] }
  | { is: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { is: 'table'; align: Align[]; rows: Span[][][] }
  | { is: 'code'; text: string }
  | { is: 'quote'; blocks: Block[] }
  | { is: 'line' }
  | { is: 'page' };

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const LINE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const DELIMITERS = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const PAGE = /^\s*(?:<!--\s*page-?break\s*-->|\\(?:pagebreak|newpage))\s*$/i;
const NOTE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;

type Notes = Map<string, string>;
const width = (s: string): number => /^\s*/.exec(s)![0].replace(/\t/g, '    ').length;
const isTable = (lines: string[], i: number): boolean => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && DELIMITERS.test(lines[i + 1]) && cellsOf(lines[i]).length === cellsOf(lines[i + 1]).length;
const starts = (lines: string[], i: number): boolean => [FENCE, HEADING, LINE, QUOTE, PAGE, NOTE].some((re) => re.test(lines[i])) || ITEM.test(lines[i]) || isTable(lines, i);

/** The cells of a table's line; \| is a sign in one */
function cellsOf(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let code = false;
  const s = line.trim().replace(/^\|/, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (s[i] === '|' && !code) {
      out.push(cell.trim());
      cell = '';
    } else {
      if (s[i] === '`') code = !code;
      cell += s[i];
    }
  }
  if (cell.trim() || !out.length) out.push(cell.trim());
  return out;
}

export function blocksOf(markdown: string): Block[] {
  const lines = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const notes: Notes = new Map();
  const kept: string[] = [];
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i])?.[1];
    if (f && (!fence || lines[i].trim().startsWith(fence))) fence = fence ? '' : f;
    const m = fence ? null : NOTE.exec(lines[i]);
    if (!m) {
      kept.push(lines[i]);
      continue;
    }
    let text = m[2];
    while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) text += ` ${lines[++i].trim()}`;
    notes.set(m[1], text);
  }
  return parse(kept, notes, 0);
}

function parse(lines: string[], notes: Notes, depth: number): Block[] {
  const out: Block[] = [];
  const inline = (s: string) => spansOf(s, notes);
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(l)?.[1];
    if (fence) {
      const from = ++i;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) i++;
      out.push({ is: 'code', text: lines.slice(from, i++).join('\n') });
      continue;
    }
    if (PAGE.test(l)) {
      out.push({ is: 'page' });
      i++;
      continue;
    }
    const h = HEADING.exec(l);
    if (h) {
      out.push({ is: 'heading', level: h[1].length, text: inline(h[2] ?? '') });
      i++;
      continue;
    }
    if (LINE.test(l)) {
      out.push({ is: 'line' });
      i++;
      continue;
    }
    if (QUOTE.test(l) && depth < 10) {
      const inside: string[] = [];
      while (i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || !starts(lines, i))) inside.push(QUOTE.exec(lines[i])?.[1] ?? lines[i]), i++;
      out.push({ is: 'quote', blocks: parse(inside, notes, depth + 1) });
      continue;
    }
    if (isTable(lines, i)) {
      const align = cellsOf(lines[i + 1]).map((c): Align => (/^:.*:$/.test(c) ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
      const rows = [cellsOf(l)];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) rows.push(cellsOf(lines[i]));
      out.push({ is: 'table', align, rows: rows.map((r) => align.map((_, c) => inline(r[c] ?? ''))) });
      continue;
    }
    const item = ITEM.exec(l);
    if (item && depth < 10) {
      const base = width(l);
      const ordered = /\d/.test(item[2]);
      const list: Block = { is: 'list', ordered, start: ordered ? parseInt(item[2], 10) : 1, items: [] };
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || width(lines[i]) > base + 1 || width(lines[i]) < base || /\d/.test(m[2]) !== ordered) break;
        // What is further in than the item's mark belongs to it, after blank lines too
        const inside = [m[3] ?? ''];
        for (i++; i < lines.length; i++) {
          if (lines[i].trim() ? width(lines[i]) <= base + 1 && (starts(lines, i) || !lines[i - 1].trim()) : !lines.slice(i).some((x) => x.trim())) break;
          if (!lines[i].trim() && !(width(lines.slice(i).find((x) => x.trim()) ?? '') > base + 1)) break;
          inside.push(lines[i]);
        }
        const step = Math.min(...inside.slice(1).filter((x) => x.trim()).map(width).filter((w) => w > base + 1), base + 4);
        list.items.push(parse(inside.map((x, k) => (k ? x.replace(/\t/g, '    ').slice(Math.min(step, width(x))) : x)), notes, depth + 1));
        // Blank lines between two items of the same list
        let next = i;
        while (next < lines.length && !lines[next].trim()) next++;
        const more = next < lines.length && ITEM.exec(lines[next]);
        if (more && width(lines[next]) >= base && width(lines[next]) <= base + 1 && /\d/.test(more[2]) === ordered) i = next;
        else break;
      }
      out.push(list);
      continue;
    }
    const text = [l.trim()];
    for (i++; i < lines.length && lines[i].trim() && !starts(lines, i); i++) text.push(lines[i].trim().length ? `${/ {2}$|\\$/.test(lines[i - 1]) ? '\n' : ' '}${lines[i].trim()}` : '');
    out.push({ is: 'text', text: inline(text.join('').replace(/\\\n/g, '\n').replace(/ {2,}\n/g, '\n')) });
  }
  return out;
}

/** (\x60 is the sign around code) */
const TO = String.raw`\(\s*<?(?<@>[^()\s>]*(?:\([^()\s]*\)[^()\s>]*)*)>?(?:\s+"[^"]*")?\s*\)`;
const INLINE = new RegExp(
  [
    String.raw`\\(?<sign>[\\\x60*_{}[\]()#+\-.!|~<>$])`,
    String.raw`(?<tick>\x60+)(?<code>.+?)\k<tick>(?!\x60)`,
    String.raw`!\[(?<alt>[^\]]*)\]${TO.replace('@', 'src')}`,
    String.raw`\[\^(?<note>[^\]\s]+)\]`,
    String.raw`\[(?<words>(?:[^[\]]|\[[^\]]*\])+)\]${TO.replace('@', 'href')}`,
    String.raw`<(?<auto>(?:https?:\/\/|mailto:)[^>\s]+)>`,
    String.raw`(?<stars>\*\*\*|\*\*|~~|\*)(?=\S)(?<strong>[^]*?\S)\k<stars>`,
    String.raw`(?<![\p{L}\p{N}])(?<bars>___|__|_)(?=\S)(?<under>[^]*?\S)\k<bars>(?![\p{L}\p{N}])`,
    String.raw`(?<url>https?:\/\/[^\s<>()[\]"']+[^\s<>()[\]"'.,;:!?])`,
    String.raw`<br\s*\/?>`,
  ].join('|'),
  'giu',
);
const SAFE = /^(?:https?:\/\/|mailto:)/i;
const MARKS: Record<string, Partial<Span>> = { '***': { bold: true, italic: true }, '**': { bold: true }, '*': { italic: true }, '~~': { strike: true } };

function spansOf(s: string, notes: Notes, style: Partial<Span> = {}): Span[] {
  const out: Span[] = [];
  const add = (text: string, more: Partial<Span> = {}) => {
    if (text) out.push({ ...style, ...more, text });
  };
  let at = 0;
  for (const m of s.matchAll(INLINE)) {
    add(s.slice(at, m.index));
    at = m.index + m[0].length;
    const g = m.groups as Record<string, string | undefined>;
    if (g.sign) add(g.sign);
    else if (g.code) add(g.code.replace(/^ (.*\S.*) $/, '$1'), { code: true });
    else if (g.src) out.push({ ...style, text: '', image: { src: decode(g.src), alt: g.alt ?? '' } });
    else if (g.note) {
      const note = notes.get(g.note);
      // (a note that is written nowhere stays what it is)
      if (note === undefined) add(m[0]);
      else out.push({ ...style, text: '', note: spansOf(note, new Map()) });
    } else if (g.words) out.push(...spansOf(g.words, notes, { ...style, ...(SAFE.test(g.href ?? '') ? { link: g.href } : {}) }));
    else if (g.auto) add(g.auto.replace(/^mailto:/, ''), { link: g.auto });
    else if (g.strong) out.push(...spansOf(g.strong, notes, { ...style, ...MARKS[g.stars!] }));
    else if (g.under) out.push(...spansOf(g.under, notes, { ...style, ...MARKS[g.bars!.replace(/_/g, '*')] }));
    else if (g.url) add(g.url, style.link ? {} : { link: g.url });
    else if (/^<br/i.test(m[0])) add('\n');
    else add(m[0]);
  }
  add(s.slice(at));
  return out;
}

const decode = (s: string): string => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

export const plain = (spans: Span[]): string => spans.map((s) => s.text).join('');

/** The pictures a Markdown text shows, as it names them */
export function imagesOf(blocks: Block[]): string[] {
  const out = new Set<string>();
  const from = (spans: Span[]) => spans.forEach((s) => s.image && out.add(s.image.src));
  const walk = (list: Block[]): void =>
    list.forEach((b) => {
      if (b.is === 'text' || b.is === 'heading') from(b.text);
      else if (b.is === 'table') b.rows.flat().forEach(from);
      else if (b.is === 'quote') walk(b.blocks);
      else if (b.is === 'list') b.items.forEach(walk);
    });
  walk(blocks);
  return [...out];
}
