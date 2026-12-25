// Word, Excel and PDF files around an agent's change: the Diff pane compares the text in them, Revert and Rewind put them
// back byte for byte, and their preview is a page of their own that runs nothing and fetches nothing.
// Run: npm run build && node test/office-changes.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { listChanges, changedFileCount, diffOf, revertChange, undoChangePart } = dist('workspace/changes.js');
const { MAX_SNAPSHOT } = dist('workspace/snapshots.js');
const { noteChange, rewindSession } = dist('sessions');
const { readFile } = dist('tools/fs.js');
const { writeDocument, editDocument } = dist('tools/documents.js');
const { Zip } = dist('office/zip.js');
const docs = dist('outputs/chat-cards/documents.js');
const { ArtifactStore, serveArtifactRequest } = dist('outputs/artifacts.js');

const FIXTURES = path.join(__dirname, 'fixtures/office');

(async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oh-office-changes-')));
  process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const at = (name) => path.join(project, name);
  for (const name of ['pandoc.docx', 'openpyxl.xlsx', 'slides.pptx']) fs.copyFileSync(path.join(FIXTURES, name), at(name));
  const bytes = (name) => fs.readFileSync(at(name));
  const first = { docx: bytes('pandoc.docx'), xlsx: bytes('openpyxl.xlsx') };

  // The agent's calls, with what the app does before each write
  const session = { id: 's1', cwd: project, messages: [{ role: 'user', content: 'one' }], turns: [{ at: 0, createdAt: 1, text: 'one', files: {} }] };
  const ctx = { cwd: project, sessionId: 's1', config: {}, app: { service: () => ({ pdf: async () => Buffer.from('%PDF-1.4\0new') }) }, approve: async () => ({ ok: true }), beforeChange: (file, next) => noteChange(session, session.turns[0], file, next) };
  const call = (tool, args) => tool.run(args, ctx).then((r) => r.content, (e) => `Error: ${e.message}`);

  // ---- 1. The Diff pane ----
  await call(readFile, { path: 'pandoc.docx' });
  await call(readFile, { path: 'openpyxl.xlsx' });
  await call(editDocument, { path: 'pandoc.docx', edits: [{ old_text: 'Pack the goods', new_text: 'Pack every unit' }], track: false });
  await call(editDocument, { path: 'openpyxl.xlsx', cells: [{ cell: 'C2', value: 15 }, { cell: 'A5', value: 'West' }] });
  await call(writeDocument, { path: 'new.docx', content: '# Title\n\nText' });
  let list = await listChanges(session, project);
  const of = (name) => list.find((e) => e.relPath === name);
  check('1: documents are listed with the lines of text that changed', same(list.map((e) => [e.relPath, e.status, e.additions, e.deletions]), [['new.docx', 'added', 3, 0], ['openpyxl.xlsx', 'modified', 2, 1], ['pandoc.docx', 'modified', 1, 1]]), list);
  let d = await diffOf(session, project, at('pandoc.docx'));
  check('1: the diff of a Word file is of its text', !d.binary && d.inside === true && d.original.includes('1. Pack the goods\n') && d.current.includes('1. Pack every unit\n') && !d.current.includes('PK\u0003'), d);
  d = await diffOf(session, project, at('openpyxl.xlsx'));
  check('1: … of a workbook a line for each cell, of a formula not its result', d.original.includes('\nC2: 12\n') && d.current.includes('\nC2: 15\n') && d.current.includes('\nA5: West\n') && d.current.includes('\nE2: =C2*D2\n'), d.current);
  check('1: one change of it cannot be undone alone', /revert the whole file/.test(await undoChangePart(session, project, at('pandoc.docx'), { oldStart: 1, newStart: 1, oldLines: [], newLines: [] }).then(() => '', (e) => e.message)));
  check('1: the count without the texts is the same', changedFileCount(session, project) === 3);

  // ---- 2. Revert and Rewind ----
  list = await revertChange(session, project, at('pandoc.docx'));
  check('2: Revert puts the file back to the byte, and it is off the list', bytes('pandoc.docx').equals(first.docx) && !of('pandoc.docx') && list.length === 2, list);
  fs.writeFileSync(at('old.pdf'), Buffer.from('%PDF-1.4\0old'));
  await call(readFile, { path: 'old.pdf' });
  await noteChange(session, session.turns[0], at('old.pdf'), Buffer.from('%PDF-1.4\0new'));
  fs.writeFileSync(at('old.pdf'), Buffer.from('%PDF-1.4\0new'));
  list = await listChanges(session, project);
  check('2: a PDF has no text to compare', of('old.pdf')?.status === 'modified' && (await diffOf(session, project, at('old.pdf'))).binary === true, list);
  list = await revertChange(session, project, at('old.pdf'));
  check('2: … and Revert puts it back too', bytes('old.pdf').equals(Buffer.from('%PDF-1.4\0old')) && !of('old.pdf'), list);
  const saved = JSON.parse(JSON.stringify(session));
  const back = await rewindSession(saved, project, 0);
  check('2: Rewind puts the workbook back and takes the new document away, also after the session was saved', bytes('openpyxl.xlsx').equals(first.xlsx) && !fs.existsSync(at('new.docx')), back);
  const large = Zip.read(first.docx);
  large.set('word/media/noise.png', require('node:crypto').randomBytes(MAX_SNAPSHOT));
  fs.writeFileSync(at('large.docx'), large.bytes());
  await call(readFile, { path: 'large.docx' });
  await call(editDocument, { path: 'large.docx', edits: [{ old_text: 'Pack the goods', new_text: 'x' }] });
  list = await listChanges(session, project);
  d = await diffOf(session, project, at('large.docx'));
  check('2: one over 2 MB is listed, not compared, and says that it cannot be put back', of('large.docx')?.status === 'modified' && d.binary === true && d.inside === true && /too large to keep a copy of/.test(await revertChange(session, project, at('large.docx')).then(() => '', (e) => e.message)), d.binary);
  fs.rmSync(at('large.docx'));

  // ---- 3. What git sees ----
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  fs.writeFileSync(path.join(repo, 'pandoc.docx'), first.docx);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'first');
  const zip = Zip.read(first.docx);
  zip.set('word/document.xml', zip.text('word/document.xml').replace('Pack the goods', 'Pack it all'));
  fs.writeFileSync(path.join(repo, 'pandoc.docx'), zip.bytes());
  fs.copyFileSync(path.join(FIXTURES, 'libreoffice.docx'), path.join(repo, 'other.docx'));
  const other = { id: 's2' };
  list = await listChanges(other, repo);
  check('3: a document that something else changed has its lines counted, and so has a new one', of('pandoc.docx')?.additions === 1 && of('pandoc.docx').deletions === 1 && of('other.docx')?.additions > 20, list);
  d = await diffOf(other, repo, path.join(repo, 'pandoc.docx'));
  check('3: … compared with the last commit', d.source === 'git' && d.original.includes('Pack the goods') && d.current.includes('Pack it all') && d.inside === true, d);
  fs.writeFileSync(path.join(repo, 'pandoc.docx'), 'no document at all\0');
  d = await diffOf(other, repo, path.join(repo, 'pandoc.docx'));
  check('3: one that cannot be read has no text', d.binary === true && d.status === 'modified', d);

  // ---- 4. The preview a card opens ----
  const store = new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(projectDir, 'dist/renderer') });
  const page = async (file) => {
    const res = await serveArtifactRequest(`artifact://view/${docs.documentViewerPath(file)}`, store, () => {
      throw new Error('fetched');
    });
    return { status: res.status, csp: res.headers.get('content-security-policy'), html: await res.text() };
  };
  const body = (html) => html.slice(html.indexOf('<body>'));
  let p = await page(path.join(FIXTURES, 'pandoc.docx'));
  check('4: a Word file: headings, lists with their marks, a table, a link, its picture, changes marked with who made them', p.status === 200 && ['<h1>Scope</h1>', '<span class="mark">2.</span>Send them', '<span class="mark">a.</span>by road', '<td>Bolt</td>', '<a href="https://example.com/prices" target="_blank" rel="noreferrer">the price list</a>', '<img src="data:image/png;base64,', '<ins title="Added by Ann Lee">goods</ins><del title="Taken out by Ben Ng">wares</del>', '2 tracked changes'].every((s) => p.html.includes(s)), body(p.html));
  p = await page(path.join(FIXTURES, 'openpyxl.xlsx'));
  check('4: a workbook: each sheet as a grid, a formula at its result', p.html.includes('<h2>Sales</h2>') && p.html.includes('<th>F</th>') && p.html.includes('<td class="num">1,200.00 EUR</td>') && p.html.includes('<td class="open">=C2*D2</td>') && !p.html.includes('<h2>Rates</h2>'), body(p.html));
  check('4: … one that LibreOffice saved has the results, the formula at the pointer', /<td class="num" title="=C2\*D2">234\.00[^<]*<\/td>/.test((await page(path.join(FIXTURES, 'libreoffice.xlsx'))).html));
  p = await page(path.join(FIXTURES, 'slides.pptx'));
  check('4: slides, each with its notes', (p.html.match(/<section class="slide">/g) ?? []).length === 3 && p.html.includes('Slide 1 of 3') && p.html.includes('Say why.'), body(p.html));
  fs.writeFileSync(at('t.csv'), 'Name;Sum\n"<b>x</b>; y";12\n');
  check('4: a CSV file as a table', (await page(at('t.csv'))).html.includes('<td>&lt;b&gt;x&lt;/b&gt;; y</td><td class="num">12</td>'));
  await call(writeDocument, { path: 'bad.docx', content: 'x' });
  const evil = Zip.read(bytes('bad.docx'));
  const inject = ['<script>alert(1)</script>', '[a](javascript:alert(1))', '[b](https://e.example/"onmouseover="alert(1))', '{++<img src=x onerror=alert(1)>++}("><script>)', '| <i>c</i> | d |', '# <u>h</u>', '![x](https://e.example/t.png)'];
  evil.set('word/document.xml', evil.text('word/document.xml').replace(/<w:p>[^]*?<\/w:p>/, inject.map((t) => `<w:p><w:r><w:t>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</w:t></w:r></w:p>`).join('')));
  fs.writeFileSync(at('bad.docx'), evil.bytes());
  p = await page(at('bad.docx'));
  const inside = body(p.html).replace(/^[^]*<div class="md">/, '');
  check('4: what stands in a document is never markup of the page', /default-src 'none'/.test(p.html) && !/<script|<img|<i>|<u>|javascript:[^<]*"|"onmouseover/.test(inside) && inside.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), inside);
  fs.copyFileSync(path.join(FIXTURES, 'old.doc'), at('old.docx'));
  check('4: one that cannot be read has no page: its card opens it in its own app', await docs.officePreview(at('old.docx')).then(() => false, () => true));
  check('4: … and a page that is open says so', (await page(at('old.docx'))).html.includes('This file cannot be shown here any more.'));
  check('4: kinds', ['a.docx', 'a.XLSX', 'a.pptx', 'a.csv'].every((f) => docs.documentKind(f) === 'office') && docs.documentKind('a.doc') === null);

  // ---- 5. Cards and rows ----
  fs.copyFileSync(path.join(projectDir, 'dist/renderer/transcript/chat-cards-model.js'), path.join(tmp, 'model.mjs'));
  const m = await import(pathToFileURL(path.join(tmp, 'model.mjs')).href);
  const card = (tool, file, result = 'Created x') => m.toolDocument(tool, { path: file }, result, true, '/p')?.label;
  check('5: a document that was written or changed gets a card, a text file that was changed none', same([card('write_document', 'a/q3-report.docx'), card('edit_document', 'b.xlsx'), card('write_document', 'c.pdf'), card('write_file', 'd.csv'), card('edit_file', 'd.csv'), card('edit_document', 'b.xlsx', 'Error: no')], ['DOCX', 'XLSX', 'PDF', 'CSV', undefined, undefined]));
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
