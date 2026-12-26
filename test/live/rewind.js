// Live check of Rewind and Undo of a file next to somebody else's work: a file the agent changed and the user changed after it
// is listed before the rewind and stays, or goes back with a tick, what it held then in the Trash; Undo says the same.
// Then a crash in the middle of a run: at the next start the run's changes are in the Diff pane and can be rewound.
// Always the mock model.
// Run: npm run build && node test/live/rewind.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();
const args = (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-rw-')));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-rw-profile-'));
  const at = (name) => path.join(project, name);
  const read = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : null);
  const trash = `${profile}-trash`;
  const inTrash = () => (fs.existsSync(trash) ? fs.readdirSync(trash, { recursive: true }).map((f) => path.join(trash, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')) : []);
  let app = await launch({ mode: 'bypass', mock: true, project, profile, ownsProfile: true, scale: 1, size: { width: 1280, height: 800 }, args });
  const ev = (x) => app.evaluate(x);
  const dialog = () => ev(`(() => { const d = document.querySelector('#confirm-dialog') ?? document.querySelector('dialog[open]'); return d && d.open ? d.innerText : null; })()`);
  const rewindLast = async () => {
    await app.waitFor(`document.querySelectorAll('.msg.user .msg-rewind').length > 0`, 10_000, 'rewind buttons');
    await ev(`[...document.querySelectorAll('.msg.user .msg-rewind')].pop().click()`);
    await app.waitFor(`Boolean(document.querySelector('dialog[open] #confirm-ok, #confirm-ok')?.offsetParent)`, 5000, 'the question');
    await app.settle();
    return dialog();
  };
  const notice = () => ev(`[...document.querySelectorAll('.msg.system')].map((e) => e.innerText).filter((t) => /Rewound/.test(t)).pop() ?? ''`);
  try {
    // ---- somebody else's work stays ----
    await app.callTool('write_file', { path: 'notes.md', content: 'the agent wrote this\n' });
    let text = await rewindLast();
    check('nothing else changed: no list and no tick', text && !/may hold later changes/.test(text) && !(await ev(`Boolean([...document.querySelectorAll('dialog[open] input[type=checkbox]')].find((c) => c.offsetParent))`)), text);
    await app.key('Escape');
    fs.writeFileSync(at('notes.md'), 'two hours of my own work\n');
    text = await rewindLast();
    check('a file changed after the agent is listed, with the reason', /may hold later changes by you, another session or a command/.test(text) && /notes\.md/.test(text), text);
    check('… and the tick to put it back too is off', await ev(`[...document.querySelectorAll('dialog[open] input[type=checkbox]')].filter((c) => c.offsetParent).map((c) => c.checked).join() === 'false'`));
    await app.screenshotThemes(path.join(shots, 'rewind-others'));
    await app.click('#confirm-ok');
    await app.waitFor(`[...document.querySelectorAll('.msg.system')].some((e) => /Rewound/.test(e.innerText))`, 10_000, 'the notice');
    check('it stays as it is, and the notice says so', read('notes.md') === 'two hours of my own work\n' && /1 file left as it is/.test(await notice()), [read('notes.md'), await notice()]);
    await app.screenshot(path.join(shots, 'rewind-left.png'));

    // ---- with the tick it goes, and can be got back ----
    await app.fill('#input', '');
    await app.callTool('write_file', { path: 'made.md', content: 'made by the agent\n' });
    fs.writeFileSync(at('made.md'), 'rewritten by me\n');
    await rewindLast();
    await ev(`[...document.querySelectorAll('dialog[open] input[type=checkbox]')].find((c) => c.offsetParent).click()`);
    await app.click('#confirm-ok');
    await app.waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('.msg.system')].some((e) => /1 file removed/.test(e.innerText))`, 10_000, 'the notice');
    check('ticked: the new file goes, what I wrote is in the Trash', read('made.md') === null && inTrash().includes('rewritten by me\n'), inTrash());

    // ---- Undo of a file, in the Diff pane ----
    await app.fill('#input', '');
    fs.writeFileSync(at('app.js'), 'one\ntwo\n');
    await app.callTool('read_file', { path: 'app.js' });
    await app.callTool('edit_file', { path: 'app.js', old_string: 'two', new_string: 'TWO' });
    fs.writeFileSync(at('app.js'), 'one\nTWO\nmine\n');
    await app.key('d', { meta: true, shift: true });
    await app.waitFor(`[...document.querySelectorAll('#change-list *')].some((e) => /app\\.js/.test(e.textContent))`, 10_000, 'the changed file');
    await ev(`[...document.querySelectorAll('#change-list [role=option], #change-list button, #change-list .change-row')].find((e) => /app\\.js/.test(e.textContent))?.click()`);
    await app.waitFor(`Boolean(document.querySelector('#change-revert'))`, 5000, 'Undo');
    await ev(`document.querySelector('#change-revert').click()`);
    await app.waitFor(`Boolean(document.querySelector('#confirm-ok')?.offsetParent)`, 5000, 'the question');
    await app.settle();
    text = await dialog();
    check('Undo says where the file as it is goes, and that it may hold other work', /Undo the changes to app\.js\?/.test(text) && /The file as it is now goes to the Trash/.test(text) && /may hold later changes by you, another session or a command/.test(text), text);
    await app.screenshotThemes(path.join(shots, 'revert-others'));
    await app.click('#confirm-ok');
    await app.waitFor(`!document.querySelector('dialog[open]')`, 5000, 'the answer');
    await app.settle();
    check('… and it does', read('app.js') === 'one\ntwo\n' && inTrash().includes('one\nTWO\nmine\n'), [read('app.js'), inTrash()]);
    check('no errors in the window', app.errors().length === 0, app.errors());

    // ---- a crash in the middle of a run ----
    fs.writeFileSync(at('kept.txt'), 'before the run\n');
    const last = (payload) => payload.messages?.[payload.messages.length - 1];
    const go = (payload) => /change kept/.test(JSON.stringify(last(payload)?.content ?? ''));
    app.mock.state.replies.push({ content: '', toolCalls: [{ id: 'crash_1', name: 'bash', args: { command: 'true' } }], when: (p) => last(p)?.role === 'user' && go(p) });
    app.mock.state.replies.push({ content: '', toolCalls: [{ id: 'crash_2', name: 'read_file', args: { path: 'kept.txt' } }], when: (p) => last(p)?.tool_call_id === 'crash_1' });
    app.mock.state.replies.push({ content: '', toolCalls: [{ id: 'crash_3', name: 'edit_file', args: { path: 'kept.txt', old_string: 'before', new_string: 'during' } }], when: (p) => last(p)?.tool_call_id === 'crash_2' });
    app.mock.state.replies.push({ content: 'never said', delayMs: 60_000, when: (p) => last(p)?.tool_call_id === 'crash_3' });
    await app.send('change kept.txt');
    for (const until = Date.now() + 20_000; read('kept.txt') !== 'during the run\n' && Date.now() < until; ) await app.settle();
    check('the run is under way and has changed the file', read('kept.txt') === 'during the run\n', read('kept.txt'));
    await app.kill();
    app = await app.relaunch({ args });
    const row = `[...document.querySelectorAll('.session-item[data-id]')].find((e) => /Tool step 1/.test(e.textContent))`;
    await app.waitFor(`Boolean(${row})`, 20_000, 'the session in the sidebar');
    await ev(`${row}.click()`);
    await app.waitFor(`[...document.querySelectorAll('.msg.user')].some((e) => /change kept/.test(e.innerText))`, 20_000, 'the session after the crash');
    text = await rewindLast();
    check('after the crash: Rewind, with nothing of anybody else\'s to ask about', text && !/may hold later changes/.test(text), text);
    await app.click('#confirm-ok');
    await app.waitFor(`[...document.querySelectorAll('.msg.system')].some((e) => /1 file restored/.test(e.innerText))`, 10_000, 'the notice');
    check('… puts back what the run changed', read('kept.txt') === 'before the run\n', read('kept.txt'));
    await app.screenshot(path.join(shots, 'rewind-after-crash.png'));
  } finally {
    await app.close();
    for (const dir of [project, profile, trash]) fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
