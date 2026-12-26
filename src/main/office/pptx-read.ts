// A PowerPoint presentation as text: slide by slide, the title first, then what is on it, its notes and comments.

import { asMarked, dayOf, drawnText, macroLine, oneLine, Pictures, plural, properties, relsOf, struck, tableText, tree, type Rel } from './parts';
import { attr, below, els, first, isEl, textIn, type El } from './xml';
import type { Zip } from './zip';

export interface SlidesText {
  head: string[];
  /** The text of each slide */
  slides: string[];
  pictures: Pictures;
}

/** The kind of a placeholder: "title", "body", "sldNum"; undefined for a shape that is none */
const holderOf = (shape: El): string | undefined => {
  const ph = below(els(shape).find((e) => /^p:nv/.test(e.tag)), 'p:ph')[0];
  return ph && (attr(ph, 'type') ?? 'body');
};

const isStruck = (run: El): boolean => /^(sng|dbl)Strike$/.test(attr(first(run, 'a:rPr'), 'strike') ?? '');
/** A paragraph's text; a line break in it is a line */
const words = (p: El, signs: boolean): string =>
  asMarked(
    p.kids
      .map((k) => {
        if (!isEl(k)) return '';
        if (k.tag === 'a:br') return '\n';
        if (k.tag !== 'a:r' && k.tag !== 'a:fld') return below(k, 'm:t').map(textIn).join('');
        return isStruck(k) ? struck(textIn(first(k, 'a:t'))) : textIn(first(k, 'a:t'));
      })
      .join(''),
    signs,
  );

function bodyText(body: El | undefined, listed: boolean, signs: boolean): string[] {
  return els(body, 'a:p').flatMap((p) => {
    const text = words(p, signs).trim();
    if (!text) return [];
    const pPr = first(p, 'a:pPr');
    const level = Math.min(8, Number(attr(pPr, 'lvl') ?? 0));
    const bullet = first(pPr, 'a:buChar') || first(pPr, 'a:buAutoNum') || (listed && !first(pPr, 'a:buNone')) || level > 0;
    return [`${'  '.repeat(level)}${bullet ? '- ' : ''}${text}`];
  });
}

/** `signs`: with those that no text can hold (parts.ts) where a model reads ~~ and the lines of a table */
export function readPptx(zip: Zip, main: string, signs = false): SlidesText {
  const show = tree(zip, main);
  const rels = relsOf(zip, main);
  const pictures = new Pictures();
  const authors = new Map(
    rels.filter((r) => /^(commentAuthors|authors)$/.test(r.type)).flatMap((r) => els(tree(zip, r.target)).map((a): [string, string] => [attr(a, 'id') ?? '', attr(a, 'name') ?? ''])),
  );

  const shapes = (el: El | undefined, own: Rel[]): string[] =>
    els(el).flatMap((s) => {
      switch (s.tag) {
        case 'p:sp':
        case 'p:cxnSp': {
          const holder = holderOf(s);
          if (/^(title|ctrTitle|sldNum|dt|ftr|hdr)$/.test(holder ?? '')) return [];
          const mark = pictures.mark(s, own);
          return [...bodyText(first(s, 'p:txBody'), holder !== undefined && holder !== 'subTitle', signs), ...(mark ? [mark] : [])];
        }
        case 'p:grpSp':
          return shapes(s, own);
        case 'mc:AlternateContent':
          return shapes(first(s, 'mc:Choice') ?? first(s, 'mc:Fallback'), own);
        case 'p:pic': {
          const mark = pictures.mark(s, own);
          return mark ? [mark] : [];
        }
        case 'p:graphicFrame': {
          const tables = below(s, 'a:tbl').map((t) => els(t, 'a:tr').map((tr) => els(tr, 'a:tc').map((c) => bodyText(first(c, 'a:txBody'), false, signs).join('\n'))));
          const mark = pictures.mark(s, own);
          return [...tables.flatMap((t) => (t.length ? ['', ...tableText(t, signs), ''] : [])), ...drawnText(zip, s, own), ...(mark ? [mark] : [])];
        }
        default:
          return [];
      }
    });

  const slides = els(first(show, 'p:sldIdLst'), 'p:sldId').map((id) => {
    // (it has two: its own number, and the one of the relationship)
    const rid = id.attrs.find(([k]) => k.endsWith(':id'))?.[1];
    const part = rels.find((r) => r.id === rid)?.target;
    const slide = tree(zip, part);
    if (!slide || !part) return '';
    const own = relsOf(zip, part);
    const spTree = first(slide, 'p:cSld', 'p:spTree');
    const title = below(spTree, 'p:sp').filter((s) => /^(title|ctrTitle)$/.test(holderOf(s) ?? '')).flatMap((s) => els(first(s, 'p:txBody'), 'a:p').map((p) => words(p, signs)));
    const out: string[] = [];
    if (attr(slide, 'show') === '0') out.push('(hidden: not shown when the slides are)');
    if (oneLine(title.join(' '))) out.push(`# ${oneLine(title.join(' '))}`);
    out.push(...shapes(spTree, own));
    const notesPart = own.find((r) => r.type === 'notesSlide')?.target;
    const notes = below(tree(zip, notesPart), 'p:sp').filter((s) => holderOf(s) === 'body').flatMap((s) => bodyText(first(s, 'p:txBody'), false, signs));
    if (notes.length) out.push(`Notes: ${notes.join('\n')}`);
    for (const r of own.filter((x) => x.type === 'comments' && !x.external)) {
      const root = tree(zip, r.target);
      for (const c of [...els(root), ...below(root, 'p:reply')]) {
        const text = oneLine(textIn(first(c, 'p:text')) || below(c, 'a:t').map(textIn).join(''));
        if (text) out.push(`> [comment by ${authors.get(attr(c, 'authorId') ?? '') || 'somebody'}${dayOf(attr(c, 'dt') ?? attr(c, 'created')) ? `, ${dayOf(attr(c, 'dt') ?? attr(c, 'created'))}` : ''}] ${text}`);
      }
    }
    return out.filter((l, i, all) => l || all[i - 1]).join('\n').trim();
  });
  const { title, author } = properties(zip);
  const head = [[title && `"${title}"`, author && `by ${author}`].filter(Boolean).join(' '), pictures.list.length ? `${plural(pictures.list.length, 'image')}.` : '', macroLine(zip)].filter(Boolean);
  return { head, slides, pictures };
}
