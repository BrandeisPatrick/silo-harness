// Live check of keys in the Keychain, in Settings → Models in the real window: while a key is in a settings
// file a row offers to move it, a click moves every one, the key's row says where it is, and the model still answers with it; a key
// typed after that goes there at once. test/support/keychain-tool.js stands in for macOS, so your Keychain is not
// touched. Run: npm run build && node test/live/keychain.js [shots-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, until } = require('./rig.js');
const { startMock } = require('../support/mock-model.js');

const KEY = 'gw-SECRET-key-0123456789wxyz';

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const mock = await startMock();
  mock.state.apiKey = KEY;
  mock.state.models = ['claude-haiku-5-5'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-keychain-'));
  const store = path.join(dir, 'keychain.json');
  const items = () => (fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')).items : {});
  let app;
  try {
    app = await launch({
      mock: true,
      size: { width: 1200, height: 760 },
      env: { SILO_HARNESS_KEYCHAIN_TOOL: path.join(__dirname, '..', 'support', 'keychain-tool.js'), FAKE_KEYCHAIN: store, PORTKEY_API_KEY: '' },
      config: { provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: KEY, model: 'claude-haiku-5-5', virtualKey: '', provider: '', providerApiKey: '', configId: '', contextWindow: 200000 } },
    });
    const saved = () => JSON.parse(fs.readFileSync(path.join(app.profile, 'config.json'), 'utf8')).portkey.apiKey;
    const desc = () => app.evaluate(`document.querySelector('#sp-row-provider-apiKey .sp-row-desc')?.textContent ?? ''`);
    const offered = () => app.evaluate(`Boolean(document.querySelector('#sp-row-provider-keychain')?.offsetParent)`);
    const press = (label) => app.evaluate(`[...document.querySelectorAll('#sp-row-provider-apiKey button')].find((x) => x.textContent.trim() === '${label}').click()`);
    await app.evaluate(`window.__oc_debug.settings.open('provider-apiKey')`);
    await until(offered);
    check('a key in a file: the row says so, and the next one offers to move it', (await offered()) && (await desc()) === 'Saved in your settings', await desc());
    await app.screenshotThemes(path.join(shots, 'keychain-move'));
    await app.click('#sp-row-provider-keychain button');
    await until(async () => (await desc()) === 'Saved in your Keychain');
    check('a click moves it: the row says "Saved in your Keychain", the offer is gone', (await desc()) === 'Saved in your Keychain' && !(await offered()), await desc());
    check('… the file names it and the Keychain has it', saved() === 'keychain:portkey.apiKey' && items()['Silo Harness portkey.apiKey'] === KEY, saved());
    check('… the last four are the same', (await app.text('#sp-row-provider-apiKey .sp-key-box')).trim() === '••••••••wxyz');
    await app.screenshotThemes(path.join(shots, 'keychain'));
    const test = await app.evaluate(`window.oc.rpc('providers.test', 'portkey').then((r) => r.ok ?? r.error, (e) => e.message)`);
    check('the service still gets the whole key', test === true, test);
    await press('Replace');
    await app.fill('#provider-apiKey-input', 'gw-OTHER-key-0123456789mnop');
    await press('Save');
    await until(() => items()['Silo Harness portkey.apiKey'].endsWith('mnop'));
    check('a key typed now goes there at once', items()['Silo Harness portkey.apiKey'] === 'gw-OTHER-key-0123456789mnop' && saved() === 'keychain:portkey.apiKey', saved());
  } catch (err) {
    check(`no crash: ${err.message}`, false);
  } finally {
    await app?.close();
    mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
