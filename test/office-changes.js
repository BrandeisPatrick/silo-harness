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
const { copyInto, MAX_COPY } = dist('workspace/copies.js');
const { dropCopies, lostNote, noteChange, readNotes, rewindSession, SessionStore, undoTurn } = dist('sessions');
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

  // ---- 2b. A file too large for the session's own file ----
  {
    // (the store of the app with the window; a run for a script keeps none)
    const copies = path.join(tmp, 'sessions/copies');
    const store = new SessionStore(path.join(tmp, 'sessions'), { copies: true });
    const big = store.create({ cwd: project });
    store.append(big, { role: 'user', content: 'one' });
    big.turns = [{ at: 0, createdAt: 5, text: 'one', files: {} }];
    const turn = () => big.turns[big.turns.length - 1];
    const cards = [];
    const inApp = { ...ctx, sessionId: big.id, approve: async (_n, _d, _t, o) => (cards.push(o?.note ?? ''), { ok: true }), beforeChange: (file, next) => noteChange(big, turn(), file, next, store), lostNote: (file, size) => lostNote(big, turn(), file, size, store) };
    const inBig = (tool, args) => tool.run(args, inApp).then((r) => r.content, (e) => `Error: ${e.message}`);
    const change = { path: 'large.docx', edits: [{ old_text: 'Pack the goods', new_text: 'Pack it all' }], track: false };
    const large = Zip.read(first.docx);
    large.set('word/media/noise.png', require('node:crypto').randomBytes(MAX_SNAPSHOT));
    const before = large.bytes();
    fs.writeFileSync(at('large.docx'), before);
    await inBig(readFile, { path: 'large.docx' });
    await inBig(editDocument, change);
    list = (await listChanges(big, project)).filter((e) => e.source === 'session');
    d = await diffOf(big, project, at('large.docx'));
    check('2b: a document over 2 MB is compared as a smaller one is', same(list.map((e) => [e.relPath, e.status, e.additions, e.deletions]), [['large.docx', 'modified', 1, 1]]) && !d.binary && d.current.includes('Pack it all') && d.original.includes('Pack the goods'), [list, d.binary]);
    check("2b: … its copy is a file of its own, not in the session's", fs.readdirSync(copies).length === 1 && fs.statSync(path.join(copies, fs.readdirSync(copies)[0])).size === before.length && JSON.stringify(big).length < 4000 && changedFileCount(big, project) === 1, JSON.stringify(big).length);
    const crashed = new SessionStore(path.join(tmp, 'crash'), { copies: true });
    const lost = crashed.create({ cwd: project });
    lost.turns = [{ at: 0, createdAt: 6, text: 'one', files: {} }];
    fs.writeFileSync(at('crash.docx'), before);
    await noteChange(lost, lost.turns[0], at('crash.docx'), Buffer.from('x'), crashed);
    const again = { ...lost, turns: undefined, changes: undefined };
    readNotes(again, crashed);
    check('2b: … and it is known after a crash', same([again.changes, again.turns], [lost.changes, lost.turns]) && again.turns[0].copies[at('crash.docx')].startsWith(path.join(tmp, 'crash/copies')), again.turns);
    fs.rmSync(at('crash.docx'));
    list = await revertChange(big, project, at('large.docx'));
    check('2b: Revert puts it back to the byte', bytes('large.docx').equals(before) && !list.some((e) => e.source === 'session') && changedFileCount(big, project) === 0, list);
    big.turns.push({ at: 1, createdAt: 7, text: 'two', files: {} });
    await inBig(readFile, { path: 'large.docx' });
    await inBig(editDocument, change);
    const kept = JSON.parse(JSON.stringify(big));
    let undone = await undoTurn(big, project, 1);
    check('2b: Undo of the turn does too, and the turn has nothing left to undo', undone.undone && same(undone.restored, ['large.docx']) && !undone.skipped.length && bytes('large.docx').equals(before) && same(turn().copies, {}) && same(turn().skipped, []), undone);
    await inBig(readFile, { path: 'large.docx' });
    await inBig(editDocument, change);
    undone = await rewindSession(kept, project, 1);
    check('2b: … and Rewind, after the session was saved', same(undone.restored, ['large.docx']) && bytes('large.docx').equals(before), undone);

    // Nothing is put back when the copy is gone, or holds something else
    await inBig(readFile, { path: 'large.docx' });
    await inBig(editDocument, change);
    const now = bytes('large.docx');
    const [copy] = fs.readdirSync(copies).map((n) => path.join(copies, n));
    fs.writeFileSync(copy, 'PK');
    const why = await revertChange(big, project, at('large.docx')).then(() => '', (e) => e.message);
    const left = await rewindSession(JSON.parse(JSON.stringify(big)), project, 0);
    check('2b: a file stays as it is when its copy is not what was put there', /copy from before the change is no longer there/.test(why) && same(left.skipped, ['large.docx']) && !left.deleted.length && bytes('large.docx').equals(now), { why, left });
    fs.rmSync(copy);
    check('2b: … or is gone', /no longer there/.test(await revertChange(big, project, at('large.docx')).then(() => '', (e) => e.message)) && (await diffOf(big, project, at('large.docx'))).binary === true && bytes('large.docx').equals(now));

    // Together they have a limit: those used last stay
    const few = path.join(tmp, 'few');
    const put = (n) => copyInto(few, Buffer.alloc(1000, n), 2500);
    const three = [1, 2, 3].map((n) => {
      const file = put(n);
      fs.utimesSync(file, n, n);
      return file;
    });
    put(2);
    put(4);
    check('2b: over their limit the ones used longest ago go', same(three.map((f) => fs.existsSync(f)), [false, true, false]) && fs.readdirSync(few).length === 2, fs.readdirSync(few));

    // They go with the last session that has a use for them
    await noteChange(big, null, at('large.docx'), Buffer.from('x'), store);
    fs.writeFileSync(at('other.bin'), Buffer.alloc(3_000_000, 7));
    await noteChange(big, turn(), at('other.bin'), Buffer.from('x'), store);
    const used = () => fs.readdirSync(copies).length;
    const fork = store.fork(big.id);
    fs.writeFileSync(path.join(copies, '5-abc'), 'nobody');
    dropCopies(store, () => []);
    const [mine] = [used()];
    store.delete(big.id);
    dropCopies(store, () => []);
    const forked = used();
    const text = JSON.stringify(fork);
    store.delete(fork.id);
    dropCopies(store, () => [text]);
    const trashed = used();
    dropCopies(store, () => []);
    check('2b: a copy goes when no session has a use for it, a fork or one in the trash neither', mine >= 1 && forked === mine && trashed === mine && used() === 0, [mine, forked, trashed, used()]);

    // Over 50 MB: to the Trash before it is changed, and the user is told
    const huge = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(MAX_COPY, 1)]);
    fs.writeFileSync(at('huge.docx'), huge);
    const third = store.create({ cwd: project });
    const first3 = { at: 0, createdAt: 9, text: 'x', files: {} };
    third.turns = [first3];
    const said = lostNote(third, first3, at('huge.docx'), huge.length, store);
    await noteChange(third, first3, at('huge.docx'), Buffer.from('new'), store);
    const inTrash = fs.readdirSync(process.env.SILO_HARNESS_TRASH_DIR).filter((n) => n.startsWith('huge.docx'));
    check('2b: one over 50 MB goes to the Trash first, and the card says so', said === 'Too large to undo here (over 50 MB): the file from before the change goes to the Trash.' && inTrash.length === 1 && fs.statSync(path.join(process.env.SILO_HARNESS_TRASH_DIR, inTrash[0])).size === huge.length && same(third.turns[0].skipped, [at('huge.docx')]), { said, inTrash });
    check('2b: … once in a turn, and never of a small one', lostNote(third, first3, at('huge.docx'), huge.length, store) === '' && lostNote(third, first3, at('small.docx'), 9999, store) === '' && lostNote(third, first3, at('b.docx'), huge.length) === '');
    check('2b: … Revert says where it is', /Look in the Trash/.test(await revertChange(third, project, at('huge.docx')).then(() => '', (e) => e.message)));
    const trashDir = process.env.SILO_HARNESS_TRASH_DIR;
    process.env.SILO_HARNESS_TRASH_DIR = at('huge.docx');
    const refused = await noteChange(third, { at: 0, createdAt: 10, text: 'x', files: {} }, at('huge.docx'), Buffer.from('new'), store).then(() => '', (e) => e.message);
    process.env.SILO_HARNESS_TRASH_DIR = trashDir;
    check('2b: … and when it cannot go there, it is not changed', /^Not written: no copy of huge\.docx could be kept/.test(refused), refused);
    // A run for a script: as before, by name only
    const alone = { id: 'r', messages: [], turns: [{ at: 0, createdAt: 1, text: '', files: {} }] };
    await noteChange(alone, alone.turns[0], at('large.docx'), Buffer.from('x'), new SessionStore(path.join(tmp, 'run')));
    check('2b: a run for a script keeps no copies', same(Object.values(alone.changes), [{ original: null, skipped: true, wrote: alone.changes[at('large.docx')].wrote, over: alone.changes[at('large.docx')].over }]) && /No copy of this file was kept/.test(await revertChange(alone, project, at('large.docx')).then(() => '', (e) => e.message)), alone.changes);
    for (const n of ['large.docx', 'huge.docx', 'other.bin']) fs.rmSync(at(n));
  }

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
  // One person's changes carry no name in the text (docx-read.ts), and signs that somebody typed are only text
  await call(writeDocument, { path: 'one.docx', content: 'Within 30(thirty) days. Type {++x++} here.' });
  p = await page(at('one.docx'));
  check('4: signs that look like a change are text where nobody tracked one', p.html.includes('Type {++x++} here') && !/<ins|tracked change/.test(p.html), body(p.html));
  await call(editDocument, { path: 'one.docx', edits: [{ old_text: '30', new_text: '45' }] });
  p = await page(at('one.docx'));
  check('4: changes by one person alone', /<del title="Taken out by [^"]+">30<\/del><ins title="Added by [^"]+">45<\/ins>\(thirty\) days/.test(p.html) && /\d tracked changes?: /.test(p.html), body(p.html));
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
