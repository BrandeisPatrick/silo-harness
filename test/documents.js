// PDFs and Jupyter notebooks through read_file, edit_file and @-mentions: pages and ranges, where to go on, scans, locked
// and damaged files, the process that parses (what it may see, that Stop ends it); a notebook's cells and outputs, and
// edits that change one cell's source and not another byte of the file.
// Run: node test/documents.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { readFile, editFile, writeFile } = require(path.join(projectDir, 'dist/main/tools/fs.js'));
const { cellSources, notebookView, withSources } = require(path.join(projectDir, 'dist/main/tools/notebook.js'));
const { pageRange } = require(path.join(projectDir, 'dist/main/tools/pdf.js'));
const { expandMentions } = require(path.join(projectDir, 'dist/main/workspace/mentions.js'));
const { check, done } = require('./support/check.js');

/** A PDF with these lines on its pages; an empty page has none */
function pdf(pages) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  pages.forEach((lines, i) => {
    const text = lines.length ? `BT /F1 10 Tf 40 760 Td 12 TL ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET` : '';
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const at = objs.map((o, i) => {
    const n = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return n;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
/** One page, locked with a password (made with reportlab) */
const LOCKED = 'JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSCj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhIC9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nIC9OYW1lIC9GMSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQKPj4KZW5kb2JqCjMgMCBvYmoKPDwKL0NvbnRlbnRzIDggMCBSIC9NZWRpYUJveCBbIDAgMCAyMDAgMTAwIF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL0F1dGhvciAoNFwzNDEyXDI2MFwyMDNcMjQxRTYuKSAvQ3JlYXRpb25EYXRlIChcMDIxXDI2NW9cMzU2XDMxMFwzNzJcMDMzcW9cMDM0MVwzNDNcMDM0XDM2NW5cMjY1XDAwNzFcMjEyXDAxNlwzMDJYeykgL0NyZWF0b3IgKDRcMzQxMlwyNjBcMjAzXDI0MUU2LikgL0tleXdvcmRzICgpIC9Nb2REYXRlIChcMDIxXDI2NW9cMzU2XDMxMFwzNzJcMDMzcW9cMDM0MVwzNDNcMDM0XDM2NW5cMjY1XDAwNzFcMjEyXDAxNlwzMDJYeykgL1Byb2R1Y2VyIChcMDA3XDM1Mi1cMjYxXDIxMFwyNzBmIj9cMDE3UFwyMjFpXDM0MVwwMjFcMzU1TnNcMzMzW1wyMTNIcWhcMzQ2XDAwNFwzMjVcMjI0flwzNTBcMDM0XDM2NFwzMzZcMjQ2I1wyNjUpIAogIC9TdWJqZWN0ICggXDM0MS5cMjU2XDIzN1wyNTdDJTRKZCkgL1RpdGxlICggXDM0MVwpXDI2N1wyMTZcMjQwTycpIC9UcmFwcGVkIC9GYWxzZQo+PgplbmRvYmoKNiAwIG9iago8PAovRmlsdGVyIC9TdGFuZGFyZCAvTyA8RTVBOEQyNjg3QkQ5RDBDRkY5NDZCN0FDNTVGNTEwODFEQ0YwRDExNjU1NEM0QkZDQjBBNUU0NDZGNjlFQTQ4QT4gL1AgLTQgL1IgMiAvVSA8RUNEQTg5Nzc1NTMwMkQwQkVBM0EyNjVDMDY2NzU3NkNCNzY1NjMzQUM0RTVBNzkyMTkzQzQ3M0JGNTI5MEYyMT4gL1YgMQo+PgplbmRvYmoKNyAwIG9iago8PAovQ291bnQgMSAvS2lkcyBbIDMgMCBSIF0gL1R5cGUgL1BhZ2VzCj4+CmVuZG9iago4IDAgb2JqCjw8Ci9GaWx0ZXIgWyAvQVNDSUk4NURlY29kZSAvRmxhdGVEZWNvZGUgXSAvTGVuZ3RoIDk2Cj4+CnN0cmVhbQoVmyq904oH0v/29EDZ1Q8NOFmcecbgcNRfOh1bk/NeXUFwv929PYer2QjQDL6B1flLhn5h/4IsobU2bCdosLmDQIGJGkWGtUK537HifD3drPmOd1YS0KGXG/hwxeeWQbVlbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA5CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA2MSAwMDAwMCBuIAowMDAwMDAwMDkyIDAwMDAwIG4gCjAwMDAwMDAxOTkgMDAwMDAgbiAKMDAwMDAwMDM5MiAwMDAwMCBuIAowMDAwMDAwNDYwIDAwMDAwIG4gCjAwMDAwMDA5MjQgMDAwMDAgbiAKMDAwMDAwMTExOSAwMDAwMCBuIAowMDAwMDAxMTc4IDAwMDAwIG4gCnRyYWlsZXIKPDwKL0VuY3J5cHQgNiAwIFIKL0lEIApbPDg3NjJiYWQ5MDI4M2ZhNWE4YjM5NTQ1YTQ3ODQ4ODQyPjw4NzYyYmFkOTAyODNmYTVhOGIzOTU0NWE0Nzg0ODg0Mj5dCiUgUmVwb3J0TGFiIGdlbmVyYXRlZCBQREYgZG9jdW1lbnQgLS0gZGlnZXN0IChvcGVuc291cmNlKQoKL0luZm8gNSAwIFIKL1Jvb3QgNCAwIFIKL1NpemUgOQo+PgpzdGFydHhyZWYKMTM2MwolJUVPRgo=';

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-docs-'));
  const at = (n) => path.join(tmp, n);
  const calls = [];
  let answer = { ok: true };
  const ctx = { cwd: tmp, sessionId: 'd1', approve: async (...a) => (calls.push(a), answer), beforeChange() {} };
  const run = async (tool, args, c = ctx) => (await tool.run(args, c)).content;
  const fails = (tool, args, c) => run(tool, args, c).then((r) => `no error: ${r}`, (e) => e.message);

  // ---------- PDFs ----------
  fs.writeFileSync(at('report.pdf'), pdf([['Quarterly report', 'Revenue grew by 12%'], ['Second page'], []]));
  let out = await run(readFile, { path: 'report.pdf' });
  check('1: a PDF is read as the text of its pages', out.startsWith('[PDF: pages 1-3 of 3]\n--- page 1 ---\nQuarterly report\nRevenue grew by 12%\n--- page 2 ---\nSecond page'), out);
  check('1: a page without text says so', /--- page 3 ---\n\(no text on this page: a picture or a scan\)$/.test(out), out);
  out = await run(readFile, { path: 'report.pdf', pages: '2' });
  check('1: one page', out === '[PDF: page 2 of 3]\n--- page 2 ---\nSecond page', out);
  out = await run(readFile, { path: 'report.pdf', pages: '2-9' });
  check('1: a range past the end stops at the end', out.startsWith('[PDF: pages 2-3 of 3]') && !out.includes('continue'), out);
  check('1: a page that is not there', /has 3 pages; there is no page 4/.test(await fails(readFile, { path: 'report.pdf', pages: '4' })));
  check('1: what is not a page or a range', /pages must be a page or a range, as "3" or "5-12", not "two"/.test(await fails(readFile, { path: 'report.pdf', pages: 'two' })));
  check('1: ranges', JSON.stringify(['', '3', '5-12', '5 - 12', '5–12', '7-'].map((p) => Object.values(pageRange(p)))) === '[[1,0],[3,3],[5,12],[5,12],[5,12],[7,0]]');
  check('1: a range that runs backwards, or from page 0', ['9-3', '0', '-3'].every((p) => { try { pageRange(p); return false; } catch { return true; } }));

  const long = Array.from({ length: 12 }, (_, p) => Array.from({ length: 55 }, (_, l) => `Page ${p + 1} line ${l + 1} ${'word '.repeat(14)}`));
  fs.writeFileSync(at('long.pdf'), pdf(long));
  out = await run(readFile, { path: 'long.pdf' });
  const next = /continue with pages="(\d+)-12"/.exec(out)?.[1];
  check('2: as many pages as fit in one result, and where to go on', out.length < 30_000 && Number(next) > 2 && out.startsWith(`[PDF: pages 1-${next - 1} of 12]`), [out.length, next]);
  out = await run(readFile, { path: 'long.pdf', pages: `${next}-12` });
  check('2: which goes on there', out.startsWith(`[PDF: pages ${next}-`) && out.includes(`Page ${next} line 1 word`), out.slice(0, 120));

  fs.writeFileSync(at('scan.pdf'), pdf([[], []]));
  check('3: a scan is called one', /looks like a scan, and reading it needs text recognition/.test(await run(readFile, { path: 'scan.pdf' })));
  fs.writeFileSync(at('locked.pdf'), Buffer.from(LOCKED, 'base64'));
  check('3: a PDF locked with a password', /is a PDF locked with a password/.test(await fails(readFile, { path: 'locked.pdf' })));
  fs.writeFileSync(at('broken.pdf'), Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 97) % 256))]));
  check('3: a damaged one', /is not a PDF that can be read/.test(await fails(readFile, { path: 'broken.pdf' })));
  fs.writeFileSync(at('renamed.txt'), pdf([['Hidden under another name']]));
  check('3: by its bytes, not its name', (await run(readFile, { path: 'renamed.txt' })).includes('Hidden under another name'));
  fs.mkdirSync(at('.ssh'));
  fs.writeFileSync(at('.ssh/keys.pdf'), pdf([['secret']]));
  answer = { ok: false, message: 'Not permitted: denied.' };
  calls.length = 0;
  check('3: a secret path asks first, a PDF too', (await run(readFile, { path: '.ssh/keys.pdf' })) === 'Not permitted: denied.' && calls.length === 1, calls);
  answer = { ok: true };
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 30);
  const t0 = Date.now();
  check('3: Stop ends the reading', /abort/i.test(await fails(readFile, { path: 'long.pdf' }, { ...ctx, signal: stop.signal })) && Date.now() - t0 < 2000);

  // The process that parses gets none of the app's environment
  const cp = require('node:child_process');
  const real = cp.spawn;
  let env;
  cp.spawn = (...a) => ((env = a[2].env), real(...a));
  delete require.cache[require.resolve(path.join(projectDir, 'dist/main/tools/pdf.js'))];
  await require(path.join(projectDir, 'dist/main/tools/pdf.js')).readPdf(at('report.pdf'), '1');
  cp.spawn = real;
  check('3: the process that parses gets no keys', JSON.stringify(env) === '{"ELECTRON_RUN_AS_NODE":"1"}', env);

  // ---------- Not text ----------
  fs.writeFileSync(at('a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
  check('4: a picture is named, not printed', /is a PNG image \(10 B\), not text\. show_image/.test(await fails(readFile, { path: 'a.png' })));
  fs.writeFileSync(at('a.bin'), Buffer.from([1, 2, 0, 4]));
  check('4: so is a binary file', /is a binary file \(4 B\), not text\.$/.test(await fails(readFile, { path: 'a.bin' })));
  fs.writeFileSync(at('empty.txt'), '');
  check('4: an empty file is an empty text', (await run(readFile, { path: 'empty.txt' })) === '1| ');
  fs.writeFileSync(at('utf16.txt'), Buffer.from('\ufeffhi', 'utf16le'));
  check('4: UTF-16 is still read', (await run(readFile, { path: 'utf16.txt' })).startsWith('1| '));

  // ---------- Notebooks ----------
  const nb = `{
 "cells": [
  {
   "cell_type": "markdown",
   "id": "a1",
   "metadata": {},
   "source": [
    "# Sales\\n",
    "By \\"region\\""
   ]
  },
  {
   "cell_type": "code",
   "execution_count": 3,
   "id": "b2",
   "metadata": {"score": 1.0, "source": ["not a cell"]},
   "outputs": [
    {"name": "stdout", "output_type": "stream", "text": ["total 42\\n"]},
    {"data": {"image/png": "iVBORw0KGgo=", "text/plain": ["<Figure>"]}, "output_type": "display_data", "metadata": {}},
    {"ename": "ValueError", "evalue": "bad", "output_type": "error", "traceback": ["\\u001b[0;31mValueError\\u001b[0m", "bad"]}
   ],
   "source": [
    "total = 6 * 7\\n",
    "print('total', total)"
   ]
  },
  {"cell_type": "code", "execution_count": null, "id": "c3", "metadata": {}, "outputs": [], "source": "x = 1"},
  {
   "cell_type": "code",
   "execution_count": null,
   "id": "d4",
   "metadata": {},
   "outputs": [],
   "source": []
  }
 ],
 "metadata": {"language_info": {"version": 1.10}},
 "nbformat": 4,
 "nbformat_minor": 5
}
`;
  const file = at('sales.ipynb');
  fs.writeFileSync(file, nb);
  out = await run(readFile, { path: 'sales.ipynb' });
  check('5: a notebook is read as its cells, with line numbers', /^ 1\| === cell 1, markdown ===\n 2\| # Sales\n 3\| By "region"\n 4\| === cell 2, code ===\n 5\| total = 6 \* 7\n/.test(out), out);
  check('5: with what they printed; pictures by their kind, no colour codes', /--- output of cell 2 ---\n\s*\d+\| total 42\n\s*\d+\| <Figure>\n\s*\d+\| \[image\/png, 12 B\]\n\s*\d+\| ValueError\n\s*\d+\| bad\n/.test(out), out);
  check('5: and how to change it', out.endsWith('[Jupyter notebook, 4 cells. To change a cell, use edit_file with its text as shown here.]'), out);
  check('5: replacing all of it is refused: the model never saw the JSON', /you have seen .* as cells, not as the JSON it is/.test(await fails(writeFile, { path: 'sales.ipynb', content: '{}' })));

  out = await run(editFile, { path: 'sales.ipynb', old_string: "total = 6 * 7\nprint('total', total)", new_string: "total = 6 * 9\nprint('sum', total)\nprint(\"é\")" });
  const want = nb.replace(`    "total = 6 * 7\\n",\n    "print('total', total)"\n`, `    "total = 6 * 9\\n",\n    "print('sum', total)\\n",\n    "print(\\"é\\")"\n`);
  check('6: an edit takes the text as it was shown, and changes that source alone', fs.readFileSync(file, 'utf8') === want, fs.readFileSync(file, 'utf8'));
  check('6: says which cell, and that its output is old', /^Edited .*sales\.ipynb \(1 replacement; cell 2, whose saved output is from before this\)$/.test(out), out);
  check('6: the card shows the text, not JSON', calls.at(-1)[1].includes("--- old\ntotal = 6 * 7\nprint('total', total)\n+++ new\ntotal = 6 * 9"), calls.at(-1)[1]);
  await run(editFile, { path: 'sales.ipynb', old_string: 'x = 1', new_string: 'x = 2\ny = 3' });
  check('6: a source kept as one string stays one', fs.readFileSync(file, 'utf8') === want.replace('"source": "x = 1"', '"source": "x = 2\\ny = 3"'));
  out = await fails(editFile, { path: 'sales.ipynb', old_string: 'nothing like it at all', new_string: 'a' });
  check('6: text that is not there', /old_string was not found in/.test(out) && !out.includes('\u0000'), out);
  check('6: text in several cells must be made unique', /old_string occurs \d+ times/.test(await fails(editFile, { path: 'sales.ipynb', old_string: 'total', new_string: 'sum' })));
  await run(editFile, { path: 'sales.ipynb', edits: [{ old_string: 'total', new_string: 'sum', replace_all: true }, { old_string: '# Sales', new_string: '# All sales' }] });
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('6: replace_all and several edits at once', now.cells[1].source[0] === 'sum = 6 * 9\n' && now.cells[0].source[0] === '# All sales\n' && now.cells[1].outputs[0].text[0] === 'total 42\n', now.cells);
  await run(editFile, { path: 'sales.ipynb', old_string: 'x  =  2', new_string: 'x = 5' });
  check('6: a loose match works as in any file', JSON.parse(fs.readFileSync(file, 'utf8')).cells[2].source === 'x = 5\ny = 3');
  await run(editFile, { path: 'sales.ipynb', old_string: '"nbformat_minor": 5', new_string: '"nbformat_minor": 4' });
  check('6: text of the JSON itself can still be edited', JSON.parse(fs.readFileSync(file, 'utf8')).nbformat_minor === 4);
  check('6: what the notebook kept as 1.0 and 1.10 is still that', /"score": 1\.0,/.test(fs.readFileSync(file, 'utf8')) && /"version": 1\.10/.test(fs.readFileSync(file, 'utf8')));

  const cells = cellSources(nb);
  check('7: sources are the cells\' own, not one in their metadata', cells.length === 4 && cells.map((c) => c.cell).join() === '1,2,3,4' && cells[1].text.startsWith('total = '), cells);
  check('7: an empty list grows the way the file is indented', withSources(nb, [{ at: cells[3], text: 'a = 1\nb = 2' }]) === nb.replace('"source": []', '"source": [\n    "a = 1\\n",\n    "b = 2"\n   ]'));
  check('7: emptied', JSON.parse(withSources(nb, [{ at: cells[1], text: '' }])).cells[1].source.length === 0);
  const small = JSON.stringify(JSON.parse(nb));
  check('7: a notebook on one line stays on one', !withSources(small, [{ at: cellSources(small)[1], text: 'a\nb' }]).includes('\n') && JSON.parse(withSources(small, [{ at: cellSources(small)[1], text: 'a\nb' }])).cells[1].source.join('') === 'a\nb');
  check('7: what is no notebook is read as it is', notebookView('{"cells": 3}') === null && notebookView('nope') === null && cellSources('[]') === null);
  fs.writeFileSync(at('bad.ipynb'), '{"cells": [');
  check('7: and can be mended as text', (await run(readFile, { path: 'bad.ipynb' })) === '1| {"cells": [' && /Edited/.test(await run(editFile, { path: 'bad.ipynb', old_string: '[', new_string: '[]}' })));

  // ---------- @-mentions ----------
  const m = expandMentions('Look at @report.pdf and @sales.ipynb', tmp);
  check('8: a mentioned PDF points to read_file', /<file path="report\.pdf" note="a PDF, [\d.]+ KB: read_file gives its text">\n<\/file>/.test(m.content), m.content);
  check('8: a mentioned notebook comes as its cells, and does not count as a file seen whole', /<file path="sales\.ipynb">\n=== cell 1, markdown ===\n# All sales/.test(m.content) && !m.whole.length, m);
  done();
})();
