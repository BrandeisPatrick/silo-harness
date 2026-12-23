// Live check of read_file on a PDF and a Jupyter notebook, with the mock model: the rows say how many pages and lines, and
// open to the text; an edit of a notebook's cell shows as a diff of its code; the PDF is parsed by the built app.
// Run: npm run build && node test/live/documents.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();
/** Two pages, a line each */
const PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Count 2 /Kids [4 0 R 6 0 R] >> endobj
3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >> endobj
5 0 obj << /Length 53 >> stream
BT /F1 12 Tf 40 700 Td (Late fee: 2% a month.) Tj ET 
endstream endobj
6 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R /Resources << /Font << /F1 3 0 R >> >> >> endobj
7 0 obj << /Length 53 >> stream
BT /F1 12 Tf 40 700 Td (Notice: thirty days.)  Tj ET 
endstream endobj
trailer << /Size 8 /Root 1 0 R >>
%%EOF
`;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-docs-')));
  fs.writeFileSync(path.join(project, 'contract.pdf'), PDF, 'latin1');
  const cell = (source, outputs = []) => ({ cell_type: 'code', execution_count: 1, metadata: {}, outputs, source });
  fs.writeFileSync(path.join(project, 'fees.ipynb'), JSON.stringify({ cells: [cell(['rate = 0.01\n', 'print(rate)'], [{ output_type: 'stream', name: 'stdout', text: ['0.01\n'] }])], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1));
  const app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1200, height: 900 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean), config: { toolActivity: 'all' } });
  try {
    app.mock.state.replies.push(
      { content: '', toolCalls: [{ id: 'd1', name: 'read_file', args: { path: 'contract.pdf' } }, { id: 'd2', name: 'read_file', args: { path: 'fees.ipynb' } }] },
      { content: '', toolCalls: [{ id: 'd3', name: 'edit_file', args: { path: 'fees.ipynb', old_string: 'rate = 0.01', new_string: 'rate = 0.02' } }] },
      { content: 'The notebook now uses the contract’s 2%.' },
    );
    await app.send('Does the notebook use the fee in the contract?');
    await app.waitFor(`document.querySelector('#messages .msg.assistant')?.innerText.includes('uses the contract')`, 30_000, 'the answer');
    await app.evaluate(`document.querySelectorAll('#messages details.tool, #messages details.tool-group, #messages details').forEach((d) => (d.open = true))`);
    await app.settle();
    const rows = await app.evaluate(`[...document.querySelectorAll('#messages .tool')].map((t) => t.innerText)`);
    check('the PDF: its pages in the row, its text inside', /pages 1–2 of 2/.test(rows[0]) && rows[0].includes('Late fee: 2% a month.') && rows[0].includes('Notice: thirty days.'), rows[0]);
    check('the notebook: its cells', rows[1].includes('=== cell 1, code ===') && rows[1].includes('--- output of cell 1 ---') && !rows[1].includes('nbformat'), rows[1]);
    check('the edit: a diff of the code', /rate = 0\.01/.test(rows[2]) && /rate = 0\.02/.test(rows[2]), rows[2]);
    check('and only that cell changed', fs.readFileSync(path.join(project, 'fees.ipynb'), 'utf8').includes('"rate = 0.02\\n",\n    "print(rate)"'), fs.readFileSync(path.join(project, 'fees.ipynb'), 'utf8'));
    await app.screenshotThemes(path.join(shots, 'documents'));
    check('no errors in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the test ran to its end', false, String(err && err.stack));
    await app.screenshot(path.join(shots, 'documents-failed.png')).catch(() => {});
  }
  await app.close();
  fs.rmSync(project, { recursive: true, force: true });
  console.log(`Screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
