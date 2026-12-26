// Live check of a new user's first minutes, on a computer without Ollama: the welcome screen's three ways to a model
// (a ChatGPT plan, an API key, Ollama), each with its button in sight at every width; "Get Ollama" where there is none
// to start; "Add a key" and the model menu's "Add a provider…" open the form with the focus in it; a provider added
// without a model asks for one, and so does the error of a run without; the old error goes once a model that works is chosen.
// Run: npm run build && node test/live/first-run.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, evalAt } = require('./rig.js');

const js = (v) => JSON.stringify(v);

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-first-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-first-'));
  const bin = path.join(project, 'bin');
  fs.mkdirSync(bin);
  const inspectPort = 20000 + Math.floor(Math.random() * 20000);
  // As on a first launch: Ollama chosen, nothing answering there, and no program of that name on the PATH
  const ollama = { baseURL: 'http://127.0.0.1:11987/v1', model: 'qwen3:8b', numCtx: 16384, think: 'auto' };
  const app = await launch({
    project,
    mock: true,
    size: { width: 1280, height: 820 },
    scale: 1,
    config: { provider: 'ollama', ollama, portkey: { baseURL: 'https://api.portkey.ai/v1', apiKey: '', model: '' } },
    env: { PORTKEY_API_KEY: '', PATH: `${bin}:/usr/bin:/bin` },
    args: [`--inspect=${inspectPort}`, ...(process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean)],
  });
  const { state } = app.mock;
  const ev = (x) => app.evaluate(x);
  const main = async (x) => evalAt((await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json())[0].webSocketDebuggerUrl, x);
  const strip = () =>
    ev(`[...document.querySelectorAll('#setup-strip .setup-item')].map((r) => [r.dataset.id, r.querySelector('.setup-title').innerText, r.querySelector('.setup-action').innerText.trim()].join(': '))`);
  const press = (id) => ev(`document.querySelector('.setup-item[data-id="${id}"] .setup-action').click()`);
  const focused = () => ev(`document.activeElement?.id || document.activeElement?.className || ''`);
  const errorButtons = () => ev(`[...([...document.querySelectorAll('#messages .run-error')].pop()?.querySelectorAll('button') ?? [])].filter((b) => b.checkVisibility()).map((b) => b.textContent)`);
  const errorText = () => ev(`([...document.querySelectorAll('#messages .run-error')].pop()?.innerText ?? '').trim()`);
  const menu = async () => {
    await ev(`document.querySelector('#model-btn').click()`);
    await app.waitFor(`(() => { const m = document.querySelector('.popover'); return m && !/Loading/.test(m.textContent); })()`, 10_000, 'the model menu');
    return ev(`[...document.querySelectorAll('.popover .pop-title')].map((t) => t.textContent)`);
  };
  const pick = (label) => ev(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.querySelector('.pop-title').textContent === ${js(label)}).click()`);
  const formHasFocus = async (what) => {
    await app.waitFor(`document.querySelector('#settings').open && !document.querySelector('#provider-add-form').hidden && document.querySelector('#provider-add-form').contains(document.activeElement)`, 5000, what).catch(() => undefined);
    return ev(`document.querySelector('#settings').open && document.querySelector('#provider-add-form')?.contains(document.activeElement) === true`);
  };
  const resize = (width) => app.cdp('Emulation.setDeviceMetricsOverride', { width, height: 820, deviceScaleFactor: 1, mobile: false });
  const closeSettings = () => ev(`document.querySelector('#settings').close()`);
  try {
    await main(`(() => { const load = process.mainModule.require; global.__opened = []; load('electron').shell.openExternal = async (u) => { global.__opened.push(u); }; return true; })()`);
    await app.waitFor(`document.querySelector('.setup-item[data-id="ollama"]')`, 15_000, 'the strip');
    await app.settle();

    // ---------- 1. Three ways to a model ----------
    const lines = await strip();
    check('1: a plan, a key, then Ollama, which is not on this computer', lines.join(' | ') === "chatgpt: ChatGPT plan: Sign in | key: Use an API key: Add a key | ollama: Ollama isn't installed: Get Ollama", lines);
    if ((await ev(`document.querySelector('#pane-toggle').getAttribute('aria-pressed')`)) === 'true') await app.click('#pane-toggle');
    await app.screenshotThemes(path.join(shots, '1-welcome'));
    for (const width of [1440, 1280, 960, 720]) {
      for (const pane of [false, true]) {
        await resize(width);
        if ((await ev(`document.querySelector('#pane-toggle').getAttribute('aria-pressed')`)) !== String(pane)) await app.click('#pane-toggle');
        await app.settle();
        const cut = await ev(`[...document.querySelectorAll('#setup-strip .setup-title')].filter((t) => t.scrollWidth > t.clientWidth).map((t) => t.innerText)`);
        const out = await ev(`(() => { const s = document.querySelector('#setup-strip').getBoundingClientRect(); return [...document.querySelectorAll('#setup-strip .setup-action')].filter((b) => { const r = b.getBoundingClientRect(); return r.right > s.right || r.width < 40; }).length; })()`);
        check(`1: at ${width}${pane ? ' with the side pane' : ''} no line is cut and every button is in sight`, !cut.length && !out, { cut, out, strip: await ev(`document.querySelector('#setup-strip').clientWidth`) });
        if (width === 960) await app.screenshot(path.join(shots, `1-welcome-960${pane ? '-pane' : ''}.png`));
      }
    }
    await resize(1280);
    if ((await ev(`document.querySelector('#pane-toggle').getAttribute('aria-pressed')`)) === 'true') await app.click('#pane-toggle');

    // ---------- 2. Get Ollama ----------
    await press('ollama');
    await app.settle();
    check('2: "Get Ollama" opens its page in the user’s browser, and no terminal', (await main('global.__opened.join()')) === 'https://ollama.com/download' && !(await ev(`Boolean(document.querySelector('.xterm'))`)), await main('global.__opened.join()'));

    check('2: a line for who knows another agent, under the folder', await ev(`(() => { const [l, f] = ['coming-from', 'folder-row'].map((id) => document.getElementById(id).getBoundingClientRect()); return l.height > 0 && l.top >= f.bottom; })()`));
    await app.click('#coming-from');
    check('2: … opens the page about it', (await main('global.__opened.pop()')).endsWith('/docs/coming-from.md') && fs.existsSync(path.join(__dirname, '../../docs/coming-from.md')));

    // ---------- 3. Add a key ----------
    await press('key');
    check('3: "Add a key" opens the form in Settings → Models with the focus in it', await formHasFocus('the form'), await focused());
    check('3: …at a service that takes a key', await ev(`!document.querySelector('#provider-add-key').closest('.sp-form-line').hidden`));
    await app.settle();
    await app.screenshotThemes(path.join(shots, '3-form'));
    await closeSettings();
    const items = await menu();
    check('3: the model menu offers it too while there is no other provider', items.includes('Add a provider…'), items);
    await app.screenshot(path.join(shots, '3-menu.png'));
    await pick('Add a provider…');
    check('3: …and opens the same form', await formHasFocus('the form'), await focused());
    await closeSettings();

    // ---------- 4. A run without Ollama ----------
    await app.send('Hello there');
    await app.waitFor(`Boolean(document.querySelector('#messages .run-error'))`, 15_000, 'the error');
    await app.waitFor(`/Get Ollama/.test(document.querySelector('#messages .run-error').innerText)`, 5000, 'the button').catch(() => undefined);
    check('4: the error of a run offers "Get Ollama", not one that cannot work', (await errorButtons()).join('|') === 'Get Ollama|Try again|Use another model' && /Ollama is not running\./.test(await errorText()), [await errorButtons(), await errorText()]);
    await app.screenshotThemes(path.join(shots, '4-error'));

    // ---------- 5. A provider without a model ----------
    state.models = ['big-model', 'small-model'];
    await ev(`(() => { document.querySelector('#model-btn').click(); return 1; })()`);
    await pick('Add a provider…');
    await formHasFocus('the form');
    await ev(`(() => { const s = document.querySelector('#provider-add-type'); s.value = 'openai-compatible'; s.dispatchEvent(new Event('change')); })()`);
    await app.fill('#provider-add-name', 'work');
    await app.fill('#provider-add-url', `http://127.0.0.1:${app.mock.port}/v1`);
    await app.fill('#provider-add-key', 'sk-test-0123456789');
    await app.click('#provider-add-form .btn.primary');
    await app.waitFor(`document.querySelector('#provider-add-form').hidden && /work/.test(document.querySelector('#sp-row-provider .sp-pair').innerText)`, 10_000, 'the provider');
    await app.waitFor(`!/Checking/.test(document.querySelector('#sp-row-provider .sp-status').innerText)`, 10_000, 'its list');
    const status = () => ev(`(() => { const s = document.querySelector('#sp-row-provider .sp-status'); return { word: s.innerText.trim(), dot: s.querySelector('.sp-dot')?.getAttribute('class') ?? '' }; })()`);
    check('5: without a model it is not "Ready": it says what is missing', (await status()).word === 'Choose a model' && !/ok/.test((await status()).dot), await status());
    check('5: …with the focus on the model', await ev(`document.querySelector('#sp-row-provider-model').contains(document.activeElement)`), await focused());
    await app.settle();
    await app.screenshotThemes(path.join(shots, '5-added'));
    await closeSettings();
    check('5: the old error stays while no model that works is chosen', /Ollama is not running\./.test(await errorText()), await errorText());
    await app.send('Hello again');
    await app.waitFor(`/No model set/.test(document.querySelector('#messages').innerText)`, 15_000, 'the second error');
    await app.settle();
    check('5: the error of a run without a model has the button, and no terminal command', !/silo provider/.test(await errorText()) && (await errorButtons())[0] === 'Choose a model' && (await errorButtons()).join('|') === 'Choose a model', [await errorText(), await errorButtons()]);
    await app.screenshotThemes(path.join(shots, '5-no-model'));
    await ev(`[...document.querySelectorAll('#messages .run-error button')].filter((b) => b.checkVisibility()).find((b) => b.textContent === 'Choose a model').click()`);
    await app.waitFor(`(() => { const m = document.querySelector('.popover'); return m && /big-model/.test(m.textContent); })()`, 10_000, 'the models');
    await pick('big-model');
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('big-model')`, 5000, 'the model');
    await app.settle();
    check('5: once a model that works is chosen the old error goes, and the message can be sent again', /^big-model is chosen\./.test(await errorText()) && !/No model set/.test(await ev(`document.querySelector('#messages').innerText`)) && (await errorButtons()).join('|') === 'Try again', [await errorText(), await errorButtons()]);
    await app.screenshotThemes(path.join(shots, '5-chosen'));
    state.replies.push({ content: 'Hello from the big model.' });
    await ev(`[...document.querySelectorAll('#messages .run-error button')].filter((b) => b.checkVisibility()).find((b) => b.textContent === 'Try again').click()`);
    await app.waitFor(`document.querySelector('#messages').innerText.includes('Hello from the big model.')`, 20_000, 'the reply');

    // ---------- 6. Ollama installed meanwhile ----------
    fs.writeFileSync(path.join(bin, 'ollama'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await ev(`window.oc.rpc('providers.use', 'ollama')`);
    await app.click('#new-session-btn');
    await app.waitFor(`/Start Ollama/.test(document.querySelector('#setup-strip').innerText)`, 15_000, 'the strip');
    check('6: with Ollama installed it comes first, and can be started', (await strip()).join(' | ') === "ollama: Ollama isn't running: Start Ollama | chatgpt: ChatGPT plan: Sign in | key: Use an API key: Add a key", await strip());
    check('6: with a conversation in the list, the line for newcomers is gone', await ev(`document.querySelector('#coming-from').hidden && !document.querySelector('#empty-state').hidden`));
    await app.screenshot(path.join(shots, '6-installed.png'));
    check('no page errors', app.errors().length === 0, app.errors());
  } catch (err) {
    check(`crashed: ${err.stack ?? err}`, false);
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  console.log(`\nScreenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
