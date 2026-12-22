// Live check of a model per session in the real app: a session keeps the model that answered it when new sessions get
// another; the pills under the chat bar are those of the session on screen; choosing there changes that session only;
// two sessions run side by side on two models; the menu's "Use for new sessions" makes the choice the app's (and the
// row is only there while the two differ); Settings → Models says what the session on screen stays on; a restart keeps
// all of it. With the mock model behind two providers. Screenshots: the menu, light and dark.
// Run: npm run build && node test/live/session-models.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');
const { startMock } = require('../support/mock-model.js');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-session-models-'));
  const { check, done } = checker();
  const mock = await startMock();
  const { state } = mock;
  const base = `http://127.0.0.1:${mock.port}/v1`;
  const providers = {
    claude: { type: 'anthropic', baseURL: base, apiKey: 'sk-mock-session-0123456789', model: 'claude-opus-5-5', models: ['claude-opus-5-5', 'claude-haiku-5-5'] },
    studio: { type: 'lmstudio', baseURL: base, model: 'qwen3-8b', models: ['qwen3-8b', 'gpt-oss-20b'] },
  };
  state.models = ['claude-opus-5-5', 'claude-haiku-5-5'];
  let app;
  const pills = () => app.evaluate(`[...document.querySelectorAll('#model-btn, #effort-btn')].filter((b) => !b.hidden).map((b) => b.innerText.trim()).join(' · ')`);
  const chip = () => app.text('#model-label');
  const cfg = () => app.evaluate('window.oc.getConfig()');
  const current = () => app.evaluate('oc.sessions.current().then((s) => s.id)');
  const items = () => app.evaluate(`[...document.querySelectorAll('.popover[role=menu] button')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim())`);
  const openMenu = async (btn) => {
    await app.click(btn);
    await app.waitFor(`(() => { const m = document.querySelector('.popover[role=menu]'); return m && !/Loading/.test(m.textContent); })()`, 8000, 'the menu');
  };
  const pick = async (label) => {
    await app.evaluate(`[...document.querySelectorAll('.popover[role=menu] button')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(label)})).click()`);
    await app.waitFor(`!document.querySelector('.popover[role=menu]')`, 5000, 'the menu to close');
    await sleep(250);
  };
  const openSession = async (id) => {
    await app.click(`.session-item[data-id="${id}"]`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${JSON.stringify(id)}`, 8000, `session ${id} on screen`);
    await sleep(250);
  };
  /** The model of each request that carries `text` */
  const modelsFor = (text) => state.requests.filter((r) => r.payload?.stream && JSON.stringify(r.payload.messages).includes(text)).map((r) => r.payload.model);
  const say = async (text) => {
    await app.send(text);
    await app.waitIdle();
    return modelsFor(text)[0];
  };
  const newSession = async () => {
    const before = await current();
    await app.click('#new-session-btn');
    await app.waitFor(`oc.sessions.current().then((s) => s.id !== ${JSON.stringify(before)})`, 8000, 'the new session');
    await sleep(250);
  };

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-session-models-profile-'));
  const start = (config) => launch({ profile, mock: true, mode: 'bypass', config });
  try {
    app = await start({ provider: 'claude', providers, autoTitles: false });
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('claude-opus-5-5')`, 15_000, 'the pill');
    check('a new session shows what new sessions start with', (await pills()).startsWith('claude-opus-5-5') && /^claude-opus-5-5 · /.test(await chip()), { pills: await pills(), chip: await chip() });
    check('its first reply comes from it', (await say('Plan the release notes')) === 'claude-opus-5-5');
    const A = await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id`, 5000, 'session A');

    // Another session, another model
    await newSession();
    await openMenu('#model-btn');
    check('nothing chosen yet: no "Use for new sessions"', !(await items()).includes('Use for new sessions'), await items());
    await pick('LM Studio');
    check('the choice shows in the pill, and what new sessions start with is as it was', (await pills()) === 'qwen3-8b' && /^claude-opus-5-5 · /.test(await chip()), { pills: await pills(), chip: await chip() });
    check('it answers from there', (await say('Rename the log files')) === 'qwen3-8b');
    const B = await current();

    // Switching: the pills follow the session
    await openSession(A);
    check('back in the first one: its own model', (await pills()).startsWith('claude-opus-5-5'), await pills());
    await openMenu('#effort-btn');
    await pick('High');
    check('an effort of its own', (await pills()) === 'claude-opus-5-5 · High' && !(await cfg()).providers.claude.effort, await pills());
    await openSession(B);
    check('the other one: its model, and no effort to set', (await pills()) === 'qwen3-8b', await pills());

    // Side by side
    state.requests.length = 0;
    await app.send('Side by side, in the second');
    await openSession(A);
    await app.send('Side by side, in the first');
    await app.waitFor(`!document.querySelector('.session-item.running') && document.querySelector('#status-line').hidden`, 15_000, 'both to finish');
    check('two sessions at once, each on its own model', modelsFor('in the second')[0] === 'qwen3-8b' && modelsFor('in the first')[0] === 'claude-opus-5-5', state.requests.map((r) => r.payload?.model));

    // The menu, with the row that makes the choice the app's
    await openSession(B);
    await openMenu('#model-btn');
    check('a session on another model: the menu offers it for new sessions', (await items()).includes('Use for new sessions'), await items());
    for (const theme of ['light', 'dark']) {
      await app.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await sleep(300);
      await app.screenshot(path.join(shots, `session-model-menu-${theme}.png`));
    }
    await app.evaluate(`document.documentElement.dataset.theme = ''`);
    await app.key('Escape');

    // Settings says what is what
    await app.evaluate(`window.__oc_debug?.openSettings ? window.__oc_debug.openSettings('model') : document.querySelector('#model-chip').click()`);
    await app.waitFor(`document.querySelector('#sp-row-provider-model .sp-row-desc')?.innerText`, 8000, 'Settings → Models');
    const desc = await app.text('#sp-row-provider-model .sp-row-desc');
    check('Settings → Models: for new sessions, and what this one stays on', desc === 'For new sessions. This one keeps its own.', desc);
    await app.screenshot(path.join(shots, 'session-model-settings.png'));
    await app.key('Escape');
    await sleep(300);

    await openMenu('#model-btn');
    await pick('Use for new sessions');
    check('chosen: new sessions start with it', /^qwen3-8b · /.test(await chip()) && (await cfg()).provider === 'studio', await chip());
    await openMenu('#model-btn');
    check('… and the row is gone', !(await items()).includes('Use for new sessions'), await items());
    await app.key('Escape');
    await newSession();
    check('a new session is on it', (await pills()) === 'qwen3-8b', await pills());
    await openSession(A);
    check('the first one is still on its own', (await pills()) === 'claude-opus-5-5 · High', await pills());

    // A restart
    let errors = app.errors();
    check('no errors in the window', !errors.length, errors.slice(0, 5));
    await app.close();
    app = await start();
    await app.waitFor(`document.querySelector('.session-item[data-id="${A}"]')`, 15_000, 'the sessions after a restart');
    await openSession(A);
    check('after a restart: the first session has its model and effort', (await pills()) === 'claude-opus-5-5 · High', await pills());
    state.requests.length = 0;
    check('… and answers from it', (await say('Once more')) === 'claude-opus-5-5');
    await openSession(B);
    check('… the second has its own', (await pills()) === 'qwen3-8b', await pills());
    errors = app.errors();
    check('no errors in the window', !errors.length, errors.slice(0, 5));
  } catch (err) {
    check(`no crash: ${err.message}`, false);
  } finally {
    await app?.close();
    mock.close();
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
