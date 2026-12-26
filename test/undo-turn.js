// "Undo" on the card of a turn's changed files (undoTurn in src/main/sessions/checkpoints.ts): the files go back to what
// they were before that turn, the conversation stays, it can be done once, for the newest turn that changed files, and a
// file that something else changed since stays unless the user says otherwise.
// Run: npm run build && node test/undo-turn.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { filesBack, isSyntheticUser, noteChange, rewindSession, SessionStore, toTranscript, undoneNote, undoTurn } = require(path.join(projectDir, 'dist/main/sessions/index.js'));
const { check, done } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-undo-turn-')));
process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
const cwd = path.join(tmp, 'work');
fs.mkdirSync(cwd);
const file = (n) => path.join(cwd, n);
const read = (n) => (fs.existsSync(file(n)) ? fs.readFileSync(file(n), 'utf8') : null);
const store = new SessionStore(path.join(tmp, 'sessions'));
const s = store.create({ cwd });
let clock = 1000;
/** A turn that writes these files, as the agent does: a checkpoint, the content before, then the change */
const turn = async (text, files) => {
  const t = { at: s.messages.length, text, createdAt: ++clock, files: {} };
  (s.turns ??= []).push(t);
  s.messages.push({ role: 'user', content: text });
  for (const [name, content] of Object.entries(files)) {
    await noteChange(s, t, file(name), Buffer.from(content));
    fs.writeFileSync(file(name), content);
  }
  s.messages.push({ role: 'assistant', content: 'Done.' });
};
const refused = (turnIndex) => undoTurn(s, cwd, turnIndex).then(
  () => '',
  (err) => err.message,
);

(async () => {
  fs.writeFileSync(file('cart.js'), 'v0');
  await turn('First', { 'cart.js': 'v1' });
  await turn('Second', { 'cart.js': 'v2', 'rates.json': '{}' });
  await turn('A question', {});

  check('a turn whose files a later one changed too is refused', /Later turns/.test(await refused(0)), await refused(0));
  check('a turn that changed nothing has nothing to undo', /nothing to undo/.test(await refused(2)));
  const out = await undoTurn(s, cwd, 1);
  check('the newest one with changes: its files are as they were before it', read('cart.js') === 'v1' && read('rates.json') === null && out.restored.join() === 'cart.js' && out.deleted.join() === 'rates.json', out);
  check('the conversation stays', s.messages.length === 6 && s.turns.length === 3);
  const users = toTranscript(s).filter((i) => i.role === 'user');
  check('its message says so, for the card', users[1].undone === true && users[0].undone === undefined && users[2].undone === undefined, users);
  s.messages.push({ role: 'user', content: undoneNote(['cart.js', 'rates.json']) });
  check('the note the agent reads names the files and is no message of the user\'s', /cart\.js, rates\.json/.test(s.messages.at(-1).content) && isSyntheticUser(s.messages.at(-1)) && toTranscript(s).filter((i) => i.role === 'user').length === users.length);
  s.messages.pop();
  check('once', /nothing to undo/.test(await refused(1)));
  check('then the one before it can go', (await undoTurn(s, cwd, 0)).restored.join() === 'cart.js' && read('cart.js') === 'v0');
  await turn('Fourth', { 'cart.js': 'v4' });
  check('rewinding over an undone turn still works', (await rewindSession(s, cwd, 1)).text === 'Second' && read('cart.js') === 'v0' && s.messages.length === 2, read('cart.js'));

  // ---- what it would do is told before it is done ----
  await turn('More', { 'cart.js': 'v5', 'more.json': '{}' });
  const before = await filesBack(s, cwd, 1);
  const did = await undoTurn(s, cwd, 1);
  check('what the user is told is what the undo does', before.restored.join() === 'cart.js' && before.deleted.join() === 'more.json' && !before.changed.length && !before.skipped.length && JSON.stringify([before.restored, before.deleted]) === JSON.stringify([did.restored, did.deleted]), { before, did });
  check('… and nothing is left to do then', Object.values(await filesBack(s, cwd, 1)).every((l) => !l.length));
  await rewindSession(s, cwd, 1);

  // ---- documents ----
  const was = fs.readFileSync(path.join(__dirname, 'fixtures/office/pandoc.docx'));
  fs.writeFileSync(file('offer.docx'), was);
  const now = Buffer.concat([was, Buffer.from([0, 255, 128])]);
  const zip = Buffer.from([0x50, 0x4b, 3, 4, 0, 255, 254, 128]);
  await turn('The offer', { 'offer.docx': now, 'new.xlsx': zip });
  const docs = await filesBack(s, cwd, 1);
  check('a Word document is named like any file, a new workbook goes', docs.restored.join() === 'offer.docx' && docs.deleted.join() === 'new.xlsx', docs);
  await undoTurn(s, cwd, 1);
  check('… and is back byte for byte', fs.readFileSync(file('offer.docx')).equals(was) && !fs.existsSync(file('new.xlsx')));
  await rewindSession(s, cwd, 1);
  // (what the keeping of copies leaves out: neither text nor a document)
  fs.writeFileSync(file('app.bin'), Buffer.from([0, 1, 2, 3]));
  await turn('The binary', { 'app.bin': Buffer.from([0, 9]), 'cart.js': 'v8' });
  const bin = await filesBack(s, cwd, 1);
  check('a file without a copy is told apart', bin.skipped.join() === 'app.bin' && bin.restored.join() === 'cart.js', bin);
  await undoTurn(s, cwd, 1);
  await rewindSession(s, cwd, 1);

  // ---- something else changed a file since ----
  await turn('Fifth', { 'cart.js': 'v5', 'notes.md': 'n5' });
  fs.writeFileSync(file('notes.md'), 'mine');
  check('a file changed since is named before the user is asked', (await filesBack(s, cwd, 1)).changed.join() === 'notes.md');
  const some = await undoTurn(s, cwd, 1);
  check('it stays, and the others go back', read('cart.js') === 'v0' && read('notes.md') === 'mine' && some.undone && some.changed.join() === 'notes.md' && some.restored.join() === 'cart.js', some);
  check('a rewind still knows of it', (await rewindSession(s, cwd, 1, undefined, ['notes.md'])).deleted.join() === 'notes.md' && read('notes.md') === null);
  await turn('Sixth', { 'cart.js': 'v6' });
  fs.writeFileSync(file('cart.js'), 'mine too');
  const none = await undoTurn(s, cwd, 1);
  check('when every file stays, nothing was undone and it can be asked for again', !none.undone && read('cart.js') === 'mine too' && !s.turns[1].undone, none);
  const all = await undoTurn(s, cwd, 1, ['cart.js']);
  check('with the user\'s yes it goes back, and what it held is in the Trash', all.undone && read('cart.js') === 'v0' && all.trashed.join() === 'cart.js', all);

  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
