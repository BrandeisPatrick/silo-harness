// A provider's key from a command (src/main/providers/key-command.ts): what a command may print, when it runs again
// (near its end, once after a 401), what is said when it gives no key, that only the user's own file may name one,
// and that the token reaches the service and nothing else. The services are local mocks. Run: node test/key-command.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-key-command-'));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(root, 'config');
fs.mkdirSync(process.env.SILO_HARNESS_CONFIG_DIR);

const C = dist('providers/key-command.js');
const P = dist('providers/providers.js');
const { providerError, providerErrorMessage } = dist('providers/errors.js');
const { keyPlace } = dist('providers/provider-keys.js');
const { validateProviderEntry } = dist('config/provider-presets.js');
const { defaultConfig, normalizeConfig } = dist('config/config.js');
const { scrub } = dist('platform/secrets.js');

/** A command that prints what `printed` holds and counts its runs; `after`: shell that runs first */
function tool(name, after = '') {
  const out = path.join(root, `${name}.out`);
  const log = path.join(root, `${name}.log`);
  return {
    command: `echo run >> '${log}'; ${after} cat '${out}'`,
    print: (v) => fs.writeFileSync(out, typeof v === 'string' ? v : JSON.stringify(v)),
    runs: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').length : 0),
  };
}
const failure = async (p) => {
  try {
    await p;
    return null;
  } catch (err) {
    return err;
  }
};
const reading = (printed, now) => {
  try {
    return C.readToken(printed, now);
  } catch (err) {
    return err.message;
  }
};

(async () => {
  // --- What a command may print ----------------------------------------------------------------------------
  const t0 = Date.parse('2026-05-01T12:00:00Z');
  check('the token alone, with its line end', reading('tok-abc\n').token === 'tok-abc' && reading('tok-abc\n').ends === undefined);
  check('JSON: token and expiresAt as a date', JSON.stringify(reading('{"token":"t1","expiresAt":"2026-05-01T13:00:00Z"}')) === JSON.stringify({ token: 't1', ends: t0 + 3600e3 }));
  check('JSON: expires_in counts from now', reading('{"access_token":"t2","expires_in":600}', t0).ends === t0 + 600e3);
  check('JSON: seconds and milliseconds since 1970', reading(`{"key":"k","expires_at":${t0 / 1000}}`).ends === t0 && reading(`{"key":"k","expiresAt":"${t0}"}`).ends === t0);
  check('JSON: the way az prints it, whose expiresOn has no time zone', reading(`{"accessToken":"az","expiresOn":"2026-05-01 05:00:00.000000","expires_on":${t0 / 1000}}`).ends === t0);
  const bad = ['', '{"token":', '{"name":"x"}', 'Signing in…\ntok-SECRET-1'].map((s) => reading(s));
  check('anything else says what is wrong, without quoting it', bad.every((m) => typeof m === 'string') && /nothing/.test(bad[0]) && /not/.test(bad[1]) && /without a "token"/.test(bad[2]) && /more than a token/.test(bad[3]) && !bad.join().includes('SECRET'), bad);

  // --- Requests ----------------------------------------------------------------------------------------------
  const mock = await startMock();
  const base = `http://127.0.0.1:${mock.port}/v1`;
  const cfgOf = (entry) => normalizeConfig({ ...defaultConfig(), workingDirectory: root, provider: 'co', providers: { co: { type: 'openai-compatible', baseURL: base, model: 'm', label: 'Company', ...entry } } });
  const ask = (cfg, signal) => P.makeClient(cfg).client.chat.completions.create({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: false }, { signal });
  const sent = () => mock.state.requests.map((r) => String(r.headers.authorization ?? r.headers['x-api-key'] ?? '').replace('Bearer ', ''));

  const one = tool('one', 'sleep 0.2;');
  one.print('tok-first-0123456789');
  const cfg = cfgOf({ keyCommand: one.command });
  const r = P.resolveProvider(cfg);
  check('nothing runs until a request needs the key', one.runs() === 0 && !r.error && r.apiKey === C.KEY_FROM_COMMAND);
  mock.state.apiKey = 'tok-first-0123456789';
  await Promise.all([ask(cfg), ask(cfg), ask(cfg)]);
  await ask(cfg);
  check('requests at the same time share one run, later ones use the token kept', one.runs() === 1 && sent().length === 4 && sent().every((k) => k === 'tok-first-0123456789'), sent());
  check('the token is on the scrub list', scrub('it was tok-first-0123456789.') === 'it was ….');

  mock.state.requests.length = 0;
  mock.state.apiKey = 'tok-second-0123456789';
  one.print('tok-second-0123456789');
  await ask(cfg);
  check('refused with 401: the command runs again and the request is sent once more', one.runs() === 2 && sent().join() === 'tok-first-0123456789,tok-second-0123456789', sent());
  mock.state.requests.length = 0;
  mock.state.apiKey = 'another';
  one.print('tok-third-0123456789');
  let err = await failure(ask(cfg));
  check('… once: the second refusal is the answer', err?.status === 401 && one.runs() === 3 && sent().length === 2, sent());
  check('… and it names keyCommand', /^Company refused the key \(HTTP 401\).*Check providers\.co\.keyCommand\.$/.test(providerErrorMessage(err, cfg)), providerErrorMessage(err, cfg));
  check('… whose button in the conversation goes to the provider, not to a key', providerError(err, cfg).fix === 'address', providerError(err, cfg));
  mock.state.requests.length = 0;
  err = await failure(ask(cfg));
  check('a command that prints the refused token again: nothing is sent twice', err?.status === 401 && one.runs() === 4 && sent().length === 1, sent());

  // --- Expiry ------------------------------------------------------------------------------------------------
  mock.state.apiKey = undefined;
  mock.state.requests.length = 0;
  const two = tool('two');
  two.print({ token: 'short-1', expiresAt: new Date(Date.now() + 30_000).toISOString() });
  const short = cfgOf({ keyCommand: two.command });
  await ask(short);
  two.print({ token: 'long-2', expires_in: 3600 });
  await ask(short);
  await ask(short);
  check('a token about to end is asked for again before the request, a fresh one is kept', two.runs() === 2 && sent().join() === 'short-1,long-2,long-2', sent());

  // --- Anthropic's own API, and headers of the entry ------------------------------------------------------------
  mock.state.requests.length = 0;
  const three = tool('three');
  three.print('ant-token-0123456789');
  const ant = cfgOf({ type: 'anthropic', baseURL: base, keyCommand: three.command });
  mock.state.replies.push({ text: 'ok' });
  await failure(P.makeClient(ant).native.messages.create({ model: 'm', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }));
  check("Anthropic's API gets it as its key", sent()[0] === 'ant-token-0123456789', mock.state.requests.map((x) => x.headers));

  // --- No key ------------------------------------------------------------------------------------------------
  mock.state.requests.length = 0;
  err = await failure(ask(cfgOf({ keyCommand: "echo 'Not signed in. Run co login. tok-first-0123456789' >&2; exit 3" })));
  let said = providerErrorMessage(err, cfg);
  check('a command that fails: its last line and what to do, scrubbed, and nothing is sent', said === 'The command that prints the key for Company failed with exit code 3: Not signed in. Run co login. …. Run it in a terminal to see why; it is keyCommand in your settings.json.' && !mock.state.requests.length, said);
  check('… in the conversation the same words, once', providerError(err, cfg).message === said && providerError(err, cfg).fix === 'address', providerError(err, cfg));
  err = await failure(P.makeClient(cfgOf({ type: 'anthropic', baseURL: base, keyCommand: 'true' })).native.messages.create({ model: 'm', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }));
  check("… in Anthropic's client too", /^The command that prints the key for Company printed nothing\./.test(providerErrorMessage(err, cfg)), providerErrorMessage(err, cfg));
  C.keyCommandTiming.limitMs = 300;
  const began = Date.now();
  said = (await P.testProvider(P.resolveProvider(cfgOf({ keyCommand: 'sleep 20 & sleep 20' })))).error;
  check('one that never ends is stopped, with what it started', /did not finish within/.test(said) && Date.now() - began < 5000, said);
  C.keyCommandTiming.limitMs = 60_000;
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  err = await failure(ask(cfgOf({ keyCommand: 'sleep 2; echo late-0123456789' }), stop.signal));
  check('Stop does not wait for the command', /abort/i.test(`${err?.name} ${err?.message}`), err?.message);

  // --- Who may name one, and what the window sees ------------------------------------------------------------
  const v = (scope) => validateProviderEntry('co', { type: 'openai', keyCommand: 'x "${HOME}"', apiKeyEnv: 'A_KEY' }, { scope, expand: (s) => s.replace('${HOME}', '/h') });
  check('your own file: taken as written, the shell fills in its variables', v('user').entry.keyCommand === 'x "${HOME}"');
  check('… and wins over a key set as well, with a line that says so', /both keyCommand and apiKeyEnv are set; keyCommand is used/.test(v('user').problems[0]?.message));
  check("a project's file may not name one", !('keyCommand' in v('project').entry) && v('project').problems.some((p) => p.key === 'providers.co.keyCommand' && /your own settings\.json/.test(p.message)), v('project').problems);
  const w = P.windowConfig(cfg, { 'providers.co': 'user' });
  const view = w.providerView.all.find((x) => x.name === 'co');
  check('the window: a key from a command, never the token or the command', view.key === 'set' && view.keyFrom === 'command' && !view.keyEditable && !view.keyTail && w.providers.co.keyCommand === P.KEY_MASK && !JSON.stringify(w).includes('tok-') && !JSON.stringify(w).includes(root + '/one'), view);
  check('no key can be typed or removed for it', JSON.stringify(keyPlace(cfg, 'co', {}, {})) === JSON.stringify({ from: 'command', save: null, remove: null }));

  // --- The command line --------------------------------------------------------------------------------------
  const silo = (...args) => {
    const env = { ...process.env, SILO_HARNESS_USER_DATA: path.join(root, 'data') };
    const x = require('node:child_process').spawnSync(process.execPath, [path.join(projectDir, 'bin/silo.js'), ...args], { encoding: 'utf8', env, cwd: root });
    return x.stdout + x.stderr;
  };
  silo('provider', 'add', 'co', '--type', 'openai-compatible', '--base-url', base, '--model', 'm', '--key-command', three.command, '--use');
  const file = JSON.parse(fs.readFileSync(path.join(process.env.SILO_HARNESS_CONFIG_DIR, 'settings.json'), 'utf8'));
  check('silo provider add --key-command writes it', file.providers.co.keyCommand === three.command, file);
  check('silo provider list and doctor: from a command, and neither runs it', /from a command/.test(silo('provider', 'list')) && /key +from a command/.test(silo('doctor')) && three.runs() === 1, silo('provider', 'list'));
  check('two places for one key are refused', /use one of --key-env, --key-stdin and --key-command/.test(silo('provider', 'add', 'x', '--type', 'openai', '--key-env', 'A', '--key-command', 'b')));

  mock.close();
  fs.rmSync(root, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
