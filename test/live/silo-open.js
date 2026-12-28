// Live check of `silo <folder>`: the command starts the app with that folder; typed again while the window is open, its
// folder goes to that window (a session with nothing in it moves there, one with a conversation stays as it is and a new
// one works there), and no second app stays on the same data. A folder of a space opens in the space's window.
// Run: npm run build && node test/live/silo-open.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, until } = require('./rig.js');

const root = path.join(__dirname, '..', '..');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const { check, done } = checker();
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-open-')));
  const at = (...p) => path.join(home, ...p);
  for (const d of ['Code/web shop', 'Code/api', 'Code/docs', 'Code/acme/site', 'profile', 'electron']) fs.mkdirSync(at(d), { recursive: true });

  // The command starts the Electron its checkout has. This one is that, with the flags of this test: the profile of its
  // own, which stands for the data folder a Mac's app has, and what root needs on Linux. It writes down each start.
  const real = require(path.join(root, 'node_modules', 'electron'));
  const exe = at('electron', fs.readFileSync(path.join(root, 'node_modules/electron/path.txt'), 'utf8'));
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  const log = at('started');
  fs.writeFileSync(exe, `#!/bin/sh\n"${real}" "$@" --user-data-dir="${at('profile')}" ${process.env.SILO_LIVE_ARGS ?? ''}\necho "$? $*" >> "${log}"\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: home, ELECTRON_OVERRIDE_DIST_PATH: at('electron'), SILO_HARNESS_CONFIG_DIR: at('profile/home-config'), SILO_HARNESS_USER_DATA: at('profile'), SILO_HARNESS_LIVE_TEST: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const silo = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd, env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const ended = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);

  let app;
  try {
    // ---------- The first start ----------
    app = await launch({ mock: true, profile: at('profile'), project: at('Code/docs'), size: { width: 1440, height: 900 }, scale: 1, env: { HOME: home }, args: [`--folder=${at('Code/web shop')}`, ...(process.env.SILO_LIVE_ARGS ?? '').split(' ').filter(Boolean)] });
    const folder = () => app.evaluate(`document.querySelector('#cwd-btn').innerText.trim()`);
    const draft = () => app.evaluate(`document.querySelector('#input').value`);
    const titles = () => app.evaluate(`[...document.querySelectorAll('.session-item')].map((e) => e.querySelector('.label').textContent)`);
    const moved = (to) => app.waitFor(`document.querySelector('#cwd-btn').innerText.trim() === ${JSON.stringify(to)}`, 20_000, `the folder ${to}`).catch(() => null);
    check('started with a folder, the window works in it', (await folder()) === '~/Code/web shop', await folder());

    // ---------- While the window is open ----------
    await app.fill('#input', 'What does this do?');
    let r = silo(at('Code/api'), '.');
    await moved('~/Code/api');
    check('silo . in another folder: the window that is open works there, with what was typed', r.code === 0 && !r.out && !r.err && (await folder()) === '~/Code/api' && (await draft()) === 'What does this do?', [r, await folder(), await draft()]);
    check('… and the second start ended by itself', (await until(() => ended().length === 1, 15_000)) && /^0 .*--folder=.*Code\/api$/.test(ended()[0]), ended());
    await app.screenshotThemes(path.join(shots, '1-moved'));
    app.mock.state.replies.push({ content: 'It answers what the shop asks.' });
    await app.send('What does this do?');
    await app.waitIdle();
    const [asked] = await titles();
    const id = () => app.evaluate(`document.querySelector('.session-item.active')?.dataset.id ?? null`);
    const first = await id();
    silo(at('Code'), 'api');
    await until(() => ended().length === 2, 15_000);
    await sleep(300);
    check('for a folder the session on screen works in, nothing changes', (await id()) === first && (await app.count('#messages .msg')) >= 2, [await id(), first]);

    const chatShown = () => app.evaluate(`document.querySelector('#input').getBoundingClientRect().height > 0`);
    await app.evaluate(`[...document.querySelectorAll('#sidebar button')].find((b) => b.innerText.trim() === 'Scheduled').click()`);
    await app.waitFor(`document.querySelector('#input').getBoundingClientRect().height === 0`, 5000, 'the page of scheduled tasks');
    silo(at('Code'), 'web shop');
    await moved('~/Code/web shop');
    await app.settle();
    check('a session with a conversation stays as it is: a new one works in the folder', (await folder()) === '~/Code/web shop' && (await app.count('#messages .msg')) === 0 && (await titles()).includes(asked), [await folder(), await titles()]);
    check('… and the chat is on screen, where a page was', await chatShown());
    await app.screenshotThemes(path.join(shots, '2-new-session'));
    await app.click(`.session-item[data-id="${first}"]`);
    await moved('~/Code/api');
    check('the first is still in its own folder', (await folder()) === '~/Code/api', await folder());

    // ---------- A second start of the app itself ----------
    const again = spawnSync(exe, [root], { env, encoding: 'utf8', timeout: 30_000 });
    check('the app started again by hand ends too, and says why', /is open already/.test(again.stdout) && (await folder()) === '~/Code/api', again.stdout);

    // ---------- In the right space ----------
    check('a space', silo(home, 'space', 'new', 'acme').code === 0);
    const data = at('profile/home-config/spaces/acme/data');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'folders.json'), JSON.stringify({ folders: [at('Code/acme')] }));
    const before = ended().length;
    r = silo(at('Code/acme/site'), '.');
    const running = at('profile/home-config/spaces/acme/running');
    const [pid] = (await until(() => fs.existsSync(running) && fs.readdirSync(running).length === 1 && fs.readdirSync(running), 30_000)) || [];
    check("a customer's folder opens in the customer's window, a process of its own", r.out === 'Opened in the space acme, which works in this folder.' && Number(pid) > 0, [r, pid]);
    const config = () => JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8')).workingDirectory;
    await until(() => fs.existsSync(path.join(data, 'config.json')) && config() === at('Code/acme/site'), 15_000);
    check('… which works in it, and this one does not', config() === at('Code/acme/site') && (await folder()) === '~/Code/api', [config(), await folder()]);
    if (Number(pid) > 0) process.kill(Number(pid));
    await until(() => ended().length > before, 15_000);
  } catch (err) {
    check('the run finished without an error', false, `${err && err.stack}`);
    if (app) await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  } finally {
    await app?.close();
    await sleep(500);
    fs.rmSync(home, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
