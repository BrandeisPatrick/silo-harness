// Workbooks for the tests, written as XML by hand and read again without the app's own code for them, as docx.js does.

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

module.exports = (dist) => {
  const { Zip } = dist('office/zip.js');
  const { parse, els, attr, first, textIn } = dist('office/xml.js');

  /**
   * A workbook. `sheets`: name → the inside of sheetData, or { data, after, rels }. `formats`: what a cell with s="1", "2" …
   * looks like. `names`: defined names. `tables`: table parts by number, their XML. `mac`: its days are counted from 1904
   */
  const xlsx = (sheets, { formats = [], names = {}, tables = {}, mac = false } = {}) => {
    const z = new Zip();
    const list = Object.entries(sheets).map(([name, x]) => ({ name, ...(typeof x === 'string' ? { data: x } : x) }));
    const part = (kind, name) => `<Override PartName="/xl/${name}.xml" ContentType="${TYPE}.${kind}+xml"/>`;
    z.set('[Content_Types].xml', `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${part('sheet.main', 'workbook')}${part('styles', 'styles')}${list.map((_, i) => part('worksheet', `worksheets/sheet${i + 1}`)).join('')}${Object.keys(tables).map((n) => part('table', `tables/table${n}`)).join('')}</Types>`);
    z.set('_rels/.rels', `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    z.set('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PACKAGE}/relationships">${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId99" Type="${R}/styles" Target="styles.xml"/></Relationships>`);
    z.set('xl/workbook.xml', `<workbook xmlns="${S}" xmlns:r="${R}">${mac ? '<workbookPr date1904="1"/>' : ''}<sheets>${list.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${Object.entries(names).map(([n, f]) => `<definedName name="${n}">${esc(f)}</definedName>`).join('')}</definedNames></workbook>`.replace('<definedNames></definedNames>', ''));
    z.set('xl/styles.xml', `<styleSheet xmlns="${S}"><numFmts count="${formats.length}">${formats.map((f, i) => `<numFmt numFmtId="${170 + i}" formatCode="${esc(f)}"/>`).join('')}</numFmts><fonts count="1"><font/></fonts><fills count="2"><fill/><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${formats.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${formats.map((_, i) => `<xf numFmtId="${170 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('')}</cellXfs></styleSheet>`);
    list.forEach((s, i) => {
      z.set(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${S}" xmlns:r="${R}"><sheetData>${s.data}</sheetData>${s.after ?? ''}</worksheet>`);
      if (s.rels) z.set(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, `<Relationships xmlns="${PACKAGE}/relationships">${s.rels.map((n) => `<Relationship Id="rId${n}" Type="${R}/table" Target="../tables/table${n}.xml"/>`).join('')}</Relationships>`);
    });
    for (const [n, xml] of Object.entries(tables)) z.set(`xl/tables/table${n}.xml`, xml);
    return z.bytes();
  };

  /** The cells of a sheet by their address: { xml, look, type, formula, shared, value } with a text looked up */
  const cellsOf = (bytes, number = 1) => {
    const z = Zip.read(bytes);
    const texts = z.has('xl/sharedStrings.xml') ? els(parse(z.text('xl/sharedStrings.xml')), 'x:si').map(textIn) : [];
    const xml = z.text(`xl/worksheets/sheet${number}.xml`);
    const source = new Map([...xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*?(?:\/>|>[^]*?<\/c>)/g)].map((m) => [m[1], m[0]]));
    const out = {};
    for (const row of els(first(parse(xml), 'x:sheetData'), 'x:row')) {
      for (const c of els(row, 'x:c')) {
        const [f, v, is] = ['x:f', 'x:v', 'x:is'].map((t) => first(c, t));
        const type = attr(c, 't') ?? '';
        const raw = v ? textIn(v) : is ? textIn(is) : null;
        out[attr(c, 'r')] = { xml: source.get(attr(c, 'r')), look: attr(c, 's') ?? '0', type, formula: f ? textIn(f) : null, shared: f && attr(f, 't') === 'shared' ? attr(f, 'si') : null, value: raw === null ? null : type === 's' ? texts[Number(raw)] : type === '' || type === 'n' ? Number(raw) : raw };
      }
    }
    return out;
  };
  return { xlsx, cellsOf, esc };
};
