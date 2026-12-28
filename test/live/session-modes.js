// Live check of a permission mode per session in the real app: the menu and Shift+Tab change the session on screen
// alone and the chip follows the session; a card's "Accept edits" answer changes the session that asked; the menu's
// "Use for new sessions" makes the choice the app's, with the row only there while the two differ; Settings says when
// the session keeps its own; in Plan mode a sub-session is offered on a card that names its mode; a restart keeps all
// of it. Screenshots: the menu, the card and Settings → Agents, light and dark.
// Run: npm run build && node test/live/session-modes.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, cardSeen } = require('./rig.js');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-session-modes-'));
  const { check, done } = checker();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-session-modes-profile-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-session-modes-project-'));
  const start = () => launch({ profile, project, mock: true, mode: 'ask', scale: 1, config: { autoTitles: false } });
  let app;
  const chip = () => app.evaluate(`document.querySelector('#mode-btn').dataset.mode`);
  const chipIs = (mode) => app.waitFor(`document.querySelector('#mode-btn').dataset.mode === ${JSON.stringify(mode)}`, 5000, `the chip to say ${mode}`).catch(() => false);
  const appsMode = () => app.evaluate('window.oc.getConfig().then((c) => c.permissionMode)');
  const current = () => app.evaluate('oc.sessions.current().then((s) => s.id)');
  const items = () => app.evaluate(`[...document.querySelectorAll('.popover.mode-menu button')].map((b) => b.innerText.split('\\n')[0].trim())`);
  const openMenu = async () => {
    await app.click('#mode-btn');
    await app.waitFor(`document.querySelector('.popover.mode-menu button')`, 5000, 'the mode menu');
  };
  const pick = async (label) => {
    await openMenu();
    await app.evaluate(`[...document.querySelectorAll('.popover.mode-menu button')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(label)})).click()`);
    await app.waitFor(`!document.querySelector('.popover.mode-menu')`, 5000, 'the menu to close');
    await sleep(250);
  };
  const newSession = async () => {
    const before = await current();
    await app.click('#new-session-btn');
    await app.waitFor(`oc.sessions.current().then((s) => s.id !== ${JSON.stringify(before)})`, 8000, 'the new session');
    await sleep(250);
  };
  const openSession = async (id) => {
    await app.click(`.session-item[data-id="${id}"]`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${JSON.stringify(id)}`, 8000, `session ${id} on screen`);
    await sleep(250);
  };
  const say = async (text, ...replies) => {
    app.mock.state.replies.push(...replies, { content: 'Done.' });
    await app.send(text);
  };
  try {
    app = await start();
    await chipIs('ask');
    await openMenu();
    check('nothing chosen yet: no "Use for new sessions"', !(await items()).includes('Use for new sessions') && (await items()).length === 5, await items());
    await app.key('Escape');
    await pick('Plan');
    check('the menu: this session is in Plan mode, and new sessions start in Ask', (await chipIs('plan')) && (await appsMode()) === 'ask', await chip());
    await say('What is here?');
    await app.waitIdle();
    const A = await current();

    await newSession();
    check('a new session starts in Ask', (await chip()) === 'ask', await chip());
    await say('Two files', { toolCalls: [{ id: 'w1', name: 'write_file', args: { path: 'one.txt', content: 'one\n' } }] }, { toolCalls: [{ id: 'w2', name: 'write_file', args: { path: 'two.txt', content: 'two\n' } }] });
    await app.waitFor(`document.querySelector('.approval')`, 10_000, 'the card');
    const B = await current();
    await app.evaluate(`document.querySelector('.approval .btn.allow').focus()`);
    await cardSeen();
    await app.key('a');
    await app.waitIdle();
    check("a card's answer for this session puts this session in Accept edits", (await chipIs('acceptEdits')) && fs.existsSync(path.join(project, 'two.txt')) && (await appsMode()) === 'ask', await chip());

    await openSession(A);
    check('back in the first one: Plan', (await chip()) === 'plan', await chip());
    await app.evaluate(`document.querySelector('#input').focus()`);
    await app.key('Tab', { shift: true });
    check('Shift+Tab goes on from there, in this session', (await chipIs('ask')) && (await appsMode()) === 'ask', await chip());
    await openSession(B);
    check('… the other one is as it was', (await chip()) === 'acceptEdits', await chip());

    // Settings and the Scheduled page
    await app.openSettings('permissions');
    await app.waitFor(`document.querySelector('#sp-row-permissionMode .sp-row-desc')?.innerText`, 8000, 'Settings → Permissions');
    const desc = await app.text('#sp-row-permissionMode .sp-row-desc');
    check('Settings: the default mode, and that this session keeps its own', desc === 'Approve commands, writes and edits. This session keeps its own mode.', desc);
    await app.key('Escape');
    await sleep(300);

    // The menu, with the row that makes the choice the app's
    await pick('Auto');
    await openMenu();
    check('another mode than new sessions have: the menu offers it for them', (await items()).at(-1) === 'Use for new sessions', await items());
    await app.screenshotThemes(path.join(shots, 'session-mode-menu'));
    await app.key('Escape');
    await pick('Use for new sessions');
    check('chosen: new sessions start in it', (await appsMode()) === 'auto' && (await chip()) === 'auto', await appsMode());
    await openMenu();
    check('… and the row is gone', !(await items()).includes('Use for new sessions'), await items());
    await app.key('Escape');
    await newSession();
    check('a new session is in Auto', (await chip()) === 'auto', await chip());

    // A sub-session's card names its mode, also in Plan mode, where it always asks
    await pick('Plan');
    await say('Have a sub-session fix the parser', { toolCalls: [{ id: 's1', name: 'session_spawn', args: { title: 'Fix the parser', prompt: 'Fix src/parse.js: a comma inside quotes splits the field.', mode: 'acceptEdits' } }] });
    await app.waitFor(`document.querySelector('.approval')`, 10_000, 'the card of the sub-session');
    const said = await app.text('.approval');
    check('Plan mode offers a sub-session, and its card says it works in a looser mode', /Mode: Accept edits\. Edits in the folder run; commands still ask\. Looser than this session \(Plan\)/.test(said), said);
    await app.screenshotThemes(path.join(shots, 'sub-session-card'));
    await app.evaluate(`document.querySelector('.approval .btn.allow').focus()`);
    app.mock.state.replies.unshift({ when: (p) => JSON.stringify(p.messages).includes('It works in the permission mode Accept edits'), content: 'It is on its way.' });
    await app.click('.approval .allow');
    await app.waitFor(`oc.sessions.list().then((l) => l.length > 3 && l.every((s) => !s.status?.running))`, 15_000, 'the sub-session and its report');
    const kid = await app.evaluate(`oc.sessions.list().then((l) => l.find((s) => s.title === 'Fix the parser')?.mode)`);
    check('… and it does', kid === 'acceptEdits' && (await chip()) === 'plan', kid);
    await app.openSettings('agents');
    await app.evaluate(`document.querySelector('#subagents-mode').closest('details, .sp-advanced')?.querySelector('summary, button')?.click()`);
    await sleep(400);
    check('Settings → Agents: what sub-sessions start in', (await app.evaluate(`(() => { const s = document.querySelector('#subagents-mode'); return s.selectedOptions[0].text + ' of ' + s.options.length; })()`)) === 'Same as the session of 6');
    await app.screenshotThemes(path.join(shots, 'agents-settings'));
    await app.key('Escape');

    const errors = app.errors();
    check('no errors in the window', !errors.length, errors.slice(0, 5));
    await app.close();
    app = await start();
    await app.waitFor(`document.querySelector('.session-item[data-id="${A}"]')`, 15_000, 'the sessions after a restart');
    await openSession(A);
    check('after a restart: the first session is in Ask still', (await chip()) === 'ask', await chip());
    await openSession(B);
    check('… the second in Auto', (await chip()) === 'auto', await chip());
  } catch (err) {
    check(`no crash: ${err.message}`, false);
  } finally {
    await app?.close();
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
