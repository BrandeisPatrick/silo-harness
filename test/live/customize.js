// Live checks of Customize in the real window (docs/customize.md): the page with a row for every part, what holds and
// whose it is, "This project" with what the project's files say, a row opening where the part is changed (the
// wallpaper under Window), the page following a change, and all of it by keyboard; then Settings → Tools, Instructions
// and Hooks: a tool turned off, a file edited, a hook added, turned off and taken out, and the words that find them.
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
  const formText = () => ev(`document.querySelector('#project-form')?.innerText ?? ''`);
  const its = path.join(project, '.silo-harness/settings.json');
  const theirs = () => JSON.parse(fs.readFileSync(its, 'utf8'));
  const formBtn = (t) => ev(`[...document.querySelectorAll('#project-form button')].find((b) => b.innerText.trim() === ${js(t)}).click()`);
  for (const [id, words] of Object.entries({ model: /Service[^]*Same as yours \(.+\)[^]*Keys and addresses/, tools: /Turned off/, permissions: /Always ask[^]*Never/, limits: /Model calls a request[^]*Yours alone, since you pay/, window: /Colour scheme[^]*Tool activity/ })) {
    await app.click(`[data-part=${id}]`);
    await until(`document.querySelector('[data-part=${id}] + #project-form')`, id);
    check(`4: ${id} opens a form under its row, for this project`, words.test(await formText()) && (await formText()).includes('checkout, for everyone') && (await ev(`document.activeElement.closest('#project-form') !== null && document.querySelector('[data-part=${id}]').getAttribute('aria-expanded') === 'true'`)), await formText());
    await app.settle();
    await shoot(`4-form-${id}`);
  }
  await app.click('[data-part=permissions]');
  await until(`document.querySelector('#project-form-deny')`, 'the rules');
  await app.fill('#project-form-deny', 'Bash(git push:*)\nRead(./secrets/**)');
  await ev(`(() => { const s = document.querySelector('#project-form-mode'); s.value = 'plan'; s.dispatchEvent(new Event('change', { bubbles: true })); s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await app.click('[data-part=limits]');
  check('4: another row does not throw away what was typed', /Save this one or cancel it first/.test(await formText()) && (await ev(`!!document.querySelector('#project-form-deny')`)));
  await formBtn('Save');
  await until(`!document.querySelector('#project-form')`, 'the save');
  check('4: saved into the project\'s settings.json, and the row says so', js(theirs()) === js({ permissionMode: 'plan', permissions: { deny: ['Bash(git push:*)', 'Read(./secrets/**)'] } }) && (await until(`/Sets the mode, 2 stricter rules/.test(document.querySelector('[data-part=permissions] .part-value').textContent)`, 'the row').then(() => true, () => false)), theirs());
  check('4: the focus is back on the row', await ev(`document.activeElement.dataset.part === 'permissions'`));
  await app.click('[data-part=limits]');
  await until(`document.querySelector('#project-form-maxTurns')`, 'the limits');
  await app.fill('#project-form-maxTurns', '400');
  await formBtn('Save');
  await until(`/raise it above yours/.test(document.querySelector('#project-form').innerText)`, 'the reason');
  check('4: what a project may not set stays in the form, with the reason', theirs().maxTurns === undefined);
  await shoot('4-form-refused');
  await app.fill('#project-form-maxTurns', '9');
  await press('Enter');
  await until(`!document.querySelector('#project-form')`, 'the save by keyboard');
  check('4: … and Enter saves', theirs().maxTurns === 9);
  // The file comes with a pull: it waits for your yes, and the form says so
  fs.writeFileSync(its, '{ "maxTurns": 8, "theme": "dark" }\n');
  await until(`/once you approve the file/.test(document.querySelector('[data-part=limits] .part-value').textContent)`, 'the row to say it');
  await app.click('[data-part=limits]');
  await until(`/You have not approved this file/.test(document.querySelector('#project-form')?.innerText)`, 'the form to say it');
  await shoot('4-form-waits');
  await press('Escape');
  await until(`!document.querySelector('#project-form')`, 'the form to close');
  fs.rmSync(its);
  await until(`document.querySelector('[data-part=limits] .part-value').textContent === 'Nothing set'`, 'the row without the file');

  // ---------- 5. Search in Settings finds the page ----------
  await ev(`window.__oc_debug.settings.open('general')`);
  await app.fill('#settings-search', 'customize');
  await until(`[...document.querySelectorAll('.sp-row.hit')].some((r) => r.offsetParent && r.dataset.page === 'customize')`, 'the hit');
  await ev(`document.querySelector('#settings-search').focus()`);
  await press('Enter');
  check('5: a search for "customize" goes there', await until(`!document.querySelector('#settings').open && document.querySelector('#page-view').dataset.page === 'customize'`, 'the page').then(() => true, () => false));

  // ---------- 6. Settings → Tools ----------
  const section = async (id, scope) => {
    await ev(`window.__oc_debug.settings.open(${js(id)}, ${js(scope ? { scope } : {})})`);
    await until(`window.__oc_debug.settings.state().section === ${js(id)} && document.querySelector('#sp-sec-${id} .sp-card .sp-row, #sp-sec-${id} .sp-note')`, id);
    await sleep(150);
  };
  const mine = () => JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
  await section('tools');
  check('6: the tools by kind, folded, each kind with its number and a switch', await ev(`(() => { const f = [...document.querySelectorAll('.sp-tools')]; return f.length > 5 && f.every((x) => !x.classList.contains('open') && x.querySelector('.sp-disclosure-row > input.switch').checked) && /^Files and commands9 tools$/.test(f[0].querySelector('.sp-disclosure-row').textContent); })()`), await ev(`[...document.querySelectorAll('.sp-tools > .sp-disclosure-row')].map((e) => e.textContent)`));
  await ev(`document.querySelector('.sp-tools .sp-disclosure').focus()`);
  await press('Enter');
  const tool = (n) => `document.querySelector('#sp-row-tool-${n}')`;
  check('6: opened: a line each, and how a call goes', /^read_file\s+Read a file/.test(await ev(`${tool('read_file')}.innerText`)) && /Runs by itself/.test(await ev(`${tool('read_file')}.innerText`)) && /By permission mode/.test(await ev(`${tool('bash')}.innerText`)));
  await ev(`${tool('glob')}.querySelector('input').focus()`);
  await press(' ');
  await until(`${tool('glob')}.classList.contains('sp-off')`, 'glob off');
  check('6: the switch writes tools.off in your settings.json, and keeps the focus', js(mine().tools) === js({ off: ['glob*'] }) && mine().hooks.PreToolUse.length === 1 && (await ev(`document.activeElement === ${tool('glob')}.querySelector('input') && /8 of 9 on/.test(document.querySelector('.sp-tools .sp-tools-line').textContent)`)), mine().tools);
  await shoot('6-tools');
  await ev(`[...document.querySelectorAll('.sp-tools')].find((f) => /^Browser/.test(f.textContent)).querySelector('.sp-disclosure-row > input').click()`);
  await until(`/^0 of/.test([...document.querySelectorAll('.sp-tools')].find((f) => /^Browser/.test(f.textContent)).querySelector('.sp-tools-line').textContent)`, 'the browser off');
  check('6: a whole kind at once', mine().tools.off.filter((t) => t.startsWith('browser_')).length === 12);
  await ev(`(() => { const all = [...document.querySelectorAll('.sp-tools')].find((f) => /^Browser/.test(f.textContent)).querySelector('.sp-disclosure-row > input'); all.click(); })()`);
  await until(`!/^\\d+ of/.test([...document.querySelectorAll('.sp-tools')].find((f) => /^Browser/.test(f.textContent)).querySelector('.sp-tools-line').textContent)`, 'the browser on');
  await ev(`${tool('glob')}.querySelector('input').click()`);
  await until(`!${tool('glob')}.classList.contains('sp-off')`, 'glob on');
  check('6: all on again: nothing left in the file', mine().tools === undefined, mine().tools);

  // ---------- 7. Settings → Instructions ----------
  await section('instructions');
  const files = () => ev(`[...document.querySelectorAll('.sp-file')].map((r) => r.querySelector('.sp-row-name').textContent.split('/').pop() + ' | ' + r.querySelector('.sp-row-desc').textContent)`);
  check('7: the files in the order they are read, whose, and how long', js(await files()) === js(['SILOHARNESS.md | You, in every project · 14 B', 'AGENTS.md | This project · 33 B', 'CLAUDE.md | This project · 11 B']), await files());
  await ev(`document.querySelector('#sp-row-instructions-1 button').focus()`);
  await press('Enter');
  await until(`document.activeElement.matches('.sp-file-text')`, 'the editor');
  check('7: Edit opens the file under its row', (await ev(`document.activeElement.value`)) === '# This project\n\nTabs, not spaces.\n');
  await press('Escape');
  check('7: Escape closes it when nothing was typed, and Settings stays', await ev(`!document.querySelector('.sp-file-text') && document.querySelector('#settings').open && document.activeElement.closest('.sp-row').id === 'sp-row-instructions-1'`));
  await press('Enter');
  await until(`document.activeElement.matches('.sp-file-text')`, 'the editor');
  await app.fill('.sp-file-text', '# This project\n\nSpaces, two of them.\n');
  await press('Escape');
  await until(`document.querySelector('#confirm-dialog').open`, 'the question');
  await press('Escape');
  await until(`!document.querySelector('#confirm-dialog').open`, 'the question to go');
  check('7: with something typed it asks, and Escape there goes back to the text', await ev(`document.activeElement.matches('.sp-file-text') && /two of them/.test(document.activeElement.value)`));
  await shoot('7-instructions');
  await press('Tab', 2);
  await press('Enter');
  await until(`!document.querySelector('.sp-file-text')`, 'saved');
  check('7: saved into the file', fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8') === '# This project\n\nSpaces, two of them.\n' && (await files())[1] === 'AGENTS.md | This project · 36 B', await files());
  check('7: the extra system prompt is here', await ev(`document.querySelector('#systemPromptExtra').closest('.sp-section').id === 'sp-sec-instructions'`));

  // ---------- 8. Settings → Hooks ----------
  await section('hooks', 'project');
  check('8: the hook of your settings.json', /check\.sh\s*Yours\s*Before a tool runs · for Bash · /.test(await ev(`document.querySelector('.sp-hook').innerText`)), await ev(`document.querySelector('.sp-hook').innerText`));
  await ev(`document.querySelector('#hooks-add').focus()`);
  await press('Enter');
  check('8: Add hook opens a form at its first field, for whom the page was opened for', await ev(`document.activeElement.id === 'hook-event' && document.querySelector('#hook-form .sp-seg input:checked').value === 'project'`));
  await shoot('8-hook-form');
  await press('Tab', 2);
  await press('Enter');
  await until(`/Write the command/.test(document.querySelector('#hook-form .sp-ff-problem').textContent)`, 'what is missing');
  check('8: what is missing is said, and the form stays', await ev(`!!document.querySelector('#hook-form')`));
  await ev(`(() => { const s = document.querySelector('#hook-event'); s.value = 'Stop'; s.dispatchEvent(new Event('change')); [...document.querySelectorAll('#hook-form .sp-seg input')][0].click(); })()`);
  check('8: an event without kinds has no "Only for"', await ev(`document.querySelector('#hook-matcher').offsetParent === null`));
  await app.fill('#hook-run', 'npm run lint');
  await ev(`document.querySelector('#hook-run').focus()`);
  await press('Enter');
  await until(`[...document.querySelectorAll('.sp-hook')].some((r) => /npm run lint/.test(r.innerText))`, 'the new hook');
  check('8: added to your settings.json, in effect', js(mine().hooks.Stop) === js([{ hooks: [{ type: 'command', command: 'npm run lint' }] }]), mine().hooks);
  const lint = `[...document.querySelectorAll('.sp-hook')].find((r) => /npm run lint/.test(r.innerText))`;
  await ev(`${lint}.querySelector('input.switch').click()`);
  await until(`window.oc.rpc('hooks.info').then((i) => i.hooks.some((x) => x.command === 'npm run lint' && x.off))`, 'off');
  check('8: turned off: it stays in the list and in the file', await ev(`${lint}.classList.contains('sp-off')`) && mine().hooks.Stop.length === 1);
  // Changed where it stands: at another time, with what the form does not show, and it stays off
  const mineFile = path.join(home, 'settings.json');
  fs.writeFileSync(mineFile, fs.readFileSync(mineFile, 'utf8').replace('"command": "npm run lint"', '"command": "npm run lint",\n            "timeout": 90'));
  await until(`/90 s/.test(${lint}?.innerText)`, 'the timeout written in the file');
  await ev(`(() => { const b = ${lint}.querySelector('button[aria-label^="Edit"]'); b.scrollIntoView({ block: 'center' }); b.focus(); })()`);
  await press('Enter');
  check('8: Edit opens the form under the hook, filled in, and says what else stays', await ev(`(() => { const f = document.querySelector('#hook-form'); return ${lint}.nextElementSibling === f && document.activeElement.id === 'hook-run' && f.querySelector('#hook-run').value === 'npm run lint' && f.querySelector('#hook-event').value === 'Stop' && /keeps what else its file says: 90 s/.test(f.innerText) && !f.querySelector('.sp-seg'); })()`), await ev(`document.querySelector('#hook-form')?.innerText`));
  await shoot('8-hook-edit');
  await ev(`(() => { const s = document.querySelector('#hook-event'); s.value = 'PostToolUse'; s.dispatchEvent(new Event('change')); })()`);
  await app.fill('#hook-matcher', 'Edit|Write');
  await app.fill('#hook-run', 'npm run lint:fix');
  await ev(`document.querySelector('#hook-run').focus()`);
  await press('Enter');
  await until(`!document.querySelector('#hook-form') && /After a tool ran · for Edit\\|Write · 90 s/.test(${lint}?.innerText)`, 'the change in the list');
  check('8: … the file has the change, and the timeout still', js(mine().hooks.PostToolUse) === js([{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npm run lint:fix', timeout: 90 }] }]) && mine().hooks.Stop === undefined, mine().hooks);
  check('8: … it is still off, by its new name, and has the focus', await ev(`${lint}.classList.contains('sp-off') && document.activeElement === ${lint}.querySelector('button[aria-label^="Edit"]')`) && js((await ev(`window.oc.getConfig()`)).hooksOff) === js(['PostToolUse(Edit|Write) npm run lint:fix']), (await ev(`window.oc.getConfig()`)).hooksOff);
  await ev(`${lint}.querySelector('button[aria-label^="Remove"]').click()`);
  await until(`document.querySelector('#confirm-dialog').open`, 'the question');
  await app.click('#confirm-ok');
  await until(`!(${lint})`, 'gone');
  check('8: taken out of the file', mine().hooks.PostToolUse === undefined && mine().hooks.PreToolUse.length === 1);

  // ---------- 9. The words that find them ----------
  const hits = (q) => ev(`(() => { const i = document.querySelector('#settings-search'); i.value = ${js(q)}; i.dispatchEvent(new Event('input')); return [...document.querySelectorAll('.sp-row.hit')].filter((r) => r.offsetParent).map((r) => r.closest('.sp-section').dataset.section); })()`);
  const found = {};
  for (const [q, want] of [['CLAUDE.md', 'instructions'], ['AGENTS.md', 'instructions'], ['memory', 'instructions'], ['prompt', 'instructions'], ['tools', 'tools'], ['PreToolUse', 'hooks'], ['proxy', 'developer'], ['telemetry', 'developer']]) found[q] = (await hits(q)).includes(want);
  check('9: CLAUDE.md, AGENTS.md, memory, prompt, tools, PreToolUse, proxy and telemetry find a row', Object.values(found).every(Boolean), found);
  await hits('');

  const errors = await app.errors();
  check('no error in the window', errors.length === 0, errors);
  await app.close();
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
