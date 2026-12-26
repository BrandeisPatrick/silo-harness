// Live check of how a run ends when nobody watches: an error off screen has its own mark in the sidebar and is in the
// conversation when the session is opened, after a reload and a relaunch too; quitting during a run keeps the queued message
// and the draft, and says that the app was closed. With the mock model.
// Run: npm run build && node test/live/run-ends.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, until } = require('./rig.js');

const q = JSON.stringify;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-ends-'));
  let app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1100, height: 760 } });
  const ev = (js) => app.evaluate(js);
  const active = () => ev(`document.querySelector('.session-item.active')?.dataset.id ?? null`);
  const open = async (id) => {
    await app.waitFor(`Boolean(document.querySelector('.session-item[data-id="${id}"]'))`, 5000, 'the session in the sidebar');
    await app.click(`.session-item[data-id="${id}"]`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${q(id)}`, 5000, 'the session on screen');
    await app.settle();
  };
  const text = () => ev(`document.querySelector('#messages').innerText`);
  const asks = (word) => (p) => JSON.stringify(p.messages.at(-1)).includes(word);
  try {
    // ---- 1: an error with another session on screen ----
    const state = app.mock.state;
    state.replies.push({ delayMs: 1200, status: 401, error: 'key expired', when: asks('Do the work') }, { nonStream: true, status: 401, error: 'key expired', when: asks('Do the work') });
    await app.send('Do the work');
    await app.waitFor(`Boolean(document.querySelector('.session-item.active.running'))`, 5000, 'the run');
    const A = await active();
    await app.click('#new-session-btn');
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id !== ${q(A)}`, 5000, 'another session');
    await app.waitFor(`Boolean(document.querySelector('.session-item[data-id="${A}"] .trail-meta.failed'))`, 10_000, 'the mark').catch(() => undefined);
    const mark = await ev(`document.querySelector('.session-item[data-id="${A}"] .trail-meta')?.dataset.tip ?? null`);
    check('1: the sidebar marks the failed session, and its tooltip says why', /^Stopped on an error: .*key expired/.test(mark ?? ''), mark);
    for (const theme of ['light', 'dark']) {
      await app.setTheme(theme);
      await app.settle();
      await app.screenshot(path.join(shots, `failed-${theme}.png`));
    }
    await app.setTheme('light');
    await open(A);
    check('1: opened, it shows the error', /refused the key/.test(await text()) && (await app.count('#messages > .msg.system.error')) === 1, await text());
    await app.screenshot(path.join(shots, 'failed-opened.png'));
    await ev(`window.__before = true; setTimeout(() => location.reload(), 50); null`);
    await app.waitFor(`!window.__before && Boolean(document.querySelector('#messages .msg.user'))`, 15_000, 'the reload');
    await app.settle();
    check('1: a reload keeps it', (await app.count('#messages > .msg.system.error')) === 1);

    // ---- 2: the app quits during a run ----
    state.replies.push({ content: 'Starting.', toolCalls: [{ id: 'c1', name: 'bash', args: { command: 'sleep 40; echo slept' } }], when: asks('Long job') });
    await app.send('Long job');
    await app.waitFor(`Boolean(document.querySelector('.tool[data-tool="bash"] .tool-status.spin'))`, 15_000, 'the command');
    await app.send('The follow-up');
    await app.waitFor(`document.querySelectorAll('#queue .queue-item').length === 1`, 5000, 'the queued row');
    await app.fill('#input', 'a half-typed draft');
    const { child } = app;
    child.kill('SIGTERM');
    check('2: a signal ends the app in time, with no question', await until(() => child.exitCode !== null || child.signalCode !== null, 4000));
    app = await app.relaunch();
    await open(A);
    const said = await text();
    check('2: the run says that the app was closed', /Stopped: Silo Harness was closed\./.test(said) && !/Interrupted|stopped by the user/.test(said), said);
    const input = await ev(`document.querySelector('#input').value`);
    check('2: the queued message and the draft are in the chat bar', /The follow-up/.test(input) && /a half-typed draft/.test(input), input);
    check('2: the error before is still there', /refused the key/.test(said));
    await app.screenshot(path.join(shots, 'closed.png'));
    // ---- 3: the mode changes, then the app quits, while a card is open ----
    await app.click('#new-session-btn');
    await app.settle();
    const lines = () => ev(`[...document.querySelectorAll('#messages > :is(.tool, .tool-group, .turn-head), #messages > .turn-head .turn-head-label')].filter((n) => n.checkVisibility()).map((n) => (n.querySelector('summary') ?? n).innerText.replace(/\\s+/g, ' ').trim())`);
    const mode = async (m) => ev(`window.oc.rpc('sessions.setMode', ${q(await active())}, ${q(m)})`);
    await mode('ask');
    const state3 = app.mock.state;
    state3.replies.push({ content: '', toolCalls: [{ id: 'k1', name: 'bash', args: { command: 'touch never.txt' } }], when: asks('Touch it') });
    await app.send('Touch it');
    await app.waitFor(`Boolean(document.querySelector('.approval:not(.done)'))`, 15_000, 'the card');
    await ev(`document.querySelector('#input').focus()`);
    await app.key('Tab', { shift: true });
    await app.waitFor(`/Permission mode/.test(document.querySelector('#messages').innerText)`, 5000, 'the note about the mode');
    await app.settle();
    const waits = await lines();
    check('3: the mode changed while the card waits: the row does not say that it ran', waits.length > 0 && !waits.some((t) => /\bran\b/i.test(t)) && waits.some((t) => /touch never/.test(t)), waits);
    await app.screenshot(path.join(shots, 'mode-while-waiting.png'));
    const C3 = await active();
    const quit3 = app.child;
    quit3.kill('SIGTERM');
    await until(() => quit3.exitCode !== null || quit3.signalCode !== null, 4000);
    app = await app.relaunch();
    await open(C3);
    const back = await lines();
    check('3: after a quit it is told as not run, neither done nor failed', back.some((t) => /touch never\.txt · not run/.test(t)) && !back.some((t) => /\bran\b|failed/i.test(t)), back);
    await ev(`document.querySelectorAll('#messages details:not([open]) > summary').forEach((s) => s.click()); document.querySelector('#messages .turn-head')?.click?.()`);
    await app.settle();
    check('3: … with the reason in the row', /Not run\. The app closed before you answered\./.test(await ev(`document.querySelector('#messages .tool[data-tool="bash"]')?.textContent ?? ''`)), await text());
    for (const theme of ['light', 'dark']) {
      await app.setTheme(theme);
      await app.settle();
      await app.screenshot(path.join(shots, `not-run-${theme}.png`));
    }
    check('no page errors', app.errors().length === 0, app.errors());
  } catch (err) {
    check(`crashed: ${err.stack ?? err}`, false);
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  console.log(`\nScreenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
