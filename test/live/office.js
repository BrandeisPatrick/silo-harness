// Live check of Word, Excel and PDF files in the real window, with the mock model: the row of a document that is read, the
// cards that ask before one is written or changed, the PDF the app itself prints, the card in the chat that opens a
// preview in the Browser pane, and the Diff pane with the text that changed. Screenshots light and dark.
// Run: npm run build && node test/live/office.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, evalAt, sleep } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const LETTER = '# Offer for Northwind\n\nThank you for your request of **4 March**. We can deliver:\n\n| Item | Units | Price |\n|---|--:|--:|\n| Bolt M8 | 1,200 | 150.00 |\n| Nut M8 | 1,200 | 38.40 |\n\n1. Delivery within 30 days\n2. Payment within 14 days[^1]\n\n[^1]: From the day of the invoice.\n';

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-office-')));
  const at = (name) => path.join(project, name);
  // With one more paragraph: a name with brackets, a line break in a change, and marks that somebody typed
  const { Zip } = require('../../dist/main/office/zip.js');
  const agreement = Zip.read(fs.readFileSync(path.join(__dirname, '../fixtures/office/pandoc.docx')));
  const hard = '<w:p><w:r><w:t xml:space="preserve">Send {++two++} copies to </w:t></w:r><w:ins w:id="90" w:author="Lee, Ann (Legal)" w:date="2026-03-04T10:00:00Z"><w:r><w:t>Main St 1</w:t><w:br/><w:t>10115 Berlin</w:t></w:r></w:ins></w:p>';
  agreement.set('word/document.xml', agreement.text('word/document.xml').replace(/<w:p>(?:(?!<\/w:p>)[^])*The price is/, (p) => hard + p));
  fs.writeFileSync(at('supply-agreement.docx'), agreement.bytes());
  const app = await launch({ mode: 'ask', mock: true, project, size: { width: 1440, height: 1000 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean), config: { toolActivity: 'all' } });
  const ev = (x) => app.evaluate(x);
  const card = () => ev(`[...document.querySelectorAll('.approval:not(.decided)')].pop()?.innerText ?? ''`);
  const asked = (what) => app.waitFor(`[...document.querySelectorAll('.approval:not(.decided)')].some((c) => c.innerText.includes(${js(what)}))`, 20_000, `the card of ${what}`);
  /** What the page in the Browser pane says */
  const page = async (what) => {
    for (let i = 0; i < 40; i++) {
      const t = (await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json()).find((x) => x.url.startsWith('artifact://') && x.url.includes(what));
      const text = t && (await evalAt(t.webSocketDebuggerUrl, `document.readyState === 'complete' ? document.body.innerText : ''`).catch(() => ''));
      if (text) {
        await sleep(400); // the window brings its Browser tab to the front once the page has loaded
        return { text };
      }
      await sleep(250);
    }
    return { text: '' };
  };
  try {
    app.mock.state.replies.push(
      { content: '', toolCalls: [{ id: 'o1', name: 'read_file', args: { path: 'supply-agreement.docx' } }, { id: 'o2', name: 'load_tools', args: { groups: ['documents'] } }] },
      { content: '', toolCalls: [{ id: 'o3', name: 'edit_document', args: { path: 'supply-agreement.docx', edits: [{ old_text: 'within 30 days', new_text: 'within 45 days' }, { old_text: 'Pack the goods', new_text: 'Pack each unit alone' }] } }] },
      { content: '', toolCalls: [{ id: 'o4', name: 'write_document', args: { path: 'offer.docx', content: LETTER } }] },
      { content: '', toolCalls: [{ id: 'o5', name: 'write_document', args: { path: 'sales.xlsx', sheets: [{ name: 'Sales', rows: [['Region', 'Date', 'Units', 'Price', 'Total'], ['North', '2026-03-04', 12, 19.5, '=C2*D2'], ['South', '2026-03-05', 7, 1200, '=C3*D3']], columns: [{}, {}, {}, { format: '#,##0.00' }, { format: '#,##0.00' }] }] } }] },
      { content: '', toolCalls: [{ id: 'o6', name: 'write_document', args: { path: 'offer.pdf', content: LETTER } }] },
      { content: 'The agreement has two tracked changes, and the offer is there as Word and PDF.' },
    );
    await app.send('Give them 45 days, and write our offer');
    await asked('45 days');
    let said = await card();
    check('a change asks with the text before and after, and says that it is a tracked change', /Edit supply-agreement\.docx\?/.test(said) && said.includes('within 30 days') && said.includes('Pack each unit alone') && said.includes('As tracked changes in your name'), said);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'office-edit-card'));
    await app.approve();
    await asked('offer.docx');
    said = await card();
    check('a new document asks with its text, and says what it becomes', /Write offer\.docx\?/.test(said) && said.includes('Offer for Northwind') && /Word document, [\d.]+ KB/.test(said), said);
    await app.approve();
    await asked('sales.xlsx');
    said = await card();
    check('a workbook asks with its rows', said.includes('North | 2026-03-04 | 12 | 19.5 | =C2*D2') && /Excel workbook, /.test(said), said);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'office-write-card'));
    await app.approve();
    await asked('offer.pdf');
    await app.approve();
    await app.waitIdle();
    const pdf = fs.existsSync(at('offer.pdf')) ? fs.readFileSync(at('offer.pdf')) : Buffer.alloc(0);
    check('the app printed the PDF', pdf.toString('latin1', 0, 5) === '%PDF-' && pdf.length > 5000, pdf.length);
    if (spawnSync('pdftotext', ['-v']).error) console.log('     (no pdftotext here)');
    else {
      const text = spawnSync('pdftotext', ['-layout', at('offer.pdf'), '-'], { encoding: 'utf8' }).stdout;
      check('… with its text, its table, its note and the page number', ['Offer for Northwind', 'Bolt M8', '1. Delivery within 30 days', 'From the day of the invoice.'].every((s) => text.includes(s)) && /\n\s+1 ?\/ ?1\s/.test(text), text);
      if (!spawnSync('pdftoppm', ['-r', '60', '-png', at('offer.pdf'), path.join(shots, 'office-pdf')]).error) console.log(`     ${shots}/office-pdf-1.png`);
    }
    const rows = await ev(`[...document.querySelectorAll('#messages .tool')].map((t) => t.querySelector('summary').innerText.replace(/\\s+/g, ' ').trim())`);
    check('the rows: what was read, changed and written', /Read.*supply-agreement\.docx.*lines 1/.test(rows[0]) && rows.some((r) => /Edit.*supply-agreement\.docx.*\+2 −2/.test(r)) && rows.some((r) => /Write.*offer\.docx [\d.]+ KB/.test(r)) && rows.some((r) => /Write.*sales\.xlsx [\d.]+ KB/.test(r)), rows);
    const docs = await ev(`[...document.querySelectorAll('#messages .doc-card')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim())`);
    const changed = await ev(`document.querySelector('#messages .turn-changes').innerText.replace(/\\s+/g, ' ').trim()`);
    check('the card of the turn counts no lines for a document that was written: it has none', /supply-agreement\.docx \+2 −2 offer\.docx new sales\.xlsx new offer\.pdf new$/.test(changed), changed);
    check('a card for each document', docs.length === 4 && ['DOCX', 'XLSX', 'PDF'].every((l) => docs.some((d) => d.includes(l))), docs);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'office-cards'));

    // ---- The preview ----
    const open = (name) => ev(`document.querySelector('.doc-card[data-path=${js(at(name))}] .file-card-main, .doc-card[data-path=${js(at(name))}]').click()`);
    await open('supply-agreement.docx');
    let shown = await page('supply-agreement');
    check('its card opens a document in the pane: its text, with the changes in it', /Pack the goodseach unit alone/.test(shown.text) && /tracked changes: what was added is underlined/.test(shown.text), shown.text);
    await open('sales.xlsx');
    shown = await page('sales');
    check('… and a workbook as a grid', /North\s+2026-03-04\s+12\s+19\.50\s+=C2\*D2/.test(shown.text), shown.text);

    // ---- The Diff pane ----
    await app.key('d', { meta: true, shift: true });
    await app.waitFor(`document.querySelectorAll('#change-list .change-item').length === 4`, 10_000, 'the changed files');
    await ev(`[...document.querySelectorAll('#change-list .change-item')].find((r) => r.innerText.includes('supply-agreement')).click()`);
    await app.waitFor(`document.querySelector('#change-detail').offsetParent && document.querySelector('#change-detail').innerText.includes('45')`, 10_000, 'the diff');
    const diff = await ev(`document.querySelector('#change-detail').innerText`);
    const drawn = await ev(`[...document.querySelectorAll('#change-detail .line.add :is(ins, del)')].map((e) => [e.tagName, e.innerText, e.title, getComputedStyle(e).textDecorationLine].join('|'))`);
    check('the Diff pane draws tracked changes, struck and underlined, with who made them', !/\{\+\+|\{--/.test(diff.replace('{++two++}', '')) && drawn.some((d) => /^DEL\|30\|Taken out by .+\|line-through$/.test(d)) && drawn.some((d) => /^INS\|45\|Added by .+\|underline$/.test(d)) && drawn.includes('INS|goods|Added by Ann Lee|underline'), { drawn, diff });
    const beside = await ev(`[...document.querySelectorAll('#change-detail .line.ctx')].filter((l) => /Main St|Berlin/.test(l.innerText)).map((l) => l.querySelector('.tx').innerHTML)`);
    check('… also with brackets in a name and a line break in the change, and marks that somebody typed are text', beside.join('|') === 'Send {++two++} copies to <ins title="Added by Lee, Ann (Legal)">Main St 1</ins>|<ins title="Added by Lee, Ann (Legal)">10115 Berlin</ins>', beside);
    const copied = await ev(`(() => { const [a, b] = [...document.querySelectorAll('#change-detail .line.ctx .tx')].filter((l) => /Main St|Berlin/.test(l.innerText)); const s = getSelection(); s.setBaseAndExtent(a, 0, b, b.childNodes.length); const t = s.toString(); s.removeAllRanges(); return t; })()`);
    check('… and they are copied as the text that is there', copied.replace(/\s*\n\s*/g, '|').replace(/^\|/, '') === 'Send {++two++} copies to Main St 1|10115 Berlin', copied);
    check('the Diff pane shows the text that changed, and no Undo for one line of it', diff.includes('45 days') && diff.includes('Pack the goods') && !diff.includes('Binary file') && (await ev(`!document.querySelector('.du-undo')`)), diff);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'office-diff'));

    // ---- Outputs in the rail ----
    const press = (name) => app.frameEval('mod://outputs', `[...document.querySelectorAll('.h-item')].find((b) => b.innerText.includes(${js(name)})).click()`);
    await press('offer.docx');
    await app.waitFor(`!document.querySelector('#change-detail').offsetParent`, 10_000, 'the Browser tab');
    check('a document in Outputs opens as its preview', (await page('offer.docx')).text.includes('Thank you for your request of 4 March'));
    await press('offer.pdf');
    await app.waitFor(`document.querySelector('#change-detail').offsetParent`, 10_000, 'the Diff tab');
    await app.waitFor(`/PDF|Binary/.test(document.querySelector('#change-detail').innerText)`, 5000, 'what it says of the PDF').catch(() => undefined);
    const preview = await ev(`document.querySelector('#change-detail .diff-note button')?.innerText`);
    check('… with a button for its preview, as the lines of a PDF are not compared', preview === 'Open preview', preview);
    check('… and a PDF where it says what changed', /PDF|Binary/.test(await ev(`document.querySelector('#change-detail').innerText`)), await ev(`document.querySelector('#change-detail').innerText`));
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 760, deviceScaleFactor: 1, mobile: false });
    await sleep(700); // the rail slides away
    await app.settle();
    await app.screenshot(path.join(shots, 'office-960.png'));
    check('no errors in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the test ran to its end', false, String(err && err.stack));
    await app.screenshot(path.join(shots, 'office-failed.png')).catch(() => {});
  }
  await app.close();
  fs.rmSync(project, { recursive: true, force: true });
  console.log(`Screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
