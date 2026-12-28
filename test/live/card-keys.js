// Live check that a waiting card takes no key that was meant for another part of the window, with the mock model: Esc
// and ⌘↵ in the side bar (the search, its results, a session's row) and in the side pane (a comment box's buttons, the
// commit form) are theirs, for an approval and for a plan. A session chosen in the side bar puts the focus into the
// chat bar, where both keys answer its card again.
// Run: npm run build && node test/live/card-keys.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker, sleep, match, cardSeen } = require('./rig.js');

const { check, done } = checker();
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-ck-')));
  const at = (n) => path.join(project, n);
  fs.writeFileSync(at('README.md'), '# Atlas\n');
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'first');
  fs.writeFileSync(at('README.md'), '# Atlas\n\nRequests are limited.\n');
  const app = await launch({ mode: 'ask', mock: true, project, size: { width: 1440, height: 860 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const { replies } = app.mock.state;
  const ev = (x) => app.evaluate(x);
  const CARD = `document.querySelector('.approval.prompt-card')`;
  const focus = () => ev(`(() => { const a = document.activeElement; return a.id || a.className || a.tagName; })()`);
  const search = async (words) => {
    await app.key('f', { meta: true });
    await app.waitFor(`document.activeElement?.id === 'session-search'`, 3000, 'the search');
    await app.fill('#session-search', words);
    await app.waitFor(`document.querySelectorAll('.search-result').length === 1`, 5000, 'the result');
  };
  const current = () => ev(`document.querySelector('.session-item.active')?.dataset.id ?? oc.sessions.current().then((m) => m.id)`);
  try {
    replies.push({ content: 'The wombat is fine.' });
    await app.send('Look after the wombat.');
    await app.waitIdle(30_000);
    const other = await current();
    await ev(`document.querySelector('#new-session-btn').click()`);
    await app.waitFor(`document.querySelectorAll('#messages > .msg').length === 0`, 5000, 'a new session');
    replies.push({ content: '', toolCalls: [{ id: 'k1', name: 'bash', args: { command: 'cp /dev/null made.txt' } }] });
    replies.push({ content: 'Over.', when: match.afterTool() });
    await app.send('Make a file.');
    await app.waitFor(`Boolean(${CARD})`, 20_000, 'the card');
    await cardSeen();
    const waiting = await ev(`oc.sessions.current().then((m) => m.id)`);
    const waits = async () => (await ev(`oc.sessions.list().then((l) => l.find((m) => m.id === ${JSON.stringify(waiting)}).status?.attention === 'approval')`)) && !fs.existsSync(at('made.txt'));

    // ---------- The side bar ----------
    await search('wombat');
    await app.key('ArrowDown');
    check('↓ goes into the results', (await focus()).includes('search-result'), await focus());
    await app.key('Enter', { meta: true });
    await sleep(200);
    check('⌘↵ on a result answers no card', await waits());
    // (it opens that session)
    const back = async () => {
      await ev(`(() => { const f = document.querySelector('#session-search'); f.value = ''; f.dispatchEvent(new Event('input')); })()`);
      await app.waitFor(`Boolean(document.querySelector('.session-item[data-id="${waiting}"]'))`, 5000, 'the list');
      await app.click(`.session-item[data-id="${waiting}"]`);
      await app.waitFor(`Boolean(${CARD})`, 5000, 'its card');
      await sleep(200);
    };
    await back();
    await search('wombat');
    await cardSeen();
    await app.key('ArrowDown');
    await app.key('Escape');
    await sleep(200);
    check('Esc on a result goes back to the field and denies nothing', (await waits()) && (await focus()) === 'session-search', [await waits(), await focus()]);
    await app.key('Escape');
    await app.key('Escape');
    await sleep(200);
    check('… twice more: the field empty, then closed, with the focus in the chat bar', (await waits()) && (await focus()) === 'input', [await waits(), await focus()]);

    await search('wombat');
    await app.key('Enter');
    await app.waitFor(`oc.sessions.current().then((m) => m.id === ${JSON.stringify(other)})`, 5000, 'the found session');
    await sleep(200);
    check('Enter in the search opens the first and puts the focus into the chat bar', (await focus()) === 'input', await focus());
    await back();
    check('… and so does a click on a session', (await focus()) === 'input', await focus());

    // ---------- The side pane ----------
    await app.key('d', { meta: true, shift: true });
    await app.waitFor(`document.querySelectorAll('#change-list .change-item').length === 1`, 10_000, 'the changed file');
    await ev(`document.querySelector('#change-list .change-item').click()`);
    const line = `[...document.querySelectorAll('#change-detail .line[data-i]')].find((l) => l.textContent.includes('Requests are'))`;
    await app.waitFor(line, 5000, 'the diff');
    const spot = await ev(`(() => { const r = ${line}.getBoundingClientRect(); return { x: r.left + 200, y: r.top + r.height / 2 }; })()`);
    for (const dx of [-3, 0]) await app.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x + dx, y: spot.y });
    await app.waitFor(`Boolean(document.querySelector('.dc-add'))`, 3000, 'the +');
    await app.realClick(`document.querySelector('.dc-add')`);
    await app.waitFor(`Boolean(document.querySelector('.dc-box'))`, 3000, 'the box');
    await cardSeen();
    await ev(`document.querySelector('.dc-box .dc-cancel').focus()`);
    await app.key('Escape');
    await sleep(200);
    check("Esc on a comment box's button closes the box and denies nothing", (await waits()) && !(await app.exists('.dc-box')), [await waits(), await app.exists('.dc-box')]);
    await app.settle();
    await app.screenshotThemes(path.join(shots, '1-still-waits'));
    if (await ev(`Boolean(document.querySelector('.commit-open')?.offsetParent)`)) {
      await app.realClick(`document.querySelector('.commit-open')`);
      await app.waitFor(`!document.querySelector('.commit-form').hidden`, 3000, 'the form');
      await ev(`document.querySelector('.commit-file input').focus()`);
      await app.key('Enter', { meta: true });
      await sleep(300);
      check('⌘↵ on a box of the commit form allows nothing', await waits());
      await app.key('Escape');
      await sleep(200);
      check('… and Esc there denies nothing', await waits());
    }
    await ev(`document.querySelector('#input').focus()`);
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    check('⌘↵ in the chat bar allows it', fs.existsSync(at('made.txt')));

    // ---------- A plan that waits ----------
    await ev(`oc.rpc('sessions.setMode', ${JSON.stringify(waiting)}, 'plan')`);
    replies.push({ content: '', toolCalls: [{ id: 'plan-1', name: 'submit_plan', args: { title: 'Cache it', markdown: '1. Use a Map.' } }] });
    await app.send('Plan it.');
    await app.waitFor(`Boolean(document.querySelector('#plan-build'))`, 20_000, 'the plan');
    await sleep(500);
    await cardSeen();
    const plan = () => ev(`document.querySelector('.plan-card').dataset.status`);
    const was = await plan();
    await app.waitFor(`document.querySelector('.commit-open')?.offsetParent || !document.querySelector('.commit-form').hidden`, 8000, 'the Commit button');
    await ev(`document.querySelector('.commit-form').hidden && document.querySelector('.commit-open').click()`);
    await app.waitFor(`!document.querySelector('.commit-form').hidden`, 3000, 'the form');
    await ev(`document.querySelector('.commit-file input').focus()`);
    await app.key('Enter', { meta: true });
    await sleep(400);
    check('⌘↵ on a box of the commit form does not build a plan', (await plan()) === was, [was, await plan()]);
    await search('wombat');
    await app.key('ArrowDown');
    await app.key('Escape');
    await sleep(200);
    check('Esc on a search result leaves the plan too', (await plan()) === was, [was, await plan()]);
    check('no error in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the script ran to its end', false, err.stack);
    await app.screenshot(path.join(shots, 'failed.png')).catch(() => undefined);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
