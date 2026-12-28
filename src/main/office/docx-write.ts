// A Word document from Markdown: a new one, quiet and black on white with page numbers, or in a company's own, whose
// styles, header, footer and page are kept. Headings, lists and tables take the look the template has for them; what it
// has no look for gets the one of a new document.

import { fieldsOf, fillText, paragraphOf, paragraphs } from './docx-edit';
import { type Block, plain, type Span } from './markdown';
import { type Given, Package, pictureSize, RELATIONS } from './package';
import { pictureType } from './parts';
import { attr, below, els, escapeXml, first, isEl, parse, type El } from './xml';
import { OfficeError, Zip } from './zip';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const MAIN = 'word/document.xml';
/** Twentieths of a point: an inch is 1440 */
const INCH = 1440;

export interface Page {
  /** Letter, as in North America; else A4 */
  letter: boolean;
}

/** The looks of a new document, by the name Word has for each. Only what is used gets into a file */
const LOOKS: Record<string, { id: string; type?: 'character' | 'table'; based?: string; xml: string }> = {
  ...Object.fromEntries(
    [[36, 480], [28, 360], [24, 280], [22, 240], [22, 240], [22, 240]].map(([size, space], i) => [
      `heading ${i + 1}`,
      { id: `Heading${i + 1}`, xml: `<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${space}" w:after="${i ? 80 : 120}" w:line="240" w:lineRule="auto"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/>${i > 3 ? '<w:color w:val="595959"/>' : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>` },
    ]),
  ),
  'list paragraph': { id: 'ListParagraph', xml: '<w:qFormat/><w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/><w:contextualSpacing/></w:pPr>' },
  quote: { id: 'Quote', xml: '<w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="10" w:color="BFBFBF"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:color w:val="595959"/></w:rPr>' },
  'code block': { id: 'CodeBlock', xml: '<w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/><w:spacing w:after="0" w:line="260" w:lineRule="exact"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>' },
  hyperlink: { id: 'Hyperlink', type: 'character', xml: '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>' },
  'footnote text': { id: 'FootnoteText', xml: '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>' },
  'footnote reference': { id: 'FootnoteReference', type: 'character', xml: '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>' },
  footer: { id: 'Footer', xml: '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="7F7F7F"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>' },
  'plain grid': {
    id: 'PlainGrid',
    type: 'table',
    based: 'TableNormal',
    xml: `<w:tblPr><w:tblBorders>${['top', 'bottom', 'insideH'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr><w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="8" w:space="0" w:color="404040"/></w:tcBorders></w:tcPr></w:tblStylePr>`,
  },
};

const BASE = `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:semiHidden/></w:style></w:styles>`;

class Writer {
  private readonly styles: El;
  private readonly stylesPart: string;
  private readonly byName = new Map<string, string>();
  private numbering: { part: string; root: El } | null = null;
  private notes: { part: string; root: El } | null = null;
  private readonly links = new Map<string, string>();
  private bullets = 0;
  private numbers = 0;
  private drawings = 1000;

  constructor(private readonly file: Package, private readonly main: string, private readonly images: Given[], private readonly room: number) {
    const has = file.rels(main).find((r) => r.type === 'styles')?.target;
    this.stylesPart = has ?? 'word/styles.xml';
    if (!has) file.add(main, 'styles', this.stylesPart, `${TYPE}.styles+xml`, BASE);
    this.styles = file.tree(this.stylesPart);
    for (const s of els(this.styles, 'w:style')) this.byName.set((attr(first(s, 'w:name'), 'val') ?? '').toLowerCase(), attr(s, 'styleId') ?? '');
  }

  /** The id of a look, taken into the file when it has none of that name */
  private look(name: string): string {
    const has = this.byName.get(name);
    if (has !== undefined) return has;
    const def = LOOKS[name];
    const taken = new Set(this.byName.values());
    const id = taken.has(def.id) ? `${def.id}Silo` : def.id;
    const type = def.type ?? 'paragraph';
    const based = def.based ?? (type === 'paragraph' ? this.byName.get('normal') : undefined);
    const title = name.replace(/\b\w/g, (c) => c.toUpperCase());
    this.styles.kids.push(parse(`<w:style xmlns:w="${W}" w:type="${type}" w:styleId="${id}"><w:name w:val="${/^heading|^footnote|^footer/.test(name) ? name : title}"/>${based ? `<w:basedOn w:val="${based}"/>` : ''}${def.xml.replace('w:val="Normal"', `w:val="${this.byName.get('normal') ?? 'Normal'}"`)}</w:style>`));
    this.byName.set(name, id);
    return id;
  }

  // ---- Words ----

  private run(text: string, rPr = ''): string {
    const inner = text.split(/([\n\t])/).filter(Boolean).map((s) => (s === '\n' ? '<w:br/>' : s === '\t' ? '<w:tab/>' : `<w:t xml:space="preserve">${escapeXml(s)}</w:t>`)).join('');
    return inner ? `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${inner}</w:r>` : '';
  }

  private spans(spans: Span[], inNote = false, bold = false): string {
    return spans
      .map((s) => {
        if (s.image) return inNote ? '' : this.picture(s.image);
        if (s.note) return inNote ? '' : this.note(s.note);
        const rPr = `${s.link ? `<w:rStyle w:val="${this.look('hyperlink')}"/>` : ''}${s.code ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>' : ''}${s.bold || bold ? '<w:b/>' : ''}${s.italic ? '<w:i/>' : ''}${s.strike ? '<w:strike/>' : ''}`;
        const run = this.run(s.text, rPr);
        if (!s.link || inNote || !run) return run;
        const id = this.links.get(s.link) ?? this.file.relate(this.main, 'hyperlink', s.link, true);
        this.links.set(s.link, id);
        return `<w:hyperlink xmlns:r="${RELATIONS}" r:id="${id}">${run}</w:hyperlink>`;
      })
      .join('');
  }

  private paragraph(inner: string, pPr = ''): string {
    return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;
  }

  private picture(image: { src: string; alt: string }): string {
    const given = this.images.find((g) => g.src === image.src);
    const mime = given && pictureType(given.bytes);
    if (!given || !mime || mime === 'image/webp') throw new OfficeError(`was not written: ${image.src} is not a PNG, JPEG or GIF picture`);
    const { w, h } = pictureSize(given.bytes) ?? { w: 400, h: 300 };
    // 96 points of the screen are an inch, an inch is 914400; no wider than the text and no higher than most of a page
    const scale = Math.min(1, ((this.room / INCH) * 96) / w, 800 / h);
    const size = `cx="${Math.max(1, Math.round(w * scale * 9525))}" cy="${Math.max(1, Math.round(h * scale * 9525))}"`;
    const id = this.file.picture(this.main, 'word', given.bytes, mime);
    const n = this.drawings++;
    const about = `id="${n}" name="Picture ${n - 999}" descr="${escapeXml(image.alt)}"`;
    const A = 'http://schemas.openxmlformats.org/drawingml/2006';
    return `<w:r><w:drawing><wp:inline xmlns:wp="${A}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr ${about}/><a:graphic xmlns:a="${A}/main"><a:graphicData uri="${A}/picture"><pic:pic xmlns:pic="${A}/picture"><pic:nvPicPr><pic:cNvPr ${about}/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="${RELATIONS}" r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  private note(text: Span[]): string {
    if (!this.notes) {
      const part = this.file.rels(this.main).find((r) => r.type === 'footnotes')?.target ?? 'word/footnotes.xml';
      if (!this.file.zip.has(part)) {
        const rule = (id: number, type: string) => `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${type}/></w:r></w:p></w:footnote>`;
        this.file.add(this.main, 'footnotes', part, `${TYPE}.footnotes+xml`, `<w:footnotes xmlns:w="${W}">${rule(-1, 'separator')}${rule(0, 'continuationSeparator')}</w:footnotes>`);
      }
      this.notes = { part, root: this.file.tree(part) };
    }
    const id = Math.max(0, ...els(this.notes.root).map((n) => Number(attr(n, 'id')) || 0)) + 1;
    const mark = `<w:rPr><w:rStyle w:val="${this.look('footnote reference')}"/></w:rPr>`;
    this.notes.root.kids.push(parse(`<w:footnote xmlns:w="${W}" w:id="${id}">${this.paragraph(`<w:r>${mark}<w:footnoteRef/></w:r>${this.run(' ')}${this.spans(text, true)}`, `<w:pStyle w:val="${this.look('footnote text')}"/>`)}</w:footnote>`));
    return `<w:r>${mark}<w:footnoteReference w:id="${id}"/></w:r>`;
  }

  // ---- Lists ----

  /** A number for a list: one for all lists with points, a new one for each that counts */
  private list(ordered: boolean, start: number, level: number): number {
    if (!ordered && this.bullets) return this.bullets;
    if (!this.numbering) {
      const part = this.file.rels(this.main).find((r) => r.type === 'numbering')?.target ?? 'word/numbering.xml';
      if (!this.file.zip.has(part)) this.file.add(this.main, 'numbering', part, `${TYPE}.numbering+xml`, `<w:numbering xmlns:w="${W}"/>`);
      this.numbering = { part, root: this.file.tree(part) };
    }
    const { root } = this.numbering;
    const next = (tag: string, id: string) => Math.max(0, ...els(root, tag).map((n) => Number(attr(n, id)) || 0)) + 1;
    let abstract = ordered ? this.numbers : 0;
    if (!abstract) {
      abstract = next('w:abstractNum', 'abstractNumId');
      const levels = Array.from({ length: 9 }, (_, l) => {
        const text = ordered ? `%${l + 1}.` : ['•', '–', '•'][l % 3];
        return `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? ['decimal', 'lowerLetter', 'lowerRoman'][l % 3] : 'bullet'}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
      }).join('');
      // (every one of these stands before the first w:num)
      const at = root.kids.findIndex((k) => isEl(k) && k.tag === 'w:num');
      root.kids.splice(at < 0 ? root.kids.length : at, 0, parse(`<w:abstractNum xmlns:w="${W}" w:abstractNumId="${abstract}"><w:multiLevelType w:val="hybridMultilevel"/>${levels}</w:abstractNum>`));
      if (ordered) this.numbers = abstract;
    }
    const num = next('w:num', 'numId');
    const last = root.kids.filter((k) => isEl(k) && /^w:(num|abstractNum)$/.test(k.tag)).pop();
    root.kids.splice(last ? root.kids.indexOf(last) + 1 : root.kids.length, 0, parse(`<w:num xmlns:w="${W}" w:numId="${num}"><w:abstractNumId w:val="${abstract}"/>${ordered ? `<w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride>` : ''}</w:num>`));
    if (!ordered) this.bullets = num;
    return num;
  }

  // ---- Blocks ----

  blocks(list: Block[], level = 0, quoted = false): string {
    let out = '';
    let page = false;
    for (const b of list) {
      const before = page ? '<w:pageBreakBefore/>' : '';
      page = false;
      switch (b.is) {
        case 'heading':
          out += this.paragraph(this.spans(b.text), `<w:pStyle w:val="${this.look(`heading ${b.level}`)}"/>${before}`);
          break;
        case 'text':
          out += this.paragraph(this.spans(b.text), `${quoted ? `<w:pStyle w:val="${this.look('quote')}"/>` : ''}${before}${level ? `<w:ind w:left="${360 * level}"/>` : ''}`);
          break;
        case 'code':
          out += b.text.split('\n').map((l, i) => this.paragraph(this.run(l), `<w:pStyle w:val="${this.look('code block')}"/>${i ? '' : before}`)).join('') + this.gap();
          break;
        case 'quote':
          out += this.blocks(b.blocks, level, true);
          break;
        case 'line':
          out += this.paragraph('', `${before}<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="BFBFBF"/></w:pBdr>`);
          break;
        case 'page':
          page = true;
          break;
        case 'table':
          out += (before ? this.paragraph('', before) : '') + this.table(b);
          break;
        case 'list': {
          const at = Math.min(level, 8);
          const num = this.list(b.ordered, b.start, at);
          for (const item of b.items) {
            const [head, ...rest] = item.length && item[0].is === 'text' ? item : [{ is: 'text' as const, text: [] }, ...item];
            let text = (head as { text: Span[] }).text;
            const task = /^\[([ xX])\] /.exec(text[0]?.text ?? '');
            if (task) text = [{ ...text[0], text: `${task[1] === ' ' ? '☐' : '☑'} ${text[0].text.slice(4)}` }, ...text.slice(1)];
            out += this.paragraph(this.spans(text), `<w:pStyle w:val="${this.look('list paragraph')}"/><w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="${num}"/></w:numPr><w:ind w:left="${360 * (at + 1)}" w:hanging="360"/>`);
            out += this.blocks(rest, level + 1);
          }
          break;
        }
      }
    }
    return out + (page ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '');
  }

  /** A little air, where a look has none of its own */
  private gap = (): string => this.paragraph('', '<w:spacing w:before="0" w:after="0" w:line="160" w:lineRule="exact"/>');

  private table(t: Extract<Block, { is: 'table' }>): string {
    const longest = t.align.map((_, c) => Math.min(48, Math.max(5, ...t.rows.map((r) => plain(r[c]).length))));
    const sum = longest.reduce((a, b) => a + b, 0);
    const widths = longest.map((n) => Math.round((this.room * n) / sum));
    const number = (s: string) => /^[-+(]?[\p{Sc}]?\s?\d[\d.,\s]*\s?(?:%|[\p{Sc}]|[A-Z]{3})?\)?$/u.test(s);
    const align = t.align.map((a, c) => a || (t.rows.length > 1 && t.rows.slice(1).every((r) => number(plain(r[c]).trim()) || !plain(r[c]).trim()) && t.rows.slice(1).some((r) => plain(r[c]).trim()) ? 'right' : ''));
    const style = this.byName.get('table grid') ?? this.look('plain grid');
    const rows = t.rows.map((r, i) => {
      const cells = r.map((c, k) => `<w:tc><w:tcPr><w:tcW w:w="${widths[k]}" w:type="dxa"/></w:tcPr>${this.paragraph(this.spans(c, false, i === 0), `${i === 0 ? '<w:keepNext/>' : ''}<w:spacing w:before="50" w:after="50" w:line="240" w:lineRule="auto"/>${align[k] ? `<w:jc w:val="${align[k]}"/>` : ''}`)}</w:tc>`);
      return `<w:tr><w:trPr><w:cantSplit/>${i ? '' : '<w:tblHeader/>'}</w:trPr>${cells.join('')}</w:tr>`;
    });
    return `<w:tbl><w:tblPr><w:tblStyle w:val="${style}"/><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>${this.gap()}`;
  }

  footer(): string {
    const field = (name: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${name} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    return this.file.add(this.main, 'footer', 'word/footer1.xml', `${TYPE}.footer+xml`, `<w:ftr xmlns:w="${W}">${this.paragraph(`${field('PAGE')}${this.run(' / ')}${field('NUMPAGES')}`, `<w:pStyle w:val="${this.look('footer')}"/>`)}</w:ftr>`);
  }

  done(): void {
    this.file.put(this.stylesPart, this.styles);
    if (this.numbering) this.file.put(this.numbering.part, this.numbering.root);
    if (this.notes) this.file.put(this.notes.part, this.notes.root);
  }
}

/** The first heading, which is the document's title too */
export const titleOf = (blocks: Block[]): string => {
  const h = blocks.find((b) => b.is === 'heading');
  return h?.is === 'heading' ? plain(h.text) : '';
};

export function newDocx(blocks: Block[], images: Given[], page: Page, author: string, date: string): Buffer {
  const file = Package.empty(MAIN, `${TYPE}.document.main+xml`);
  const [w, h] = page.letter ? [12240, 15840] : [11906, 16838];
  const out = new Writer(file, MAIN, images, w - 2 * INCH);
  const body = out.blocks(blocks);
  const footer = out.footer();
  file.zip.set(MAIN, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="${W}" xmlns:r="${RELATIONS}"><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="${footer}"/><w:pgSz w:w="${w}" w:h="${h}"/><w:pgMar w:top="${INCH}" w:right="${INCH}" w:bottom="${INCH}" w:left="${INCH}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  file.add(MAIN, 'settings', 'word/settings.xml', `${TYPE}.settings+xml`, `<w:settings xmlns:w="${W}"><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  out.done();
  file.about(titleOf(blocks), author, date);
  return file.zip.bytes();
}

/** A company's own document with its placeholders filled, and with `blocks` where it says {{content}}, or as its text when it says that nowhere */
export function fromTemplate(bytes: Buffer, main: string, blocks: Block[] | null, images: Given[], values: Record<string, string>): { bytes: Buffer; open: string[] } {
  const file = new Package(Zip.read(bytes));
  if (attr(file.tree(main), 'conformance') === 'strict') throw new OfficeError('cannot be used as a template: it is a "Strict Open XML" document. Ask the user to save it as an ordinary Word document');
  const known = new Map(Object.entries(values).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const open = new Set<string>();
  const fill = (root: El) => fillText(root, (name) => (blocks && name.toLowerCase() === 'content' ? `{{${name}}}` : known.get(name.toLowerCase()))).forEach((n) => open.add(n));
  const parts = [main, ...file.rels(main).filter((x) => !x.external && /^(header|footer|footnotes|endnotes)$/.test(x.type)).map((r) => r.target)];
  const roots = parts.map((p) => file.tree(p));
  const [root] = roots;
  const fields = fieldsOf(file, main, roots);
  roots.forEach(fill);
  fields.settle();
  parts.slice(1).forEach((p, i) => file.put(p, roots[i + 1]));
  if (blocks) {
    const body = first(root, 'w:body')!;
    const section = [...below(body, 'w:sectPr')].pop();
    const num = (el: El | undefined, name: string, usual: number) => Number(attr(el, name)) || usual;
    const margins = first(section, 'w:pgMar');
    const room = num(first(section, 'w:pgSz'), 'w', 11906) - num(margins, 'left', INCH) - num(margins, 'right', INCH);
    const out = new Writer(file, main, images, Math.max(INCH, room));
    const made = els(parse(`<w:body xmlns:w="${W}">${out.blocks(blocks)}</w:body>`));
    // Each brings the name of its language along when the file writes that in another way
    if (root.attrs.find(([k]) => k === 'xmlns:w')?.[1] !== W) for (const m of made) m.attrs.push(['xmlns:w', W]);
    const spot = paragraphOf(root, 'content');
    if (spot) spot.parent.kids.splice(spot.parent.kids.indexOf(spot.p), 1, ...made);
    else {
      if (paragraphs(root).some(({ p }) => /\{\{\s*content\s*\}\}/i.test(below(p, 'w:t').map((t) => t.kids.join('')).join('')))) throw new OfficeError('was not used as a template: {{content}} has to be a paragraph of its own');
      // The section at the end says how the page is, and which header and footer it has
      const end = body.kids.filter((k) => isEl(k) && k.tag === 'w:sectPr');
      body.kids = [...made, ...end];
    }
    out.done();
  }
  file.put(main, root);
  file.asDocument(main, `${TYPE}.document.main+xml`);
  return { bytes: file.zip.bytes(), open: [...open] };
}
