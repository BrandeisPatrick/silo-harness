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
const { work } = dist('office/child.js');
const { docx } = require('./support/docx.js')(dist);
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
  check('1: one change of it cannot be undone alone', /undo the whole file/.test(await undoChangePart(session, project, at('pandoc.docx'), { oldStart: 1, newStart: 1, oldLines: [], newLines: [] }).then(() => '', (e) => e.message)));
  check('1: the count without the texts is the same', changedFileCount(session, project) === 3);

  // What somebody else tracked elsewhere is no change of this session, though it has one more author now
  {
    const W = (inside) => `<w:p>${inside}</w:p>`;
    const words = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
    fs.writeFileSync(at('two.docx'), docx(W(words('Pay {++now++}')) + W(`<w:ins w:id="1" w:author="Lee, Ann (Legal)">${words('Main St 1')}</w:ins>`) + W(words('within 30 days'))));
    await call(readFile, { path: 'two.docx' });
    await call(editDocument, { path: 'two.docx', edits: [{ old_text: '30', new_text: '45' }] });
    const [entry, seen] = [(await listChanges(session, project)).find((e) => e.relPath === 'two.docx'), await diffOf(session, project, at('two.docx'))];
    check('1: one tracked change is one line, whoever tracked others before', same([entry.additions, entry.deletions, seen.additions, seen.deletions], [1, 1, 1, 1]) && seen.original.split('\n')[1] === '{++Main St 1++}(Lee, Ann (Legal))' && seen.current.split('\n')[1] === seen.original.split('\n')[1], [entry, seen]);
    const parts = seen.tracked && [seen.tracked.original, seen.tracked.current].map((t) => Object.entries(t).map(([n, list]) => `${n}: ${list.map((x) => (x.change ? `${x.change} ${x.text}` : x.text)).join('|')}`));
    check('1: … and the diff says which pieces of a line are changes', same(parts, [['2: ins Main St 1'], ['2: ins Main St 1', '3: within |del 30|ins 45| days']]) && seen.tracked.current[2][0].by === 'Lee, Ann (Legal)', seen.tracked);
    await revertChange(session, project, at('two.docx'));
    check('1: a workbook has none', (await diffOf(session, project, at('openpyxl.xlsx'))).tracked === undefined);
  }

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
    check('2b: a run for a script keeps no copies', same(Object.values(alone.changes), [{ original: null, skipped: true, wrote: alone.changes[at('large.docx')].wrote, over: alone.changes[at('large.docx')].over, log: alone.changes[at('large.docx')].log }]) && /No copy of this file was kept/.test(await revertChange(alone, project, at('large.docx')).then(() => '', (e) => e.message)), alone.changes);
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
  // Changes and struck-out text as the preview draws them, whatever else stands in the document
  const xml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const run = (t, tag = 't', look = '') => `<w:r>${look}${t.split('\n').map((l) => `<w:${tag} xml:space="preserve">${xml(l)}</w:${tag}>`).join('<w:br/>')}</w:r>`;
  const STRUCK = '<w:rPr><w:strike/></w:rPr>';
  let changeId = 1;
  const by = (who, kind, t, look = '') => `<w:${kind} w:id="${changeId++}" w:author="${xml(who)}" w:date="2026-01-01T00:00:00Z">${run(t, kind === 'del' ? 'delText' : 't', look)}</w:${kind}>`;
  const drawn = (documentBody, more) => work({ do: 'preview', ext: 'docx' }, [docx(documentBody, more)]).text;
  const LEE = 'Lee, Ann (Legal) "x" <b>';
  const ins = (who, t) => `<ins title="Added by ${xml(who)}">${t}</ins>`;
  const del = (who, t) => `<del title="Taken out by ${xml(who)}">${t}</del>`;
  let html = drawn(`<w:p>${run('One ')}${by(LEE, 'ins', 'two')}${by('Bob', 'del', 'three')}${run(' (Bob)')}</w:p>`);
  check('4: names with brackets and quotes in them, beside another one', html.includes(`<p>One ${ins(LEE, 'two')}${del('Bob', 'three')} (Bob)</p>`) && html.includes('2 tracked changes'), html);
  for (const [people, who] of [['one person', 'Ann'], ['two people', 'Bob']]) {
    html = drawn(`<w:p>${run('At ')}${by('Ann', 'ins', 'Main St 1\nBerlin')}${run(' end')}</w:p><w:tbl><w:tr><w:tc><w:p>${by(who, 'del', 'old | 1\n\nold 2')}</w:p></w:tc><w:tc><w:p>${run('b')}</w:p></w:tc></w:tr></w:tbl>`);
    check(`4: a line break in a change of ${people}, also in a table`, html.includes(`<p>At ${ins('Ann', 'Main St 1')}</p>\n<p>${ins('Ann', 'Berlin')} end</p>`) && html.includes(`<th>${del(who, 'old | 1')}<br><br>${del(who, 'old 2')}</th>`) && html.includes('2 tracked changes'), html);
  }
  html = drawn(`<w:p>${run('typed {++a++}(Ann) {--b--} ~~c~~ and ')}${by('Ann', 'ins', 'real {--x--}')}</w:p><w:p>${run('[a](https://e.example/')}${by('Ann', 'ins', 'x')}${run(') [image 1: ')}${by('Ann', 'ins', 'y')}${run(']')}</w:p>`);
  check('4: signs that somebody typed beside a real change are text', html.includes(`<p>typed {++a++}(Ann) {--b--} ~~c~~ and ${ins('Ann', 'real {--x--}')}</p>`) && html.includes(`<p>[a](https://e.example/${ins('Ann', 'x')}) [image 1: ${ins('Ann', 'y')}]</p>`) && html.includes('3 tracked changes'), html);
  const cellOf = (inside) => `<w:tc>${inside}</w:tc>`;
  const small = `<w:tbl><w:tr>${cellOf(`<w:p>${run('in 1')}</w:p>`)}${cellOf(`<w:p>${run('in 2')}</w:p>`)}</w:tr></w:tbl>`;
  html = drawn(`<w:tbl><w:tr>${cellOf(`<w:p>${run('a \\')}</w:p>`)}${cellOf(`<w:p>${run('b <br> | c')}</w:p>`)}</w:tr><w:tr>${cellOf(small)}${cellOf(`<w:p>${run('d')}</w:p>`)}</w:tr></w:tbl><w:p>${run('|typed|')}</w:p><w:p>${run('| --- |')}</w:p>`);
  check('4: a table has the cells that it has, whatever is typed in them, and typed bars are none', html.includes('<th>a \\</th><th>b &lt;br&gt; | c</th>') && html.includes('<td>in 1 | in 2</td><td>d</td>') && html.includes('<p>|typed|</p>'), html);
  html = drawn(`<w:p>${run('a ')}${run('gone\nalso gone', 't', STRUCK)}${by('Ann', 'ins', 'new', STRUCK)}</w:p>`);
  check('4: struck-out text over two lines, and in a change', html.includes(`<p>a <s>gone</s></p>\n<p><s>also gone</s>${ins('Ann', '<s>new</s>')}</p>`), html);
  // (no XML has these signs; a file made to fool the preview may)
  html = drawn('<w:p><w:r><w:t>&#1;s&#2; &#3;I0&#4;made up&#x5; \x03I0\x04too\x05</w:t></w:r></w:p>');
  check('4: a file cannot hold the signs the preview goes by', html === '<p>s I0made up I0too</p>' || /<p>s I0made up I0too<\/p>/.test(html), html);
  const HEADER = { parts: { 'word/header1.xml': `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>${by('Bob', 'ins', 'Draft')}</w:p></w:hdr>` }, rels: '<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>', types: '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' };
  html = drawn(`<w:p>${by('Ann', 'ins', 'x')}</w:p>`, HEADER);
  check('4: a change in a header has the name of who made it', html.includes(`Header: ${ins('Bob', 'Draft')}`) && html.includes(`<p>${ins('Ann', 'x')}</p>`), html);
  const told = work({ do: 'read', ext: 'docx', room: 9000 }, [docx(`<w:p>${by('Ann', 'ins', 'x')}</w:p>`, HEADER)]).text;
  check('4: … also for the agent', told.includes('by Ann, Bob.') && told.includes('Header: {++Draft++}(Bob)') && told.includes('{++x++}(Ann)'), told);

  // The lines the Diff pane compares: plain text, and beside it which pieces of a line are changes, by whom
  const compared = (documentBody, more, room = 9e5) => work({ do: 'text', ext: 'docx', room }, [docx(documentBody, more)]);
  const tableOf = (inside) => `<w:tbl><w:tr><w:tc><w:p>${run('=')}${inside}${run('=')}</w:p></w:tc><w:tc><w:p>${run('b')}</w:p></w:tc></w:tr></w:tbl>`;
  const asLine = (x) => (x.change ? (x.change === 'ins' ? `{++${x.text}++}(${x.by ?? 'somebody'})` : `{--${x.text}--}(${x.by ?? 'somebody'})`) : x.text);
  let lines = compared(`<w:p>${run('Pay {++now++} ')}${by(LEE, 'ins', 'Main St 1\nBerlin')}${by('', 'del', 'x')}</w:p>${tableOf(by('Bob', 'del', 'a | b\nc') + run('~~', 't', STRUCK))}`, HEADER);
  check('4: the Diff pane: a name with brackets, a line break in a change, signs that somebody typed, a cell, a header', same(lines, {
    text: `[Header: {++Draft++}(Bob)]\nPay {++now++} {++Main St 1++}(${LEE})\n{++Berlin++}(${LEE}){--x--}(somebody)\n\n| ={--a \\| b--}(Bob)<br>{--c--}(Bob)~~~~~~= | b |\n| --- | --- |`,
    tracked: {
      1: [{ text: '[Header: ' }, { text: 'Draft', change: 'ins', by: 'Bob' }, { text: ']' }],
      2: [{ text: 'Pay {++now++} ' }, { text: 'Main St 1', change: 'ins', by: LEE }],
      3: [{ text: 'Berlin', change: 'ins', by: LEE }, { text: 'x', change: 'del' }],
      5: [{ text: '| =' }, { text: 'a \\| b', change: 'del', by: 'Bob' }, { text: '<br>' }, { text: 'c', change: 'del', by: 'Bob' }, { text: '~~~~~~= | b |' }],
    },
  }), lines);
  lines = compared(`<w:p>${run('one {++x++}')}</w:p><w:p>${run('two')}</w:p>`);
  check('4: … nothing is said to be a change where nobody tracked one', same(lines, { text: 'one {++x++}\ntwo' }), lines);
  lines = compared(`<w:p>${by('Ann', 'ins', 'one')}</w:p><w:p>${by('Ann', 'ins', 'two three')}</w:p>`, {}, 24);
  check('4: … and a line that is cut has no pieces', same(lines, { text: '{++one++}(Ann)\n{++two th', tracked: { 1: [{ text: 'one', change: 'ins', by: 'Ann' }] } }), lines);
  for (const name of ['pandoc.docx', 'libreoffice.docx']) {
    const file = fs.readFileSync(path.join(FIXTURES, name));
    const [seen, read] = [work({ do: 'text', ext: 'docx', room: 9e5 }, [file]).text.split('\n').filter((l) => !/^\[(Header|Footer): /.test(l)), work({ do: 'read', ext: 'docx', room: 9e5 }, [file]).text.split('\n')];
    check(`4: … the lines of ${name} are those that read_file shows, with the same numbers`, same(seen, read.slice(-seen.length)), [seen, read]);
  }

  // Paragraphs made at random: what each change and each other piece says is what is drawn, and nothing else is a change
  const off = [];
  let state = 11;
  const upTo = (n) => (state = (state * 48271) % 2147483647) % n;
  const one = (list) => list[upTo(list.length)];
  for (let i = 0; i < 400; i++) {
    const people = one([['Ann'], ['Ann', 'Bo (B)'], ['A) (b', 'C++}', '~~']]);
    const pieces = Array.from({ length: 1 + upTo(6) }, () => ({ kind: one(['', '', 'ins', 'del']), who: one(people), struck: !upTo(4), t: Array.from({ length: 1 + upTo(3) }, () => one(['word', '{++', '++}', '{--x--}', '~~', '(Ann)', '[', '](https://e.example)', '\n', ' | ', '\\', '<br>', '<ins>', '&#3;'])).join('') }));
    const inside = pieces.map((x) => (x.kind ? by(x.who, x.kind, x.t, x.struck ? STRUCK : '') : run(x.t, 't', x.struck ? STRUCK : ''))).join('');
    const cell = upTo(2);
    const out = drawn(cell ? `<w:tbl><w:tr><w:tc><w:p>${run('=')}${inside}${run('=')}</w:p></w:tc><w:tc><w:p>${run('b')}</w:p></w:tc></w:tr></w:tbl>` : `<w:p>${run('=')}${inside}${run('=')}</w:p>`);
    // Each letter with who changed it and whether it is struck out, once from the pieces, once from the page
    const want = pieces.flatMap((x) => [...x.t].filter((c) => /\S/.test(c)).map((c) => `${c}${x.kind}${x.kind ? x.who : ''}${x.struck ? '-' : ''}`));
    const has = [];
    let [now, who, struck] = ['', '', ''];
    const part = cell ? /<th>([^]*?)<\/th>/.exec(out)?.[1] ?? '' : out.replace(/^<p class="off">[^]*?<\/p>/, '');
    const plain = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    for (const [tag, open, name, words] of [...part.matchAll(/<(\/?(?:ins|del|s|p|br|a))(?: (?:title="(?:Added|Taken out) by ([^"]*)"|href="[^"]*"[^>]*))?>|([^<]+)/g)]) {
      if (words !== undefined) has.push(...[...plain(words)].filter((c) => /\S/.test(c)).map((c) => `${c}${now}${who}${struck}`));
      else if (/^(ins|del)$/.test(open)) [now, who] = [open, plain(name)];
      else if (/^\/(ins|del)$/.test(open)) [now, who] = ['', ''];
      else if (/^\/?s$/.test(open)) struck = open === 's' ? '-' : '';
      else if (!/^\/?(p|br|a)$/.test(open)) off.push([i, tag]);
    }
    // The Diff pane: a line in its pieces is the line, and its changes are those that are there
    const lines = compared(cell ? tableOf(inside) : `<w:p>${run('=')}${inside}${run('=')}</w:p>`);
    const shows = lines.text.split('\n').flatMap((l, n) => lines.tracked?.[n + 1] ?? [{ text: l }]);
    // (without what a cell has for a bar and a line, and ~~, which stands for what is struck out)
    const bare = (t) => (cell ? t.replace(/\\\|/g, '|').replace(/<br>/g, '') : t).replace(/~~/g, '').replace(/\s/g, '');
    const sum = (list) => list.reduce((o, [who, t]) => (o.length && o[o.length - 1][0] === who ? [...o.slice(0, -1), [who, o[o.length - 1][1] + t]] : [...o, [who, t]]), []).filter(([, t]) => t);
    const wanted = sum(pieces.map((x) => [x.kind ? `${x.kind} ${x.who}` : '', bare(x.t)]).filter(([, t]) => t));
    const given = sum(shows.map((x) => [x.change ? `${x.change} ${x.by}` : '', bare(x.change ? x.text : x.text.replace(cell ? /^\| =|= \| b \|$|^\| --- \| --- \|$/g : /^=|=$/g, ''))]).filter(([, t]) => t));
    if (!same(given, wanted) || !Object.entries(lines.tracked ?? {}).every(([n, parts]) => parts.map(asLine).join('') === lines.text.split('\n')[n - 1])) off.push([i, 'Diff pane', pieces, lines, given, wanted]);
    // (a link that happens to be typed is drawn as one, without its signs)
    if (/<a /.test(part)) continue;
    if (!same(has, ['=', ...want, '='])) off.push([i, pieces, part]);
  }
  check('4: 400 paragraphs and cells made at random are drawn as what they are, in the preview and in the Diff pane', !off.length, off.slice(0, 3));
  p = await page(path.join(FIXTURES, 'openpyxl.xlsx'));
  check('4: a workbook: each sheet as a grid, a formula at its result', p.html.includes('<h2>Sales</h2>') && p.html.includes('<th>F</th>') && p.html.includes('<td class="num">1,200.00 EUR</td>') && p.html.includes('<td class="open">=C2*D2</td>') && !p.html.includes('<h2>Rates</h2>'), body(p.html));
  check('4: … one that LibreOffice saved has the results, the formula at the pointer', /<td class="num" title="=C2\*D2">234\.00[^<]*<\/td>/.test((await page(path.join(FIXTURES, 'libreoffice.xlsx'))).html));
  p = await page(path.join(FIXTURES, 'slides.pptx'));
  check('4: slides, each with its notes', (p.html.match(/<section class="slide">/g) ?? []).length === 3 && p.html.includes('Slide 1 of 3') && p.html.includes('Say why.'), body(p.html));
  const deck = Zip.read(fs.readFileSync(path.join(FIXTURES, 'slides.pptx')));
  const words = (name) => [...deck.text(name).matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).find((t) => t.length > 3);
  const [slide, said] = deck.names().filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map((n) => [n, words(n)]).find(([, w]) => w);
  deck.set(slide, deck.text(slide).replace(new RegExp(`<a:r>(?:(?!</a:r>)[^])*<a:t>${said.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</a:t></a:r>`), '<a:r><a:t>~~kept~~ </a:t></a:r><a:r><a:rPr strike="sngStrike"/><a:t>gone</a:t></a:r>'));
  html = work({ do: 'preview', ext: 'pptx' }, [deck.bytes()]).text;
  check('4: struck-out text on a slide, and what somebody typed', html.includes('~~kept~~ <s>gone</s>'), html.slice(0, 900));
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
