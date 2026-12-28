// A crash in the middle of a run that changed files: after the restart the Diff pane lists the changes and Rewind undoes
// them, from the notes kept beside the session's file. The crash is a copy of the user data taken while the run goes on.
// Run: npm run build && node test/crash-changes.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { createApp } = dist('app/app.js');
const { createHistory } = dist('history/service.js');
const { listChanges, diffOf } = dist('workspace');
const { filesBack, rewindSession } = dist('sessions');
const { startMock } = require('./support/mock-model.js');
const { testConfig } = require('./support/config.js');
const { check, done, same, waitFor } = require('./support/check.js');

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-crash-')));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
  process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const f = (rel) => path.join(project, rel);
  const read = (rel) => (fs.existsSync(f(rel)) ? fs.readFileSync(f(rel), 'utf8') : null);
  let cfg = testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock-model' }, workingDirectory: project, permissionMode: 'bypass', autoTitles: false, pruneToolResults: false });
  const open = (userData) => {
    const app = createApp({ userData, appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
    const history = createHistory(app, { noticeDelayMs: 5 });
    return { app, rt: app.runtime, store: app.store, history };
  };
  let n = 0;
  const call = (name, args) => ({ id: `c${++n}`, name, args });
  const notesIn = (ud) => fs.readdirSync(path.join(ud, 'sessions')).filter((x) => x.endsWith('.changes.jsonl'));

  const ud = path.join(tmp, 'ud');
  const h = open(ud);
  const id = h.rt.foregroundId();
  const idle = () => waitFor(() => !h.rt.isRunning(id), 8000, 'the run to end');
  const waiting = () => waitFor(() => h.rt.live(id).tools.some((t) => t.name === 'bash'), 8000, 'the command');
  const crash = (name) => {
    const copy = path.join(tmp, name);
    fs.cpSync(ud, copy, { recursive: true });
    return copy;
  };

  // ---- The first run of a new session: its message is saved, its changes are not ----
  fs.writeFileSync(f('a.txt'), 'one\n');
  fs.writeFileSync(f('latin.txt'), Buffer.from('caf\xe9\none\n', 'latin1'));
  state.replies.push({ toolCalls: [call('edit_file', { path: 'a.txt', old_string: 'one', new_string: 'two' }), call('edit_file', { path: 'latin.txt', old_string: 'one', new_string: 'two' }), call('write_file', { path: 'new.txt', content: 'made\n' })] });
  state.replies.push({ toolCalls: [call('bash', { command: 'for i in $(seq 1200); do [ -e go ] && break; sleep 0.05; done', description: 'Wait' })] });
  state.replies.push({ content: 'done' });
  h.rt.send(id, 'change the files');
  await waiting();
  const first = crash('first');
  check('the notes are beside the session while the run goes on, for the user alone', notesIn(ud).length === 1 && (fs.statSync(path.join(ud, 'sessions', notesIn(ud)[0])).mode & 0o777) === 0o600, notesIn(ud));

  let r = open(first);
  let s = r.store.get(id);
  check('after a crash: the message can be rewound to, with what the files held', s?.turns?.length === 1 && s.turns[0].text === 'change the files' && same(Object.keys(s.turns[0].files).sort(), [f('a.txt'), f('latin.txt'), f('new.txt')]), s?.turns);
  check('… the Diff pane lists the changes', same((await listChanges(s, project)).map((e) => [e.relPath, e.status]), [['a.txt', 'modified'], ['latin.txt', 'modified'], ['new.txt', 'added']]) && (await diffOf(s, project, f('a.txt'))).original === 'one\n');
  check('… they are the session\'s own', same((await filesBack(s, project, 0)).changed, []));
  check('… and the notes went into the session\'s file', notesIn(first).length === 0 && JSON.parse(fs.readFileSync(r.store.file(id), 'utf8')).turns[0].files[f('a.txt')] === 'one\n', notesIn(first));
  r.history.dispose();
  // (a change of the user's after the crash is theirs)
  r = open(crash('by-hand'));
  s = r.store.get(id);
  fs.writeFileSync(f('new.txt'), 'made\nby hand\n');
  check('… one the user changed after the crash is not', same((await filesBack(s, project, 0)).changed, ['new.txt']));
  fs.writeFileSync(f('new.txt'), 'made\n');
  const out = await rewindSession(s, project, 0, r.store);
  check('rewinding undoes the interrupted run\'s changes', read('a.txt') === 'one\n' && read('new.txt') === null && fs.readFileSync(f('latin.txt')).equals(Buffer.from('caf\xe9\none\n', 'latin1')) && same(out.restored, ['a.txt', 'latin.txt']) && same(out.deleted, ['new.txt']), out);
  r.history.dispose();

  // ---- A second run, and a message queued during it, whose own turn was never saved ----
  fs.writeFileSync(f('a.txt'), 'two\n');
  fs.writeFileSync(f('go'), '');
  await idle();
  check('a run that ends saves its session and drops the notes', notesIn(ud).length === 0, notesIn(ud));
  fs.rmSync(f('go'));
  state.replies.push({ toolCalls: [call('read_file', { path: 'a.txt' })] });
  state.replies.push({ toolCalls: [call('edit_file', { path: 'a.txt', old_string: 'two', new_string: 'three' }), call('bash', { command: 'while [ ! -e next ]; do sleep 0.05; done', description: 'Wait' })] });
  state.replies.push({ toolCalls: [call('edit_file', { path: 'a.txt', old_string: 'three', new_string: 'four' }), call('bash', { command: 'for i in $(seq 1200); do [ -e go ] && break; sleep 0.05; done', description: 'Wait' })] });
  state.replies.push({ content: 'done' });
  h.rt.send(id, 'once more');
  await waiting();
  h.rt.send(id, 'and this');
  fs.writeFileSync(f('next'), '');
  await waitFor(() => read('a.txt') === 'four\n', 8000, 'the second edit');
  await waiting();
  const second = crash('second');
  fs.appendFileSync(path.join(second, 'sessions', notesIn(second)[0]), '{"file":"/torn');
  r = open(second);
  s = r.store.get(id);
  check('a message delivered during the run has its checkpoint too', same(s.turns.map((t) => t.text), ['change the files', 'once more', 'and this']) && s.turns.every((t) => s.messages[t.at].role === 'user'), s.turns.map((t) => [t.at, t.text]));
  await rewindSession(s, project, 2, r.store);
  check('… going back to it keeps what came before it', read('a.txt') === 'three\n');
  await rewindSession(s, project, 1, r.store);
  check('… and to the one before too', read('a.txt') === 'two\n');
  r.history.dispose();

  // ---- Notes nobody comes back for ----
  fs.writeFileSync(path.join(second, 'sessions', 'nobody.changes.jsonl'), '{}\n');
  r = open(second);
  check('notes of a session that is gone are removed', notesIn(second).length === 0, notesIn(second));
  r.history.dispose();
  fs.writeFileSync(f('a.txt'), 'four\n');
  fs.writeFileSync(f('go'), '');
  await idle();
  h.rt.forget(id);
  h.store.note(id, { file: 'x' });
  h.store.delete(id);
  check('a deleted session takes its notes along', notesIn(ud).length === 0, notesIn(ud));

  h.history.dispose();
  mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
