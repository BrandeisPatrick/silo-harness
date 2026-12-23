// Live check of git worktrees with the mock model: the welcome screen's Worktree button (shown in a git repository
// with a commit, gone in a folder without), the first message starting the session in a worktree named after it, the
// notice, the top bar naming the project and the worktree, a write landing in the worktree and not in the project, a
// new session back in the project, and /worktree.
// Run: npm run build && node test/live/worktrees.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-trees-')));
  const project = path.join(base, 'atlas-api');
  const plain = path.join(base, 'notes');
  fs.mkdirSync(plain);
  fs.mkdirSync(project);
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'login.ts'), 'export const next = "/";\n');
  fs.writeFileSync(path.join(project, '.gitignore'), '.env\ndeps/\n');
  fs.writeFileSync(path.join(project, '.worktreeinclude'), '.env\n');
  fs.writeFileSync(path.join(project, '.env'), 'KEY=1\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'first');
  fs.writeFileSync(path.join(project, 'login.ts'), 'export const next = "/home";\n');
  const app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1200, height: 800 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean), config: { recentDirs: [project, plain], worktreeSetup: { [project]: 'sleep 4 && mkdir deps && echo ready > deps/log' } } });
  const tree = `document.querySelector('#folder-row-tree')`;
  const nothingRuns = `(async () => (await oc.sessions.list()).every((m) => !m.status?.running))()`;
  try {
    await app.waitFor(`${tree} && !${tree}.hidden`, 10_000, 'the Worktree button');
    check('in a git repository: the button, not pressed', (await app.evaluate(`${tree}.getAttribute('aria-pressed')`)) === 'false' && (await app.text('#folder-row-tree')).trim() === 'Worktree');
    const box = await app.evaluate(`(() => { const r = document.querySelector('#folder-row').getBoundingClientRect(); const b = ${tree}.getBoundingClientRect(); const f = document.querySelector('#folder-row-btn').getBoundingClientRect(); return { inside: b.right <= r.right + 1, line: Math.abs(b.top - f.top) < 1 && Math.abs(b.height - f.height) < 1 }; })()`);
    check('on one line with Choose folder', box.inside && box.line, box);
    const setDir = (dir) => app.evaluate(`(async () => { const c = await oc.getConfig(); c.workingDirectory = ${JSON.stringify(dir)}; await oc.setConfig(c); return true; })()`);
    await setDir(plain);
    await app.waitFor(`document.querySelector('#folder-row-path').innerText.includes('notes')`, 5000, 'the other folder');
    await app.settle();
    check('in a folder without a repository: no button', await app.evaluate(`${tree}.hidden`));
    await setDir(project);
    await app.waitFor(`!${tree}.hidden`, 5000, 'the button again');
    await app.realClick(tree);
    check('a click presses it', (await app.evaluate(`${tree}.getAttribute('aria-pressed')`)) === 'true');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'worktree-welcome'));

    app.mock.state.replies.push({ content: '', toolCalls: [{ id: 'w1', name: 'write_file', args: { path: 'redirect.ts', content: 'export const redirect = true;\n' } }] }, { content: 'The login redirect keeps its query now.' });
    await app.send('Fix the login redirect');
    await app.waitFor(`/Setting up the worktree: sleep/.test(document.body.innerText)`, 10_000, 'the setup in the status line');
    await app.screenshot(path.join(shots, 'worktree-setup.png'));
    await app.waitFor(`document.querySelector('#messages .msg.assistant')?.innerText.includes('keeps its query')`, 30_000, 'the answer');
    await app.waitFor(nothingRuns, 30_000, 'the run to end');
    await app.settle();
    const root = path.join(project, '.claude/worktrees/fix-the-login-redirect');
    check('the session works in the worktree: the new file is there, not in the project', fs.existsSync(path.join(root, 'redirect.ts')) && !fs.existsSync(path.join(project, 'redirect.ts')) && git(root, 'branch', '--show-current') === 'silo/fix-the-login-redirect');
    check('with a copy of .env, and the setup command ran in it', fs.readFileSync(path.join(root, '.env'), 'utf8') === 'KEY=1\n' && fs.readFileSync(path.join(root, 'deps/log'), 'utf8') === 'ready\n' && !fs.existsSync(path.join(project, 'deps')));
    const said = (await app.transcript()).map((t) => t.text).join('\n');
    check('a notice says where, and what stayed behind', /Working in a new git worktree, on silo\/fix-the-login-redirect\. It has copies of \.env\. .*runs there first\. 1 changed file not committed stays in /.test(said), said.slice(0, 400));
    check('the session has the name of its message', (await app.evaluate(`oc.sessions.list().then((l) => l.map((m) => m.title).join())`)).startsWith('Fix the login redirect'));
    const bar = await app.evaluate(`({ folder: document.querySelector('#cwd-label').textContent, tree: document.querySelector('#worktree-label').hidden ? null : document.querySelector('#worktree-label').innerText.trim() })`);
    check('the top bar: the project, then the worktree', /atlas-api$/.test(bar.folder) && bar.tree === 'fix-the-login-redirect', bar);
    await app.screenshotThemes(path.join(shots, 'worktree-session'));

    await app.evaluate(`document.querySelector('#new-session-btn, #new-session, .new-session')?.click()`);
    await app.waitFor(`!document.querySelector('#empty-state').hidden`, 5000, 'a new session');
    await app.waitFor(`document.querySelector('#worktree-label').hidden`, 5000, 'the top bar without a worktree');
    await app.waitFor(`!${tree}.hidden`, 5000, 'the button');
    check('a new session is back in the project, the button not pressed', (await app.evaluate(`oc.getConfig().then((c) => c.workingDirectory)`)) === project && (await app.evaluate(`${tree}.getAttribute('aria-pressed')`)) === 'false');
    await app.send('/worktree');
    await app.waitFor(`document.querySelector('#messages').innerText.includes('Worktrees')`, 5000, 'the list');
    await app.settle();
    const list = await app.evaluate(`document.querySelector('#messages').innerText`);
    check('/worktree lists it with what is open in it', /fix-the-login-redirect.*1 file not committed/s.test(list), list);
    await app.screenshot(path.join(shots, 'worktree-list.png'));
    check('no errors in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the test ran to its end', false, String(err && err.stack));
    await app.screenshot(path.join(shots, 'worktree-failed.png')).catch(() => {});
  }
  await app.close();
  fs.rmSync(base, { recursive: true, force: true });
  console.log(`Screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
