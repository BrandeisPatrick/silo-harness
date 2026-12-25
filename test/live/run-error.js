// Live check of the error that ends a run: one message with what puts it right (Ollama started, the key, the address),
// no banner that says it a second time, its code behind Details; and the plan card's Edit, built as the user changed it.
// With the mock model; `ollama serve` is a script that passes on to it.
// Run: npm run build && node test/live/run-error.js [screenshot-dir]
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, match } = require('./rig.js');

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-error-'));
  const bin = path.join(project, 'bin');
  fs.mkdirSync(bin);
  const port = await freePort();
  const model = 'qwen3:8b';
  const app = await launch({
    mode: 'plan',
    mock: true,
    project,
    size: { width: 960, height: 760 },
    env: { PATH: `${bin}:${process.env.PATH}` },
    config: { provider: 'ollama', ollama: { baseURL: `http://127.0.0.1:${port}/v1`, model, numCtx: 32768 } },
  });
  const ev = (js) => app.evaluate(js);
  const { state } = app.mock;
  state.ollamaModels = [model];
  // What "Start Ollama" runs
  fs.writeFileSync(
    path.join(bin, 'ollama'),
    `#!${process.execPath}\nconst http = require('node:http');\nhttp.createServer((q, s) => q.pipe(http.request({ port: ${app.mock.port}, host: '127.0.0.1', path: q.url, method: q.method, headers: q.headers }, (r) => { s.writeHead(r.statusCode, r.headers); r.pipe(s); }))).listen(${port}, '127.0.0.1');\n`,
    { mode: 0o755 },
  );
  const both = async (name) => {
    for (const theme of ['light', 'dark']) {
      await app.setTheme(theme);
      await app.settle();
      await app.screenshot(path.join(shots, `${name}-${theme}.png`));
    }
    await app.setTheme('light');
  };
  /** The last error: its words, its buttons in sight, what Details holds; and whether the banner says something too */
  const error = () =>
    ev(`(() => {
      const e = [...document.querySelectorAll('#messages .run-error')].pop();
      return {
        text: e?.querySelector(':scope > span:not(.icon)')?.textContent.trim() ?? e?.innerText ?? null,
        buttons: [...(e?.querySelectorAll('.run-error-buttons button') ?? [])].filter((b) => b.checkVisibility()).map((b) => b.textContent),
        details: e?.querySelector('.run-error-details > div')?.textContent ?? '',
        errors: document.querySelectorAll('#messages > .msg.system.error').length,
        banner: document.querySelector('#conn-banner').checkVisibility(),
      };
    })()`);
  const press = (label) => ev(`[...document.querySelectorAll('#messages .run-error:last-of-type .run-error-buttons button, #messages .run-error .run-error-buttons button')].reverse().find((b) => b.checkVisibility() && b.textContent === ${JSON.stringify(label)}).click()`);
  try {
    // ---------- 1. Ollama is not running ----------
    await app.send('Hello there');
    await app.waitFor(`Boolean(document.querySelector('#messages .run-error'))`, 15_000, 'the error');
    await app.settle();
    let e = await error();
    check('1: one message, in plain words, with what puts it right', e.text === 'Ollama is not running.' && e.errors === 1 && e.buttons.join('|') === 'Start Ollama|Try again|Use another model', e);
    check('1: no banner says it again', !e.banner, e);
    check('1: the address and the model are behind Details', e.details.includes(`127.0.0.1:${port}`) && e.details.includes(model), e);
    await both('ollama');
    await press('Start Ollama');
    await app.waitFor(`![...document.querySelectorAll('.run-error [data-fix]')].some((b) => b.checkVisibility())`, 20_000, 'Ollama to answer');
    e = await error();
    check('1: once Ollama answers, "Start Ollama" goes', e.buttons.join('|') === 'Try again|Use another model' && !e.banner, e);
    if (await ev(`!document.querySelector('.shell').classList.contains('pane-hidden')`)) await app.click('#pane-toggle');

    // ---------- 2. Try again, and a plan the user changes ----------
    state.replies.push({ content: '', toolCalls: [{ id: 'p1', name: 'submit_plan', args: { title: 'Cache the prices', markdown: '1. Use Redis.\n2. Add a test.' } }] });
    await press('Try again');
    await app.waitFor(`Boolean(document.querySelector('#plan-build'))`, 20_000, 'the plan');
    await app.settle();
    e = await error();
    check('2: "Try again" sends it, and the old error keeps its words without its buttons', e.text === 'Ollama is not running.' && !e.buttons.length, e);
    const placeholder = () => ev(`document.querySelector('#input').placeholder`);
    check('2: while the plan waits the chat bar says what it does', (await placeholder()) === 'Say what to change, or press Enter to build', await placeholder());
    await app.click('#plan-edit');
    check('2: Edit makes the plan a field with its text', (await ev(`document.activeElement.matches('.plan-card textarea') && document.activeElement.value`)) === '1. Use Redis.\n2. Add a test.');
    await app.fill('.plan-card textarea', '1. Use a plain Map.\n2. Add a test.');
    await both('plan-edit');
    check('2: while its field is open, no line says that Esc keeps planning', !(await ev(`document.querySelector('#status-hint').checkVisibility()`)));
    await app.key('Escape');
    check('2: Esc does not throw the changes away', (await ev(`document.querySelector('.plan-card textarea')?.value`)) === '1. Use a plain Map.\n2. Add a test.');
    await ev(`window.__before = true; setTimeout(() => location.reload(), 50); null`);
    await app.waitFor(`!window.__before && Boolean(document.querySelector('.plan-card textarea'))`, 15_000, 'the plan after a reload');
    check('2: …nor does a reload', (await ev(`document.querySelector('.plan-card textarea').value`)) === '1. Use a plain Map.\n2. Add a test.');
    state.replies.push({ content: 'Built with a Map.', when: match.userSays('I changed the plan first') });
    await app.click('#plan-build');
    await app.waitFor(`document.querySelector('#messages').innerText.includes('Built with a Map.')`, 20_000, 'the build');
    await app.settle();
    const card = await ev(`document.querySelector('.plan-card').innerText`);
    check('2: Build it builds the changed plan, and the card shows that one', /Use a plain Map/.test(card) && !/Use Redis/.test(card) && /Approved/.test(card), card);
    check('2: …the chat bar is as usual again', !/press Enter to build/.test(await placeholder()), await placeholder());
    await app.screenshot(path.join(shots, 'plan-built.png'));

    // ---------- 3. A refused key, then a reload ----------
    await ev(`window.oc.rpc('sessions.setModel', document.querySelector('.session-item.active').dataset.id, 'portkey', 'mock-model')`);
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('mock-model')`, 10_000, 'the gateway');
    state.replies.push({ status: 401, error: 'Incorrect API key' }, { nonStream: true, status: 401, error: 'Incorrect API key' });
    await app.send('And now?');
    await app.waitIdle(30_000);
    await app.settle();
    e = await error();
    check('3: a refused key: the sentence ends, its code is behind Details, and the key can be changed', / refused the key: Incorrect API key\. /.test(e.text) && !/HTTP|127\.0/.test(e.text) && /^HTTP 401 · /.test(e.details) && e.buttons.join('|') === 'Change key|Try again|Use another model', e);
    await both('key');
    await ev(`window.__before = true; setTimeout(() => location.reload(), 50); null`);
    await app.waitFor(`!window.__before && Boolean(document.querySelector('#messages .run-error'))`, 15_000, 'the reload');
    await app.settle();
    e = await error();
    check('3: after a reload it still has them', e.buttons.join('|') === 'Change key|Try again|Use another model' && /^HTTP 401 · /.test(e.details), e);
    await press('Change key');
    check('3: "Change key" opens Settings', await ev(`document.querySelector('#settings').open`));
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
