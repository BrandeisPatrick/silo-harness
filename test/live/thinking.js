// Live check of the model's thinking in the transcript, with the mock model: its line while the reply comes, folded
// with the turn, there again after another session was on screen and after the app was closed and opened, with the
// time it took and its text. Run: npm run build && node test/live/thinking.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, match } = require('./rig.js');

const { check, done } = checker();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-thinking-')));
  fs.writeFileSync(path.join(project, 'retry.js'), 'export const WAIT = 1000;\n');
  const args = (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean);
  const rows = (app) => app.evaluate(`[...document.querySelectorAll('#messages .thinking')].map((e) => ({ label: e.querySelector('.think-label').textContent, text: e.querySelector('.body').textContent, live: e.matches('.live') }))`);
  const order = (app) => app.evaluate(`[...document.querySelectorAll('#messages > *')].filter((e) => e.matches('.msg, .thinking, .tool, .tool-group')).map((e) => (e.matches('.thinking') ? 'thinking' : e.matches('.msg.user') ? 'user' : e.matches('.msg') ? 'reply' : 'calls')).join(' ')`);
  const said = 'The wait is fixed, so every client retries at the same moment. Read the file first, then double the wait and add some chance.';
  let app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1200, height: 860 }, args });
  try {
    app.mock.state.replies.push({ reasoning: ['The wait is fixed, so every client retries at the same moment. ', 'Read the file first, ', 'then double the wait and add some chance.'], chunkDelayMs: 400, content: '', toolCalls: [{ id: 'r1', name: 'read_file', args: { path: 'retry.js' } }], when: match.userSays('Why do') });
    app.mock.state.replies.push({ content: 'All clients wait exactly one second, so they come back together.', when: match.afterTool() });
    await app.send('Why do the retries come in waves?');
    await app.waitIdle(20_000);
    const before = await order(app);
    const first = await rows(app);
    check('the thinking has its line, with how long it took', first.length === 1 && /^Thought for [12]s$/.test(first[0].label) && first[0].text === said, first);

    await app.evaluate(`document.querySelector('#new-session-btn').click()`);
    await app.waitFor(`!document.querySelector('#messages .msg')`, 5000, 'the new session');
    await app.evaluate(`[...document.querySelectorAll('.session-item')].find((e) => /retries/.test(e.textContent)).click()`);
    await app.waitFor(`document.querySelector('#messages .msg.assistant')`, 5000, 'the session again');
    check('another session and back: the same line in the same place', JSON.stringify(await rows(app)) === JSON.stringify(first) && (await order(app)) === before, [await order(app), before, await rows(app)]);

    await app.kill();
    app = await app.relaunch();
    await app.evaluate(`[...document.querySelectorAll('.session-item')].find((e) => /retries/.test(e.textContent))?.click()`);
    await app.waitFor(`document.querySelector('#messages .msg.assistant')`, 8000, 'the session after the start');
    check('closed and opened: still there', JSON.stringify(await rows(app)) === JSON.stringify(first) && (await order(app)) === before, [await order(app), await rows(app)]);
    check('… folded with the finished turn', !(await app.evaluate(`!!document.querySelector('#messages .thinking').offsetParent`)));
    await app.evaluate(`document.querySelector('.turn-head-btn').click(); document.querySelector('#messages .thinking').open = true`);
    await app.settle();
    check('… and it opens to its text', await app.evaluate(`document.querySelector('#messages .thinking .body').getBoundingClientRect().height > 10`));
    await app.screenshotThemes(path.join(shots, 'thinking-kept'));
    check('no errors in the window', app.errors().length === 0, app.errors());
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
