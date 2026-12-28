// edit_file, headless with a fake ToolContext: the whitespace-tolerant fallback matches only where runs of whitespace
// differ (never "foo bar" for "foobar"), says when it was used, shows the closest lines when nothing matches, and an
// edit refuses a file that changed on disk since the session read it. Run: node test/edit-file.js <projectDir>
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { readFile, writeFile, editFile } = require(path.join(projectDir, 'dist/main/tools/fs.js'));
const { fuzzyFind, fuzzyMatch } = require(path.join(projectDir, 'dist/main/tools/find-text.js'));
const { check, done, sleep } = require('./support/check.js');

(async () => {
  // Pure matching
  check('fuzzyFind: "foo bar()" does not match "foobar();"', fuzzyFind('foobar();\n', 'foo bar()') === null, fuzzyFind('foobar();\n', 'foo bar()'));
  check('fuzzyFind: "returnx" does not match "return  x"', fuzzyFind('return  x\n', 'returnx') === null, fuzzyFind('return  x\n', 'returnx'));
  check('fuzzyFind: indentation only', fuzzyFind('a\n    if (x) {\n        y();\n    }\nb', 'if (x) {\n  y();\n}') === '    if (x) {\n        y();\n    }');
  check('fuzzyFind: inner runs of whitespace', fuzzyFind('let  x =   1;\n', 'let x = 1;') === 'let  x =   1;');
  check('fuzzyFind: a reflowed line', fuzzyFind('call(a,\n     b);\n', 'call(a, b);') === 'call(a,\n     b);');
  check('fuzzyFind: curly quotes and long dashes', fuzzyFind('say(“hi”) — ok\n', 'say("hi")  - ok') === 'say(“hi”) — ok');
  check('fuzzyFind: two places is ambiguous', fuzzyFind('a  b\nc\na   b\n', 'a b') === 'ambiguous');
  const m = fuzzyMatch('one\ntwo\n  three\n  four\n', 'three\nfour');
  check('fuzzyMatch: says the lines', m && m.startLine === 3 && m.endLine === 4, m);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-edit-'));
  const ctx = { cwd: tmp, sessionId: 'edit-1', approve: async () => ({ ok: true }), beforeChange() {} };
  const run = (tool, args, c = ctx) => tool.run(args, c).then((r) => r.content, (e) => `ERROR: ${e.message}`);
  const f = path.join(tmp, 'a.js');

  fs.writeFileSync(f, 'function foo() {\n    return 1;\n}\nfoobar();\n');
  let out = await run(editFile, { path: 'a.js', old_string: 'foo bar()', new_string: 'x()' });
  check('edit: the squashed-whitespace match now fails', out.startsWith('ERROR: old_string was not found') && fs.readFileSync(f, 'utf8').includes('foobar();'), out);
  check('edit: … and shows the closest lines, numbered', out.includes('The closest lines in the file:') && /4\| foobar\(\);/.test(out) && out.includes('Read the file and copy the text exactly'), out);
  out = await run(editFile, { path: 'a.js', old_string: 'function foo() {\n  return 1;\n}', new_string: 'function foo() {\n    return 2;\n}' });
  check('edit: an indentation-only difference matches and says so', /\(1 replacement; matched ignoring whitespace at lines 1–3\)$/.test(out) && fs.readFileSync(f, 'utf8').includes('return 2;'), out);
  out = await run(editFile, { path: 'a.js', old_string: 'return 2;', new_string: 'return 3;' });
  check('edit: an exact match says nothing more', /\(1 replacement\)$/.test(out), out);
  out = await run(editFile, { path: 'a.js', old_string: 'zzz qqq unrelated', new_string: 'x' });
  check('edit: no hint when no line is close', out.startsWith('ERROR:') && !out.includes('closest lines'), out);

  // Stale reads
  const g = path.join(tmp, 'b.txt');
  fs.writeFileSync(g, 'alpha\nbeta\n');
  out = await run(editFile, { path: 'b.txt', old_string: 'alpha', new_string: 'ALPHA' });
  check('stale: a file never read is not refused', out.startsWith('Edited'), out);
  await run(readFile, { path: 'b.txt' });
  await sleep(20);
  fs.writeFileSync(g, 'ALPHA\nbeta\ngamma by the user\n');
  out = await run(editFile, { path: 'b.txt', old_string: 'beta', new_string: 'BETA' });
  check('stale: a file changed on disk since the read is refused', /changed on disk since you read it; read it again/.test(out) && fs.readFileSync(g, 'utf8').includes('\nbeta\n'), out);
  out = await run(editFile, { path: 'b.txt', old_string: 'beta', new_string: 'BETA' }, { ...ctx, sessionId: 'edit-2' });
  check('stale: another session that never read it is not refused', out.startsWith('Edited'), out);
  await run(readFile, { path: 'b.txt' });
  out = await run(editFile, { path: 'b.txt', old_string: 'gamma', new_string: 'GAMMA' });
  check('stale: after a re-read the edit runs', out.startsWith('Edited'), out);
  out = await run(editFile, { path: 'b.txt', old_string: 'GAMMA', new_string: 'gamma' });
  check("stale: the agent's own edit updates the record", out.startsWith('Edited'), out);
  await run(writeFile, { path: 'b.txt', content: 'new\ncontent\n' });
  out = await run(editFile, { path: 'b.txt', old_string: 'content', new_string: 'CONTENT' });
  check("stale: the agent's own write updates the record", out.startsWith('Edited'), out);

  // ---------- Several edits in one call (edits) ----------
  // Applied in order, each to the result of the one before; one that does not match writes nothing and is named; the
  // card shows every change; the rewind snapshot is taken once, before the write.
  const { noteChange, rewindSession } = require(path.join(projectDir, 'dist/main/sessions'));
  const { parseEditPreview } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer/widgets/diff.js'), 'utf8').replace(/^import .*$/gm, '')));
  const h = path.join(tmp, 'm.txt');
  const original = 'alpha one\nbeta two\ngamma three\ndelta four\nepsilon five\n';
  const calls = { approve: [], snap: [] };
  const mctx = {
    ...ctx,
    sessionId: 'edit-multi',
    approve: async (name, detail, target) => (calls.approve.push({ name, detail, target }), { ok: true }),
    beforeChange: (f) => calls.snap.push(f),
  };
  // (each scenario as a session of its own: the file is rewritten here, which a session that wrote it would refuse)
  let scenario = 0;
  const reset = (text = original) => {
    mctx.sessionId = `edit-multi-${++scenario}`;
    fs.writeFileSync(h, text);
    calls.approve.length = 0;
    calls.snap.length = 0;
  };

  // order: the second replacement finds what the first made
  reset();
  out = await run(editFile, { path: 'm.txt', edits: [{ old_string: 'beta two', new_string: 'BETA two' }, { old_string: 'BETA two\ngamma', new_string: 'BETA-GAMMA' }, { old_string: 'epsilon', new_string: 'EPSILON' }] }, mctx);
  check('edits: applied in order, each on the result of the one before', fs.readFileSync(h, 'utf8') === 'alpha one\nBETA-GAMMA three\ndelta four\nEPSILON five\n', fs.readFileSync(h, 'utf8'));
  check('edits: the result counts the edits and the replacements', out === `Edited ${h} (3 edits, 3 replacements)`, out);
  check('edits: one approval, for the file, one snapshot before the write', calls.approve.length === 1 && calls.approve[0].name === 'edit_file' && calls.approve[0].target === h && calls.snap.length === 1 && calls.snap[0] === h, calls);
  const card = parseEditPreview(calls.approve[0].detail);
  check('edits: the card shows every change, as the lines they span before and after', card && card.path === h && card.oldText === 'beta two\ngamma three\ndelta four\nepsilon five' && card.newText === 'BETA-GAMMA three\ndelta four\nEPSILON five', card);

  // all or nothing: a later edit that does not match writes nothing, and the error names it
  reset();
  out = await run(editFile, { path: 'm.txt', edits: [{ old_string: 'alpha', new_string: 'ALPHA' }, { old_string: 'zzz not here qqq', new_string: 'x' }, { old_string: 'delta', new_string: 'DELTA' }] }, mctx);
  check('edits: one that does not match: nothing written', fs.readFileSync(h, 'utf8') === original && calls.approve.length === 0 && calls.snap.length === 0, { file: fs.readFileSync(h, 'utf8'), calls });
  check('edits: … the error names it and says nothing was written', /^ERROR: edits\[1\]: old_string was not found in .*m\.txt.*Nothing was written: none of the 3 edits was made\.$/s.test(out), out);
  out = await run(editFile, { path: 'm.txt', edits: [{ old_string: 'one', new_string: '1' }, { old_string: 'o', new_string: '0' }] }, mctx);
  check('edits: an ambiguous one names itself too', /^ERROR: edits\[1\]: old_string occurs \d+ times; make it unique or set replace_all=true/.test(out) && fs.readFileSync(h, 'utf8') === original, out);

  // overlapping: an edit whose text an earlier one replaced no longer matches (nothing written); one that builds on it does
  reset();
  out = await run(editFile, { path: 'm.txt', edits: [{ old_string: 'beta two\ngamma', new_string: 'BG' }, { old_string: 'gamma three', new_string: 'G3' }] }, mctx);
  check('edits: overlapping, the second\'s text was replaced by the first: nothing written, edits[1] named', out.startsWith('ERROR: edits[1]: old_string was not found') && fs.readFileSync(h, 'utf8') === original, out);
  out = await run(editFile, { path: 'm.txt', edits: [{ old_string: 'gamma three', new_string: 'gamma 3' }, { old_string: 'beta two\ngamma 3', new_string: 'beta+gamma' }] }, mctx);
  check('edits: overlapping, the second spans the first\'s result: both made', out === `Edited ${h} (2 edits, 2 replacements)` && fs.readFileSync(h, 'utf8') === 'alpha one\nbeta+gamma\ndelta four\nepsilon five\n', out);

  // replace_all inside the list, a whitespace-tolerant match, the list given as a JSON string
  reset('a = 1;\nb = 1;\nfunction f() {\n    return a;\n}\n');
  out = await run(editFile, { path: 'm.txt', edits: JSON.stringify([{ old_string: '= 1;', new_string: '= 2;', replace_all: true }, { old_string: 'function f() {\n  return a;\n}', new_string: 'const f = () => a;' }]) }, mctx);
  check('edits: replace_all and a loose match in the list (given as JSON text)', fs.readFileSync(h, 'utf8') === 'a = 2;\nb = 2;\nconst f = () => a;\n' && out === `Edited ${h} (2 edits, 3 replacements; edits[1] matched ignoring whitespace at lines 3–5)`, out);

  // the forms: both at once, an empty list, an empty old_string; the single form unchanged
  reset();
  for (const [label, args, want] of [
    ['both forms', { path: 'm.txt', old_string: 'alpha', new_string: 'A', edits: [{ old_string: 'beta', new_string: 'B' }] }, 'ERROR: Give old_string and new_string, or edits, not both.'],
    ['an empty list', { path: 'm.txt', edits: [] }, 'ERROR: edits must be a non-empty list of { old_string, new_string, replace_all? }.'],
    ['an empty old_string', { path: 'm.txt', edits: [{ old_string: 'alpha', new_string: 'A' }, { old_string: '', new_string: 'x' }] }, 'ERROR: edits[1]: old_string must not be empty'],
    ['neither form', { path: 'm.txt' }, 'ERROR: old_string must not be empty'],
  ]) {
    out = await run(editFile, args, mctx);
    check(`edits: ${label} is refused, nothing written`, out === want && fs.readFileSync(h, 'utf8') === original, out);
  }
  out = await run(editFile, { path: 'm.txt', old_string: 'alpha one', new_string: 'ALPHA one' }, mctx);
  const single = parseEditPreview(calls.approve[0]?.detail ?? '');
  check('edits: the single form is as before (its card: the text and its replacement)', out === `Edited ${h} (1 replacement)` && single && single.oldText === 'alpha one' && single.newText === 'ALPHA one', { out, single });
  check('edits: the schema keeps the single form and adds the list', editFile.parameters.required.join() === 'path' && editFile.parameters.properties.edits.type === 'array' && editFile.parameters.properties.old_string && /all or nothing/.test(editFile.parameters.properties.edits.description));

  // rewind: the snapshot taken before the write brings the file back
  reset();
  const turn = { at: 0, createdAt: 1, text: 'edit several places', files: {} };
  const session = { id: 'r', title: 't', createdAt: 0, updatedAt: 0, messages: [{ role: 'user', content: 'edit several places' }, { role: 'assistant', content: 'done' }], turns: [turn] };
  out = await run(editFile, { path: 'm.txt', edits: [{ old_string: 'alpha', new_string: 'A' }, { old_string: 'epsilon', new_string: 'E' }] }, { ...mctx, beforeChange: (f, next) => noteChange(session, turn, f, next) });
  check('rewind: the edits were made', out === `Edited ${h} (2 edits, 2 replacements)` && fs.readFileSync(h, 'utf8') !== original);
  const rw = await rewindSession(session, tmp, 0);
  check('rewind: restores the file as it was before all of them', fs.readFileSync(h, 'utf8') === original && rw.restored.join() === 'm.txt', rw);

  // ---------- The bytes around an edit stay as they are ----------
  // A file that is not UTF-8 (0xe9 is é in Latin-1), one with a UTF-8 mark, one with Windows line ends.
  const bytes = async (before, args, tool = editFile) => {
    reset('');
    fs.writeFileSync(h, before);
    await run(readFile, { path: 'm.txt' }, mctx);
    const said = await run(tool, { path: 'm.txt', ...args }, mctx);
    return { said, now: fs.readFileSync(h) };
  };
  const old = Buffer.from('name=caf\xe9\nsize=1\nprice=5\x80\n', 'latin1');
  let b = await bytes(old, { old_string: 'size=1', new_string: 'size=2' });
  check('bytes: an edit of a file that is not UTF-8 changes the edited line only', b.now.equals(Buffer.from('name=caf\xe9\nsize=2\nprice=5\x80\n', 'latin1')) && /not UTF-8, so edited as Latin-1\)$/.test(b.said), { said: b.said, now: b.now.toString('latin1') });
  b = await bytes(old, { edits: [{ old_string: 'café', new_string: 'crème' }, { old_string: 'size=1', new_string: 'size=2' }] });
  check('bytes: … accents that have a byte there are found and written as one', b.now.equals(Buffer.from('name=cr\xe8me\nsize=2\nprice=5\x80\n', 'latin1')), { said: b.said, now: b.now.toString('latin1') });
  b = await bytes(old, { old_string: 'size=1', new_string: 'size=1 €' });
  check('bytes: … a character that has none is refused, in plain words', b.now.equals(old) && /is not UTF-8 text, and the edit has "€".*Nothing was written/.test(b.said), b.said);
  b = await bytes(old, { old_string: 'name=caf\ufffd', new_string: 'name=tea' });
  check('bytes: … the sign for a byte that could not be shown too', b.now.equals(old) && /leave it out/.test(b.said), b.said);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('size=1\n', 'utf16le')]);
  b = await bytes(utf16, { old_string: 'size', new_string: 'SIZE' });
  check('bytes: UTF-16 text is refused by name', b.now.equals(utf16) && /UTF-16/.test(b.said), b.said);
  b = await bytes('\ufeffa = 1\nb = 2\n', { old_string: 'a = 1', new_string: 'a = 10' });
  check('bytes: the UTF-8 mark at the start stays', b.now.toString('latin1').startsWith('\xef\xbb\xbfa = 10\nb = 2'), b.now.toString());
  b = await bytes('\ufeff  a = 1;\nb = 2\n', { old_string: 'a =  1;', new_string: 'a = 10;' });
  check('bytes: … also when the first line matched only by its words', b.now.toString().startsWith('\ufeff') && b.now.toString().includes('a = 10;'), b);
  const crlf = 'one\r\n  two\r\nthree\r\n';
  for (const [label, args, want] of [
    ['a new line in a one-line edit', { old_string: '  two', new_string: '  two\n  and more' }, 'one\r\n  two\r\n  and more\r\nthree\r\n'],
    ['an edit over several lines', { old_string: 'one\n  two\n', new_string: 'ONE\n  TWO\n' }, 'ONE\r\n  TWO\r\nthree\r\n'],
    ['one that matched only by its words', { old_string: 'one\ntwo', new_string: 'ONE\n  TWO' }, 'ONE\r\n  TWO\r\nthree\r\n'],
    ['one that brings its own', { old_string: 'one\r\n  two', new_string: 'ONE\r\n  TWO' }, 'ONE\r\n  TWO\r\nthree\r\n'],
  ]) {
    b = await bytes(crlf, args);
    check(`bytes: Windows line ends stay: ${label}`, b.now.toString() === want, b);
  }
  b = await bytes('one\ntwo\n', { old_string: 'one\ntwo', new_string: 'ONE\nTWO' });
  check('bytes: a file without them gets none', b.now.toString() === 'ONE\nTWO\n', b);
  b = await bytes(`\ufeff${crlf}`, { content: 'new\nlines\n' }, writeFile);
  check('bytes: write_file keeps both too, and says so', b.now.toString() === '\ufeffnew\r\nlines\r\n' && /kept its CRLF line ends and UTF-8 byte order mark/.test(b.said), b);
  b = await bytes('a\nb\n', { content: 'new\nlines\n' }, writeFile);
  check('bytes: … and adds none', b.now.toString() === 'new\nlines\n' && !/kept/.test(b.said), b);

  // hooks see the list (Claude Code's Edit input with edits)
  const { claudeToolInput, nativeToolInput } = require(path.join(projectDir, 'dist/main/hooks/tools.js'));
  const hookIn = claudeToolInput('edit_file', { path: 'm.txt', edits: [{ old_string: 'a', new_string: 'b' }] }, tmp);
  check('hooks: the edits list reaches a hook, and comes back', hookIn.file_path === h && hookIn.edits.length === 1 && JSON.stringify(nativeToolInput('edit_file', hookIn)) === JSON.stringify({ edits: [{ old_string: 'a', new_string: 'b' }], path: h }), { hookIn, back: nativeToolInput('edit_file', hookIn) });

  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
