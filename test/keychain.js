// Keys in the macOS Keychain (src/main/platform/keychain.ts): a key typed in Settings or given to the silo command goes
// there and the settings file names it; it is read back for a request, moved from a file on a click, changed and removed
// again; a key the Keychain does not give is said in plain words; "keychain": false and a Keychain that refuses keep the
// file as the place. test/support/keychain-tool.js stands in for /usr/bin/security. Run: node test/keychain.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done, sleep, waitFor } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-keychain-')));
const home = path.join(root, 'config');
const store = path.join(root, 'keychain.json');
fs.mkdirSync(home);
process.env.SILO_HARNESS_CONFIG_DIR = home;
process.env.SILO_HARNESS_USER_DATA = path.join(root, 'data');
for (const v of ['PORTKEY_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'GROQ_API_KEY', 'MY_GW_KEY']) delete process.env[v];
const said = [];
for (const k of ['warn', 'error']) console[k] = (...a) => said.push(a.join(' '));

const platform = dist('platform/index.js');
const { defaultConfig, normalizeConfig } = dist('config/config.js');
const { settingsLayer } = dist('config/settings.js');
const P = dist('providers/providers.js');
const { keepTypedKeys } = dist('providers/provider-keys.js');
const search = dist('web/search.js');
const file = path.join(home, 'settings.json');
const readFile = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const chain = () => (fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : { items: {}, calls: [] });
const item = (name) => chain().items[`Silo Harness ${name}`];
const edit = (fn) => {
  const s = chain();
  fn(s);
  fs.writeFileSync(store, JSON.stringify(s));
};
const KEY = 'sk-or-SECRET-0123456789abcd';

(async () => {
  // A copy with folders of its own, as here, never touches the Keychain of the Mac it runs on
  check('a copy with its own folders does not use the Keychain', platform.keychainOn() === false && platform.keepSecret('x', KEY) === KEY);
  process.env.SILO_HARNESS_KEYCHAIN_TOOL = path.join(__dirname, 'support', 'keychain-tool.js');
  process.env.FAKE_KEYCHAIN = store;

  // Any key comes back as it was: `security -w` prints one that is not plain ASCII as hex, and hex is what many keys are
  for (const [what, key] of [['an accent', 'schlüssel-0123'], ['hex digits', 'c3bcdeadbeef00112233445566778899'], ['quotes, a dollar and a backslash', 'a "b" $HOME \\ c'], ['a space at its end', 'abc '], ['a line break', 'one\ntwo'], ['what looks like the mark of an encoded one', 'hex:c3bc'], ['1000 letters', 'x'.repeat(1000)]]) {
    const ref = platform.keepSecret('odd', key);
    platform.forgetKeychain();
    check(`a key with ${what} comes back as it was`, ref === 'keychain:odd' && platform.secretValue(ref) === key, [ref, platform.secretValue(ref)]);
    platform.dropSecret(ref);
  }
  // One it does not give back stays in the file, and no copy of it stays in the Keychain
  process.env.FAKE_KEYCHAIN_SPOILS = 'SECRET';
  check('a key it does not give back stays in the file, and nothing of it in the Keychain', platform.keepSecret('odd', KEY) === KEY && item('odd') === undefined, [chain().items]);
  delete process.env.FAKE_KEYCHAIN_SPOILS;
  check('… but a key that was there before is not taken out for it', platform.keepSecret('odd', KEY) === 'keychain:odd' && ((process.env.FAKE_KEYCHAIN_SPOILS = 'NEW'), platform.keepSecret('odd', 'sk-or-NEW-0123')) === 'sk-or-NEW-0123' && item('odd') === KEY, [chain().items]);
  delete process.env.FAKE_KEYCHAIN_SPOILS;
  platform.dropSecret('keychain:odd');

  const mock = await startMock();
  const base = `http://127.0.0.1:${mock.port}/v1`;
  fs.writeFileSync(file, JSON.stringify({ providers: { or: { type: 'openai-compatible', baseURL: base, model: 'mock-model' }, gw: { type: 'openai-compatible', baseURL: base, apiKeyEnv: 'MY_GW_KEY', model: 'mock-model' } } }, null, 2));
  const loaded = settingsLayer.load(normalizeConfig({ ...defaultConfig(), workingDirectory: root, provider: 'or', portkey: { ...defaultConfig().portkey, baseURL: base, model: 'mock-model', apiKey: '' } }));
  const { createApp } = dist('app/app.js');
  const app = createApp({ userData: path.join(root, 'data'), appRoot: projectDir, loadConfig: () => loaded, saveConfig: () => {} });
  const pushes = [];
  app.push = (channel, payload) => pushes.push(JSON.stringify(payload));
  const settings = dist('config/setup.js').setupSettings(app, { pollMs: 40, debounceMs: 10, openPath: async () => '' });
  dist('providers/setup.js').setupProviders(app, { linkDir: root, command: path.join(root, 'silo'), pathOf: async () => '' });
  const call = (m, ...a) => app.invokeRpc(m, a);
  const window = () => P.windowConfig(app.config(), settingsLayer.info().owned, settingsLayer.envOwners());
  const view = (name) => window().providerView.all.find((p) => p.name === name);
  const auth = () => mock.state.requests.at(-1)?.headers?.authorization;

  // ---------- Saved, used, replaced, removed ----------
  await call('providers.setKey', 'or', ` ${KEY} `);
  check('a typed key goes to the Keychain; the file names it', readFile().providers.or.apiKey === 'keychain:providers.or.apiKey' && item('providers.or.apiKey') === KEY, readFile());
  check('the window sees its last four and where it is', view('or').keyTail === 'abcd' && view('or').keyFrom === 'keychain' && view('or').keyEditable && view('or').keyRemovable, view('or'));
  mock.state.replies.push({ content: 'ok' });
  const r = P.resolveProvider(app.config(), 'or');
  await P.clientFor(r).chat.completions.create({ model: 'm', messages: [{ role: 'user', content: 'x' }] }).catch(() => {});
  check('a request carries the key', r.apiKey === KEY && r.keySource === 'your Keychain' && auth() === `Bearer ${KEY}`, [r.keySource, auth()]);
  // (the app reads its own write to the file once more)
  await sleep(200);
  P.resolveProvider(app.config(), 'or');
  const reads = chain().calls.length;
  for (let i = 0; i < 50; i++) P.resolveProvider(app.config(), 'or');
  check('… and it is read once, not for each', chain().calls.length === reads);
  const changes = [];
  platform.onKeyChange((name, change) => changes.push([name, change]));
  await call('providers.setKey', 'or', 'sk-or-SECOND-0123456789wxyz');
  check('Replace changes it there', item('providers.or.apiKey') === 'sk-or-SECOND-0123456789wxyz' && P.resolveProvider(app.config(), 'or').apiKey.endsWith('wxyz'));
  await call('providers.setKey', 'gw', 'gw-SECRET-0123456789');
  check('a key an entry reads from a variable: the env block names it, the variable has it', readFile().env.MY_GW_KEY === 'keychain:env.MY_GW_KEY' && process.env.MY_GW_KEY === 'gw-SECRET-0123456789' && view('gw').keyFrom === 'keychain', view('gw'));
  await call('providers.removeKey', 'gw');
  check('each key put away or taken out is told by its name (for the audit log)', changes.some(([n, c]) => n === 'providers.or.apiKey' && c === 'saved') && changes.at(-1)[1] === 'removed' && !/SECOND/.test(JSON.stringify(changes)), changes);
  check('Remove takes it out of both', !readFile().env?.MY_GW_KEY && item('env.MY_GW_KEY') === undefined && process.env.MY_GW_KEY === undefined);
  await call('providers.add', { type: 'groq', name: 'fast', apiKey: 'gsk-SECRET-0123456789' });
  check('Add provider too', readFile().providers.fast.apiKey === 'keychain:providers.fast.apiKey' && item('providers.fast.apiKey') === 'gsk-SECRET-0123456789');
  await call('providers.remove', 'fast');
  check('… and Remove provider', !readFile().providers.fast && item('providers.fast.apiKey') === undefined);
  check('no key was ever an argument of a command', !JSON.stringify(chain().calls).includes('SECRET') && !JSON.stringify(chain().calls).includes(Buffer.from(KEY).toString('hex')));

  // ---------- The fields the window writes itself ----------
  const was = app.config();
  let next = keepTypedKeys(was, { ...was, webSearch: { ...was.webSearch, provider: 'brave', apiKey: 'BSA-SECRET-0123' }, portkey: { ...was.portkey, providerApiKey: 'up-SECRET-0123' } });
  check('the search key and the gateway\'s other key go there as well', next.webSearch.apiKey === 'keychain:webSearch.apiKey' && item('webSearch.apiKey') === 'BSA-SECRET-0123' && next.portkey.providerApiKey === 'keychain:portkey.providerApiKey', next.webSearch);
  check('… and the web search has it', search.searchSettings(next).apiKey === 'BSA-SECRET-0123');
  check('… an unchanged one is left alone, a cleared one leaves the Keychain', keepTypedKeys(next, next) === next && keepTypedKeys(next, { ...next, webSearch: { ...next.webSearch, apiKey: '' } }).webSearch.apiKey === '' && item('webSearch.apiKey') === undefined);

  // ---------- Moving the ones that are in files ----------
  fs.writeFileSync(file, JSON.stringify({ env: { MY_GW_KEY: 'gw-OLD-0123456789' }, providers: { or: { ...readFile().providers.or, apiKey: 'sk-or-OLD-0123456789' }, gw: readFile().providers.gw, ref: { type: 'openrouter', model: 'm', apiKey: '${SOME_VARIABLE}' } } }));
  process.env.SOME_VARIABLE = 'from-a-variable-0123';
  await call('settings.reload');
  app.updateConfig((c) => ({ ...c, portkey: { ...c.portkey, apiKey: 'pk-OLD-0123456789' } }));
  check('a key in a file can be moved', window().providerView.keychain === true && view('or').keyFrom === 'settings' && view('portkey').keyFrom === 'app');
  const { moved } = await call('providers.moveKeys');
  check('Move to Keychain takes all of them, from both files', moved === 3 && item('providers.or.apiKey') === 'sk-or-OLD-0123456789' && item('env.MY_GW_KEY') === 'gw-OLD-0123456789' && item('portkey.apiKey') === 'pk-OLD-0123456789' && !/OLD/.test(JSON.stringify([readFile(), app.config()])), { moved, file: readFile() });
  check('… but not one that names a variable', readFile().providers.ref.apiKey === '${SOME_VARIABLE}');
  check('… and everything still has its key', view('or').key === 'set' && view('gw').key === 'set' && view('portkey').key === 'set' && process.env.MY_GW_KEY === 'gw-OLD-0123456789');

  // ---------- The silo command ----------
  const silo = (args, input) => spawnSync(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), ...args], { encoding: 'utf8', input, cwd: root, env: process.env });
  let out = silo(['provider', 'add', 'cli', '--type', 'openrouter', '--model', 'm', '--key-stdin', '--json'], 'sk-or-CLI-0123456789\n');
  check('silo provider add --key-stdin', out.status === 0 && readFile().providers.cli.apiKey === 'keychain:providers.cli.apiKey' && item('providers.cli.apiKey') === 'sk-or-CLI-0123456789', out.stdout + out.stderr);
  silo(['config', 'set', 'env.OPENAI_API_KEY', '--stdin'], 'sk-CLI-0123456789\n');
  check('silo config set … --stdin', readFile().env.OPENAI_API_KEY === 'keychain:env.OPENAI_API_KEY' && item('env.OPENAI_API_KEY') === 'sk-CLI-0123456789');
  out = silo(['provider', 'list']);
  check('silo provider list says where the key is', /cli .*set \(your Keychain\)/.test(out.stdout), out.stdout);
  await waitFor(() => Boolean(app.config().providers.cli), 3000);
  silo(['provider', 'add', 'cli', '--type', 'openrouter', '--model', 'm', '--key-stdin', '--replace'], 'sk-or-CLI-SECOND-0123\n');
  await waitFor(() => P.resolveProvider(app.config(), 'cli').apiKey.includes('SECOND'), 3000);
  check('the app takes a key the command changed', P.resolveProvider(app.config(), 'cli').apiKey === 'sk-or-CLI-SECOND-0123');
  silo(['provider', 'remove', 'cli']);
  silo(['config', 'unset', 'env.OPENAI_API_KEY']);
  check('… and its remove and unset clean up', item('providers.cli.apiKey') === undefined && item('env.OPENAI_API_KEY') === undefined && !readFile().providers.cli);

  // ---------- When the Keychain does not give one ----------
  edit((s) => delete s.items['Silo Harness providers.or.apiKey']);
  platform.forgetKeychain();
  const gone = P.resolveProvider(app.config(), 'or');
  check('a key that is not there any more: said, with what to do', /not in this Mac's Keychain.*Paste it again/.test(gone.error) && view('or').key !== 'set' && view('or').keyEditable, gone.error);
  edit((s) => (s.locked = true));
  platform.forgetKeychain();
  check('a locked one: said too', /is it locked/.test(P.resolveProvider(app.config(), 'portkey').error), P.resolveProvider(app.config(), 'portkey').error);
  await call('settings.reload');
  check('a variable it does not give is not set, and the file\'s problem line says so', process.env.MY_GW_KEY === undefined && settingsLayer.info().files[0].invalid.some((i) => i.key === 'env.MY_GW_KEY' && /locked/.test(i.message)), settingsLayer.info().files[0]);
  await call('providers.setKey', 'or', 'sk-or-FILE-0123456789');
  check('a new key it does not take stays in the file, as before', readFile().providers.or.apiKey === 'sk-or-FILE-0123456789' && (fs.statSync(file).mode & 0o777) === 0o600 && view('or').keyFrom === 'settings');
  let err = await call('providers.moveKeys').then(() => '', (e) => e.message);
  check('… and moving says it did not work, with the key where it was', /did not take the key/.test(err) && readFile().providers.or.apiKey === 'sk-or-FILE-0123456789', err);
  edit((s) => (s.locked = false));
  platform.forgetKeychain();
  app.updateConfig((c) => ({ ...c, keychain: false }));
  await call('providers.setKey', 'or', 'sk-or-OFF-0123456789');
  check('"keychain": false keeps keys in the files, with no offer to move them', readFile().providers.or.apiKey === 'sk-or-OFF-0123456789' && !window().providerView.keychain);

  // ---------- What a project may not do ----------
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.silo-harness'), { recursive: true });
  const text = JSON.stringify({ keychain: false, env: { HARMLESS: 'keychain:portkey.apiKey' } });
  fs.writeFileSync(path.join(project, '.silo-harness', 'settings.json'), text);
  app.updateConfig((c) => ({ ...c, workingDirectory: project }));
  await call('settings.trustProject', true);
  const theirs = settingsLayer.info().files.find((f) => f.scope === 'project');
  check('a project\'s file gets no key of the Keychain into its variables, and cannot say where yours are kept', theirs.applied && !String(process.env.HARMLESS).includes('OLD') && process.env.HARMLESS === 'keychain:portkey.apiKey' && theirs.invalid.some((i) => i.key === 'keychain'), theirs);

  check('no key in what the window got, nor in a log line', ![...pushes, ...said].some((t) => /SECRET|SECOND|OLD|FILE-0|OFF-0/.test(t)));
  settings.dispose();
  await mock.close();
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
