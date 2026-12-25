// Live checks of Customize in the real window (docs/customize.md): the page with a row for every part, what holds and
// whose it is, "This project" with what the project's files say, a row opening where the part is changed (the
// wallpaper under Window), the page following a change, and all of it by keyboard.
// Run: npm run build && node test/live/customize.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
};

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-customize-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-customize-profile-'));
  const home = path.join(profile, 'home-config');
  const project = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-customize-'))), 'checkout');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  write(path.join(home, 'SILOHARNESS.md'), 'Short answers.\n');
  write(path.join(home, 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './check.sh' }] }] } });
  write(path.join(project, 'AGENTS.md'), '# This project\n\nTabs, not spaces.\n');
  write(path.join(project, '.silo-harness/agents/reviewer.md'), '---\nname: reviewer\ndescription: Reads a change and names what is wrong.\nmodel: sonnet\ntools: Read, Grep, Bash\n---\nLook for bugs first.\n');
  write(path.join(project, '.silo-harness/flows/ship.md'), '---\nname: ship\ndescription: Writes and checks.\n---\n## Write\nWrite it.\n');
  const app = await launch({ profile, ownsProfile: true, project, mode: 'ask', mock: true, config: { theme: 'light' }, size: { width: 1440, height: 1000 }, scale: 1 });
  const ev = (x) => app.evaluate(x);
  const until = (x, what) => app.waitFor(x, 8000, what);
  const settings = () => ev('window.__oc_debug.settings.state()');
  const size = (width, height) => app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }).then(() => sleep(120));
  /** Light and dark; an empty frame of the hidden window, a very small file, is taken again */
  const shoot = async (name, sel) => {
    const base = path.join(shots, name);
    for (let i = 0; i < 6; i++) {
      await app.screenshotThemes(base, sel);
      if (['light', 'dark'].every((t) => fs.statSync(`${base}-${t}.png`).size > 6000)) return;
    }
  };
  const rows = () => ev(`[...document.querySelectorAll('.part-row')].map((r) => ({ id: r.dataset.part, name: r.querySelector('.pg-row-title').textContent, now: r.querySelector('.part-value').textContent, from: r.querySelector('.part-from')?.textContent ?? '' }))`);
  const press = async (key, times = 1) => {
    for (let i = 0; i < times; i++) await app.key(key);
  };

  // ---------- 1. The page ----------
  await until(`!document.querySelector('#customize-row').hidden`, 'the Customize row');
  await app.click('#customize-row');
  await until(`document.querySelectorAll('.part-row').length > 10`, 'the parts');
  let list = await rows();
  const row = (id) => list.find((r) => r.id === id);
  check('1: the sidebar opens the page in the main column, and its row is selected', await ev(`!document.querySelector('#settings').open && document.querySelector('#customize-row').getAttribute('aria-current') === 'page' && document.querySelector('#page-title').textContent === 'Customize'`));
  check('1: every part, under its heading', list.map((r) => r.name).join() === 'Model,Instructions,Tools,Permissions,Limits,Agents,Flows,Skills and commands,Hooks,MCP servers,Plugins,Mods,Window' && (await ev(`[...document.querySelectorAll('.part-group h2')].map((e) => e.textContent).join()`)) === 'The agent,What you can add,The app', list.map((r) => r.name));
  check('1: what holds now, and whose it is', row('instructions').now === 'SILOHARNESS.md and AGENTS.md' && row('instructions').from === 'This project, You', row('instructions'));
  check('1: … of the rules, the hooks and the window', /^Ask: /.test(row('permissions').now) && row('hooks').now === '1 hook' && row('hooks').from === 'You' && /^Light, /.test(row('window').now), [row('permissions'), row('hooks'), row('window')]);
  await shoot('1-page');
  await size(960, 900);
  await shoot('1-page-960');
  check('1: narrow: nothing is wider than the column', await ev(`[...document.querySelectorAll('.part-row, .pg-head')].every((e) => e.scrollWidth <= e.clientWidth + 1)`));
  await size(1440, 1000);

  // ---------- 2. A change shows at once ----------
  await ev(`window.oc.rpc('hooks.info')`);
  write(path.join(project, 'CLAUDE.md'), 'Never push.\n');
  await ev(`window.oc.getConfig().then((c) => window.oc.setConfig({ ...c, maxTurns: 12 }))`);
  await until(`/^12 model calls/.test(document.querySelector('[data-part=limits] .part-value').textContent)`, 'the new limit');
  list = await rows();
  check('2: a limit set elsewhere is on the page, and yours', row('limits').from === 'You', row('limits'));

  // ---------- 3. By keyboard, and what a row opens ----------
  await ev(`document.querySelector('#page-title').focus()`);
  await press('Tab');
  check('3: Tab goes to the switch first', await ev(`document.activeElement.dataset.tab === 'user'`));
  await press('Tab');
  check('3: … then to the first part', await ev(`document.activeElement.dataset.part === 'model'`));
  await press('Tab', 3);
  await press('Enter');
  await until(`document.querySelector('#settings').open`, 'Settings');
  check('3: Enter opens where the part is changed', (await settings()).section === 'permissions', await settings());
  await press('Escape');
  await until(`!document.querySelector('#settings').open`, 'Settings closed');
  check('3: closing it comes back to the row', await ev(`document.activeElement.dataset.part === 'permissions'`), await ev(`document.activeElement.outerHTML.slice(0, 120)`));
  await app.click('[data-part=window]');
  await until(`document.querySelector('#settings').open`, 'Settings');
  check('3: Window is Appearance, with the wallpaper on its tab', (await settings()).section === 'appearance' && (await ev(`[...document.querySelectorAll('#sp-sec-appearance [role=tab]')].some((t) => t.textContent === 'Background')`)), await settings());
  await press('Escape');
  await app.click('[data-part=flows]');
  await until(`!document.querySelector('.shell').classList.contains('page-open')`, 'the chat');
  check('3: Flows opens the Flow tab beside the chat', await until(`document.querySelector('#flow-pane')?.offsetParent !== null`, 'the Flow tab').then(() => true, () => false));

  // ---------- 4. This project ----------
  await app.click('#customize-row');
  await until(`document.querySelectorAll('.part-row').length > 10`, 'the parts');
  await ev(`document.querySelector('.pg-tab[data-tab=user]').focus()`);
  await press('ArrowRight');
  await until(`document.querySelector('.pg-tab[data-tab=project]').getAttribute('aria-selected') === 'true'`, 'This project');
  list = await rows();
  check('4: only the parts a project\'s files may set', !row('plugins') && !row('mods') && row('agents').now === '1 agent' && /AGENTS\.md/.test(row('instructions').now), list.map((r) => `${r.id}: ${r.now}`));
  check('4: a part it says nothing of says so', row('model').now === 'Nothing set' && row('permissions').now === 'Nothing set');
  check('4: the focus stays on the switch', await ev(`document.activeElement.dataset.tab === 'project'`));
  await shoot('4-project');
  await app.click('[data-part=permissions]');
  await until(`document.querySelector('#settings').open`, 'Settings');
  await sleep(200);
  check('4: a setting opens at the project\'s file', (await settings()).section === 'developer', await settings());
  await press('Escape');

  // ---------- 5. Search in Settings finds the page ----------
  await ev(`window.__oc_debug.settings.open('general')`);
  await app.fill('#settings-search', 'customize');
  await until(`[...document.querySelectorAll('.sp-row.hit')].some((r) => r.offsetParent && r.dataset.page === 'customize')`, 'the hit');
  await ev(`document.querySelector('#settings-search').focus()`);
  await press('Enter');
  check('5: a search for "customize" goes there', await until(`!document.querySelector('#settings').open && document.querySelector('#page-view').dataset.page === 'customize'`, 'the page').then(() => true, () => false));

  const errors = await app.errors();
  check('no error in the window', errors.length === 0, errors);
  await app.close();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
