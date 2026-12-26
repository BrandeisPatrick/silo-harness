// Live check of a command that runs for a while, with the mock model: its last five lines under the live line and more in
// the opened row, as plain text; a quiet way into the background after a few seconds (the button and ⌃B), where a tab of
// the Terminal pane has it; back from another session the lines are there again; ⌃B with nothing running is the side
// bar's, as before.
// Run: npm run build && node test/live/live-output.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, match } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-out-')));
  // Prints a line every 150 ms until the file `go` is there
  fs.writeFileSync(path.join(project, 'suite.js'), `const fs = require('fs');
let n = 0;
console.log('Running 214 tests in 31 files');
const t = setInterval(() => {
  n++;
  console.log(n % 7 === 3 ? '  <b>bold</b> & a line that says so much about the cart, its discounts and the shipping that it goes on past the edge of the chat column' : '  ok  test/cart.test.js › rounds the total of ' + n + ' items');
  if (fs.existsSync('go')) { clearInterval(t); console.log('214 passed'); }
}, 150);
`);
  const app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1440, height: 900 }, scale: 1, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const { replies } = app.mock.state;
  const ev = (x) => app.evaluate(x);
  const wait = (x, what, ms = 10_000) => app.waitFor(x, ms, what);
  const go = () => fs.writeFileSync(path.join(project, 'go'), '');
  const start = async (id, words) => {
    fs.rmSync(path.join(project, 'go'), { force: true });
    replies.push({ content: 'I run the tests first.', toolCalls: [{ id, name: 'bash', args: { command: 'node suite.js', description: 'Run the tests' } }] });
    replies.push({ when: match.afterTool(id), content: 'All 214 tests pass.' });
    await app.send(words);
  };
  const LINE = '#messages > .tool-group.live > summary';
  const under = () => ev(`document.querySelector('${LINE} > .live-out')?.textContent.split('\\n') ?? []`);
  const theme = async (name) => {
    await app.settle();
    await app.screenshotThemes(path.join(shots, name));
    await app.setTheme('light');
  };
  try {
    // ---------- Under the live line ----------
    await start('c1', 'Run the tests');
    await wait(`document.querySelector('${LINE} > .live-out')`, 'the first lines');
    check('what it prints comes while it runs, without a button yet', !(await ev(`!!document.querySelector('.live-leave')`)));
    await wait(`document.querySelector('${LINE} > .live-out').textContent.split('\\n').length === 5`, 'five lines');
    const first = await under();
    await wait(`document.querySelector('${LINE} > .live-out').textContent !== ${js(first.join('\n'))}`, 'the next ones');
    check('the last five lines, and they go on', first.length === 5 && (await under()).length === 5, first);
    await wait(`/<b>bold/.test(document.querySelector('${LINE} > .live-out').textContent)`, 'the line with markup');
    check('markup in it is text', !(await ev(`!!document.querySelector('.live-out b')`)));
    check('no line makes the chat wider', await ev(`document.querySelector('#messages').scrollWidth <= document.querySelector('#messages').clientWidth`));
    await wait(`!!document.querySelector('${LINE} > .live-leave')`, 'the button');
    const button = await ev(`(() => { const b = document.querySelector('.live-leave').getBoundingClientRect(), s = document.querySelector('${LINE}').getBoundingClientRect(); return { text: document.querySelector('.live-leave').textContent, right: s.right - b.right, first: b.top - s.top }; })()`);
    check('after a few seconds it can go to the background, at the end of its line', button.text === 'Run in background⌃B' && button.right >= 0 && button.right <= 16 && button.first < 12, button);
    await theme('1-live');

    // ---------- Opened ----------
    await ev(`document.querySelector('${LINE}').click()`);
    await wait(`!!document.querySelector('.tool-group.live > .group-body > .tool > summary > .live-out')`, 'the lines under the row');
    check('the opened list has them under the row of the command, once', (await ev(`document.querySelectorAll('.live-out').length`)) === 1);
    await ev(`document.querySelector('.tool-group.live > .group-body > .tool > summary').click()`);
    await wait(`document.querySelector('.out.live pre')?.textContent.split('\\n').length > 20`, 'more lines in the opened row');
    const pane = () => ev(`(() => { const p = document.querySelector('.out.live pre'); return { lines: p.textContent.split('\\n').length, atEnd: p.scrollHeight - p.scrollTop - p.clientHeight < 24, high: p.clientHeight }; })()`);
    await sleep(900);
    const open = await pane();
    check('the opened row has all so far and stays at its end', open.lines > 20 && open.atEnd && open.high <= 376 && (await ev(`document.querySelectorAll('.live-out').length`)) === 0, open);
    await theme('2-open');
    await ev(`document.querySelector('.out.live pre').scrollTop = 0`);
    await sleep(700);
    check('scrolled up in it, it stays where it is', (await ev(`document.querySelector('.out.live pre').scrollTop`)) === 0);

    // ---------- Another session and back ----------
    const at = await ev(`oc.sessions.current().then((m) => m.id)`);
    await ev(`document.querySelector('#new-session-btn').click()`);
    await wait(`!document.querySelector('.live-out, .out.live')`, 'the new session');
    await ev(`document.querySelector('.session-item[data-id="${at}"]').click()`);
    await wait(`document.querySelector('${LINE} > .live-out')?.textContent.split('\\n').length === 5`, 'the lines again');
    check('back in the session its lines and its button are there', await ev(`!!document.querySelector('${LINE} > .live-leave')`));
    go();
    await app.waitIdle(30_000);
    check('it ended: the row has its result, and nothing of the live lines stays', (await ev(`!document.querySelector('.live-out, .out.live, .live-leave, .has-live')`)) && (await ev(`/exit 0/.test(document.querySelector('.tool[data-tool="bash"]').textContent)`)));

    // ---------- Into the background ----------
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1, mobile: false });
    await start('c2', 'Once more');
    await wait(`!!document.querySelector('${LINE} > .live-leave')`, 'the button');
    await theme('3-narrow');
    const shell = () => ev(`document.querySelector('.shell').classList.contains('sidebar-collapsed')`);
    const before = await shell();
    await ev(`document.querySelector('#input').focus()`);
    await app.key('b', { ctrl: true });
    await app.waitIdle(15_000);
    check('⌃B lets the agent go on', (await ev(`document.querySelector('#messages').textContent.includes('All 214 tests pass.')`)) && (await shell()) === before, [before, await shell()]);
    const tabs = await ev(`oc.terminal.list()`);
    check('the command goes on in a tab of the Terminal pane, which did not open for it', tabs.length === 1 && tabs[0].running === 'node suite.js' && tabs[0].agent === true, tabs);
    await ev(`[...document.querySelectorAll('.turn-head-btn[aria-expanded="false"]')].pop()?.click()`);
    await ev(`[...document.querySelectorAll('.tool[data-tool="bash"] > summary')].pop().click()`);
    const row = await ev(`(() => { const t = [...document.querySelectorAll('.tool[data-tool="bash"]')].pop(); return { meta: t.querySelector('.tool-meta').textContent, note: t.querySelector('.tool-body > .tool-note')?.textContent }; })()`);
    check('its row says so', /^in the background · /.test(row.meta) && row.note === 'Goes on in tab-1 of the Terminal pane', row);
    await theme('4-background');
    replies.push({ content: 'They passed.' });
    go();
    await wait(`document.querySelector('#messages').textContent.includes('They passed.')`, 'the news', 15_000);
    check('its end wakes the agent', true);
    await app.waitIdle(15_000);
    await app.key('b', { ctrl: true });
    await sleep(300);
    check('with nothing running ⌃B is the side bar\'s', (await shell()) !== before, await shell());
    check('no error in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the script ran to its end', false, String(err?.stack ?? err));
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  }
  go();
  await app.close();
  process.exit(done() ? 1 : 0);
})();
