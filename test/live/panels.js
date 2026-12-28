// Live checks of the built-in panels in the right-hand rail: one with nothing in it is not there until it has something
// (Tasks, Plan, Outputs, Sub-sessions), and goes with the session it was about; Outputs has what the session wrote with
// its tools and its commands, not what lay in the folder uncommitted before; and a mod that is turned on, on its card or
// in Settings, has its panel in view, with the rail closed too.
// Run: npm run build && node test/live/panels.js [screenshot-dir]
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, match } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-panels-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-panels-')));
  const project = path.join(base, 'webshop');
  const profile = path.join(base, 'profile');
  fs.mkdirSync(project);
  const git = (...a) => execFileSync('git', ['-C', project, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'price.js'), 'let price = 1;\n');
  git('add', 'price.js');
  git('commit', '-qm', 'start');
  // Somebody's own work, from before the session
  fs.writeFileSync(path.join(project, 'price.js'), 'let price = 2;\n');
  fs.writeFileSync(path.join(project, 'my-notes.md'), '# Mine\n');
  const mod = (id, name) => {
    const dir = path.join(profile, 'home-config', 'mods', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'mod.json'), js({ protocol: 1, id, name, version: '1.0.0', description: 'A panel.', permissions: [], contributes: { views: [{ id: 'main', title: name, entry: 'panel.html', seat: 'rail' }] } }));
    fs.writeFileSync(path.join(dir, 'panel.html'), `<!doctype html><link rel="stylesheet" href="/@harness/harness.css"><div style="height:140px">${name} is here</div><script src="/@harness/harness.js"></script>`);
  };
  const app = await launch({ project, profile, mode: 'bypass', mock: true, config: { theme: 'light' }, size: { width: 1440, height: 900 }, scale: 1, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const until = (x, what, ms = 8000) => app.waitFor(x, ms, what).then(() => true, () => false);
  const panels = () => ev(`[...document.querySelectorAll('#mod-rail-sections .rail-section')].filter((s) => s.offsetParent).sort((a, b) => a.style.order - b.style.order).map((s) => s.querySelector('.rail-title').textContent)`);
  /** Whether the whole panel is inside the rail's box (a picture makes the hidden window draw, and the page tell its size) */
  const inView = async (key) => (await app.screenshot(path.join(shots, 'draw.png')), await sleep(400), ev(`(() => { const s = document.querySelector('.rail-section[data-view="${key}"]'); if (!s?.offsetParent) return false; const a = s.getBoundingClientRect(), r = document.querySelector('#mod-rail-sections').getBoundingClientRect(); return a.height > 100 && a.top >= r.top - 1 && a.bottom <= r.bottom + 1; })()`));
  const frame = (key) => app.frameEval(key, `document.body.innerText`);
  try {
    // ---- Nothing yet ----
    await until(`window.__oc_debug.mods.views().filter((v) => v.hello).length >= 7`, 'the panels', 15_000);
    await sleep(500);
    check('a new session: only the panels that have something', js(await panels()) === js(['Environment', 'Context', 'Skills']), await panels());
    await app.screenshotThemes(path.join(shots, '1-new'));

    // ---- A run fills them ----
    app.mock.state.replies.push(
      { content: '', toolCalls: [{ id: 't1', name: 'update_tasks', args: { tasks: [{ title: 'Write the list', status: 'completed' }, { title: 'Check it', status: 'in_progress' }] } }], when: match.userSays('[go]') },
      { content: '', toolCalls: [{ id: 't2', name: 'write_file', args: { path: 'list.md', content: '- one\n- two\n' } }], when: match.afterTool('t1') },
      { content: '', toolCalls: [{ id: 't3', name: 'bash', args: { command: 'echo made > made.txt' } }], when: match.afterTool('t2') },
      { content: 'The list is there.', when: match.afterTool('t3') },
    );
    await app.send('Make a list [go]');
    await app.waitIdle(15_000);
    check('with tasks and files: Tasks and Outputs, in their places', await until(`[...document.querySelectorAll('#mod-rail-sections .rail-section')].filter((s) => s.offsetParent).length === 5`, 'both') && js(await panels()) === js(['Environment', 'Context', 'Tasks', 'Outputs', 'Skills']), await panels());
    const out = await frame('outputs');
    check('Outputs has what the session wrote, with a tool and with a command, not what lay there before', /list\.md/.test(out) && /made\.txt/.test(out) && !/price\.js|my-notes/.test(out), out);
    await app.screenshotThemes(path.join(shots, '2-filled'));
    check('… and both have their size', await ev(`['tasks/main', 'outputs/main'].every((k) => document.querySelector('.rail-section[data-view="' + k + '"] iframe').offsetHeight > 30)`));
    for (const w of [240, 480]) {
      await ev(`window.__oc_debug.mods.setRailWidth(${w})`);
      await sleep(300);
      await app.screenshot(path.join(shots, 'draw.png'));
      await sleep(300);
      const over = await Promise.all(['tasks', 'outputs'].map((id) => app.frameEval(id, `document.documentElement.scrollWidth - document.documentElement.clientWidth`)));
      check(`… and at ${w} px nothing sticks out of them`, over.every((n) => n <= 0), over);
    }
    await ev(`window.__oc_debug.mods.setRailWidth(300)`);
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    await app.screenshotThemes(path.join(shots, '2-filled-960'));
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const first = await ev(`document.querySelector('.session-item.active').dataset.id`);

    // ---- They go with their session, and come back with it ----
    await app.click('#new-session-btn');
    check('another session: gone again', await until(`[...document.querySelectorAll('#mod-rail-sections .rail-section')].filter((s) => s.offsetParent).length === 3`, 'three'), await panels());
    await ev(`document.querySelector('.session-item[data-id="${first}"]').click()`);
    check('… and back', await until(`[...document.querySelectorAll('#mod-rail-sections .rail-section')].filter((s) => s.offsetParent).length === 5`, 'five'), await panels());
    await sleep(500);
    check('… Tasks with its lines', /Check it/.test(await frame('tasks')) && (await ev(`document.querySelector('.rail-section[data-view="tasks/main"] iframe').offsetHeight`)) > 30);

    // ---- A mod turned on ----
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 640, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    mod('one', 'First panel');
    mod('two', 'Second panel');
    await app.click('.mod-offer[data-mod="one"] .mod-offer-on');
    await until(`window.__oc_debug.mods.views().some((v) => v.key === 'one/main' && v.hello)`, 'its page');
    await sleep(600);
    check("turned on on its card: the mod's panel is in view", await inView('one/main'));
    await app.screenshotThemes(path.join(shots, '3-turned-on'));
    await app.click('#rail-toggle');
    await sleep(300);
    await ev(`window.__oc_debug.settings.open('mods', {})`);
    await until(`Boolean(document.querySelector('#sp-row-mod-two input.switch, [data-mod="two"] input.switch'))`, 'its switch', 3000);
    await ev(`(() => { const row = [...document.querySelectorAll('#sp-sec-mods .sp-row')].find((r) => /Second panel/.test(r.textContent)); row.querySelector('input.switch').click(); })()`);
    await until(`document.querySelector('#confirm-dialog').open`, 'the question');
    await app.click('#confirm-ok');
    await until(`window.__oc_debug.mods.views().some((v) => v.key === 'two/main' && v.hello)`, 'its page');
    await ev(`document.querySelector('#settings').close()`);
    await sleep(700);
    const seen = await inView('two/main');
    check('turned on in Settings with the rail closed: it is open, the panel in view', seen, await ev(`[document.querySelector('#mod-rail').hidden, document.querySelector('#mod-rail-sections').scrollTop, document.querySelector('.rail-section[data-view="two/main"]')?.getBoundingClientRect().toJSON(), document.querySelector('#mod-rail-sections').getBoundingClientRect().toJSON()]`));
    check('nothing went wrong in the window', !app.errors().some((l) => l.startsWith('[exception]')), app.errors());
  } catch (err) {
    check('no crash', false, String(err && err.stack));
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
