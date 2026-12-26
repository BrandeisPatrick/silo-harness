// Live check of Settings → Skills' switches with the mock model: turning a skill off takes it out of the "/" menu, the
// /skills list and the list the model gets, and /name says it is off and is not sent; turning it on brings it back; a
// settings.json that sets skillsOff locks the switches.
// Run: npm run build && node test/live/skills-switch.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-skills-')));
  const skill = (name, description) => {
    const dir = path.join(project, '.silo-harness', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nDo ${name} as described.\n`);
  };
  skill('release-notes', 'Writes the release notes from the commits since the last tag. Use when the user asks for release notes.');
  skill('triage', 'Sorts new issues by area and urgency. Use when the user asks to triage issues.');
  const app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1200, height: 800 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const row = `document.querySelector('#sp-row-skill-project-release-notes')`;
  const input = `${row}.querySelector('input.switch')`;
  const off = () => app.evaluate(`oc.getConfig().then((c) => c.skillsOff ?? null)`);
  const menu = async (typed) => {
    await app.evaluate(`(() => { const i = document.querySelector('#input'); i.value = ${JSON.stringify(typed)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await app.settle();
    const names = await app.evaluate(`[...document.querySelectorAll('.slash-item .name')].map((n) => n.textContent)`);
    await app.evaluate(`(() => { const i = document.querySelector('#input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    return names;
  };
  const closeSettings = async () => {
    await app.evaluate(`document.querySelector('#settings-close').click()`);
    await app.waitFor(`!document.querySelector('#settings').open`, 5000, 'Settings to close');
    await app.settle();
  };
  const system = () => app.mock.state.requests.filter((r) => r.payload.tools?.length).at(-1)?.payload.messages.find((m) => m.role === 'system')?.content ?? '';
  const ask = async (text) => {
    app.mock.state.replies.push({ content: 'Fine.' });
    const n = app.mock.state.requests.length;
    await app.evaluate(`oc.sessions.current().then((s) => oc.send(s.id, ${JSON.stringify(text)}))`);
    await app.waitFor(`(async () => (await oc.sessions.list()).every((m) => !m.status?.running))()`, 10_000, 'the run to end');
    return app.mock.state.requests.length > n;
  };
  try {
    check('at first both are in the / menu', JSON.stringify((await menu('/')).filter((n) => /release|triage/.test(n))) === '["/release-notes","/triage"]');
    await ask('hello');
    check('… and in what the model gets', /\nrelease-notes: Writes/.test(system()) && /\ntriage: Sorts/.test(system()));

    await app.openSettings('skills');
    await app.waitFor(row, 5000, 'the skill row');
    check('Settings: every skill has a switch, on', await app.evaluate(`(() => { const rows = [...document.querySelectorAll('#sp-sec-skills .sp-part')]; return rows.length >= 7 && rows.every((r) => r.querySelector('input.switch')?.checked); })()`));
    check('… named after its skill', (await app.evaluate(`document.getElementById(${input}.getAttribute('aria-labelledby'))?.textContent`)) === 'release-notes');
    await app.realClick(input);
    await app.waitFor(`oc.getConfig().then((c) => (c.skillsOff ?? []).length === 1)`, 5000, 'the save');
    check('a click turns it off: saved by name, the row dimmed', JSON.stringify(await off()) === '["release-notes"]' && (await app.evaluate(`${row}.classList.contains('sp-off') && !${input}.checked`)));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'skills-switch'));
    await closeSettings();

    check('off: gone from the / menu, the other stays', JSON.stringify((await menu('/')).filter((n) => /release|triage/.test(n))) === '["/triage"]', await menu('/'));
    await ask('hello again');
    check('… and from what the model gets', !/release-notes/.test(system()) && /\ntriage: Sorts/.test(system()));
    const before = app.mock.state.requests.length;
    await app.evaluate(`(() => { const i = document.querySelector('#input'); i.value = '/release-notes v2'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#send-btn')?.click(); })()`);
    await app.waitFor(`/turned off in Settings/.test(document.querySelector('#chatbar')?.innerText + document.body.innerText)`, 5000, 'the note');
    check('… /name is not sent; it stays in the composer with why', app.mock.state.requests.length === before && (await app.evaluate(`document.querySelector('#input').value`)) === '/release-notes v2');
    await app.settle();
    await app.screenshot(path.join(shots, 'skills-off-typed.png'));
    await app.evaluate(`(() => { const i = document.querySelector('#input'); i.value = '/skills'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#send-btn')?.click(); })()`);
    await app.waitFor(`/Turned off in Settings → Skills: release-notes/.test(document.querySelector('#messages').innerText)`, 5000, 'the /skills list');
    check('/skills lists it as turned off', true);

    await app.openSettings('skills');
    await app.realClick(input);
    await app.waitFor(`oc.getConfig().then((c) => (c.skillsOff ?? []).length === 0)`, 5000, 'the second save');
    check('a second click turns it on again', (await app.evaluate(`${input}.checked && !${row}.classList.contains('sp-off')`)) && (await menu('/rel')).includes('/release-notes'));

    // Your own settings.json sets the list: the switches show it and are locked
    const file = await app.evaluate(`oc.rpc('settings.info').then((i) => i.files.find((f) => f.scope === 'user').path)`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ skillsOff: ['triage'] }));
    await app.waitFor(`document.querySelector('#sp-row-skill-project-triage input.switch').disabled`, 8000, 'the lock');
    check('settings.json: its list shows, each switch locked with the mark', await app.evaluate(`(() => { const t = document.querySelector('#sp-row-skill-project-triage'); return !t.querySelector('input.switch').checked && t.querySelectorAll('.sp-lock').length === 1 && ${input}.checked && ${input}.disabled; })()`));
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
