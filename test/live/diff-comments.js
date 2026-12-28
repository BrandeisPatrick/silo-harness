// Live check of the comments on the Diff pane's lines with the mock model, in a git repository with changes: the + on a
// line, the box (Enter, Esc, an empty one), a comment under its line, on a removed line, edited and removed; what is
// typed survives the diff being drawn again and the comment follows its line; the file list's count; the bar sends them as one message, which
// waits in the queue during a run; comments belong to their session; the keyboard alone.
// Run: npm run build && node test/live/diff-comments.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker, until } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const LIMIT_OLD = `import { clientIp } from './ip';

const hits = new Map();
const MAX = 50;

export function rateLimit(req, res, next) {
  const key = clientIp(req);
  hits.set(key, (hits.get(key) ?? 0) + 1);
  next();
}
`;
const LIMIT_NEW = `import { clientIp } from './ip';

const hits = new Map();

export function rateLimit(req, res, next) {
  const key = clientIp(req);
  const count = (hits.get(key) ?? 0) + 1;
  hits.set(key, count);
  if (count > 100) return tooMany(res);
  next();
}
`;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-dc-')));
  const file = (n) => path.join(project, n);
  fs.mkdirSync(file('src'));
  fs.writeFileSync(file('src/rate-limit.js'), LIMIT_OLD);
  fs.writeFileSync(file('README.md'), '# Atlas\n');
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'first');
  fs.writeFileSync(file('src/rate-limit.js'), LIMIT_NEW);
  fs.writeFileSync(file('README.md'), '# Atlas\n\nRequests are limited.\n');
  const app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1440, height: 860 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const line = (text) => `[...document.querySelectorAll('#change-detail .line[data-i]')].find((l) => l.querySelector('.tx').textContent.includes(${js(text)}))`;
  const bar = () => ev(`(() => { const b = document.querySelector('#change-detail .dc-bar'); return !b || b.hidden ? null : b.querySelector('.dc-count').textContent; })()`);
  const cards = () => ev(`[...document.querySelectorAll('#change-detail .dc-card')].map((c) => { let l = c.previousElementSibling; while (l && !l.matches('.line')) l = l.previousElementSibling; return [l ? l.querySelector('.tx').textContent.trim() : null, c.querySelector('.dc-text').textContent, Boolean(c.querySelector('.dc-gone'))]; })`);
  const counts = () => ev(`[...document.querySelectorAll('#change-list .change-item')].map((r) => r.querySelector('.change-base').textContent + ':' + (r.querySelector('.change-comments')?.textContent ?? ''))`);
  const box = `document.querySelector('#change-detail .dc-box textarea')`;
  /** Hovers the line and clicks its +, as a person does, then types */
  const comment = async (text, typed) => {
    await ev(`${line(text)}.scrollIntoView({ block: 'center' })`);
    const at = await ev(`(() => { const r = ${line(text)}.getBoundingClientRect(); return { x: r.left + 200, y: r.top + r.height / 2 }; })()`);
    for (const dx of [-3, 0]) await app.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + dx, y: at.y });
    await app.waitFor(`${line(text)}.contains(document.querySelector('.dc-add'))`, 3000, 'the + on the line');
    await app.realClick(`document.querySelector('.dc-add')`);
    await app.waitFor(`document.activeElement === ${box}`, 3000, 'the box');
    if (typed) await app.cdp('Input.insertText', { text: typed });
  };
  const lastUser = () => app.mock.state.requests.at(-1)?.payload.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '';
  try {
    await app.key('d', { meta: true, shift: true });
    await app.waitFor(`document.querySelectorAll('#change-list .change-item').length === 2`, 10_000, 'the changed files');
    await ev(`document.querySelector('#change-list .change-item[data-path$="rate-limit.js"]').click()`);
    await app.waitFor(line('count > 100'), 5000, 'the diff');
    await app.settle();
    check('no bar without comments', (await bar()) === null);

    await comment('count > 100', 'Read the limit from config, please.');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'diff-comment-box'));
    await app.key('Enter');
    check('the + opens a box; Enter puts the comment under its line', js(await cards()) === js([['if (count > 100) return tooMany(res);', 'Read the limit from config, please.', false]]) && (await ev(`!${box}`)), await cards());
    check('… the bar counts it, and so does the file in the list', (await bar()) === '1 comment' && js(await counts()) === js(['README.md:', 'rate-limit.js:1']), await counts());
    await comment('MAX = 50', '');
    await app.key('Enter');
    check('an empty box is not a comment', (await ev(`Boolean(${box})`)) && (await bar()) === '1 comment');
    await app.key('Escape');
    check('Esc closes it', (await ev(`!${box}`)) && (await bar()) === '1 comment');
    await comment('MAX = 50', 'Why is this gone?');
    await app.key('Enter');
    check('a removed line takes one too', (await bar()) === '2 comments' && (await cards())[0][0] === 'const MAX = 50;', await cards());

    // The agent goes on changing the file while the user types
    await comment('const key', 'Half a thou');
    fs.writeFileSync(file('src/rate-limit.js'), `// Limits requests per address\n${LIMIT_NEW}`);
    await ev(`window.__oc_debug.emit({ type: 'changes_updated', count: 2 })`);
    await app.waitFor(line('Limits requests per address'), 5000, 'the new diff');
    check('the diff drawn again: the box stays under its line with its text and the focus', await ev(`${box}.value === 'Half a thou' && document.activeElement === ${box} && ${box}.closest('.dc-box').previousElementSibling === ${line('const key')}`));
    await app.cdp('Input.insertText', { text: 'ght.' });
    await app.key('Enter');
    check('… and the comments followed their lines', js(await cards()) === js([['const MAX = 50;', 'Why is this gone?', false], ['const key = clientIp(req);', 'Half a thought.', false], ['if (count > 100) return tooMany(res);', 'Read the limit from config, please.', false]]), await cards());
    fs.writeFileSync(file('src/rate-limit.js'), LIMIT_NEW.replace('const key = clientIp(req);', 'const key = req.ip;').replace(/key\)/g, 'key)'));
    await ev(`window.__oc_debug.emit({ type: 'changes_updated', count: 2 })`);
    await app.waitFor(line('const key = req.ip'), 5000, 'the diff after that');
    check('a comment whose line changed stands above the diff and says so', js((await cards())[0]) === js([null, 'Half a thought.', true]), await cards());
    await ev(`document.querySelector('#change-detail .dc-card .dc-remove').click()`);
    await ev(`[...document.querySelectorAll('#change-detail .dc-card')].find((c) => c.textContent.includes('gone')).querySelector('.dc-edit').click()`);
    check('Edit opens it again with its text', (await ev(`${box}.value`)) === 'Why is this gone?');
    await ev(`${box}.value = ''`);
    await app.cdp('Input.insertText', { text: 'Keep MAX and use it.' });
    await app.key('Enter');
    check('… and saves the new one; Remove takes one away', js((await cards()).map((c) => c[1])) === js(['Keep MAX and use it.', 'Read the limit from config, please.']), await cards());

    // Another file, and another session
    await ev(`document.querySelector('#change-list .change-item[data-path$="README.md"]').click()`);
    await app.waitFor(line('Requests are limited'), 5000, 'the other file');
    await comment('Requests are limited', 'Say how many.');
    await app.key('Enter');
    check('comments on two files: each has its count', (await bar()) === '3 comments' && js(await counts()) === js(['README.md:1', 'rate-limit.js:2']), await counts());
    await app.settle();
    await ev(`document.querySelector('#change-list .change-item[data-path$="rate-limit.js"]').click()`);
    await app.waitFor(line('count > 100'), 5000, 'the first file again');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'diff-comments'));

    // Sent as one message
    app.mock.state.replies.push({ content: 'Done.' });
    const typed = 'my own draft';
    await ev(`(() => { const i = document.querySelector('#input'); i.value = ${js(typed)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await app.realClick(`document.querySelector('.dc-send')`);
    await app.waitFor(`(async () => { const l = await oc.sessions.list(); return l.length > 0 && l.every((m) => !m.status?.running) && /Done\\./.test(document.querySelector('#messages').innerText); })()`, 10_000, 'the run');
    const want = 'Comments on the changes:\n\n1. README.md, line 3: `Requests are limited.`\nSay how many.\n\n2. src/rate-limit.js, removed line 4: `const MAX = 50;`\nKeep MAX and use it.\n\n3. src/rate-limit.js, line 9: `if (count > 100) return tooMany(res);`\nRead the limit from config, please.';
    check('Send: one message with every comment, its file, line and text', lastUser() === want, lastUser());
    check('… the comments are gone, the composer keeps its text', (await bar()) === null && (await cards()).length === 0 && js(await counts()) === js(['README.md:', 'rate-limit.js:']) && (await ev(`document.querySelector('#input').value`)) === typed);

    // During a run it waits in the queue
    app.mock.state.replies.push({ content: 'Slowly done.', delayMs: 4000 });
    await ev(`oc.sessions.current().then((s) => oc.send(s.id, 'go on'))`);
    await app.waitFor(`(async () => (await oc.sessions.list()).some((m) => m.status?.running))()`, 5000, 'a run');
    await comment('count > 100', 'And log it.');
    await app.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 4 });
    await app.waitFor(`document.querySelector('.queue-item')`, 3000, 'the queue');
    check('⌘Enter comments and sends; during a run the message waits in the queue', /And log it/.test(await ev(`document.querySelector('.queue-item').getAttribute('aria-label')`)) && (await bar()) === null);
    app.mock.state.replies.push({ content: 'Logged.' });
    await app.waitFor(`(async () => (await oc.sessions.list()).every((m) => !m.status?.running))()`, 15_000, 'the run to end');

    // Per session
    await comment('count > 100', 'Only here.');
    await app.key('Enter');
    const first = await ev(`oc.sessions.list().then((l) => l[0].id)`);
    await ev(`document.querySelector('#new-session-btn').click()`);
    await app.waitFor(`document.querySelectorAll('#messages > .msg').length === 0`, 5000, 'a new session');
    await app.settle();
    // Its own list of changes takes a moment to load
    await until(async () => (await cards()).length === 0, 3000);
    check('a new session has no comments', (await bar()) === null && (await cards()).length === 0, await cards());
    await ev(`document.querySelector('.session-item[data-id="' + ${js(first)} + '"]').click()`);
    await app.waitFor(`document.querySelector('#change-list .change-comments')`, 5000, 'the count again');
    await ev(`document.querySelector('#change-list .change-item[data-path$="rate-limit.js"]').click()`);
    await app.waitFor(`document.querySelectorAll('#change-detail .dc-card').length === 1`, 5000, 'the comment again').catch(() => {});
    check('… back in the first, its comment is there', js(await cards()) === js([['if (count > 100) return tooMany(res);', 'Only here.', false]]), await cards());

    // The keyboard alone
    await ev(`document.querySelector('#change-detail .dc-clear').click()`);
    check('Clear removes them', (await bar()) === null);
    await ev(`document.querySelector('.dc-add').focus()`);
    const label = () => ev(`document.activeElement.getAttribute('aria-label')`);
    const from = await label();
    await app.key('ArrowDown');
    const down = await label();
    check('↓ moves the + to the next line and keeps the focus', /^Comment on (removed )?line \d+/.test(from) && /^Comment on/.test(down) && from !== down, [from, down]);
    await app.key('Enter');
    await app.waitFor(`document.activeElement === ${box}`, 3000, 'the box by keyboard');
    await app.key('Escape');
    check('… Enter opens the box, Esc goes back to the line', (await label()) === down, await label());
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
