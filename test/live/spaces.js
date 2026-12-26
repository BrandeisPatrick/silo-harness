// Live check of spaces in the real window: without one there is the one entry in the File menu and nothing else; New
// space… makes one and opens it in a process of its own; in it the name and its dot stand in the title bar on every page,
// in the menu and in the window's title, and its files are in its folder; a second start of it ends and brings the first
// forward; while it is open it is not removed. Run: npm run build && node test/live/spaces.js [screenshot-dir]
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, evalAt, sleep, until } = require('./rig.js');
const { startMock } = require('../support/mock-model.js');

const root = path.join(__dirname, '..', '..');
const E = `process.mainModule.require('electron')`;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const { check, done } = checker();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-spaces-'));
  const spaces = path.join(profile, 'home-config', 'spaces');
  const acme = path.join(spaces, 'acme');
  const mock = await startMock();
  /** A launch with the main process open to questions, and what they are asked with */
  const start = async (opts) => {
    const inspect = 20000 + Math.floor(Math.random() * 20000);
    const app = await launch({ mock: true, profile, size: { width: 1200, height: 800 }, scale: 1, ...opts, args: [`--inspect=${inspect}`, ...(process.env.SILO_LIVE_ARGS ?? '').split(' ').filter(Boolean), ...(opts.args ?? [])] });
    const main = async (expr) => evalAt((await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0].webSocketDebuggerUrl, expr);
    const file = `${E}.Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items`;
    const menu = () => main(`${file}.filter((i) => i.type !== 'separator').map((i) => [i.label, ...(i.submenu ? [i.submenu.items.filter((x) => x.type !== 'separator').map((x) => [x.label, x.checked, !!x.icon])] : [])])`);
    return Object.assign(app, { main, menu, pick: (label) => main(`(${file}.find((i) => i.label === ${JSON.stringify(label)}).click(), 1)`) });
  };
  const silo = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { env: { ...process.env, SILO_HARNESS_CONFIG_DIR: path.join(profile, 'home-config'), SILO_HARNESS_USER_DATA: profile, SILO_HARNESS_TRASH_DIR: `${profile}-trash` }, encoding: 'utf8', input: '' });
  const pids = (space = acme) => (fs.existsSync(path.join(space, 'running')) ? fs.readdirSync(path.join(space, 'running')).map(Number) : []);
  const gone = (pid) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  let app;
  try {
    // ---------- No space ----------
    app = await start({});
    const first = await app.menu();
    check('without a space there is one entry in the File menu, and nothing in the window', first[0][0] === 'New space…' && first.length === 2 && !(await app.exists('.space-mark')) && (await app.main(`${E}.BrowserWindow.getAllWindows()[0].getTitle()`)) === 'Silo Harness', first);
    await app.pick('New space…');
    await app.waitFor(`Boolean(document.querySelector('.space-dialog'))`, 5000, 'the dialog');
    check('New space…: a name, a colour, and your own skills and instructions left out', await app.evaluate(`document.activeElement.id === 'space-name' && document.querySelectorAll('.space-colours input').length === 9 && !document.querySelector('#space-mine').checked`));
    await app.screenshotThemes(path.join(shots, 'dialog'));
    await app.fill('#space-name', 'two words');
    await app.click('#space-create');
    await app.waitFor(`!document.querySelector('.space-problem').hidden`, 5000, 'the problem');
    check('a name that cannot be is said where it is typed', /letters, digits/.test(await app.text('.space-problem')) && !fs.existsSync(spaces), await app.text('.space-problem'));
    await app.screenshotThemes(path.join(shots, 'dialog-problem'));
    await app.fill('#space-name', 'acme');
    check('… and goes away as soon as it is changed', await app.evaluate(`document.querySelector('.space-problem').hidden`));
    await app.click('.space-colours input[value="blue"]');
    await app.click('#space-create');
    await app.waitFor(`!document.querySelector('.space-dialog')`, 10_000, 'the dialog to close');
    const info = JSON.parse(fs.readFileSync(path.join(acme, 'space.json'), 'utf8'));
    check('the space is made', info.colour === 'blue' && info.useMine.length === 0, info);
    const opened = await until(() => pids().length === 1 && pids(), 30_000);
    check('… and its window is another process of the app', opened && !gone(opened[0]) && opened[0] !== app.child.pid, opened);
    await until(() => fs.existsSync(path.join(acme, 'data', 'Local State')) || fs.existsSync(path.join(acme, 'data', 'Preferences')), 15_000);
    check('… with its data in its own folder', fs.readdirSync(path.join(acme, 'data')).length > 1, fs.readdirSync(path.join(acme, 'data')));
    const after = await app.menu();
    check('the menu has Open space, with the space and a dot, and this window as the one without', after[1][0] === 'Open space' && JSON.stringify(after[1][1]) === JSON.stringify([['acme', false, true], ['Without a space', true, false]]), after);
    check('this window still shows no space', !(await app.exists('.space-mark')));
    silo('space', 'new', 'globex', '--colour', 'orange');
    await app.pick('New space…');
    await app.waitFor(`Boolean(document.querySelector('.space-dialog'))`, 5000, 'the dialog again');
    const colour = () => app.evaluate(`document.querySelector('.space-colours input:checked').value`);
    const before = await colour();
    await app.click('#space-cancel');
    await app.waitFor(`!document.querySelector('.space-dialog')`, 5000, 'the dialog to close');
    silo('space', 'new', 'initech', '--colour', 'grey');
    await app.pick('New space…');
    await app.waitFor(`Boolean(document.querySelector('.space-dialog'))`, 5000, 'the dialog again');
    check('a new one starts with a colour no other has', before === 'grey' && (await colour()) === 'red', [before, await colour()]);
    await app.click('#space-cancel');
    silo('space', 'remove', 'initech', '--yes');
    check('one the command makes is in the menu too', await until(async () => (await app.menu())[1][1].length === 3, 5000), await app.menu());
    if (opened) process.kill(opened[0], 'SIGTERM');
    await until(() => !opened || gone(opened[0]), 10_000);
    check('its note is gone when it is closed', !pids().length, pids());
    await app.close();

    // ---------- In the space ----------
    fs.writeFileSync(path.join(acme, 'settings.json'), JSON.stringify({ provider: 'm', theme: 'light', notifications: false, autoTitles: false, providers: { m: { type: 'openai-compatible', label: 'Acme gateway', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } }));
    app = await start({ args: ['--space=acme'] });
    await app.waitFor(`Boolean(document.querySelector('.space-mark'))`, 5000, 'the mark');
    const mark = () => app.evaluate(`(() => { const m = document.querySelector('.space-mark'); const r = m.getBoundingClientRect(); const d = m.querySelector('.space-dot'); return { text: m.innerText.trim(), left: r.left, width: r.width, top: r.top, dot: getComputedStyle(d).backgroundColor, seen: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) !== null && r.width > 0 }; })()`);
    const at = await mark();
    check('the space\'s name and its dot are in the title bar', at.text === 'acme' && at.dot === 'rgb(76, 128, 194)' && at.seen, at);
    check('… and in the window\'s title', (await app.main(`${E}.BrowserWindow.getAllWindows()[0].getTitle()`)) === 'Silo Harness (acme)');
    const inside = await app.menu();
    check('… and marked in the menu', JSON.stringify(inside[1][1].map((x) => x.slice(0, 2))) === JSON.stringify([['acme', true], ['globex', false], ['Without a space', false]]), inside);
    check('the app\'s data folder is the space\'s', (await app.main(`${E}.app.getPath('userData')`)) === path.join(acme, 'data'));
    await app.send('Hello');
    await app.waitIdle(30_000);
    check('… which names the session and the space', await until(async () => (await app.main(`${E}.BrowserWindow.getAllWindows()[0].getTitle()`)) === 'Hello — Silo Harness (acme)', 5000), await app.main(`${E}.BrowserWindow.getAllWindows()[0].getTitle()`));
    check('a session is kept in the space, and nowhere else', fs.readdirSync(path.join(acme, 'data', 'sessions')).some((f) => f.endsWith('.json')) && (await app.evaluate('oc.getConfig().then((c) => c.workingDirectory)')) === path.join(acme, 'Silo'), await app.evaluate('oc.getConfig().then((c) => c.workingDirectory)'));
    await app.screenshotThemes(path.join(shots, 'chat'));
    // What the calls came to is this space's alone, and says so; the days on screen go into a file
    const csv = path.join(profile, 'usage.csv');
    await app.main(`(${E}.dialog.showSaveDialog = async (...a) => (globalThis.__asked = a.at(-1).defaultPath, { canceled: false, filePath: ${JSON.stringify(csv)} }), 1)`);
    await app.openSettings('usage');
    await app.waitFor(`document.querySelector('#sp-row-usage-model-0')`, 5000, 'the usage');
    const heading = await app.evaluate(`(() => { const t = document.querySelector('#sp-sec-usage .sp-title'); return { text: t.textContent, dot: getComputedStyle(t.querySelector('.space-dot')).backgroundColor }; })()`);
    check('Settings → Usage says whose it is', heading.text === 'Usage acme' && heading.dot === at.dot, heading);
    await app.evaluate(`document.querySelector('#sp-row-usage-export button').click()`);
    check('… and Export CSV writes the days shown, under the name of the space', (await until(() => fs.existsSync(csv), 5000)) && /^day,project,costCode,model/.test(fs.readFileSync(csv, 'utf8')) && fs.readFileSync(csv, 'utf8').includes('mock-model') && /Silo usage acme [\d-]+ to [\d-]+\.csv$/.test(await app.main('globalThis.__asked')), await app.main('globalThis.__asked'));
    await app.screenshotThemes(path.join(shots, 'usage'));
    await app.evaluate(`document.querySelector('#settings').close()`);
    for (const [name, open] of [['scheduled', '#scheduled-row'], ['customize', '#customize-row'], ['dreaming', '#dreaming-row']]) {
      await app.click(open);
      await sleep(400);
      check(`the name stays on the page ${name}`, (await mark()).seen && (await mark()).text === 'acme', await mark());
      await app.screenshotThemes(path.join(shots, `page-${name}`));
    }
    await app.evaluate(`document.querySelector('#new-session-btn').click()`);
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    check('at 960 px too, with nothing over it', (await mark()).seen, await mark());
    await app.screenshotThemes(path.join(shots, 'narrow'));
    await app.evaluate(`document.querySelector('#sidebar-toggle, .sidebar-toggle').click()`);
    await sleep(400);
    await app.settle();
    check('… and beside the window\'s buttons with the sidebar closed', (await mark()).left >= 110, await mark());
    await app.screenshotThemes(path.join(shots, 'narrow-no-sidebar'));

    // ---------- A second start ----------
    await app.main(`(${E}.app.on('second-instance', () => (globalThis.__second = 1)), 1)`);
    const env = { ...process.env, SILO_HARNESS_LIVE_TEST: '1', SILO_HARNESS_CONFIG_DIR: path.join(profile, 'home-config') };
    delete env.ELECTRON_RUN_AS_NODE;
    const second = spawn(require(path.join(root, 'node_modules', 'electron')), [root, '--space', 'acme', ...(process.env.SILO_LIVE_ARGS ?? '').split(' ').filter(Boolean)], { env, stdio: 'ignore' });
    const code = await Promise.race([new Promise((r) => second.once('exit', r)), sleep(20_000).then(() => 'still there')]);
    if (code === 'still there') second.kill();
    check('a second start of the space ends, and the first window comes to the front', code === 0 && (await until(async () => (await app.main('globalThis.__second')) === 1, 5000)) && (await app.main(`${E}.BrowserWindow.getAllWindows()[0].isVisible()`)) && pids().length === 1, [code, pids()]);
    // The command palette opens the other one, as File → Open space does
    const globex = path.join(path.dirname(acme), 'globex');
    await app.key('k', { meta: true });
    await app.fill('#palette-input', 'space');
    await app.waitFor(`document.querySelectorAll('.palette-row').length > 3`, 5000, 'the spaces in the palette');
    const names = await app.evaluate(`[...document.querySelectorAll('#palette [aria-label="Spaces"] .palette-name')].map((x) => x.textContent)`);
    check('⌘K has the other spaces', names.join() === 'Open space globex,Open the window without a space', names);
    await app.fill('#palette-input', 'globex');
    await app.key('Enter');
    const other = await until(() => pids(globex)[0], 30_000);
    check('… and opens one', Boolean(other) && !gone(other), other);
    if (other) process.kill(other, 'SIGTERM');
    await app.openSettings('general');
    const title = await app.evaluate(`(() => { const t = document.querySelector('#settings-heading'); return { text: t.textContent, dot: getComputedStyle(t.querySelector('.space-dot') ?? t).backgroundColor }; })()`);
    check('Settings says whose they are', title.text === 'Settings · acme' && title.dot === at.dot, title);
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    await app.screenshotThemes(path.join(shots, 'settings'));
    const removal = silo('space', 'remove', 'acme', '--yes');
    check('a space whose window is open is not removed', removal.status === 1 && /window of "acme" is open/.test(removal.stderr) && fs.existsSync(acme), removal.stderr);
    await app.openSettings('usage');
    await app.waitFor(`/silo /.test(document.querySelector('#sp-sec-usage').innerText)`, 5000, 'the Usage page');
    const named = await app.evaluate(`document.querySelector('#sp-sec-usage').innerText.match(/silo .*/)[0]`);
    check('Settings → Usage names the command for this space, which prints its numbers', named === 'silo --space acme usage --csv' && silo(...named.split(' ').slice(1)).status === 0, named);
    const errors = app.errors();
    check('no error in the window', !errors.length, errors);
    await app.close();
    app = null;
    const removed = silo('space', 'remove', 'acme', '--yes');
    check('… and is once it is closed', removed.status === 0 && !fs.existsSync(acme), removed.stderr);
  } catch (err) {
    check(`no crash: ${err.stack}`, false);
  } finally {
    await app?.close();
    for (const pid of [...pids(), ...pids(path.join(path.dirname(acme), 'globex'))]) if (!gone(pid)) process.kill(pid, 'SIGTERM');
    await mock.close();
    for (const d of [profile, `${profile}-trash`]) fs.rmSync(d, { recursive: true, force: true });
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
