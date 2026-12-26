// A change to a Word document (src/main/office/docx-edit.ts) touches the words that were named and no other: each case that
// went wrong once, then a few hundred made-up documents with made-up changes, tracked and not. What must come out is known
// from how a document was made; tracked changes give the new text when they are accepted and the old one when rejected.
// Run: npm run build && node test/office-edit.js [folder] [first seed] [how many]
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { work } = dist('office/child.js');
const { Zip } = dist('office/zip.js');
const { parse, els, below } = dist('office/xml.js');
const { docx, paragraphsOf, thingsOf, W, R } = require('./support/docx.js')(dist);

const ME = 'Silo';
const edit = (bytes, edits, track = true) => work({ do: 'edit', ext: 'docx', edits, ...(track ? { track: { author: ME, date: '2026-03-04T10:00:00Z' } } : {}) }, [bytes]);
const run = (text, look = '') => `<w:r>${look && `<w:rPr>${look}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inside, props = '') => `<w:p>${props && `<w:pPr>${props}</w:pPr>`}${inside}</w:p>`;
/** What is left of a list of paragraphs without the empty ones and the spaces at their ends, which are no words */
const words = (list) => list.map((s) => s.replace(/^ +| +$/g, '')).filter(Boolean);
/** An edit both ways: what the document says with it, and with a tracked one rejected */
const both = (bytes, edits) => {
  const [plain, tracked] = [edit(bytes, edits, false), edit(bytes, edits)];
  if (plain.error || tracked.error) return [plain.error, tracked.error];
  return [paragraphsOf(plain.bytes), paragraphsOf(tracked.bytes, { by: ME }), paragraphsOf(tracked.bytes, { by: ME, accept: false })].map(words);
};

// ---- 1. Every place of a paragraph that is cut in two ----
{
  const text = 'one; two; three four five';
  const all = [{ old_text: '; ', new_text: '\n', all: true }];
  const lines = ['one', 'two', 'three four five'];
  check('1: a line break at two places of a paragraph takes no other word', same(both(docx(para(run(text))), all), [lines, lines, [text]]), both(docx(para(run(text))), all));
  const pieces = para(`${run('one; t', '<w:b/>')}<w:hyperlink w:anchor="x">${run('wo; three')}</w:hyperlink>${run(' four five')}`);
  check('1: … also across runs and in a link', same(both(docx(pieces), all), [lines, lines, [text]]), both(docx(pieces), all));
  const more = [{ old_text: ', ', new_text: ',\n- ', all: true }, { old_text: 'b', new_text: 'B', all: true }];
  check('1: … and several edits after it', same(both(docx(para(run('a, b, c b, d')) + para(run('b'))), more), [['a,', '- B,', '- c B,', '- d', 'B'], ['a,', '- B,', '- c B,', '- d', 'B'], ['a, b, c b, d', 'b']]), both(docx(para(run('a, b, c b, d')) + para(run('b'))), more));
}

// ---- 1b. A change inside a change of the same call ----
{
  const out = edit(docx(para(run('pay in 30 days'))), [{ old_text: '30 days', new_text: '45 working days' }, { old_text: 'working', new_text: 'business' }]);
  const ids = below(parse(Zip.read(out.bytes).text('word/document.xml')), 'w:ins', 'w:del').map((e) => e.attrs.find(([k]) => k === 'w:id')[1]);
  check('1: a mark that a later edit cut in two has a number for each half', ids.length > 2 && new Set(ids).size === ids.length && same(paragraphsOf(out.bytes, { by: ME }), ['pay in 45 business days']), ids);
}

// ---- 2. What stands between the words stays when they go ----
{
  const PAGE = '<w:br w:type="page"/>';
  const [open, close] = ['<w:r><w:rPr><w:b/></w:rPr>', '</w:r>'];
  const t = (s) => `<w:t xml:space="preserve">${s}</w:t>`;
  const cases = [
    ['a page break before the word', `${open}${PAGE}${t('Chapter 2')}${close}`, 'Chapter', 'Part', ['Part 2'], ['Chapter 2']],
    ['a note behind the word', `${open}${t('Hello')}<w:footnoteReference w:id="2"/>${close}`, 'Hello', 'Bye', ['Bye'], ['Hello']],
    ['a picture between two words', `${open}${t('one ')}<w:drawing><a/></w:drawing>${t('two')}${close}`, 'one two', '', [], ['one two']],
    ['a comment and a symbol', `${open}${t('one ')}<w:commentReference w:id="1"/><w:sym w:font="Wingdings" w:char="F0FE"/>${t('two three')}${close}`, 'one two', 'a\nb', ['a', 'b three'], ['one two three']],
  ];
  for (const [what, inside, old, now, after, before] of cases) {
    const bytes = docx(para(inside) + para(run('x')));
    const edits = [{ old_text: old, new_text: now }];
    const [plain, tracked] = [edit(bytes, edits, false).bytes, edit(bytes, edits).bytes];
    const things = [thingsOf(bytes), plain && thingsOf(plain), tracked && thingsOf(tracked, { by: ME }), tracked && thingsOf(tracked, { by: ME, accept: false })];
    check(`2: ${what} stays`, same(both(bytes, edits), [[...after, 'x'], [...after, 'x'], [...before, 'x']]) && things.every((x) => same(x, things[0])), { words: both(bytes, edits), things });
  }
}

// ---- 2. XML with line breaks and spaces between the tags; a paragraph that goes ----
{
  const spread = (jc) => `\n  <w:p>\n    <w:pPr>\n      <w:jc w:val="${jc}"/>\n    </w:pPr>\n    <w:r>\n      <w:t>Hello Ann</w:t>\n    </w:r>\n  </w:p>\n`;
  const orders = (bytes) => below(parse(Zip.read(bytes).text('word/document.xml')), 'w:p').map((p) => els(p).map((k) => k.tag).join(' '));
  const bytes = docx(spread('center') + para(run('x')));
  for (const [what, edits, after] of [['words at the start', [{ old_text: 'Hello Ann', new_text: 'Dear reader: Hello Ann' }], ['Dear reader: Hello Ann', 'x']], ['a cut in two', [{ old_text: 'Hello Ann', new_text: 'Hello\nAnn' }], ['Hello', 'Ann', 'x']]]) {
    const all = [edit(bytes, edits, false).bytes, edit(bytes, edits).bytes].flatMap(orders);
    check(`2: spread out XML: ${what}, and each paragraph has its properties once and first`, same(both(bytes, edits), [after, after, ['Hello Ann', 'x']]) && all.every((o) => o.lastIndexOf('w:pPr') <= 0), all);
  }
  const marks = `<w:bookmarkStart w:id="9" w:name="b"/>${run('Payment')}<w:bookmarkEnd w:id="8"/><w:del w:id="5" w:author="Berta"><w:r><w:delText> terms</w:delText></w:r></w:del>`;
  const gone = [{ old_text: 'Payment', new_text: '' }];
  for (const [where, body] of [['before the next one', para(run('A'), '<w:jc w:val="left"/>') + para(marks) + para(run('B'), '<w:jc w:val="right"/>')], ['behind the one before, when a table follows', para(run('A')) + para(marks) + `<w:tbl><w:tr><w:tc>${para(run('B'))}</w:tc></w:tr></w:tbl>`], ['alone in its cell', `<w:tbl><w:tr><w:tc>${para(run('A'))}</w:tc><w:tc>${para(marks)}</w:tc><w:tc>${para(run('B'))}</w:tc></w:tr></w:tbl>`]]) {
    const old = docx(body);
    const out = [edit(old, gone, false).bytes, edit(old, gone).bytes];
    check(`2: what others left in a paragraph that goes stays ${where}`, same(both(old, gone), [['A', 'B'], ['A', 'B'], ['A', 'Payment', 'B']]) && out.every((b) => same(thingsOf(b, { by: ME }), thingsOf(old))) && orders(out[0]).every((o) => o.lastIndexOf('w:pPr') <= 0) && orders(out[0]).length === (where.startsWith('alone') ? 3 : 2), orders(out[0]));
  }
  const end = docx(`<w:tbl><w:tr><w:tc><w:tbl><w:tr><w:tc>${para(run('A'))}</w:tc></w:tr></w:tbl>${para(run('Payment'))}</w:tc></w:tr></w:tbl>${para(run('B'))}`);
  check('2: a cell still ends with a paragraph behind the table in it', orders(edit(end, gone, false).bytes).length === 3 && !/<w:del [^>]*\/>/.test(Zip.read(edit(end, gone).bytes).text('word/document.xml')));
}

// ---- 3. The fields of a form ----
const DATA = '{11111111-1111-1111-1111-111111111111}';
const CORE = '{6C3C8BC8-F283-45AE-878A-BAB7291924A1}';
const field = (inside, props = '') => `<w:sdt><w:sdtPr>${props}</w:sdtPr><w:sdtContent>${inside}</w:sdtContent></w:sdt>`;
const bound = (path, id = DATA, spaces = '') => `<w:dataBinding ${spaces && `w:prefixMappings="${spaces}" `}w:xpath="${path}" w:storeItemID="${id}"/>`;
{
  const parts = {
    'customXml/item1.xml': '<c:root xmlns:c="urn:customer"><c:name>Acme</c:name><c:name>Second</c:name><c:day>2026-03-04</c:day><c:kind>1</c:kind></c:root>',
    'customXml/_rels/item1.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/customXmlProps" Target="itemProps1.xml"/></Relationships>`,
    'customXml/itemProps1.xml': `<ds:datastoreItem ds:itemID="${DATA}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>`,
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    'docProps/core.xml': '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Ann</dc:creator></cp:coreProperties>',
    'word/header1.xml': `<w:hdr xmlns:w="${W}">${para(run('Agreement with ') + field(run('Acme'), `<w:lock w:val="sdtContentLocked"/>${bound('/c:root[1]/c:name[1]', DATA, "xmlns:c='urn:customer'")}<w:text/>`))}</w:hdr>`,
  };
  const more = { parts, rels: `<Relationship Id="rId1" Type="${R}/customXml" Target="../customXml/item1.xml"/><Relationship Id="rId2" Type="${R}/header" Target="header1.xml"/>` };
  const customer = bound('/ns0:root[1]/ns0:name[1]', DATA, "xmlns:ns0='urn:customer'");
  const customers = docx(para(run('Customer: ') + field(run('Acme'), `<w:alias w:val="Customer"/>${customer}<w:text/>`)) + para(field(run('Acme'), `${customer}<w:text/>`)), more);
  const text = (bytes, name) => Zip.read(bytes).text(name);
  for (const track of [true, false]) {
    const out = edit(customers, [{ old_text: 'Customer: Acme', new_text: 'Customer: Globex & Co' }], track);
    const now = out.bytes && [paragraphsOf(out.bytes, { by: ME }), paragraphsOf(out.bytes, { by: ME, part: 'word/header1.xml' }), /<c:name>.*<\/c:name>/.exec(text(out.bytes, 'customXml/item1.xml'))[0]];
    check(`3: a field that shows data: the data changes too, and every other field that shows it${track ? ', tracked' : ''}`, same(now, [['Customer: Globex & Co', 'Globex & Co'], ['Agreement with Globex & Co'], '<c:name>Globex &amp; Co</c:name><c:name>Second</c:name>']), out.error ?? now);
    check('3: … and the answer says so', out.notes?.length === 1 && /^The field "Customer" shows data of the document, which has the new text now, and so have the 2 other places/.test(out.notes[0]) && /Rejecting the change/.test(out.notes[0]) === track, out.notes);
  }
  for (const track of [true, false]) {
    const out = edit(customers, [{ old_text: 'Customer: Acme', new_text: 'Customer:' }], track);
    check(`3: words taken out of such a field are gone there alone${track ? ', tracked' : ''}`, same([paragraphsOf(out.bytes, { by: ME }), paragraphsOf(out.bytes, { by: ME, part: 'word/header1.xml' })], [['Customer:', 'Acme'], ['Agreement with Acme']]) && /<c:name>Acme</.test(text(out.bytes, 'customXml/item1.xml')) && text(out.bytes, 'word/document.xml').split('dataBinding').length === 2 && !out.notes.length, out.error ?? paragraphsOf(out.bytes, { by: ME }));
  }
  const soffice = spawnSync('soffice', ['--version']).status === 0;
  if (soffice) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-office-edit-'));
    fs.writeFileSync(path.join(tmp, 'f.docx'), edit(customers, [{ old_text: 'Customer: Acme', new_text: 'Customer: Globex' }], false).bytes);
    spawnSync('soffice', ['--headless', `-env:UserInstallation=file://${tmp}/profile`, '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', tmp, path.join(tmp, 'f.docx')], { timeout: 90_000 });
    const shows = fs.readFileSync(path.join(tmp, 'f.txt'), 'utf8').replace(/^\ufeff/, '').trim();
    check('3: LibreOffice shows the new text', shows === 'Customer: Globex\nGlobex', shows);
    fs.rmSync(tmp, { recursive: true, force: true });
  } else console.log('skip 3: LibreOffice is not installed');

  // The title of the document, which it has not had yet; its field showed what to write there
  const title = docx(para(field(run('[Title]', '<w:rStyle w:val="PlaceholderText"/><w:b/>'), `<w:alias w:val="Title"/><w:showingPlcHdr/>${bound('/ns1:coreProperties[1]/ns0:title[1]', CORE, "xmlns:ns0='http://purl.org/dc/elements/1.1/' xmlns:ns1='http://schemas.openxmlformats.org/package/2006/metadata/core-properties'")}<w:text/>`)), more);
  const named = edit(title, [{ old_text: '[Title]', new_text: 'Lease' }], false);
  const xml = named.bytes && text(named.bytes, 'word/document.xml');
  check('3: a title that was not there yet is made', same(named.bytes && paragraphsOf(named.bytes), ['Lease']) && /<dc:creator>Ann<\/dc:creator><dc:title>Lease<\/dc:title>/.test(text(named.bytes, 'docProps/core.xml')), named.error);
  check('3: a placeholder that was filled is none any more, and has no look of one', xml && !/showingPlcHdr|PlaceholderText/.test(xml) && /<w:rPr><w:b\/><\/w:rPr>/.test(xml));
  const marked = text(edit(title, [{ old_text: '[Title]', new_text: 'Lease' }]).bytes, 'word/document.xml');
  check('3: … tracked, the old words keep theirs', !/showingPlcHdr/.test(marked) && /<w:del [^>]*><w:r><w:rPr><w:rStyle w:val="PlaceholderText"\/>/.test(marked) && !/<w:ins [^>]*><w:r><w:rPr><w:rStyle/.test(marked));

  const template = docx(para(field(run('{{name}}', '<w:rStyle w:val="PlaceholderText"/>'), `<w:showingPlcHdr/>${customer}<w:text/>`)), more);
  const letter = work({ do: 'docx', template: 'docx', values: { name: 'Globex' }, images: [], letter: false, author: 'Ann', date: '2026-03-04T10:00:00Z' }, [template]);
  check('3: a template that is filled changes such data too', same(paragraphsOf(letter.bytes), ['Globex']) && /<c:name>Globex</.test(text(letter.bytes, 'customXml/item1.xml')) && !/showingPlcHdr/.test(text(letter.bytes, 'word/document.xml')), letter.error);

  /** null when it is refused both ways, with this reason */
  const refused = (inside, edits, why) => [true, false].map((track) => edit(docx(inside, more), edits, track)).map((o) => (o.bytes || !why.test(o.error) ? (o.error ?? 'it was changed') : null)).find(Boolean) ?? null;
  const day = field(run('4 March 2026'), `<w:alias w:val="Day"/><w:date/>${bound('/c:root/c:day', DATA, "xmlns:c='urn:customer'")}`);
  const kind = field(run('Buyer'), `<w:dropDownList><w:listItem w:displayText="Buyer" w:value="1"/><w:listItem w:displayText="Seller" w:value="2"/></w:dropDownList>${bound('/c:root/c:kind', DATA, "xmlns:c='urn:customer'")}`);
  const none = [

    refused(para(day), [{ old_text: '4 March', new_text: '5 March' }], /the field "Day" shows data of the document, and that is a date, which is not changed here\. Ask the user/),
    refused(field(para(run('Acme AG')), `${customer}<w:text/>`), [{ old_text: 'Acme AG', new_text: 'A\nB' }], /takes one line/),
    refused(para(kind), [{ old_text: 'Buyer', new_text: 'Friend' }], /takes only "Buyer", "Seller"/),
    refused(para(field(run('x'), bound('/c:root/c:no/c:where', DATA, "xmlns:c='urn:customer'"))), [{ old_text: 'x', new_text: 'y' }], /which was not found/),
  ];
  check('3: data that cannot be changed: a date, two lines, a choice that is none, a way that leads nowhere', none.every((x) => x === null), none);
  check('3: a choice from a list is written as the value it has', /<c:kind>2<\/c:kind>/.test(text(edit(docx(para(kind), more), [{ old_text: 'Buyer', new_text: 'Seller' }]).bytes, 'customXml/item1.xml')));

  const locked = (inside, how = '<w:lock w:val="contentLocked"/>') => field(inside, `<w:alias w:val="Clause 7"/>${how}`);
  const lock = /^was not changed: ".*" is in the field "Clause 7", which is locked/;
  const shut = [

    refused(para(run('See ') + locked(run('this clause')) + run(' here')), [{ old_text: 'this clause', new_text: 'that' }], lock),
    refused(para(run('See ') + locked(run('this clause')) + run(' here')), [{ old_text: 'this clause', new_text: 'this new clause' }], lock),
    refused(locked(para(run('Do not change this clause')), '<w:lock w:val="sdtContentLocked"/>'), [{ old_text: 'not change', new_text: 'change' }], lock),
    refused(locked(para(run('Name: ') + field(run('x'))), '<w:group/>'), [{ old_text: 'Name', new_text: 'Who' }], lock),
    refused(para(run('a ') + locked(run('a')) + run(' a')), [{ old_text: 'a', new_text: 'b', all: true }], lock),
  ];
  check('3: a locked field is not changed: in a paragraph, around one, in a group', shut.every((x) => x === null), shut);
  const beside = docx(para(run('See ') + locked(run('this clause')) + run(' here')) + locked(para(run('Name: ') + field(run('x'))), '<w:group/>'));
  const out = edit(beside, [{ old_text: 'this clause here', new_text: 'this clause, now here' }, { old_text: 'Name: x', new_text: 'Name: Ann' }], false);
  check('3: … but the words beside it are, and the fields in a group', same(out.bytes && paragraphsOf(out.bytes), ['See this clause, now here', 'Name: Ann']) && /this clause<\/w:t><\/w:r><\/w:sdtContent><\/w:sdt><w:r><w:t xml:space="preserve">, now/.test(text(out.bytes, 'word/document.xml')), out.error);
}

// ---- 4. Marks that read_file puts into the text ----
{
  const fee = docx(para(run('The fee is ') + run('5,', '<w:strike/>') + run('000', '<w:b/><w:strike/>') + run(' 4,000 euros')));
  check('4: words are found with the marks of what is struck out', same(both(fee, [{ old_text: 'fee is ~~5,000~~ 4,000 euros', new_text: 'fee is 4,000 dollars' }]).slice(0, 2), [['The fee is 4,000 dollars'], ['The fee is 4,000 dollars']]));
  const ruby = '<w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>とうきょう</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>東京</w:t></w:r></w:rubyBase></w:ruby></w:r>';
  const tokyo = docx(para(ruby + run('に行く')));
  const went = edit(tokyo, [{ old_text: '東京(とうきょう)に行く', new_text: '東京(とうきょう)に行った' }], false);
  const xml = went.bytes && Zip.read(went.bytes).text('word/document.xml');
  check('4: … and beside a word with how it is said', xml && xml.includes(ruby) && /に行った|に行.*った/.test(xml.replace(/<[^>]*>/g, '')), went.error ?? xml);
  const box = `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:default w:val="0"/></w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const form = docx(para(box + run(' Yes, please')));
  check('4: … and beside a box', same(both(form, [{ old_text: '☐ Yes', new_text: '☐ Oh yes' }]).slice(0, 2), [[' Oh yes, please'.trim()], ['Oh yes, please']]), both(form, [{ old_text: '☐ Yes', new_text: '☐ Oh yes' }]));
  const why = [
    [tokyo, '東京', '京都', /has how it is said written over it/],
    [form, '☐ Yes', '☑ Yes', /a box or sign \(☐☑\) is no text in it.*tick a box in Word/],
    [form, 'Yes', '~~Yes~~ No', /new_text is plain text, so ~~ would stand in it/],
    [form, 'Yes', 'Yes', /are the same text in it/],
  ].map(([bytes, old, now, re]) => [edit(bytes, [{ old_text: old, new_text: now }]).error, re]);
  check('4: what is no text is not said to be changed', why.every(([e, re]) => re.test(e)), why.map(([e]) => e));
  // (a box of a newer form is a sign in the text, with what it stands for beside it)
  const tick = docx(para(`<w:sdt><w:sdtPr><w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w14:checked w14:val="0"/></w14:checkbox></w:sdtPr><w:sdtContent>${run('☐')}</w:sdtContent></w:sdt>${run(' Yes')}`));
  const on = edit(tick, [{ old_text: '☐ Yes', new_text: '☒ Yes' }], false);
  check('4: a newer box is ticked, also in what it keeps', same(on.bytes && paragraphsOf(on.bytes), ['☒ Yes']) && /<w14:checked w14:val="1"\/>/.test(Zip.read(on.bytes).text('word/document.xml')), on.error);
}

// ---- 4. Words that stand in a document twice ----
{
  const spaces = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
  const box = (old) => `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><wp:docPr id="1" name="Box" descr="Seal of ACME"/><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>${para(run('Client: Acme'))}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback>${old}</mc:Fallback></mc:AlternateContent></w:r>`;
  const twice = para(box(`<w:pict><v:shape><v:textbox><w:txbxContent>${para(run('Client: Acme'))}</w:txbxContent></v:textbox></v:shape></w:pict>`));
  const drawn = para(box('<w:pict><v:shape alt="Client: Acme"/></w:pict>'));
  const all = [{ old_text: 'Acme', new_text: 'The client', all: true }];
  for (const track of [true, false]) {
    const [a, b] = [twice, drawn].map((body) => Zip.read(edit(docx(body, { ns: spaces }), all, track).bytes).text('word/document.xml'));
    const old = /<mc:Fallback>.*<\/mc:Fallback>/.exec(a)?.[0] ?? '';
    check(`4: a text box says the same in the form for older programs${track ? ', tracked' : ''}`, /The client/.test(old) && />Acme</.test(old) === track && /<w:pict><v:shape><v:textbox>/.test(old) && !/Fallback/.test(b), old);
  }

  const inner = new Zip();
  inner.set('xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><r><t>Ac</t></r><r><t>me</t></r></si></sst>');
  const parts = {
    'word/header1.xml': `<w:hdr xmlns:w="${W}">${para(run('Acme letter'))}</w:hdr>`,
    'word/header2.xml': `<w:hdr xmlns:w="${W}">${para(run('ACME, page 2'))}</w:hdr>`,
    'word/comments.xml': `<w:comments xmlns:w="${W}"><w:comment w:id="1" w:author="Ann (Acme)">${para(run('Ask Ac') + run('me'))}</w:comment></w:comments>`,
    'word/embeddings/Sheet1.xlsx': inner.bytes(),
    'word/embeddings/ole1.bin': Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.from('for Acme', 'utf16le')]),
    'word/media/image1.png': 'x',
    'docProps/core.xml': '<cp:coreProperties xmlns:cp="urn:x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Offer to Acme</dc:title></cp:coreProperties>',
  };
  const rels = `<Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/><Relationship Id="rId2" Type="${R}/header" Target="header2.xml"/><Relationship Id="rId3" Type="${R}/hyperlink" Target="https://acme.example/" TargetMode="External"/>`;
  const body = `${twice}${para(`${run('Acme pays Acme')}<w:del w:id="1" w:author="Ben"><w:r><w:delText>Acme Ltd</w:delText></w:r></w:del><w:r><w:instrText> REF Acme </w:instrText></w:r>`)}`;
  const letter = docx(body, { ns: spaces, parts, rels });
  let out = edit(letter, all, false);
  const places = ['the text, with other capital letters', 'the description of a picture or shape', 'text that somebody deleted as a tracked change', 'the code of a field', 'a comment', 'the name at a comment or a tracked change', 'the file inside of it, Sheet1.xlsx', 'the file inside of it, ole1.bin', 'the properties of the document (title)', 'the address of a link'];
  check('4: after a change of every place it is said where the old words still are', out.places === 4 && out.notes.length === 1 && out.notes[0].startsWith('"Acme" is still in the file') && !places.filter((x) => !out.notes[0].includes(x)).length && out.notes[0].split('; ').length === places.length && /What a picture shows is not looked at/.test(out.notes[0]), { places: out.places, missing: places.filter((x) => !out.notes?.[0]?.includes(x)), notes: out.notes });
  out = edit(letter, all);
  check('4: … a tracked change keeps them too', out.notes[0].includes('the tracked change itself, until somebody accepts it') && out.notes[0].split('; ').length === places.length + 1, out.notes);
  const plain = docx(para(run('Acme pays Acme')));
  check('4: … and nothing is said when they are nowhere, or one place was changed', same([edit(plain, all, false).notes, edit(plain, [{ old_text: 'Acme pays', new_text: 'He pays' }]).notes, edit(plain, [{ old_text: 'Acme', new_text: 'Acme Ltd', all: true }], false).notes], [[], [], []]));
}

// ---- 4. Rows of a table as read_file shows them ----
{
  const cellOf = (...lines) => `<w:tc>${lines.map((l) => para(l && run(l))).join('')}</w:tc>`;
  const row = (...cells) => `<w:tr>${cells.join('')}</w:tr>`;
  const table = docx(`${para(run('Before | after'))}<w:tbl>${row(cellOf('Item'), cellOf('Price'))}${row(cellOf('Bolt | nut'), cellOf('Main St 1', 'Berlin'))}${row(cellOf('Screw'), cellOf(''))}${row(cellOf('5'), `<w:tc><w:p><w:r><w:t>one</w:t><w:br/><w:t>two</w:t></w:r></w:p></w:tc>`)}</w:tbl>`);
  const shown = work({ do: 'read', ext: 'docx', room: 9000 }, [table]).text.split('\n').filter((l) => l.startsWith('|') && !l.includes('---'));
  check('4: a table as it is shown', same(shown, ['| Item | Price |', '| Bolt \\| nut | Main St 1<br>Berlin |', '| Screw |  |', '| 5 | one<br>two |']), shown);
  const PART = ' is not the whole row of a table. Give old_text and new_text as the row that read_file shows, or each cell as an edit of its own';
  const SAME = ' is a row of a table. Give new_text as a row with the same 2 cells, an empty one too. Rows and columns are added and taken out in Word: ask the user';
  const REFUSED = [
    [shown[0], '| Item | Price | Tax |', `"| Item | Price |"${SAME}`],
    [shown[0], '', `"| Item | Price |"${SAME}`],
    [`${shown[0]}\n| --- | --- |\n${shown[1]}`, 'x', `"| Item | Price |"${SAME}`],
    ['Bolt \\| nut | Main', 'x | y', `"Bolt \\| nut | Main"${PART}`],
    ['Price | Item', 'x | y', '"Price | Item" is not in it. Copy the words as read_file shows them; each cell of a table is an edit of its own'],
    ['Price now', 'x', '"Price now" is not in it. Copy the words as read_file shows them'],
    [shown[0], shown[0], '"| Item | Price |" and "| Item | Price |" are the same text in it. Marks such as ~~ and [^1] are how read_file shows what is no text'],
  ];
  for (const [old, now, why] of REFUSED) {
    const out = edit(table, [{ old_text: old, new_text: now }]);
    check(`4: ${old.split('\n').join(' / ')} to ${now || 'nothing'}: ${why.split('. ').slice(-1)[0]}`, out.error === `was not changed: ${why}` && !out.bytes, out.error ?? 'it was changed');
  }
  const DONE = [
    ['Before | after', 'Before | now', 'after', 'now'],
    ['Bolt \\| nut', 'Bolt \\| screw', 'Bolt | nut', 'Bolt | screw'],
    ['Main St 1<br>Berlin', 'Main St 2<br>Berlin', 'Main St 1', 'Main St 2'],
    ['one<br>two', 'one<br>three', 'one\ntwo', 'one\nthree'],
  ];
  for (const [old, now, from, to] of DONE) {
    const want = paragraphsOf(table).map((t) => t.replace(from, to));
    check(`4: the text of one cell as it is shown is found: ${old}`, same(both(table, [{ old_text: old, new_text: now }]), [words(want), words(want), words(paragraphsOf(table))]), both(table, [{ old_text: old, new_text: now }]));
  }

  // A whole row, which stands for its cells: one with a text that stands elsewhere too can be changed alone
  const others = (kind, text) => `<w:${kind} w:id="7" w:author="Ann"><w:r><w:${kind === 'del' ? 'delText' : 't'}>${text}</w:${kind === 'del' ? 'delText' : 't'}></w:r></w:${kind}>`;
  const cell = (inside, props = '') => `<w:tc>${props && `<w:tcPr>${props}</w:tcPr>`}${inside}</w:tc>`;
  const LINK = { rels: `<Relationship Id="rId9" Type="${R}/hyperlink" Target="https://e.example/a" TargetMode="External"/>` };
  const link = `<w:hyperlink r:id="rId9">${run('the list')}</w:hyperlink>`;
  const ROWS = [
    [cellOf('Item'), cellOf('Units'), cellOf('Price')],
    [cellOf('Bolt'), cellOf('5'), cellOf('5')],
    [cellOf('Nut'), cellOf('5'), cellOf('7')],
    [cellOf('Sum'), cell(para('', '<w:jc w:val="right"/><w:rPr><w:b/></w:rPr>')), cellOf('12')],
    [cellOf('Bolt'), cellOf('5'), cellOf('5')],
    [cellOf('Road 1', 'Berlin'), cell('<w:p><w:r><w:t>one</w:t><w:br/><w:t>two</w:t><w:br/><w:t>three</w:t></w:r></w:p>'), cellOf('a | b')],
    [cell(para(others('ins', 'Pin') + others('del', 'Pen'))), cell(para(run('4 ') + others('del', 'old ') + run('boxes'))), cellOf('5')],
    [cell(para(run('See ') + link + run(' of 2025'))), cell(para(run('5', '<w:strike/>') + run('6', '<w:color w:val="FF0000"/>'))), cellOf('5')],
    [cell(para(run('wide')), '<w:gridSpan w:val="2"/>'), cellOf('5')],
  ];
  const wide = docx(`${para(run('5'))}<w:tbl>${ROWS.map((r) => row(...r)).join('')}</w:tbl>${para(run('end'))}`, LINK);
  const read = (bytes) => work({ do: 'read', ext: 'docx', room: 90_000 }, [bytes]).text.split('\n').filter((l) => l.startsWith('|') && !l.includes('---'));
  const lines = read(wide);
  check('4: … a table with more in it', same(lines.slice(3), ['| Sum |  | 12 |', '| Bolt | 5 | 5 |', '| Road 1<br>Berlin | one<br>two<br>three | a \\| b |', '| {++Pin++}{--Pen--} | 4 {--old --}boxes | 5 |', '| See [the list](https://e.example/a) of 2025 | ~~5~~6 | 5 |', '| wide |  | 5 |']), lines);
  const CHANGED = [
    // [what, the rows it names, those that are to be there, how many cells differ, the rows that the document has then where they are others]
    ['one cell whose text is in many', '| Nut | 5 | 7 |', '| Nut | 6 | 7 |', 1],
    ['two cells, without the bars at the ends', 'Nut | 5 | 7', 'Nut | 6 | 8', 2, '| Nut | 6 | 8 |'],
    ['an empty cell is filled', '| Sum |  | 12 |', '| Sum | 10 | 12 |', 1],
    ['a cell is emptied', '| Nut | 5 | 7 |', '| Nut |  | 7 |', 1],
    ['a row that stands twice, with the one before it', '| Sum |  | 12 |\n| Bolt | 5 | 5 |', '| Sum |  | 12 |\n| Bolt | 5 | 9 |', 1],
    ['two rows with the line under the head', '| Item | Units | Price |\n| --- | --- | --- |\n| Bolt | 5 | 5 |', '| Item | Pieces | Price |\n| --- | --- | --- |\n| Bolt | 5 | 6 |', 2, '| Item | Pieces | Price |\n| Bolt | 5 | 6 |'],
    ['a row that stands twice, everywhere', '| Bolt | 5 | 5 |', '| Bolt | 5 | 6 |', 2, null, { all: true }],
    ['a line of a cell', lines[5], lines[5].replace('Berlin', 'Bonn').replace('two', 'zwei').replace('a \\| b', 'a \\| c'), 3],
    ['a line more in a cell', lines[5], lines[5].replace('Berlin', '2nd floor<br>Berlin').replace('three', 'three<br>four'), 2],
    ['a line less in a cell', lines[5], lines[5].replace('<br>Berlin', '').replace('one<br>two<br>', ''), 2],
    ['the middle line of a cell goes', lines[5], lines[5].replace('two<br>', ''), 1],
    ['all lines of a cell go', lines[5], '|  | one<br>two<br>three | a \\| b |', 1],
    ['beside what somebody else changed', lines[6], '| {++Pin++}{--Pen--} | 4 {--old --}boxes | 6 |', 1],
    ['in a cell where somebody else changed something', lines[6], '| Pin | 4 crates | 5 |', 1, '| {++Pin++}{--Pen--} | 4 {--old --}crates | 5 |'],
    ['beside a link and what is struck out', lines[7], lines[7].replace('2025', '2026').replace('| 5 |', '| 8 |'), 2],
    ['a merged cell', '| wide |  | 5 |', '| broad |  | 5 |', 1],
  ];
  for (const [what, old, now, places, then, more] of CHANGED) {
    const [from, to] = [old, then ?? now].map((t) => t.split('\n').filter((l) => !l.includes('---')).map((l) => (l.startsWith('|') ? l : `| ${l} |`)));
    let want = lines.join('\n');
    do want = want.replace(from.join('\n'), () => to.join('\n'));
    while (more?.all && want.includes(from.join('\n')));
    if (what.includes('one before it')) want = lines.with(4, to[1]).join('\n');
    const edits = [{ old_text: old, new_text: now, ...more }];
    const [plain, tracked] = [edit(wide, edits, false), edit(wide, edits)];
    const words2 = plain.bytes && tracked.bytes && [paragraphsOf(plain.bytes), paragraphsOf(tracked.bytes, { by: ME }), paragraphsOf(tracked.bytes, { by: ME, accept: false }), paragraphsOf(wide)].map(words);
    const good = words2 && read(plain.bytes).join('\n') === want && same(words2[0], words2[1]) && same(words2[2], words2[3]) && [plain.places, tracked.places].every((n) => n === places) && [plain.bytes, tracked.bytes].every((b) => same(thingsOf(b, { by: ME }), thingsOf(wide)));
    check(`4: a whole row: ${what}`, good, plain.error ?? tracked.error ?? { now: read(plain.bytes), want, places: [plain.places, tracked.places], words2 });
  }
  const filled = Zip.read(edit(wide, [{ old_text: '| Sum |  | 12 |', new_text: '| Sum | 10 | 12 |' }]).bytes).text('word/document.xml');
  check('4: … an empty cell gets the look that its paragraph has for new text', /<w:ins [^>]*><w:r><w:rPr><w:b\/><\/w:rPr><w:t[^>]*>10</.test(filled), /.{200}>10<.{40}/.exec(filled)?.[0]);
  const marks = Zip.read(edit(wide, [{ old_text: '| Nut | 5 | 7 |', new_text: '| Nut | 5 | 8 |' }]).bytes).text('word/document.xml');
  check('4: … a tracked change is only in the cell that differs', below(parse(marks), 'w:ins', 'w:del').filter((e) => e.attrs.some(([, v]) => v === ME)).length === 2);
  const NOT = [
    ['| Bolt | 5 | 5 |', '| Bolt | 5 | 6 |', '"| Bolt | 5 | 5 |" is a row that stands in it 2 times. Give the row before or after it too, the same in both texts, or set all'],
    ['| wide |  | 5 |', '| wide | x | 5 |', '"| wide |  | 5 |" has a merged cell. What is in it goes in the first of its cells, the others stay empty'],
    [lines[7], lines[7].replace('/a)', '/b)'), 'https://e.example/b is how read_file shows what is no text, and new_text has it where old_text does not. Ask the user to change that in Word'],
    [lines[6], '| {++Pin++}{--Pen--} | 4 {--old --}boxes | [^1] |', '[^1] is how read_file shows what is no text, and new_text has it where old_text does not. Ask the user to change that in Word'],
    [lines[7], lines[7].replace('~~5~~6', '~~5~~~~6~~'), 'new_text is plain text, so ~~ would stand in it. Nothing is struck out here; a tracked change shows the old words as taken out'],
  ];
  for (const [old, now, why] of NOT) {
    const out = edit(wide, [{ old_text: old, new_text: now }]);
    check(`4: … not made: ${why.slice(0, 90)}`, out.error?.replace(/\s+/g, ' ') === `was not changed: ${why}`.replace(/\s+/g, ' ') && !out.bytes, out.error ?? 'it was changed');
  }
  const locked = docx(`<w:tbl>${row(cellOf('a'), cell(`<w:sdt><w:sdtPr><w:alias w:val="Fee"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${para(run('5'))}</w:sdtContent></w:sdt>`))}</w:tbl>${para(run('x'))}`);
  check('4: … nor in a locked field', /is in the field "Fee", which is locked/.test(edit(locked, [{ old_text: '| a | 5 |', new_text: '| a | 6 |' }]).error));
  const linked = edit(docx(para(run('See ') + link + run(' here')), LINK), [{ old_text: 'See [the list](https://e.example/a) here', new_text: 'See [the list](https://e.example/b) there' }]);
  check('4: a link’s address is not said to be changed outside of a table either', /^was not changed: https:\/\/e\.example\/b is how read_file shows/.test(linked.error), linked.error ?? 'it was changed');

  // What a cell can have in it besides its words: the row is found, and the words change around it
  const listed = (n) => `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${n}"/></w:numPr>`;
  const levels = (n, fmt, text) => `<w:abstractNum w:abstractNumId="${n}"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl></w:abstractNum>`;
  const LISTS = {
    rels: `<Relationship Id="rId8" Type="${R}/numbering" Target="numbering.xml"/><Relationship Id="rId5" Type="${R}/image" Target="media/a.png"/>`,
    parts: { 'word/numbering.xml': `<w:numbering xmlns:w="${W}">${levels(0, 'decimal', '%1.')}${levels(1, 'bullet', '•')}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`, 'word/media/a.png': 'x' },
  };
  const editor = (kind, text, who) => others(kind, text).replace('"Ann"', `"${who}"`);
  const boxed = (inside) => `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>${inside}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const five = cellOf('5');
  const MORE = 'has more in it than lines of text';
  const INSIDE = [
    // [what, the first cell; the second one has 5 in it, what is typed for what, why it is refused]
    ['a list with numbers', cell(para(run('a'), listed(1)) + para(run('b'), listed(1))), [['2. b', '2. c']], [['5', '6']], [['2. b', '3. b'], '"2." is the number of a line in a list'], [['2. b', '2. b<br>3. c'], MORE]],
    ['a list with points', cell(para(run('a'), listed(2)) + para(run('b'), listed(2))), [['- b', '- b<br>- c']], [['- a<br>', '']], [['5', '']]],
    ['a table', cell(`<w:tbl>${row(cellOf('in'), cellOf('7'))}</w:tbl>${para('')}`), [['5', '6']], [['in', 'out'], MORE]],
    ['a text box', cell(para(run('t') + boxed(para(run('boxed'))))), [['5', '6']], [['boxed', 'new']], [['boxed', 'boxed<br>more'], MORE]],
    ['changes of two people', cell(para(editor('ins', 'Pin', 'Lee, Ann (Legal)') + editor('del', 'Pen', 'Ben') + run(' x'))), [['5', '6']], [['Pin', 'Pan']], [['Pen', 'Pan'], '{--Pan--} is how read_file shows what is no text']],
    ['marks that somebody typed', cellOf('{++x++} [^1] ~~y~~'), [['5', '6']], [['x', 'z']]],
    ['a line that somebody deleted', cell(para(others('del', 'gone')) + para(run('b'))), [['b |', 'c |']], [['5', '6']]],
    ['a picture', cell(para('<w:r><w:drawing><wp:inline><wp:docPr id="1" name="x" descr="A bolt"/><a:blip r:embed="rId5"/></wp:inline></w:drawing></w:r>')), [['5', '6']], [['bolt]', 'bolt]Bolt'], 'is no text ([image 1: A bolt]), so words cannot be put beside it here']],
    ['spaces and a tab', cell(para('<w:r><w:t xml:space="preserve"> a  b</w:t><w:tab/><w:t xml:space="preserve">c </w:t></w:r>')), [['a  b', 'a  d']]],
    ['a content control around it', `<w:sdt><w:sdtContent>${cellOf('a')}</w:sdtContent></w:sdt>`, [['| a', '| b']]],
    ['<br> that somebody typed', cellOf('a &lt;br> b'), [['5', '6']], [['a', 'c'], MORE]],
    ['<br> alone that somebody typed', `${cellOf('&lt;br>')}${five}</w:tr><w:tr>${cellOf('')}`, [['5', '6']]],
  ];
  const top = (bytes) => work({ do: 'read', ext: 'docx', room: 90_000 }, [bytes]).text.split('\n').find((l) => l.startsWith('|'));
  for (const [what, first, ...tries] of INSIDE) {
    const bytes = docx(`<w:tbl>${row(first, five)}</w:tbl>${para(run('5'))}`, LISTS);
    const line = top(bytes);
    for (const [[from, to], why] of tries) {
      const next = from === '5' ? line.replace(/5 \|$/, `${to} |`) : line.replace(from, () => to);
      const edits = [{ old_text: line, new_text: next }];
      const [plain, tracked] = [edit(bytes, edits, false), edit(bytes, edits)];
      const good = why ? plain.error?.includes(why) && plain.error === tracked.error : plain.bytes && tracked.bytes && top(plain.bytes) === next && same(words(paragraphsOf(tracked.bytes, { by: ME })), words(paragraphsOf(plain.bytes))) && same(words(paragraphsOf(tracked.bytes, { by: ME, accept: false })), words(paragraphsOf(bytes)));
      check(`4: a cell with ${what}: ${from} to ${to || 'nothing'} is ${why ? 'refused' : 'done'}`, good && next !== line, [line, next, plain.error ?? top(plain.bytes), tracked.error]);
    }
  }

  // Tables made at random: a row as read_file shows it, with other words in some cells, gives that row and leaves the others
  const wrong = [];
  let [made, twice, typed] = [0, 0, 0];
  let state = 5;
  const upTo = (n) => (state = (state * 48271) % 2147483647) % n;
  const one = (list) => list[upTo(list.length)];
  const some = () => one(['5', '5', '7', 'x', 'and so on', 'a | b', 'A & B', '<br>', '- y', 'Ann’s', '\\']);
  const safe = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  for (let i = 0; i < 500; i++) {
    const columns = 2 + upTo(3);
    const tableOf = () => {
      const made = Array.from({ length: 2 + upTo(4) }, () => {
        const cells = [];
        for (let c = 0; c < columns; c++) {
          const kind = upTo(12);
          if (kind === 0) cells.push(cell(para('')));
          else if (kind === 1) cells.push(cellOf(safe(some()), safe(some())));
          else if (kind === 2) cells.push(cell(para(`<w:r><w:t>${safe(some())}</w:t><w:br/><w:t>${safe(some())}</w:t></w:r>`)));
          else if (kind === 3) cells.push(cell(para(run('5') + others(one(['ins', 'del']), 'z') + run(safe(some())))));
          else if (kind === 4) cells.push(cell(para(run('9', '<w:strike/>') + run('5'))));
          else if (kind === 5 && c < columns - 1) c += cells.push(cell(para(run('w')), '<w:gridSpan w:val="2"/>')) && 1;
          else if (kind === 6) cells.push(cell(para(run('m')), '<w:vMerge/>'));
          else cells.push(cellOf(safe(some())));
        }
        return row(...cells);
      });
      if (!upTo(3)) made.push(one(made));
      return `<w:tbl>${made.join('')}</w:tbl>`;
    };
    const inside = `${para(run('5'))}${tableOf()}${para(run('x'))}${tableOf()}`;
    const bytes = Object.assign(docx(inside), { typed: inside.includes('&lt;br>') });
    const before = read(bytes);
    const at = upTo(before.length);
    const split = (l) => l.slice(2, -2).split(' | ');
    const cells = split(before[at]);
    const next = cells.map((c) => (/[{~]|^w?$/.test(c) || upTo(2) ? c : Array.from({ length: upTo(4) }, () => one(['5', '6', 'new', 'a \\| b', ...c.split('<br>')])).join('<br>')));
    if (same(cells, next)) continue;
    const bare = (l) => l.replace(/\{--.*?--\}|\{\+\+|\+\+\}|~~|(?<=\| )- |(?<=<br>)- /g, '');
    const often = before.filter((l) => bare(l) === bare(before[at])).length;
    const edits = [{ old_text: before[at], new_text: `| ${next.join(' | ')} |` }];
    const [plain, tracked] = [edit(bytes, edits, false), edit(bytes, edits)];
    if (often > 1) {
      twice++;
      if (!/stands in it \d+ times/.test(plain.error) || !/stands in it \d+ times/.test(tracked.error)) wrong.push([i, 'stands more than once', edits, plain.error, before]);
      continue;
    }
    made++;
    // (<br> that somebody typed looks like the end of a line: the row is found, and that cell is not changed)
    if (/has more in it than lines of text \([^)]*<br>/.test(plain.error) && plain.error === tracked.error && bytes.typed) typed++;
    else if (plain.error || tracked.error) wrong.push([i, plain.error ?? tracked.error, edits, before]);
    else if (!same(read(plain.bytes), before.with(at, edits[0].new_text))) wrong.push([i, 'another text', edits, read(plain.bytes)]);
    else if (!same(words(paragraphsOf(tracked.bytes, { by: ME })), words(paragraphsOf(plain.bytes))) || !same(words(paragraphsOf(tracked.bytes, { by: ME, accept: false })), words(paragraphsOf(bytes)))) wrong.push([i, 'tracked in another way', edits, paragraphsOf(tracked.bytes, { by: ME })]);
    else if (![plain, tracked].every((o) => same(thingsOf(o.bytes, { by: ME }), thingsOf(bytes)))) wrong.push([i, 'something else is gone', edits]);
  }
  check(`4: ${made} rows made at random are changed in the cells that differ, and in no other (${twice} stand more than once)`, made > 100 && twice > 20 && typed > 5 && !wrong.length, [made, twice, typed, wrong.length, ...wrong.slice(0, 4)]);
}

// ---- 4. Fields that Word works out itself ----
{
  const char = (type, more = '') => `<w:fldChar w:fldCharType="${type}"${more}/>`;
  const code = (s) => `<w:instrText xml:space="preserve"> ${s} </w:instrText>`;
  const r = (inside) => `<w:r>${inside}</w:r>`;
  const field = (what, result, more = '') => `${r(char('begin', more))}${r(code(what))}${r(char('separate'))}${result}${r(char('end'))}`;
  const simple = (what, result) => `<w:fldSimple w:instr=" ${what} ">${result}</w:fldSimple>`;
  const boxOf = (inside) => `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>${inside}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const today = para(run('Today is ') + field('DATE \\@ "d MMMM"', run('3 ') + run('March')) + run(' and so on'));
  const links = (inside) => field('HYPERLINK \\l "a"', inside);
  const CASES = [
    // [what, the document, old, new, the fields that are named]
    ['a date', today, '3 March', '4 March', 'DATE'],
    ['… taken out with the words around it', today, 'Today is 3 March and so on', 'Now', 'DATE'],
    ['… named with a word beside it that changes', today, 'Today is 3 March', 'It is 3 March', ''],
    ['… and the words behind it', today, '3 March and', '3 March or', ''],
    ['a sum in a table', `<w:tbl><w:tr><w:tc>${para(field('=SUM(ABOVE) \\# "0.00"', run('30.00')))}</w:tc></w:tr></w:tbl>`, '30.00', '35.00', '=SUM(ABOVE)'],
    ['a short field', para(run('Page ') + simple('PAGE \\* MERGEFORMAT', run('2'))), 'Page 2', 'Page 3', 'PAGE'],
['one in another', para(`${r(char('begin'))}${r(code('IF'))}${field('MERGEFIELD Sex', run('f'))}${r(code('= "f" "Ms" "Mr"'))}${r(char('separate'))}${run('Ms')}${r(char('end'))}${run(' Lee')}`), 'Ms Lee', 'Mrs Lee', 'IF'],
    ['a table of contents, its second line', para(`${r(char('begin'))}${r(code('TOC \\o "1-3"'))}${r(char('separate'))}${links(run('Scope') + run(' ') + field('PAGEREF _1', run('1')))}`) + para(links(run('Price') + run(' ') + field('PAGEREF _2', run('2')))) + para(r(char('end'))) + para(run('Scope of it')), 'Price', 'Prices', 'TOC'],
    ['… and the text behind it', para(field('TOC', run('Scope'))) + para(run('Price')), 'Price', 'Prices', ''],
    ['a link', para(run('See ') + links(run('the page'))), 'the page', 'our page', ''],
    ['… and the number of a page in one', para(links(run('Scope ') + field('PAGEREF _1', run('1')))), 'Scope 1', 'Scope 2', 'PAGEREF'],
    ['a box of a form to write in', para(field('FORMTEXT', run('Ann'))), 'Ann', 'Bo', ''],
    ['one that is locked', para(field('DATE', run('3 March'), ' w:fldLock="1"')), '3 March', '4 March', ''],
    ['a text box in one', para(field('SHAPE', boxOf(para(run('in the box'))))), 'in the box', 'in a box', ''],
    ['one that somebody deleted', para(`<w:del w:id="5" w:author="Berta">${field('DATE', '<w:r><w:delText>3 March</w:delText></w:r>').replaceAll('instrText', 'delInstrText')}</w:del>${run('4 March')}`), '4 March', '5 March', ''],
    ['one whose end is missing, in another part', para(run('x')), 'Draft', 'Final', '', { parts: { 'word/header1.xml': `<w:hdr xmlns:w="${W}">${para(run('Draft'))}</w:hdr>`, 'word/header2.xml': `<w:hdr xmlns:w="${W}">${para(r(char('begin')) + r(code('PAGE')) + r(char('separate')) + run('1'))}</w:hdr>` }, rels: `<Relationship Id="rId1" Type="${R}/header" Target="header2.xml"/><Relationship Id="rId2" Type="${R}/header" Target="header1.xml"/>` }],
    ['all of it in one run', para(r(`<w:t>At </w:t>${char('begin')}${code('TIME')}${char('separate')}<w:t>10:00</w:t>${char('end')}<w:t> sharp</w:t>`)), '10:00', '11:00', 'TIME'],
    ['… and the words in the same run', para(r(`<w:t>At </w:t>${char('begin')}${code('TIME')}${char('separate')}<w:t>10:00</w:t>${char('end')}<w:t> sharp</w:t>`)), '10:00 sharp', '10:00 about', ''],
    ['one that an add-in fills', para(field('ADDIN ZOTERO_ITEM {&quot;a&quot;:1}', run('(Lee 2020)'))), 'Lee 2020', 'Lee 2021', 'ADDIN'],
  ];
  for (const [what, body, old, now, named, more] of CASES) {
    const outs = [true, false].map((track) => edit(docx(body, more), [{ old_text: old, new_text: now }], track));
    const by = named === 'ADDIN' ? 'an add-in of Word fills' : 'Word works out itself';
    const says = (o) => (named ? o.notes?.length === 1 && o.notes[0].startsWith(`The change is in a field that ${by} (${named}), and is gone `) && /⌘⇧F9/.test(o.notes[0]) : same(o.notes, []));
    check(`4: a change in a field: ${what}: ${named || 'nothing to say'}`, outs.every(says), outs.map((o) => o.error ?? o.notes));
  }
  const two = edit(docx(today + para(run('on ') + simple('CREATEDATE', run('3 March'))) + para(field('DATE', run('3 March')))), [{ old_text: '3 March', new_text: '4 March', all: true }]);
  check('4: several fields are named in one line', two.notes?.length === 2 && two.notes[0].startsWith('Changes are in fields that Word works out itself (DATE, CREATEDATE), and are gone '), two.notes ?? two.error);

  // What is written right behind a field is behind it, not in it, and what is written before it before
  const place = (body, old, now, track) => {
    const out = edit(docx(body), [{ old_text: old, new_text: now }], track);
    if (out.error) return out.error;
    let deep = 0;
    const where = [];
    const go = (el) => {
      for (const k of els(el)) {
        if (k.tag === 'w:fldChar') deep += { begin: 1, end: -1 }[k.attrs.find(([n]) => n === 'w:fldCharType')[1]] ?? 0;
        if (k.tag === 'w:t') where.push(`${k.kids.join('')}${deep ? '!' : ''}`);
        deep += k.tag === 'w:fldSimple' ? 1 : 0;
        go(k);
        deep -= k.tag === 'w:fldSimple' ? 1 : 0;
      }
    };
    go(parse(Zip.read(out.bytes).text('word/document.xml')));
    return [...where, ...out.notes.map(() => 'told')].join('|');
  };
  for (const track of [true, false]) {
    const t = track ? ', tracked' : '';
    const fields = [field('PAGE', run('30')), simple('PAGE', run('30')), field('PAGE', run('30')).replace(/<\/w:r><w:r>/g, '')];
    const got = fields.flatMap((f) => [place(para(run('Total ') + f), 'Total 30', 'Total 30 euros', track), place(para(run('Total ') + f + run('.')), 'Total 30.', 'Total 30 euros.', track), place(para(run('Total ') + f), 'Total 30', 'Total of 30', track), place(para(f), '30', 'Page 30', track)]);
    const want = ['Total |30!| euros', 'Total |30!| euros|.', 'Total |of |30!', 'Page |30!'];
    check(`4: words right behind a field are behind it, and those before it before${t}`, same(got, [...want, ...want, ...want]), got);
  }
}

// ---- 5. The check behind it: a change that would touch anything else is not made ----
{
  const { whatItSays, firstOther, sameThings } = dist('office/docx-check.js');
  const root = (inside) => parse(`<w:document xmlns:w="${W}"><w:body>${inside}</w:body></w:document>`);
  const said = (inside, ...how) => whatItSays([root(inside)], ...how);
  const start = `${para(run('one two'))}${para(`${run('three')}<w:r><w:br w:type="page"/></w:r><w:del w:id="3" w:author="Berta"><w:r><w:delText>four</w:delText></w:r></w:del>`)}`;
  const other = (inside) => firstOther(said(start).words, said(inside).words);
  check('5: it sees a word that is another one, one that moved, a paragraph too few', other(start.replace('two', 'too')) === 'one two' && other(start.replace('one two', 'one').replace('three', 'two three')) === 'one two' && other(start.replace(/<\/w:p><w:p>/, '')) === 'one two' && other(start) === null);
  check('5: … an empty paragraph and a space at an end are none', other(start.replace('one two', 'one two ').replace('</w:p>', '</w:p><w:p/>')) === null);
  const things = (inside) => sameThings(said(start), said(inside));
  check('5: … a page break that is gone, and what somebody else deleted', things(start) && !things(start.replace('<w:br w:type="page"/>', '')) && !things(start.replace('four', 'fo')), said(start).taken);
  const mine = para(`<w:del w:id="7"><w:r><w:delText>old</w:delText><w:footnoteReference w:id="2"/></w:r></w:del><w:ins w:id="8">${run('new')}</w:ins>`);
  check('5: … and tracked changes as they are accepted and rejected', same([said(mine, { from: 7, to: 9 }).words, said(mine, { from: 7, to: 9 }, true).words], [['new'], ['old']]) && said(mine, { from: 7, to: 9 }).things.size === 0 && said(mine, { from: 7, to: 9 }, true).things.size === 1);
  // (a field is worked out again as a whole, so half of one is no field)
  const simple = docx(para(`<w:fldSimple w:instr=" AUTHOR ">${run('Anna Smith')}</w:fldSimple>${run(' wrote it')}`));
  const out = edit(simple, [{ old_text: 'Anna ', new_text: 'Anna\n' }]);
  check('5: nothing is written then, and the answer says so', /^was not changed: .* would have been changed or lost with it\. Change fewer words/.test(out.error) && !out.bytes, out);
}

// ---- 6. Made-up documents, made-up changes ----
{
  let state = 0;
  const next = () => {
    // (mulberry32: the same documents on every computer)
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n) => Math.floor(next() * n);
  const one = (list) => list[upTo(list.length)];
  const maybe = (p) => next() < p;
  const WORDS = ['the', 'fee', 'is', '5,000', 'euros', 'Anna', 'Müller’s', 'a', 'and', 'of', 'net-30', 'days', 'x', '“due”', 'Straße', 'A&amp;B', '&lt;tag&gt;', 'GmbH', '1.5', 'and'];
  const plain = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const looks = ['', '', '<w:b/>', '<w:i/><w:sz w:val="28"/>', '<w:color w:val="FF0000"/>'];
  const PARAGRAPH = '\u2029';
  let id = 0;

  /** The ends of marks that have begun */
  let ends = [];

  /** A paragraph: its XML, and the text that can be read in it */
  const paragraph = (depth = 0) => {
    let text = '';
    let xml = '';
    /** Runs with some words, each cut somewhere: "the f" "ee" */
    const runs = (n, gone = false) => {
      let s = '';
      for (let i = 0; i < n; i++) {
        const word = one(WORDS) + one([' ', ' ', '; ', ', ', '']);
        const safe = plain(word);
        const cut = upTo(safe.length + 1);
        const xmlOf = (p) => p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const t = (p) => (p ? `<w:${gone ? 'delText' : 't'} xml:space="preserve">${xmlOf(p)}</w:${gone ? 'delText' : 't'}>` : '');
        const [a, b] = [safe.slice(0, cut), safe.slice(cut)];
        const [mark, sign] = one([['', ''], ['', ''], ['', ''], ['<w:tab/>', '\t'], ['<w:br/>', '\n'], ['<w:noBreakHyphen/>', '-'], ['<w:softHyphen/>', ''], [`<w:${one(['footnoteReference', 'commentReference'])} w:id="${++id}"/>`, ''], [`<w:drawing name="${++id}"/>`, ''], [one(['<w:br w:type="page"/>', '<w:sym w:font="Wingdings" w:char="F0FE"/>', '<w:lastRenderedPageBreak/>']), '']]);
        const look = one(looks);
        const open = `<w:r>${look && `<w:rPr>${look}</w:rPr>`}`;
        s += maybe(0.5) ? `${open}${t(a)}${mark}</w:r>${open}${t(b)}</w:r>` : `${open}${t(a)}${mark}${t(b)}</w:r>`;
        if (!gone) text += a + sign + b;
      }
      return s;
    };
    /** Marks between the runs, which begin in one paragraph and may end in another */
    const between = () => {
      if (!maybe(0.25)) return '';
      const name = one(['bookmark', 'commentRange']);
      if (maybe(0.5)) {
        ends.push(`<w:${name}End w:id="${++id}"/>`);
        return `<w:${name}Start w:id="${id}"${name === 'bookmark' ? ` w:name="b${id}"` : ''}/>`;
      }
      return ends.pop() ?? '';
    };
    const other = (name) => `<w:${name} w:id="${++id}" w:author="${one(['Berta', 'Carl'])}" w:date="2026-01-02T03:04:05Z">`;
    for (let i = 1 + upTo(4); i > 0; i--) {
      const n = 1 + upTo(4);
      const kind = upTo(11);
      xml += between();
      if (kind < 5) xml += runs(n);
      else if (kind === 5) xml += `<w:hyperlink w:anchor="there">${runs(n)}</w:hyperlink>`;
      else if (kind === 6) xml += `${other('ins')}${runs(n)}</w:ins>`;
      else if (kind === 7) xml += `${other('del')}${runs(n, true)}</w:del>`;
      else if (kind === 8) xml += `<w:smartTag w:element="place">${runs(n)}</w:smartTag>`;
      else if (kind === 9) xml += `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> DATE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${runs(n)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
      else xml += `<w:sdt><w:sdtPr><w:alias w:val="field"/></w:sdtPr><w:sdtContent>${runs(n)}</w:sdtContent></w:sdt>`;
    }
    const props = `${one(['', '', '<w:pStyle w:val="Heading1"/>', '<w:jc w:val="center"/>', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'])}${maybe(0.1) ? `<w:rPr>${other('ins')}</w:ins></w:rPr>` : ''}`;
    return { xml: `<w:p>${props && `<w:pPr>${props}</w:pPr>`}${xml}</w:p>`, texts: [text] };
  };
  const some = (n, depth) => Array.from({ length: n }, () => paragraph(depth));
  const join = (list) => ({ xml: list.map((p) => p.xml).join(''), texts: list.flatMap((p) => p.texts) });
  const document = () => {
    const list = Array.from({ length: 2 + upTo(5) }, () => {
      if (maybe(0.75)) return paragraph();
      if (maybe(0.3)) {
        const inside = join(some(1 + upTo(2), 1));
        return { xml: `<w:sdt><w:sdtContent>${inside.xml}</w:sdtContent></w:sdt>`, texts: inside.texts };
      }
      const cells = [join(some(1 + upTo(2), 1)), join(some(1, 1))];
      return { xml: `<w:tbl><w:tblPr/><w:tr>${cells.map((c) => `<w:tc><w:tcPr/>${c.xml}</w:tc>`).join('')}</w:tr></w:tbl>`, texts: cells.flatMap((c) => c.texts) };
    });
    return join(list);
  };

  const signs = (s) => s.replace(/[’]/g, "'").replace(/[“”]/g, '"');
  /** What stands in the fields that Word works out, once all is accepted; a paragraph that begins in one is a line */
  const inFields = (bytes) => {
    let [out, deep] = ['', 0];
    const go = (el) => {
      for (const k of els(el)) {
        if (k.tag === 'w:del') continue;
        if (k.tag === 'w:p' && deep) out += PARAGRAPH;
        if (k.tag === 'w:fldChar') deep += { begin: 1, end: -1 }[k.attrs[0][1]] ?? 0;
        if (k.tag === 'w:fldChar') out += '|';
        else if (deep && k.tag === 'w:t') out += k.kids.join('');
        else if (deep && /^w:(tab|br|noBreakHyphen)$/.test(k.tag) && !k.attrs.length) out += '-';
        go(k);
      }
    };
    go(parse(Zip.read(bytes).text('word/document.xml')));
    return out;
  };
  const count = (texts, s) => texts.reduce((n, t) => n + signs(t).split(signs(s)).length - 1, 0);
  const changed = (texts, old, now) => texts.flatMap((t) => signs(t).split(signs(old)).join(signs(now)).split(PARAGRAPH));
  const [firstSeed, many] = [Number(process.argv[3] ?? 1), Number(process.argv[4] ?? 600)];
  const wrong = [];
  let made = 0;
  let refused = 0;
  let inField = 0;
  for (let seed = firstSeed; seed < firstSeed + many; seed++) {
    state = seed * 7919;
    ends = [];
    const doc = document();
    const edits = [];
    let want = doc.texts;
    for (let i = 1 + upTo(3); i > 0; i--) {
      const text = one(want);
      const from = upTo(text.length);
      const all = maybe(0.4);
      const old = !all && maybe(0.1) ? text.trim() : all && maybe(0.7) ? one(['; ', ', ', 'and', ' ', 'the ', 'a']) : text.slice(from, from + 1 + upTo(maybe(0.2) ? 200 : 25));
      // (a space at the end of a paragraph may stand at another end after a change, where the test does not look for it)
      if ((edits.length || !all) && old !== old.trim()) continue;
      if (!old || !count(want, old) || (count(want, old) > 1 && !all)) continue;
      const cut = upTo(old.length);
      const now = one([
        () => '',
        () => one(WORDS.slice(0, 10)),
        () => `${old} more`,
        // (a line break that is in both texts stays the one in the paragraph; any other line is a paragraph)
        ...(old.includes('\n') ? [] : [() => `${one(WORDS.slice(0, 10))}${PARAGRAPH}`, () => PARAGRAPH, () => `one${PARAGRAPH}two ${one(WORDS.slice(0, 5))}${PARAGRAPH}three`, () => old.slice(0, cut) + one(['', 'new ', PARAGRAPH]) + old.slice(cut)]),
      ])();
      if (now === old) continue;
      edits.push({ old_text: old, new_text: now.replaceAll(PARAGRAPH, '\n'), ...(all ? { all } : {}) });
      want = changed(want, old, now);
    }
    if (!edits.length) continue;
    made++;
    // (every third one with line breaks between its tags, as some programs write it)
    const bytes = docx(seed % 3 ? doc.xml : doc.xml.replace(/(<\/?w:(?:p|pPr|r|tbl|tr|tc|del|ins|hyperlink)(?: [^>]*)?>)(?=<)/g, '$1\n  '));
    // (SHOW=1 prints the documents)
    if (process.env.SHOW) console.log(doc.xml.replace(/<w:p>/g, "\n<w:p>"), JSON.stringify(doc.texts), JSON.stringify(edits));
    const start = words(doc.texts);
    const target = words(want.map(signs));
    if (!same(words(paragraphsOf(bytes)), start)) wrong.push({ seed, why: 'the test reads its own document wrong' });
    const out = both(bytes, edits);
    const things = thingsOf(bytes);
    if (typeof out[0] === 'string' || typeof out[1] === 'string') {
      refused++;
      wrong.push({ seed, edits, out });
      continue;
    }
    const [plainly, accepted, rejected] = [out[0].map(signs), out[1].map(signs), out[2]];
    if (!same(plainly, target) || !same(accepted, target)) wrong.push({ seed, edits, target, plainly, accepted });
    else if (!same(rejected, start)) wrong.push({ seed, edits, start, rejected });
    const { bytes: tracked, notes } = edit(bytes, edits);
    // (a change that another one takes back is told all the same, and a paragraph that begins before a field's last space)
    const told = notes.some((n) => n.includes('Word works out itself (DATE)'));
    if (told !== (inFields(bytes) !== inFields(tracked)) && !(told && (edits.length > 1 || edits[0].new_text.endsWith('\n')))) wrong.push({ seed, edits, notes, before: inFields(bytes), after: inFields(tracked) });
    if (told) inField++;
    for (const now of [thingsOf(edit(bytes, edits, false).bytes), thingsOf(tracked, { by: ME }), thingsOf(tracked, { by: ME, accept: false })]) if (!same(now, things)) wrong.push({ seed, edits, things, now });
  }
  check(`6: ${made} made-up changes of made-up documents: the words are what each asked for, accepted the new ones, rejected the old ones, all else is there, and a change in a field is told (${inField})`, made > many / 2 && !wrong.length && (inField || many < 100), { wrong: wrong.length, refused });
  // (one of them alone: node test/office-edit.js . <seed> 1)
  for (const w of wrong.slice(0, 5)) console.log(JSON.stringify(w, null, 1));
}
done();
