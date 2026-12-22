// Live check of named providers in the real app, driven by the silo command as a coding agent would:
//   - the app runs on a throwaway profile and config folder; the command adds an OpenRouter-style provider that
//     points at the mock model and selects it; the window's label and Settings follow without a restart
//   - a message is answered through it (with the key as bearer), a broken key gives the plain error, the window
//     never holds the key, Settings → Models switches providers and models (writing where each is kept), the Command
//     line tool row installs and removes
//   - with ANTHROPIC_API_KEY: a provider of type anthropic using apiKeyEnv, provider test says ok, and a short real
//     exchange works; the key stays in the environment and is never written to disk
// Run: npm run build && node test/live/providers.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { launch, checker, packagedApp, until, sleep, LIVE_MODEL } = require('./rig.js');

const ROOT = path.join(__dirname, '..', '..');
// Against a packaged app the command is the one it ships, Contents/Resources/bin/silo (run by the app's own Electron)
const BUNDLE = packagedApp();
const COMMAND = BUNDLE ? [path.join(BUNDLE, 'Contents', 'Resources', 'bin', 'silo')] : [process.execPath, path.join(ROOT, 'bin', 'silo.js')];
const KEY = 'mock-live-key-0123456789';

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-profile-'));
  const home = path.join(profile, 'home-config');
  const userFile = path.join(home, 'settings.json');
  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-bin-'));

  /** The command, as an agent runs it: the app's config folder and data folder, the variables given. */
  const cli = (args, env = {}, input) =>
    new Promise((resolve) => {
      const e = { ...process.env, SILO_HARNESS_CONFIG_DIR: home, SILO_HARNESS_USER_DATA: profile, ...env };
      const child = spawn(COMMAND[0], [...COMMAND.slice(1), ...args], { env: e });
      let out = '';
      let err = '';
      child.stdout.on('data', (c) => (out += c));
      child.stderr.on('data', (c) => (err += c));
      child.stdin.end(input ?? '');
      child.on('close', (code) => {
        let json = null;
        try {
          json = JSON.parse(out);
        } catch {
          /* text */
        }
        resolve({ code, out, err, json });
      });
    });

  let app;
  try {
    app = await launch({ profile, mock: true, scale: 1, env: { MOCK_PROVIDER_KEY: KEY, SILO_HARNESS_CLI_LINK_DIR: linkDir } });
    const mock = app.mock;
    const mockURL = `http://127.0.0.1:${mock.port}/v1`;
    const cfg = () => app.evaluate('window.oc.getConfig()');
    const closeSettings = () => app.evaluate(`(() => { const d = document.querySelector('#settings'); if (d.open) d.close(); })()`);

    // The rig's own setup is the gateway block: the backward-compatibility path.
    let c = await cfg();
    check('the rig’s gateway block is in use, labelled Gateway', c.provider === 'portkey' && c.providerView?.active?.label === 'Gateway', c.providerView?.active);

    // --- The command adds a provider and selects it; the window follows without a restart ---
    let r = await cli(['provider', 'add', 'openrouter', '--type', 'openrouter', '--base-url', mockURL, '--key-env', 'MOCK_PROVIDER_KEY', '--model', 'anthropic/claude-sonnet-4.5', '--models', 'anthropic/claude-sonnet-4.5,openai/gpt-5-mini,google/gemini-3-pro', '--json']);
    check('silo provider add: ok', r.code === 0 && r.json?.ok, r.out + r.err);
    await cli(['provider', 'add', 'groq', '--type', 'groq', '--model', 'llama-3.3-70b-versatile']);
    await cli(['provider', 'add', 'lmstudio', '--type', 'lmstudio', '--model', 'qwen2.5-coder-14b-instruct', '--context-window', '32768']);
    r = await cli(['provider', 'use', 'openrouter', '--json']);
    check('silo provider use: ok', r.code === 0 && r.json?.provider?.name === 'openrouter', r.out + r.err);
    const followed = await until(async () => (await cfg()).providerView?.active?.name === 'openrouter');
    check('the running app picked the change up from settings.json', Boolean(followed));
    const btn = await until(async () => {
      const t = await app.text('#model-btn');
      return /anthropic\/claude-sonnet-4\.5/.test(t || '') ? t : null;
    });
    const tip = await app.evaluate(`document.querySelector('#model-btn').dataset.tip`);
    check('the model button shows the model and its tip the provider’s label', Boolean(btn) && /^OpenRouter · http:\/\/127\.0\.0\.1/.test(tip || ''), { btn, tip });
    c = await cfg();
    check('the window knows the key is set, from which variable, never its value', c.providerView.active.key === 'set' && c.providerView.active.keySource === 'MOCK_PROVIDER_KEY' && !JSON.stringify(c).includes(KEY));

    // --- A message through it ---
    mock.state.replies.push({ content: 'Hello from the OpenRouter-style provider.' });
    await app.send('Say hello');
    await app.waitIdle(60_000);
    const reply = await app.lastReply();
    const req = mock.state.requests.filter((q) => q.url === '/v1/chat/completions').pop();
    check('a message is answered through it', /Hello from the OpenRouter-style provider/.test(reply), reply);
    check('… with the key as bearer, the model, and OpenRouter’s attribution headers', req?.headers.authorization === `Bearer ${KEY}` && req.payload.model === 'anthropic/claude-sonnet-4.5' && req.headers['x-openrouter-title'] === 'Silo Harness' && req.headers['http-referer'] === 'https://github.com/BrandeisPatrick/silo-harness', req && { auth: Boolean(req.headers.authorization), model: req.payload.model });
    await app.screenshot(path.join(shots, 'chat-model-button-openrouter.png'));
    await app.screenshotOf(path.join(shots, 'chat-model-button-openrouter-detail.png'), '#model-btn', 24);

    // The model menu: the provider's models and the other providers
    await app.click('#model-btn');
    await until(() => app.evaluate(`[...document.querySelectorAll('.popover, .menu')].some((m) => /openai\\/gpt-5-mini/.test(m.innerText))`));
    const menuText = await app.evaluate(`[...document.querySelectorAll('.popover, .menu')].map((m) => m.innerText).join(' | ')`);
    check('the model menu lists the entry’s models under its label, and the other usable providers', /OpenRouter/.test(menuText) && /google\/gemini-3-pro/.test(menuText) && /LM Studio/.test(menuText) && !/Groq/.test(menuText), menuText);
    await sleep(500); // the menu fades in
    await app.screenshot(path.join(shots, 'chat-model-menu-openrouter.png'));
    await app.key('Escape');
    await sleep(200);

    // --- A broken key: the plain error ---
    mock.state.apiKey = 'a-different-key-0123456789';
    await app.send('Again');
    await app.waitIdle(60_000);
    const transcript = (await app.transcript()).map((e) => e.text).join('\n');
    check('a broken key gives the plain error, naming the provider and the variable', /OpenRouter refused the key \(HTTP 401\): Invalid API key \(mock\)/.test(transcript) && /MOCK_PROVIDER_KEY/.test(transcript), transcript.slice(-400));
    check('the key is nowhere in the window', !(await app.evaluate('document.documentElement.outerHTML')).includes(KEY));
    mock.state.apiKey = undefined;

    // --- Settings → Models with several providers; the one in use is chosen in settings.json by the command ---
    await app.openSettings('model');
    const status = () => app.evaluate(`document.querySelector('#sp-row-provider .sp-status')?.innerText.trim() ?? ''`);
    const visible = (id) => app.evaluate(`(() => { const e = document.querySelector('#sp-row-${id}'); return Boolean(e && e.offsetParent); })()`);
    const pickerLabel = (id) => app.evaluate(`document.querySelector('#${id} .sp-picker-label')?.textContent ?? ''`);
    const options = async (id) => {
      await app.click(`#${id}`);
      await sleep(300);
      const o = await app.evaluate(`[...document.querySelectorAll('.sp-picker-pop .sp-picker-item')].map((x) => x.innerText.trim())`);
      return o;
    };
    const pick = async (id, text) => {
      const opts = await options(id);
      const ok = await app.evaluate(`(() => { const o = [...document.querySelectorAll('.sp-picker-pop .sp-picker-item')].find((x) => x.title === ${JSON.stringify(text)} || x.innerText.trim().startsWith(${JSON.stringify(text)})); if (!o) return false; o.click(); return true; })()`);
      if (!ok) await app.key('Escape');
      return { ok, opts };
    };
    await until(async () => (await status()) === 'Ready', 8000);
    check('Settings → Models shows the provider in use, Ready', /^OpenRouter/.test(await pickerLabel('provider')) && (await status()) === 'Ready', { label: await pickerLabel('provider'), status: await status() });
    const listed = await options('provider');
    await app.key('Escape');
    check('… its picker lists the providers set up (LM Studio, the gateway), not Groq without its key', listed.some((o) => /^OpenRouter/.test(o)) && listed.some((o) => /LM Studio/.test(o)) && listed.some((o) => /^Gateway/.test(o)) && !listed.some((o) => /Groq/.test(o)), listed);
    check('… not locked although your settings.json chooses it: a choice here is written there', !(await app.evaluate(`document.querySelector('#provider').disabled`)) && !(await app.exists('#sp-row-provider .sp-lock')));
    check('the key row: the last four, from your shell (the variable the entry names), read-only', (await app.text('#sp-row-provider-apiKey .sp-key-box')) === '••••••••6789' && /From your shell/.test((await app.text('#sp-row-provider-apiKey .sp-row-desc')) || '') && !(await visible('provider-apiKey-input')));
    check('the model picker holds the model', (await pickerLabel('provider-model')) === 'anthropic/claude-sonnet-4.5');
    await app.click('#sp-sec-model .sp-connection .sp-disclosure');
    check('Connection: the named provider’s address, not the gateway’s or Ollama’s rows', (await visible('provider-baseURL')) && !(await visible('portkey-baseURL')) && !(await visible('ollama-numCtx')) && (await app.text('#sp-row-provider-baseURL .sp-row-desc')) === mockURL);
    await app.click('#sp-sec-model .sp-connection .sp-disclosure');
    await app.click('#sp-row-provider-model .sp-pair-side .btn');
    const tested = await until(async () => /^Answered in/.test((await app.text('#sp-row-provider-model .sp-row-result')) || ''), 15_000);
    check('Test answers through the provider', Boolean(tested), await app.text('#sp-row-provider-model .sp-row-result'));
    await app.screenshot(path.join(shots, 'settings-model-several-providers.png'));

    // The model from the window: written to the entry in your settings.json
    const chose = await pick('provider-model', 'openai/gpt-5-mini');
    const changed = await until(async () => (await cfg()).providerView.active.model === 'openai/gpt-5-mini');
    check('choosing a model in Settings is for new sessions, at once', chose.ok && Boolean(changed) && /gpt-5-mini/.test((await app.text('#model-label')) || ''), chose.opts);
    check('… the session on screen, which has replied, keeps its model, and Settings says so', /claude-sonnet-4.5/.test((await app.text('#model-btn')) || '') && /For new sessions\. This one keeps its own\./.test((await app.text('#sp-row-provider-model .sp-row-desc')) || ''), { pill: await app.text('#model-btn'), desc: await app.text('#sp-row-provider-model') });
    check('… and is kept in your settings.json, where the entry is', JSON.parse(fs.readFileSync(userFile, 'utf8')).providers.openrouter.model === 'openai/gpt-5-mini');

    // --- The provider from the window once the file no longer chooses one: the app's settings keep it ---
    r = await cli(['config', 'unset', 'provider']);
    await app.evaluate(`window.oc.rpc('settings.reload')`);
    await pick('provider', 'LM Studio');
    const lm = await until(async () => (await cfg()).provider === 'lmstudio');
    check('the picker switches to another provider', Boolean(lm) && /LM Studio/.test(await pickerLabel('provider')) && !('provider' in JSON.parse(fs.readFileSync(userFile, 'utf8'))));
    check('… LM Studio takes no key: no API key row', !(await visible('provider-apiKey')));
    await pick('provider', 'Gateway');
    const pk = await until(async () => (await cfg()).provider === 'portkey');
    await app.click('#sp-sec-model .sp-connection .sp-disclosure');
    check('… and back to the gateway block, whose rows show again', Boolean(pk) && (await visible('portkey-baseURL')) && !(await visible('provider-baseURL')));
    await app.click('#sp-sec-model .sp-connection .sp-disclosure');
    // Groq has no key, so the picker does not list it; the command (or the model menu) can still choose it
    await app.evaluate(`window.oc.rpc('providers.use', 'groq')`);
    await until(async () => (await cfg()).provider === 'groq' && (await status()) === 'No key');
    check('a provider without its key: "No key", the key field open', (await status()) === 'No key' && (await visible('provider-apiKey')) && (await app.evaluate(`!document.querySelector('#provider-apiKey-input').hidden`)), await status());
    await app.screenshot(path.join(shots, 'settings-model-key-missing.png'));
    await closeSettings();
    await app.evaluate(`document.querySelector('#new-chat-btn, #new-session-btn')?.click()`);
    await sleep(500);
    const strip = await app.evaluate(`document.querySelector('#setup-strip')?.innerText || ''`);
    check('the setup strip says the key is missing, with Settings at hand', /Groq needs a key/.test(strip) && /Open settings/.test(strip), strip);
    await app.openSettings('model');
    await pick('provider', 'OpenRouter');
    await until(async () => (await cfg()).provider === 'openrouter');
    // Back to a file-owned choice for the screenshot
    await cli(['provider', 'use', 'openrouter']);
    await sleep(600);
    await app.screenshot(path.join(shots, 'settings-model-owned-by-settings-json.png'));

    // --- The Command line tool row ---
    await app.openSettings('developer');
    const cliDesc = await app.text('#sp-row-cli .sp-row-desc');
    const cliTip = await app.evaluate(`document.querySelector('#sp-row-cli .sp-row-desc').title`);
    check('the Command line tool row (Developer → This Mac) says where it links, the command’s full path on hover', cliDesc === `Links silo in ${linkDir}` && (BUNDLE ? cliTip === COMMAND[0] : /bin\/silo$/.test(cliTip || '')), { cliDesc, cliTip });
    await app.evaluate(`[...document.querySelectorAll('#sp-row-cli button')].find((b) => /Install/.test(b.innerText)).click()`);
    const linked = await until(() => fs.existsSync(path.join(linkDir, 'silo')));
    check('Install links it in the link folder', Boolean(linked) && fs.readlinkSync(path.join(linkDir, 'silo')).endsWith(path.join('bin', 'silo')));
    await until(async () => /Linked|not on your PATH/.test((await app.text('#sp-row-cli .sp-row-desc')) || ''));
    await app.screenshot(path.join(shots, 'settings-general-command-line-tool.png'));
    const viaLink = await new Promise((resolve) => {
      const child = spawn(path.join(linkDir, 'silo'), ['provider', 'list', '--json'], { env: { ...process.env, SILO_HARNESS_CONFIG_DIR: home, SILO_HARNESS_USER_DATA: profile } });
      let out = '';
      child.stdout.on('data', (x) => (out += x));
      child.on('close', (code) => resolve({ code, out }));
    });
    check('the linked command runs', viaLink.code === 0 && /"active": "openrouter"/.test(viaLink.out), viaLink.out.slice(0, 200));
    await app.evaluate(`[...document.querySelectorAll('#sp-row-cli button')].find((b) => /Remove/.test(b.innerText)).click()`);
    check('Remove takes the link away', Boolean(await until(() => !fs.existsSync(path.join(linkDir, 'silo')))));
    await closeSettings();
    check('no key in settings.json for a provider that reads a variable', !fs.readFileSync(userFile, 'utf8').includes(KEY));
    check('no entry from settings.json was written into config.json', !JSON.parse(fs.readFileSync(path.join(profile, 'config.json'), 'utf8')).providers?.openrouter);

    // --- The real API: a provider of type anthropic reading ANTHROPIC_API_KEY ---
    const realKey = process.env.ANTHROPIC_API_KEY || '';
    if (!realKey) {
      console.log('skip  the real-API checks (set ANTHROPIC_API_KEY)');
    } else {
      r = await cli(['provider', 'add', 'claude', '--type', 'anthropic', '--key-env', 'ANTHROPIC_API_KEY', '--model', LIVE_MODEL, '--context-window', '200000', '--use', '--json']);
      check('anthropic provider added with apiKeyEnv', r.code === 0 && r.json?.provider?.key === 'set' && r.json.provider.baseURL === 'https://api.anthropic.com/v1', r.json?.provider);
      r = await cli(['provider', 'test', 'claude']);
      check('silo provider test claude: ok with the model and the time', r.code === 0 && /^ok {2}Anthropic · claude-/.test(r.out), r.out + r.err);
      check('… and printed no key', !(r.out + r.err).includes(realKey));
      await until(async () => (await cfg()).providerView?.active?.name === 'claude');
      c = await cfg();
      check('the window follows to Anthropic', c.providerView.active.label === 'Anthropic' && !JSON.stringify(c).includes(realKey));
      await app.evaluate(`document.querySelector('#new-chat-btn, #new-session-btn')?.click()`);
      await sleep(400);
      await app.send('Reply with exactly the word: pong');
      await app.waitIdle(120_000);
      const real = await app.lastReply();
      check('a short real exchange through the anthropic provider', /pong/i.test(real), real);
      await app.screenshot(path.join(shots, 'chat-anthropic-real.png'));
      check('the real key was never written to disk', ![userFile, path.join(profile, 'config.json')].some((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(realKey)));
    }
  } catch (err) {
    check('no crash', false, err && err.stack);
    if (app) console.log(app.logs.slice(-30).join('\n'));
  } finally {
    if (app) await app.close();
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(linkDir, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
