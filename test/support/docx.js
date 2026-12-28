// Word documents for the tests, written as XML by hand and read again without the app's own code for them: what is tested
// (src/main/office/docx-*.ts) is not what says whether it is right. Only the zip and the XML tree are the app's.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

module.exports = (dist) => {
  const { Zip } = dist('office/zip.js');
  const { parse, els, first, attr, textIn } = dist('office/xml.js');

  /** A document with this body. `parts`: more parts by name; `rels`, `types`: lines for them */
  const docx = (body, { parts = {}, rels = '', types = '', ns = '' } = {}) => {
    const z = new Zip();
    z.set('[Content_Types].xml', `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${types}</Types>`);
    if (!parts['_rels/.rels']) z.set('_rels/.rels', `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`);
    z.set('word/_rels/document.xml.rels', `<Relationships xmlns="${PACKAGE}/relationships">${rels}</Relationships>`);
    z.set('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="${W}" xmlns:r="${R}" ${ns}><w:body>${body}<w:sectPr/></w:body></w:document>`);
    for (const [name, data] of Object.entries(parts)) z.set(name, data);
    return z.bytes();
  };

  /**
   * The paragraphs of a document, as text. `by` and `accept`: with this person's tracked changes accepted (true) or
   * rejected (false); everybody else's stay as they are, and what others deleted is not in it.
   */
  const paragraphsOf = (bytes, { by, accept = true, part = 'word/document.xml' } = {}) => {
    const root = parse(Zip.read(bytes).text(part));
    const mine = (el) => attr(el, 'author') === by;
    const [main, boxes] = [[], []];
    const text = (p, deep) => {
      let s = '';
      const go = (el) => {
        for (const k of els(el)) {
          if (k.tag === 'w:pPr' || k.tag === 'w:rPr' || k.tag === 'mc:Fallback') continue;
          if (k.tag === 'w:moveFrom' || (k.tag === 'w:del' && (!mine(k) || accept)) || (k.tag === 'w:ins' && mine(k) && !accept)) continue;
          if (k.tag === 'w:p') continue;
          if (k.tag === 'w:txbxContent') blocks(k, true);
          else if (k.tag === 'w:t' || k.tag === 'w:delText') s += textIn(k);
          else if (k.tag === 'w:tab') s += '\t';
          else if (k.tag === 'w:br' && !attr(k, 'type')) s += '\n';
          else if (k.tag === 'w:noBreakHyphen') s += '-';
          else go(k);
        }
      };
      go(p, deep);
      return s;
    };
    const blocks = (el, deep) => {
      let open = '';
      for (const k of els(el)) {
        if (k.tag !== 'w:p') {
          blocks(k, deep);
          continue;
        }
        const list = deep ? boxes : main;
        const at = list.push(null) - 1;
        open += text(k, deep);
        const end = els(first(k, 'w:pPr', 'w:rPr')).find((m) => m.tag === (accept ? 'w:del' : 'w:ins') && mine(m));
        // A paragraph whose end is gone runs on into the next one
        if (end) continue;
        list[at] = open;
        open = '';
      }
      if (open) (deep ? boxes : main).push(open);
    };
    blocks(root, false);
    return [...main, ...boxes].filter((s) => s !== null);
  };

  /** What stands in it that is no text (breaks, notes, pictures, marks), and what others deleted, in the order of their names */
  const thingsOf = (bytes, { by, accept = true, part = 'word/document.xml' } = {}) => {
    const out = [];
    const mine = (el) => attr(el, 'author') === by;
    const go = (el) => {
      for (const k of els(el)) {
        if (k.tag === 'w:rPr' || (mine(k) && k.tag === (accept ? 'w:del' : 'w:ins'))) continue;
        if (/^w:(drawing|sym|footnoteReference|bookmarkStart|bookmarkEnd|commentRangeStart|commentRangeEnd|commentReference|sectPr|fldChar|instrText)$/.test(k.tag) || (k.tag === 'w:br' && attr(k, 'type'))) out.push(`${k.tag} ${k.attrs.join(' ')}`);
        if (k.tag === 'w:del' && !mine(k)) out.push(`deleted ${textIn(k)}`);
        go(k);
      }
    };
    go(parse(Zip.read(bytes).text(part)));
    return out.sort();
  };

  return { docx, paragraphsOf, thingsOf, W, R };
};
