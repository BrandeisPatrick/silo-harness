// What a write or an edit does to its file (tools/file-change.ts, platform/line-diff.ts): whole lines of the file on the
// disk with three around them, its line numbers, and counts. The approval card gets it before anything is written, the
// call's row and the stored conversation the same afterwards; the write goes by what the card showed, or is refused.
// Run: npm run build && node test/file-change.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done, same } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');
const { lineChanges, countLines, splitLines } = dist('platform');
const { fileChange, cutChange, keptChange, MAX_COMPARED } = dist('tools/file-change.js');
const { readFile, writeFile, editFile } = dist('tools/fs.js');
const { countDiff } = dist('workspace/changes.js');
const { remoteEvent, remoteItem } = dist('remote/sanitize.js');

(async () => {
  // ---------- 1. Lines against lines ----------
  /** The second text, made from the first and what is said to differ */
  const applied = (a, b) => {
    const out = [];
    let at = 0;
    for (const c of lineChanges(a, b)) {
      out.push(...a.slice(at, c.a), ...b.slice(c.b, c.bEnd));
      at = c.aEnd;
    }
    return [...out, ...a.slice(at)];
  };
  let seed = 7;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  /** The length of the longest common subsequence, the plain way */
  const lcs = (a, b) => {
    let prev = new Array(b.length + 1).fill(0);
    for (const x of a) {
      const cur = [0];
      b.forEach((y, j) => cur.push(x === y ? prev[j] + 1 : Math.max(prev[j + 1], cur[j])));
      prev = cur;
    }
    return prev[b.length];
  };
  let wrong = null;
  for (let i = 0; i < 400 && !wrong; i++) {
    const a = Array.from({ length: rnd(14) }, () => 'abcd'[rnd(4)]);
    const b = Array.from({ length: rnd(14) }, () => 'abcd'[rnd(4)]);
    const n = countLines(lineChanges(a, b));
    const common = lcs(a, b);
    if (!same(applied(a, b), b) || n.added !== b.length - common || n.removed !== a.length - common) wrong = { a, b, n };
  }
  check('1: what differs turns the one into the other, with as few lines as can be', !wrong, wrong);
  const long = Array.from({ length: 9000 }, (_, i) => (i % 5 ? `line ${i}` : '}'));
  const longer = long.flatMap((l, i) => (i % 1000 === 500 ? ['new a', 'new b', l] : i % 1500 === 700 ? [] : [l]));
  const t0 = Date.now();
  const n = countLines(lineChanges(['first', ...long, 'last'], ['1st', ...longer, 'end']));
  check('1: … also in a file of thousands of lines, at once', n.added === 18 + 2 && n.removed === 6 + 2 && same(applied(long, longer), longer) && Date.now() - t0 < 3000, { n, ms: Date.now() - t0 });
  const other = Array.from({ length: 5000 }, (_, i) => `other ${i}`);
  check('1: … and in one with nothing in common', same(countLines(lineChanges(long, other)), { added: 5000, removed: 9000 }));
  check('1: a Windows line end and the last one start no line of their own', same(splitLines('a\r\nb\r\n'), ['a', 'b']) && same(splitLines(''), []) && same(splitLines('\n'), ['']));

  // ---------- 2. The picture of it ----------
  const file = (...lines) => Buffer.from(lines.join('\n') + '\n');
  const ten = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  const changed = [...ten];
  changed[9] = 'LINE 10';
  changed.splice(30, 1, 'a', 'b');
  let c = fileChange('write', file(...ten), file(...changed));
  check('2: a file is there: whole lines that differ, three around each, with the file\'s own numbers', c.kind === 'overwrite' && c.added === 3 && c.removed === 2 && c.hunks.length === 2 && same(c.hunks[0], { old: 7, new: 7, lines: [' line 7', ' line 8', ' line 9', '-line 10', '+LINE 10', ' line 11', ' line 12', ' line 13'] }) && same(c.hunks[1], { old: 28, new: 28, lines: [' line 28', ' line 29', ' line 30', '-line 31', '+a', '+b', ' line 32', ' line 33', ' line 34'] }), c);
  c = fileChange('edit', file(...ten), file('new', ...ten.slice(0, 5), 'x', ...ten.slice(5)));
  check('2: changes whose lines around touch are one piece', c.hunks.length === 1 && c.hunks[0].old === 1 && c.hunks[0].new === 1 && c.hunks[0].lines[0] === '+new' && c.hunks[0].lines.length === 10, c);
  c = fileChange('write', null, file('a', 'b'));
  check('2: a new file is all added, from line 1', c.kind === 'new' && same([c.added, c.removed], [2, 0]) && same(c.hunks, [{ old: 1, new: 1, lines: ['+a', '+b'] }]), c);
  c = fileChange('write', file('a', 'b'), Buffer.from('a\r\nb\r\n'));
  check('2: line ends alone: no line is counted, and it says so', c.added + c.removed === 0 && !c.hunks.length && c.ends === true, c);
  check('2: nothing changes: nothing is said', !fileChange('write', file('a'), file('a')).ends);
  c = fileChange('write', file('a', 'b'), Buffer.from([0x61, 0, 1, 2]));
  check('2: no text, or too large: not compared, and it says which', c.unshown === 'binary' && !c.hunks.length && fileChange('write', file('a'), Buffer.alloc(MAX_COMPARED + 1, 'a')).unshown === 'large', c);
  c = fileChange('edit', Buffer.from('caf\xe9\nb\n', 'latin1'), Buffer.from('caf\xe9\nc\n', 'latin1'));
  check('2: a file that is not UTF-8 shows its one changed line', same(c.hunks[0].lines, [' café', '-b', '+c']), c);
  check('2: the Changes pane counts the same way', same(countDiff(ten.join('\n'), changed.join('\n')), { additions: 3, deletions: 2 }));
  const big = fileChange('write', file('x'), file(...Array.from({ length: 3000 }, (_, i) => `l${i}`)));
  const kept = keptChange(big);
  check('2: what is kept has an end, the counts stay whole', kept.hunks[0].lines.length === 2000 && kept.cut === 1001 && kept.added === 3000 && kept.removed === 1, { cut: kept.cut, n: kept.hunks[0].lines.length });
  check('2: … and cut again for a phone it says how much is missing in all', cutChange(kept, 10, 1e6).cut === 2991);
  check('2: a new file\'s lines are kept once, in the call', same(keptChange(fileChange('write', null, file('a'))), { kind: 'new', added: 1, removed: 0, hunks: [] }));

  // ---------- 3. The tools: the card shows what will be written ----------
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-change-')));
  const put = (name, text) => fs.writeFileSync(path.join(tmp, name), text);
  const get = (name) => fs.readFileSync(path.join(tmp, name), 'utf8');
  let card;
  let meanwhile = null;
  const ctx = {
    cwd: tmp,
    sessionId: 'change-1',
    beforeChange() {},
    approve: async (_name, _detail, _file, opts) => {
      card = opts?.change;
      await meanwhile?.();
      return { ok: true };
    },
  };
  const run = async (tool, args) => {
    card = undefined;
    return tool.run(args, ctx).catch((e) => ({ content: `ERROR: ${e.message}` }));
  };
  put('server.js', 'const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n');
  await run(readFile, { path: 'server.js' });
  let r = await run(writeFile, { path: 'server.js', content: 'const a = 1;\nconst b = 20;\nconst c = 3;\n' });
  check('3: write_file over a file that is there: one line, not the whole file; its line ends are kept and no news', card.kind === 'overwrite' && same([card.added, card.removed, card.ends], [1, 1, undefined]) && same(r.change, card) && get('server.js').includes('20;\r\n'), { card, r });
  put('many.js', 'x();\ny();\nx();\ny();\nz();\nx();\n');
  await run(readFile, { path: 'many.js' });
  r = await run(editFile, { path: 'many.js', old_string: 'x();', new_string: 'x(1);', replace_all: true });
  check('3: replace_all counts every place', same([card.kind, card.added, card.removed], ['edit', 3, 3]) && same(r.change, card), card);
  r = await run(editFile, { path: 'many.js', old_string: 'y', new_string: 'w', replace_all: true });
  check('3: a part of a line is the whole line', card.hunks[0].lines.includes('-y();') && card.hunks[0].lines.includes('+w();'), card);
  r = await run(writeFile, { path: 'new.js', content: 'one\ntwo\n' });
  check('3: a new file', card.kind === 'new' && card.added === 2 && card.hunks[0].lines.length === 2 && r.change.hunks.length === 0 && /^Created/.test(r.content), { card, r });

  await run(readFile, { path: 'server.js' });
  const mtime = fs.statSync(path.join(tmp, 'server.js')).mtime;
  meanwhile = () => {
    // (the same size and time as before: only its text tells)
    put('server.js', get('server.js').replace('c = 3', 'c = 4'));
    fs.utimesSync(path.join(tmp, 'server.js'), mtime, mtime);
  };
  r = await run(writeFile, { path: 'server.js', content: 'gone\n' });
  check('3: a file that changed while the card waited is not written over, whatever its time says', /^ERROR: Not written: .*changed on disk/.test(r.content) && get('server.js').includes('c = 4'), r);
  await run(readFile, { path: 'server.js' });
  meanwhile = () => put('server.js', `${get('server.js')}// more\r\n`);
  r = await run(editFile, { path: 'server.js', old_string: 'const a = 1;', new_string: 'const a = 100;' });
  check('3: … nor edited', /changed on disk since you read it/.test(r.content) && get('server.js').includes('a = 1;') && get('server.js').includes('// more'), r);
  meanwhile = () => put('later.js', 'by hand\n');
  r = await run(writeFile, { path: 'later.js', content: 'x\n' });
  check('3: a new file that somebody made meanwhile is left alone', card.kind === 'new' && /^ERROR: Not written/.test(r.content) && get('later.js') === 'by hand\n', r);
  await run(readFile, { path: 'many.js' });
  meanwhile = () => fs.rmSync(path.join(tmp, 'many.js'));
  r = await run(writeFile, { path: 'many.js', content: 'x\n' });
  check('3: one that is gone by then is not made again', /^ERROR: Not written/.test(r.content) && !fs.existsSync(path.join(tmp, 'many.js')), r);
  meanwhile = null;
  fs.rmSync(tmp, { recursive: true, force: true });

  // ---------- 4. The app: the card, the row, the stored conversation, the phone ----------
  const app = await runApp(projectDir, 'file-change', { permissionMode: 'ask' });
  const { rt, state, cwd, of, idle, call } = app;
  const at = (name) => path.join(cwd, name);
  async function one(answer, ...calls) {
    const id = rt.create({ cwd, foreground: false }).id;
    state.replies.push(...calls.map((c) => ({ toolCalls: [c] })), { content: 'done' });
    const off = app.app.events.on((sid, ev) => {
      if (sid === id && ev.type === 'approval_request') setTimeout(() => rt.respondApproval(ev.id, answer(ev) !== false), 5);
    });
    rt.send(id, 'Go');
    await idle(id);
    off();
    return { id, cards: of(id, 'approval_request'), ends: of(id, 'tool_end') };
  }
  const text = 'const http = require("http");\n\nconst port = 3000;\n\nlisten(port);\n';
  fs.writeFileSync(at('server.js'), text);
  const write = () => call('write_file', { path: 'server.js', content: text.replace('3000', '8080') });
  const read = () => call('read_file', { path: 'server.js' });
  let got = await one(() => true, read(), write());
  const [shown] = got.cards;
  const end = got.ends[1];
  check('4: the card has the change, and the row the same', shown?.change?.kind === 'overwrite' && same([shown.change.added, shown.change.removed], [1, 1]) && same(end.change, shown.change), { shown, end });
  const stored = dist('sessions').toTranscript(rt.get(got.id)).find((i) => i.role === 'tool' && i.name === 'write_file');
  check('4: … and the conversation when it is opened again', same(stored?.change, shown?.change), stored);
  check('4: the model reads none of it', !JSON.stringify(state.requests.at(-1).payload.messages).includes('hunks'));
  fs.writeFileSync(at('server.js'), text);
  got = await one(() => false, read(), write());
  check('4: denied: nothing is written, and the row has no change', fs.readFileSync(at('server.js'), 'utf8') === text && got.cards[0].change && !got.ends[1].change, got.ends[1]);

  app.app.updateConfig({ permissions: { allow: [], ask: ['Write', 'Edit'], deny: [] }, permissionMode: 'acceptEdits' });
  got = await one(() => true, read(), write());
  check("4: a rule's own card has it too, and there is no second one", got.cards.length === 1 && got.cards[0].change?.kind === 'overwrite' && same(got.ends[1].change, got.cards[0].change), got.cards);
  fs.writeFileSync(at('server.js'), text);
  got = await one(() => fs.writeFileSync(at('server.js'), `${text}// by hand\n`), read(), call('edit_file', { path: 'server.js', old_string: '3000', new_string: '1' }));
  check('4: … and the write goes by what that card showed', !got.ends[1].ok && /changed on disk/.test(got.ends[1].result) && fs.readFileSync(at('server.js'), 'utf8').includes('3000'), got.ends[1]);
  got = await one(() => fs.writeFileSync(at('server.js'), `${text}\n\n\n\n\nmore\n`), call('edit_file', { path: 'server.js', old_string: 'more', new_string: 'less' }), call('edit_file', { path: 'server.js', old_string: 'listen(port)', new_string: 'listen(1)' }));
  check('4: … also of a file the agent never read', /Not written: the file changed on disk while this waited|not found|changed on disk/.test(got.ends[0].result), got.ends);

  const longOne = { type: 'approval_request', id: 'x', name: 'write_file', detail: 'd', mode: 'ask', alwaysLabel: '', projectLabel: '', change: big };
  const phone = remoteEvent(longOne);
  check('4: a phone gets as much of a long one as of a long result, and what is left out', phone.change.cut > 0 && phone.change.added === 3000 && JSON.stringify(phone.change).length < 60_000, phone.change.cut);
  check('4: … in a conversation it opens too', remoteItem({ role: 'tool', name: 'write_file', args: '{}', result: '', ok: true, change: big }).change.cut > 0);
  await app.mock.close();
  done();
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
