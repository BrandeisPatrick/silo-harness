// Live check of a session on another machine over SSH, in the real window with the mock model and a real sshd on this one
// (test/support/sshd.js): the dialog from the folder menu, what it says of a machine it cannot reach, a run whose edits and
// commands happen there, the Diff pane, a terminal tab, @, and /ssh. The connection itself: test/machines.js.
// Run: npm run build && node test/live/machines.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker, until } = require('./rig.js');
const { startSshd } = require('../support/sshd.js');

const js = (v) => JSON.stringify(v);

(async () => {
  const { check, done } = checker();
  const sshd = await startSshd({ hosts: ['build-box', 'studio'], env: { ONLY_THERE: 'yes' } });
  if (!sshd) return process.exit(done() ? 1 : 0);
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  // Where the picture should read as a machine's own folder
  const root = process.getuid() === 0 ? `/srv/silo-live-${process.pid}` : fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-live-')));
  const proj = path.join(root, 'shop-api');
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: proj, encoding: 'utf8' }).trim();
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src/cart.ts'), 'export function total(items) {\n  return sum(items);\n}\n');
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'Keep functions short.\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'First');
  let app;
  try {
    app = await launch({ mock: true, mode: 'bypass', size: { width: 1440, height: 900 }, env: { SILO_HARNESS_SSH_CONFIG: sshd.config }, args: (process.env.SILO_LIVE_ARGS ?? '').split(' ').filter(Boolean) });
    const ev = (x) => app.evaluate(x);
    const text = (sel) => ev(`document.querySelector(${js(sel)})?.innerText ?? null`);

    // ---------- 1. The dialog ----------
    await app.realClick(`document.querySelector('#folder-row-btn')`);
    await app.waitFor(`Boolean(document.querySelector('.folder-menu'))`, 4000, 'the folder menu');
    await app.realClick(`[...document.querySelectorAll('.folder-menu [role^="menuitem"]')].find((i) => i.innerText.includes('On another machine'))`);
    await app.waitFor(`document.querySelector('dialog.machine-dialog')?.open`, 4000, 'the dialog');
    await until(() => ev(`document.querySelectorAll('#machine-hosts option').length > 0`));
    check('the machines of the ssh config are suggested', js(await ev(`[...document.querySelectorAll('#machine-hosts option')].map((o) => o.value)`)) === js(['build-box', 'studio', 'unmet', 'locked', 'closed']));
    check('the first field is ready to type in', await ev(`document.activeElement?.id === 'machine-host'`));
    await app.fill('#machine-host', 'locked');
    await app.click('#machine-connect');
    await app.waitFor(`!document.querySelector('#machine-problem').hidden`, 15_000, 'the problem');
    check('a machine that lets nobody in: said in the dialog, which stays', /^locked did not accept a key\./.test(await text('#machine-problem')) && (await text('#machine-connect')) === 'Connect', await text('#machine-problem'));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'machines-problem'));
    await app.fill('#machine-host', 'build-box');
    check('… until something else is typed', await ev(`document.querySelector('#machine-problem').hidden`));
    await app.fill('#machine-folder', proj);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'machines-dialog'));
    await app.click('#machine-connect');
    await app.waitFor(`!document.querySelector('dialog.machine-dialog')`, 15_000, 'the dialog to close');
    // A long path keeps its root and its last two folders
    const place = `build-box:${proj.length <= 40 ? proj : `/…/${proj.split('/').slice(-2).join('/')}`}`;
    check('the welcome screen and the top bar name the machine and its folder', (await text('#folder-row-path')).trim() === place, [await text('#folder-row-path'), await text('#cwd-btn')]);
    check('no worktree is offered there', await ev(`document.querySelector('#folder-row-tree').hidden`));
    await app.fill('#input', 'Look at @cart');
    check('@ finds its files', Boolean(await until(() => ev(`[...document.querySelectorAll('[role="option"]')].some((o) => /cart\\.ts/.test(o.innerText))`))));
    await app.key('Escape');
    await app.fill('#input', '');

    // ---------- 2. A run ----------
    app.mock.state.replies.push(
      { content: 'I will add the discount where the total is worked out.', toolCalls: [{ id: 'r1', name: 'read_file', args: { path: 'src/cart.ts' } }] },
      { content: '', toolCalls: [{ id: 'e1', name: 'edit_file', args: { path: 'src/cart.ts', old_string: '  return sum(items);', new_string: '  return sum(items) - discount(items);' } }, { id: 'b1', name: 'bash', args: { command: 'echo "there: $ONLY_THERE"; git status --short', description: 'See what changed' } }] },
      { content: 'The total takes the discount off. `src/cart.ts` changed on build-box.' },
    );
    await app.send('Take the discount off the total');
    await app.waitIdle();
    check('the edit and the command happened there', fs.readFileSync(path.join(proj, 'src/cart.ts'), 'utf8').includes('discount') && (await ev(`document.querySelector('#messages').textContent.includes('there: yes')`)));
    check('nothing in the window shows the inner form of the path', !(await ev(`document.body.innerText.includes('/ssh:')`)), await ev(`document.body.innerText.match(/.{0,60}\\/ssh:.{0,40}/)?.[0]`));
    check('the top bar names the machine', (await text('#cwd-btn')).includes('build-box:'), await text('#cwd-btn'));

    // ---------- 3. The panes ----------
    await app.click('#new-tab-page .ntp-row[data-tool="diff"]');
    check('the Diff pane shows the change there', Boolean(await until(() => ev(`document.querySelector('#side-pane').innerText.includes('discount(items)')`), 8000)));
    const rail = await app.frameEval('environment', 'document.body.innerText');
    check('the Environment panel names the machine', /shop-api/.test(rail) && /build-box/.test(rail) && /main/.test(rail), rail);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'machines-run'));
    await app.click('#new-tab-btn, #pane-new-tab, [aria-label="New tab"]');
    await app.click('#new-tab-page .ntp-row[data-tool="terminal"]');
    const screen = (re) => until(async () => re.test((await ev(`window.__oc_debug.terminal.screen()`)) ?? ''), 10_000);
    await until(() => ev(`window.__oc_debug.terminal.tabs().length > 0`), 8000);
    await screen(/[$#%] ?$/m);
    await ev(`window.__oc_debug.terminal.input('echo "$ONLY_THERE $PWD"\\r')`);
    check('a terminal tab opens there, in the folder', Boolean(await screen(new RegExp(`yes ${proj}`))), await ev(`window.__oc_debug.terminal.screen()`));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'machines-terminal'));

    // ---------- 4. /ssh ----------
    await app.send('/ssh closed:~');
    check('/ssh says why it cannot', Boolean(await until(() => ev(`document.querySelector('#messages').textContent.includes('closed refuses SSH connections')`))));
    await app.send('/ssh studio:~');
    check('/ssh moves the session', Boolean(await until(async () => (await text('#cwd-btn'))?.startsWith('studio:'))), await text('#cwd-btn'));
  } catch (err) {
    check('the script ran to its end', false, String(err?.stack ?? err));
  } finally {
    await app?.close();
    sshd.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
