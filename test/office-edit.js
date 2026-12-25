// A change to a Word document (src/main/office/docx-edit.ts) touches the words that were named and no other: each case that
// went wrong once, then a few hundred made-up documents with made-up changes, tracked and not. What must come out is known
// from how a document was made; tracked changes give the new text when they are accepted and the old one when rejected.
// Run: npm run build && node test/office-edit.js [folder] [first seed] [how many]
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { work } = dist('office/child.js');
const { Zip } = dist('office/zip.js');
const { parse, els, below } = dist('office/xml.js');
const { docx, paragraphsOf, thingsOf, W } = require('./support/docx.js')(dist);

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

// ---- 1. The check behind it: a change that would touch anything else is not made ----
{
  const { whatItSays, firstOther, sameThings } = dist('office/docx-check.js');
  const root = (inside) => parse(`<w:document xmlns:w="${W}"><w:body>${inside}</w:body></w:document>`);
  const said = (inside, ...how) => whatItSays([root(inside)], ...how);
  const start = `${para(run('one two'))}${para(`${run('three')}<w:r><w:br w:type="page"/></w:r><w:del w:id="3" w:author="Berta"><w:r><w:delText>four</w:delText></w:r></w:del>`)}`;
  const other = (inside) => firstOther(said(start).words, said(inside).words);
  check('1: it sees a word that is another one, one that moved, a paragraph too few', other(start.replace('two', 'too')) === 'one two' && other(start.replace('one two', 'one').replace('three', 'two three')) === 'one two' && other(start.replace(/<\/w:p><w:p>/, '')) === 'one two' && other(start) === null);
  check('1: … an empty paragraph and a space at an end are none', other(start.replace('one two', 'one two ').replace('</w:p>', '</w:p><w:p/>')) === null);
  const things = (inside) => sameThings(said(start), said(inside));
  check('1: … a page break that is gone, and what somebody else deleted', things(start) && !things(start.replace('<w:br w:type="page"/>', '')) && !things(start.replace('four', 'fo')), said(start).taken);
  const mine = para(`<w:del w:id="7"><w:r><w:delText>old</w:delText><w:footnoteReference w:id="2"/></w:r></w:del><w:ins w:id="8">${run('new')}</w:ins>`);
  check('1: … and tracked changes as they are accepted and rejected', same([said(mine, { from: 7, to: 9 }).words, said(mine, { from: 7, to: 9 }, true).words], [['new'], ['old']]) && said(mine, { from: 7, to: 9 }).things.size === 0 && said(mine, { from: 7, to: 9 }, true).things.size === 1);
  // (a field is worked out again as a whole, so half of one is no field)
  const field = docx(para(`<w:fldSimple w:instr=" AUTHOR ">${run('Anna Smith')}</w:fldSimple>${run(' wrote it')}`));
  const out = edit(field, [{ old_text: 'Anna ', new_text: 'Anna\n' }]);
  check('1: nothing is written then, and the answer says so', /^was not changed: .* would have been changed or lost with it\. Change fewer words/.test(out.error) && !out.bytes, out);
}

// ---- 3. Made-up documents, made-up changes ----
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
      const kind = upTo(10);
      xml += between();
      if (kind < 5) xml += runs(n);
      else if (kind === 5) xml += `<w:hyperlink w:anchor="there">${runs(n)}</w:hyperlink>`;
      else if (kind === 6) xml += `${other('ins')}${runs(n)}</w:ins>`;
      else if (kind === 7) xml += `${other('del')}${runs(n, true)}</w:del>`;
      else if (kind === 8) xml += `<w:smartTag w:element="place">${runs(n)}</w:smartTag>`;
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
  const count = (texts, s) => texts.reduce((n, t) => n + signs(t).split(signs(s)).length - 1, 0);
  const changed = (texts, old, now) => texts.flatMap((t) => signs(t).split(signs(old)).join(signs(now)).split(PARAGRAPH));
  const [firstSeed, many] = [Number(process.argv[3] ?? 1), Number(process.argv[4] ?? 600)];
  const wrong = [];
  let made = 0;
  let refused = 0;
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
    const tracked = edit(bytes, edits).bytes;
    for (const now of [thingsOf(edit(bytes, edits, false).bytes), thingsOf(tracked, { by: ME }), thingsOf(tracked, { by: ME, accept: false })]) if (!same(now, things)) wrong.push({ seed, edits, things, now });
  }
  check(`3: ${made} made-up changes of made-up documents: the words are what each asked for, accepted the new ones, rejected the old ones, and all else is there`, made > many / 2 && !wrong.length, { wrong: wrong.length, refused });
  // (one of them alone: node test/office-edit.js . <seed> 1)
  for (const w of wrong.slice(0, 5)) console.log(JSON.stringify(w, null, 1));
}
done();
