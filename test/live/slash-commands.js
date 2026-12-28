// Live check of the slash commands of the window (src/renderer/composer/window-commands.ts) in the real window: one that
// is typed whole runs with one Enter, each opens or does what it says, a skill of the same name wins, and a /word
// nothing knows stays in the chat bar until Enter is pressed again.
// Run: npm run build && node test/live/slash-commands.js [screenshot-dir]
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const q = JSON.stringify;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-slash-'));
  const { check, done } = checker();
  const project = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-slash-')), 'webshop');
  const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
  write(path.join(project, 'cart.js'), 'module.exports = 1;\n');
  write(path.join(project, '.silo-harness/skills/hooks/SKILL.md'), '---\nname: hooks\ndescription: Checks the webhooks of the shop.\n---\nCheck them.\n');
  const git = (...args) => execFileSync('git', args, { cwd: project, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'dev@example.com');
  git('config', 'user.name', 'Dev');
  git('add', '-A');
  git('commit', '-qm', 'Start');
  const app = await launch({ mock: true, project, mode: 'ask', size: { width: 1440, height: 900 }, scale: 1 });
  const ev = (js) => app.evaluate(js);
  const bar = () => ev(`document.querySelector('#input').value`);
  /** As a person types it: the letters, then Enter once */
  const enter = async (text) => {
    await ev(`document.querySelector('#input').focus()`);
    if (text) await app.fill('#input', text);
    await sleep(120);
    await app.key('Enter');
    await sleep(250);
  };
  const wait = (js, what) => app.waitFor(js, 5000, what).then(() => true, () => false);
  const settingsAt = async (section) => {
    const ok = await wait(`document.querySelector('#settings').open && document.querySelector('#sp-nav-${section}').getAttribute('aria-selected') === 'true'`, section);
    await app.key('Escape');
    await wait(`!document.querySelector('#settings').open`, 'Settings to close');
    return ok;
  };
  const session = () => ev(`document.querySelector('.session-item.active')?.dataset.id ?? null`);
  const asked = () => app.mock.state.requests.filter((r) => r.payload.messages).length;
  const last = () => ev(`document.querySelector('#messages > :last-child')?.innerText ?? ''`);

  try {
    await app.settle();
    // ---- The menu ----
    await app.fill('#input', '/');
    await wait(`!document.querySelector('#slash-menu').hidden`, 'the menu');
    const rows = await ev(`[...document.querySelectorAll('#slash-menu .name')].map((r) => r.textContent)`);
    check("the menu has them after the project's own", rows[0] === '/hooks' || rows.indexOf('/hooks') < rows.indexOf('/clear'), rows);
    check('one that a skill has too stands there once', rows.filter((r) => r === '/hooks').length === 1);
    await app.fill('#input', '/re');
    await sleep(150);
    await app.screenshotThemes(path.join(shots, '1-menu'));
    // ---- Each does its thing with one Enter ----
    for (const [text, section] of [['/permissions', 'permissions'], ['/memory', 'instructions'], ['/agents', 'agents'], ['/usage', 'usage']]) {
      await enter(text);
      check(`${text} opens its page of Settings, and nothing stays in the chat bar`, (await settingsAt(section)) && (await bar()) === '');
    }
    await enter('/config');
    check('/config opens Settings', await wait(`document.querySelector('#settings').open`, 'Settings'));
    await app.key('Escape');
    await wait(`!document.querySelector('#settings').open`, 'Settings to close');
    await enter('/model');
    check('/model alone opens the menu of models', await wait(`document.querySelector('.menu, [role="menu"]') !== null`, 'the menu'));
    await app.key('Escape');
    await enter('/model nosuchmodel');
    check('/model with a name nobody has: it stays, and says so', (await bar()) === '/model nosuchmodel' && /No model nosuchmodel/.test(await ev(`document.querySelector('.inline-error')?.innerText ?? ''`)), await ev(`document.querySelector('.inline-error')?.innerText`));
    await app.fill('#input', '');
    await enter('/status');
    check('/status says what the session works with', await wait(`/Permission mode: Ask/.test(document.querySelector('#messages').innerText)`, 'the card') && /webshop/.test(await last()), await last());
    await app.settle();
    await app.screenshotThemes(path.join(shots, '2-status'));
    await enter('/help');
    check('/help lists the commands', await wait(`/\\/resume/.test(document.querySelector('#messages').innerText)`, 'the card'));
    await app.settle();
    await app.screenshotThemes(path.join(shots, '3-help'));
    await enter('/commit');
    check('/commit with nothing changed says so', await wait(`/Nothing to commit here/.test(document.querySelector('#messages').innerText)`, 'the line'));
    write(path.join(project, 'cart.js'), 'module.exports = 2;\n');
    await enter('/commit Count from two');
    check('/commit opens the form with the message', await wait(`document.querySelector('#commit-message')?.checkVisibility() && document.querySelector('#commit-message').value === 'Count from two' && document.activeElement.id === 'commit-message'`, 'the form'), await ev(`[document.querySelector('#commit-message')?.value, document.activeElement.id]`));
    await app.settle();
    await app.screenshotThemes(path.join(shots, '4-commit'));
    await app.key('Escape');
    await enter('/resume webshop prices');
    check('/resume searches the sessions', await wait(`document.activeElement?.id === 'session-search' && document.activeElement.value === 'webshop prices'`, 'the search'));
    await app.key('Escape');
    await app.key('Escape');
    await enter('/plan');
    check('/plan: the session plans', await wait(`document.querySelector('#mode-btn').dataset.mode === 'plan'`, 'plan mode'));
    await enter('/rewind');
    check('/rewind with nothing sent says so', await wait(`/Nothing to go back to yet/.test(document.querySelector('#messages').innerText)`, 'the line'));
    check('no model was asked for any of these', asked() === 0, asked());

    // ---- A word nothing knows ----
    await enter('/reusme the prices');
    const said = await ev(`document.querySelector('.inline-error')?.innerText ?? ''`);
    check('it stays in the chat bar, with the nearest name', (await bar()) === '/reusme the prices' && /No command \/reusme\. Did you mean "\/resume"\? ↵ again sends it as it is\./.test(said) && asked() === 0, [await bar(), said]);
    await app.settle();
    await app.screenshotThemes(path.join(shots, '5-unknown'));
    app.mock.state.replies.push({ content: 'Fine.' });
    await enter('');
    await app.waitIdle(15_000, false);
    check('Enter again sends it', (await bar()) === '' && asked() === 1 && /\/reusme the prices/.test(q(app.mock.state.requests.filter((r) => r.payload.messages).at(-1).payload.messages.at(-1).content)), [await bar(), asked()]);
    await enter('/help me with this');
    check('a command that stands alone, with a sentence after it, is not run', (await bar()) === '/help me with this' && asked() === 1, await bar());
    await app.fill('#input', '');
    app.mock.state.replies.push({ content: 'A folder.' });
    await enter('/etc/hosts is what?');
    await app.waitIdle(15_000, false);
    check('a path is text', (await bar()) === '' && asked() === 2, [await bar(), asked()]);
    app.mock.state.replies.push({ content: 'They work.' });
    await enter('/hooks');
    await app.waitIdle(15_000, false);
    check("a skill of the project's has the name, not the window", asked() === 3 && !(await ev(`document.querySelector('#settings').open`)) && /Check them/.test(q(app.mock.state.requests.filter((r) => r.payload.messages).at(-1).payload.messages)));

    // ---- A new session, narrow ----
    const before = await session();
    await enter('/clear');
    check('/clear: a new session, and the one before is in the list', (await wait(`document.querySelector('.session-item.active')?.dataset.id !== ${q(before)}`, 'a new session')) && (await ev(`!!document.querySelector('.session-item[data-id=${q(before)}]')`)));
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1, mobile: false });
    await app.fill('#input', '/');
    await sleep(200);
    await app.settle();
    await app.screenshotThemes(path.join(shots, '6-narrow'));
    check('no error in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the script ran through', false, String(err?.stack ?? err));
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  }
  await app.close();
  process.exit(done() ? 1 : 0);
})();
