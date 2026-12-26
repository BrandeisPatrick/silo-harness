// Live check of the command palette (⌘K) in the real window: it opens over any place but a dialog, finds the window's
// actions with their keys, sessions, the pages of Settings, a mod's pane and command, a skill, and does what Enter or a
// click chooses; Esc gives the focus back; what stands in the chat bar stays there behind a command; ⌘K in a terminal
// still clears it, and ⌘L goes to the chat bar. What waits for the user or failed is on top with its mark, and ⌘J goes there.
// Run: npm run build && node test/live/command-palette.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, match } = require('./rig.js');

const q = JSON.stringify;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-palette-'));
  const { check, done } = checker();
  const project = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-palette-')), 'webshop');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-palette-profile-'));
  const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
  write(path.join(project, '.silo-harness/skills/price-check/SKILL.md'), '---\nname: price-check\ndescription: Compares the prices of two lists.\n---\nCompare them.\n');
  write(path.join(profile, 'home-config/mods/tally/mod.json'), q({ protocol: 1, id: 'tally', name: 'Tally', version: '1.0.0', contributes: { views: [{ id: 'main', title: 'Tally', seat: 'tab', entry: 'index.html' }], commands: [{ name: 'count-lines', description: 'Counts the lines of the project', view: 'main' }] } }));
  write(path.join(profile, 'home-config/mods/tally/index.html'), '<p>0 lines</p>');
  const app = await launch({ mock: true, project, profile, mode: 'ask', size: { width: 1200, height: 800 }, scale: 1 });
  const ev = (js) => app.evaluate(js);
  const see = () =>
    ev(`(() => { const d = document.querySelector('#palette'); const rows = [...d.querySelectorAll('.palette-row')]; return {
      open: d.open, query: d.querySelector('input').value,
      groups: [...d.querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label')),
      rows: rows.map((r) => r.querySelector('.palette-name').textContent), notes: rows.map((r) => r.querySelector('.palette-note')?.textContent ?? ''),
      keys: rows.map((r) => r.querySelector('.palette-keys')?.textContent ?? ''), active: rows.findIndex((r) => r.classList.contains('active')) }; })()`);
  const open = async () => {
    await app.key('k', { meta: true });
    await app.waitFor(`document.querySelector('#palette').open && document.querySelectorAll('.palette-row').length > 0`, 5000, 'the palette');
  };
  /** Types a search; what then stands there once the groups that are asked for came */
  const find = async (text) => {
    await app.fill('#palette-input', text);
    await sleep(150);
    return see();
  };
  const closed = () => app.waitFor(`!document.querySelector('#palette').open`, 5000, 'the palette to close');
  const focus = () => ev(`document.activeElement?.id`);
  const session = () => ev(`document.querySelector('.session-item.active')?.dataset.id ?? null`);

  try {
    await ev(`window.oc.rpc('mods.setEnabled', 'tally', true)`);
    await app.waitFor(`window.__oc_debug.mods.tabs().some((t) => /tally/.test(JSON.stringify(t)))`, 10_000, 'the pane of the mod');
    await app.send('Plan the rounding of prices');
    await app.waitIdle(15_000);
    const first = await session();
    await app.click('#new-session-btn');
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id !== ${q(first)}`, 5000, 'a new session');
    await app.settle();
    // A caret in the middle of a draft: where the focus was is where it goes back to
    await app.fill('#input', 'for the summer sale');
    await ev(`(() => { const i = document.querySelector('#input'); i.focus(); i.setSelectionRange(4, 4); })()`);

    // ---- It opens ----
    await open();
    await sleep(200);
    let p = await see();
    check('it opens with the field ready, the other sessions first and then every action with its key', (await focus()) === 'palette-input' && p.active === 0 && p.groups.join() === 'Sessions,Actions' && p.rows[0] === 'Plan the rounding of prices' && p.notes[0] === 'webshop' && p.keys[p.rows.indexOf('New session')] === '⌘N' && p.keys[p.rows.indexOf('Toggle diff')] === '⌘⇧D', p);
    check('it leaves out what cannot be done now, and itself', !['Stop the run', 'Rewind to your last message', 'Fork session', 'Speak a message, when voice input is on', 'Command palette'].some((l) => p.rows.includes(l)), p.rows);
    await app.screenshotThemes(path.join(shots, '1-open'));
    const named = await ev(`(() => { const i = document.querySelector('#palette-input'); const o = document.getElementById(i.getAttribute('aria-activedescendant')); return [i.getAttribute('role'), o?.getAttribute('role'), o?.getAttribute('aria-selected')]; })()`);
    check('a screen reader hears the chosen line', named.join() === 'combobox,option,true', named);
    await app.key('ArrowUp');
    const last = await see();
    await app.key('ArrowDown');
    await app.key('ArrowDown');
    check('the arrow keys go round', last.active === last.rows.length - 1 && (await see()).active === 1, [last.active, last.rows.length]);
    await app.key('Escape');
    await closed();
    check('Esc: back to the caret in the chat bar', (await focus()) === 'input' && (await ev(`document.querySelector('#input').selectionStart`)) === 4);

    // ---- An action, a session, a page of Settings ----
    await open();
    p = await find('diff');
    check('an action by a part of its name, on top', p.rows[0] === 'Toggle diff' && p.active === 0, p);
    await app.key('Enter');
    await closed();
    check('Enter does it', await app.waitFor(`!document.querySelector('.shell').classList.contains('pane-hidden') && document.querySelector('#pane-tab-diff, [data-tab="diff"]')?.getAttribute('aria-selected') === 'true'`, 5000, 'the Diff pane').then(() => true));
    await open();
    p = await find('rounding');
    check('a session by a word of its title', p.groups[0] === 'Sessions' && p.rows[0] === 'Plan the rounding of prices', p);
    await app.screenshotThemes(path.join(shots, '2-session'));
    await app.realClick(`document.querySelector('.palette-row')`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${q(first)}`, 5000, 'the session on screen');
    check('a click opens it', true);
    await open();
    p = await see();
    check('here a message can be taken back', p.rows.includes('Rewind to your last message') && p.rows.includes('Fork session'), p.rows);
    p = await find('hooks');
    check('a page of Settings by its name', p.rows[0] === 'Hooks' && p.notes[0] === 'Settings', p);
    await app.key('Enter');
    await app.waitFor(`document.querySelector('dialog#settings').open && window.__oc_debug.settings.state().section === 'hooks'`, 5000, 'Settings at Hooks');
    await app.key('k', { meta: true });
    await sleep(150);
    check('not over a dialog', !(await see()).open);
    await app.key('Escape');
    await app.waitFor(`!document.querySelector('dialog#settings').open`, 5000, 'Settings to close');

    await open();
    p = await find('flows');
    check('the list of flows in Settings, and the tab beside the chat', p.rows[0] === 'Flows' && p.notes[0] === 'Settings' && p.rows.includes('Toggle flow'), p);
    await app.key('Enter');
    await app.waitFor(`document.querySelector('dialog#settings').open && window.__oc_debug.settings.state().section === 'flows'`, 5000, 'Settings at Flows');
    await app.key('Escape');
    await app.waitFor(`!document.querySelector('dialog#settings').open`, 5000, 'Settings to close');
    await open();
    p = await find('cases');
    check('the page of cases', p.rows[0] === 'Cases', p);
    await app.key('Enter');
    await app.waitFor(`document.querySelector('.shell').classList.contains('page-open')`, 5000, 'the page');
    await app.key('l', { meta: true });
    await app.waitFor(`document.activeElement?.id === 'input'`, 5000, 'the chat bar');

    // ---- What waits, and what failed ----
    const here = await session();
    const { replies } = app.mock.state;
    app.mock.state.delayMs = 900;
    replies.push({ content: '', toolCalls: [{ id: 'w1', name: 'bash', args: { command: 'touch a.txt' } }], when: match.userSays('[waits]') });
    // (the app asks once more without a stream)
    for (const nonStream of [false, true]) replies.push({ nonStream, status: 400, error: 'No such model.', when: match.userSays('[fails]') });
    for (const text of ['Tidy the shelves [waits]', 'Pack the boxes [fails]']) {
      await app.click('#new-session-btn');
      await app.waitFor(`document.querySelector('.shell').classList.contains('page-open') === false && !document.querySelector('#messages .msg')`, 5000, 'a new session');
      await app.send(text);
      await sleep(300);
      await app.click('#new-session-btn');
      await sleep(300);
    }
    await app.waitFor(`document.querySelector('.session-item .status-dot.attention') && document.querySelector('.session-item .trail-meta.failed')`, 15_000, 'both marks in the side bar');
    app.mock.state.delayMs = 0;
    await open();
    p = await see();
    check('what waits stands first, then what failed, each with its mark', /^Waits for you/.test(p.notes[0]) && /^Failed/.test(p.notes[1]) && (await ev(`document.querySelectorAll('.palette-row')[0].querySelector('.status-dot.attention') !== null && document.querySelectorAll('.palette-row')[1].querySelector('.palette-icon.failed svg') !== null`)), p);
    await app.screenshotThemes(path.join(shots, '4-waits'));
    check('"wait" and "failed" find them', (await find('wait')).notes[0].startsWith('Waits for you') && (await find('failed')).notes[0].startsWith('Failed'));
    await app.key('Escape');
    await closed();
    await app.key('j', { meta: true });
    await app.waitFor(`Boolean(document.querySelector('.approval:not(.decided)'))`, 5000, 'the card of the one that waits');
    check('⌘J goes to the next that waits', /shelves/.test(await ev(`document.querySelector('.session-item.active').innerText`)));
    await app.key('j', { meta: true });
    await sleep(200);
    check('… and says so when there is no other', /Nothing else waits/.test(await ev(`document.querySelector('#status-flash').innerText`)));
    await app.key('Escape');
    await app.waitIdle(10_000);
    await ev(`document.querySelector('.session-item[data-id=${q(here).replace(/"/g, '\\"')}]').click()`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${q(here)}`, 5000, 'the session before');

    // ---- What a mod adds, a skill, and what stood in the chat bar ----
    await app.fill('#input', 'for the summer sale');
    await open();
    p = await find('count');
    check("a mod's command", p.groups[0] === 'Skills and commands' && p.rows[0] === '/count-lines' && p.notes[0] === 'Counts the lines of the project', p);
    p = await find('tally');
    check("a mod's pane", p.groups.includes('Panes') && p.rows.includes('Tally'), p);
    p = await find('/price');
    check('a skill of the project', p.rows[0] === '/price-check', p);
    await app.screenshotThemes(path.join(shots, '3-skill'));
    await app.key('Enter');
    await closed();
    check('a command stands in the chat bar, before what was there', (await ev(`document.querySelector('#input').value`)) === '/price-check for the summer sale' && (await focus()) === 'input');

    // ---- What is called by no name ----
    await open();
    p = await find('zebra crossing');
    check('for what nothing is called: look in what was said, or in Settings', p.groups.join() === 'Look further' && p.rows.length === 2, p);
    await app.key('Enter');
    await app.waitFor(`document.querySelector('#session-search').value === 'zebra crossing'`, 5000, 'the search in the side bar');
    check("the side bar's Search goes on with it", (await focus()) === 'session-search');
    await app.key('Escape');
    await app.key('Escape');
    await open();
    await find('budget');
    await app.key('ArrowDown');
    await app.key('Enter');
    await app.waitFor(`window.__oc_debug.settings.state().query === 'budget'`, 5000, 'the search of Settings');
    check('… and so does the one of Settings', await ev(`Boolean([...document.querySelectorAll('#settings-body .sp-row.hit')].find((r) => r.offsetParent))`));
    await app.key('Escape');
    await app.key('Escape');
    await app.waitFor(`!document.querySelector('dialog#settings').open`, 5000, 'Settings to close');

    // ---- Keys ----
    await open();
    await app.key('b', { meta: true });
    await closed();
    check('the key of an action works in it too', await ev(`document.querySelector('.shell').classList.contains('sidebar-collapsed')`));
    await app.key('b', { meta: true });
    await open();
    await app.key('k', { meta: true });
    await closed();
    check('⌘K once more closes it', true);
    await app.click('#customize-row');
    await app.waitFor(`document.querySelector('.shell').classList.contains('page-open')`, 5000, 'the page');
    await open();
    p = await see();
    check('on a page: every session, and nothing of one', p.rows.filter((r) => r === 'Plan the rounding of prices').length === 1 && !p.rows.includes('Choose a model'), p.rows);
    await app.key('Escape');
    await closed();
    await app.key('l', { meta: true });
    await app.waitFor(`document.activeElement?.id === 'input' && !document.querySelector('.shell').classList.contains('page-open')`, 5000, 'the chat bar');
    check('⌘L: the chat bar, from a page too', true);
    const rail = () => ev(`document.querySelector('#rail-toggle').getAttribute('aria-pressed')`);
    const was = await rail();
    await app.key('E', { meta: true, shift: true });
    check('⌘⇧E: the mods rail', (await rail()) !== was, was);
    await app.key('E', { meta: true, shift: true });
    await ev(`window.__oc_debug.terminal.mock(true)`);
    await app.key('T', { meta: true, shift: true });
    await app.waitFor(`document.querySelector('#terminal-host')?.contains(document.activeElement)`, 10_000, 'the cursor in the terminal');
    await app.key('k', { meta: true });
    await sleep(200);
    check('in a terminal ⌘K clears it, as before', !(await see()).open);
    check('nothing went wrong in the window', !app.errors().some((l) => l.startsWith('[exception]')), app.errors());
  } catch (err) {
    check(`no crash: ${err.stack}`, false);
  } finally {
    await app.close();
    for (const d of [path.dirname(project), profile, `${profile}-trash`]) fs.rmSync(d, { recursive: true, force: true });
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
