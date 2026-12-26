// An organisation's file that changes while something is open: a run of the app, a `silo run` and a thread of `silo acp`
// go on under the new one from the next call and the next step on, with what they were started with kept.
// Run: npm run build && node test/managed-midrun.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, eventually } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const { testConfig } = require('./support/config.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-midrun-')));
const silo = path.join(root, 'bin', 'silo.js');
const config = path.join(tmp, 'config');
const cwd = path.join(tmp, 'project');
for (const d of [path.join(tmp, 'home'), config, cwd]) fs.mkdirSync(d, { recursive: true });
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.HOME = path.join(tmp, 'home');

let n = 0;
const call = (name, args) => ({ id: `c${++n}`, name, args });
const bash = (command) => call('bash', { command, description: 'Do it' });
const calls = (...toolCalls) => ({ content: '', toolCalls });
const made = (f) => fs.existsSync(path.join(cwd, f));

(async () => {
  const mock = await startMock();
  mock.state.fallback = { content: 'done' };
  const org = managed.place(root);
  /** A command that puts another file in the managed one's place: the administrator's tool, in the middle of a run */
  const becomes = (data) => {
    const next = path.join(tmp, `next-${++n}.json`);
    fs.writeFileSync(next, JSON.stringify(data));
    return bash(`install -m 644 '${next}' '${org.file}'`);
  };
  const service = { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' };
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: service }, maxTurns: 30 }));
  const chats = () => mock.state.requests.filter((q) => q.payload?.messages);
  const offered = (i = -1) => (chats().at(i)?.payload.tools ?? []).map((t) => t.function.name);
  const START = { audit: { off: false } };

  // ---------- 1. silo run ----------
  const env = org.env({ ...process.env, NODE_OPTIONS: '', SILO_HARNESS_USER_DATA: path.join(tmp, 'data') });
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
  const run = (...args) =>
    new Promise((resolve) => {
      mock.state.requests.length = 0;
      const child = spawn(process.execPath, [silo, 'run', '--json', ...args, 'go'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ code, err, ...(out.startsWith('{') ? JSON.parse(out) : { out }) }));
    });
  org.write(START);
  mock.state.replies = [calls(becomes({ permissions: { deny: ['Bash(touch:*)'] }, tools: { off: ['write_file'] } }), bash('touch r1')), calls(bash('touch r2'), call('write_file', { path: 'r3', content: 'x' })), { content: 'done' }];
  let r = await run('--mode', 'bypass');
  check('silo run: a deny rule holds for the next call already, and a tool that is off is not there', !made('r1') && !made('r2') && !made('r3') && r.reason === 'done', r);
  check('… and the model is not offered it from the next step on', offered(0).includes('write_file') && !offered().includes('write_file'), offered());

  org.write({ permissions: { deny: ['Bash(touch:*)'] } });
  mock.state.replies = [calls(bash('touch r4')), calls(becomes(START)), calls(bash('touch r5')), calls(bash('mkdir r6')), { content: 'done' }];
  r = await run('--mode', 'bypass', '--deny', 'Bash(mkdir:*)');
  check('… one that is taken away again holds no more, and what the run was started with stays', !made('r4') && made('r5') && !made('r6') && r.reason === 'done', r);

  org.write(START);
  mock.state.replies = [calls(becomes({ limits: { tokens: 1 } })), calls(bash('touch r7')), { content: 'done' }];
  r = await run('--mode', 'bypass', '--max-tokens', '5000000');
  check('… a limit ends it before the next step', !made('r7') && r.reason === 'max_spend' && chats().length === 1, r);

  org.write(START);
  mock.state.replies = [calls(becomes({ policy: { allowedModes: ['plan', 'ask'] } })), calls(bash('touch r8')), { content: 'done' }];
  r = await run('--mode', 'bypass');
  check('… and so does a mode that is gone', !made('r8') && r.refused?.length === 1, r);

  org.write(START);
  mock.state.replies = [calls(becomes({ policy: { managedRulesOnly: true }, permissions: { allow: ['Bash(mkdir:*)'] } })), calls(bash('touch r9'), bash('mkdir r10')), { content: 'done' }];
  r = await run('--mode', 'ask', '--allow', 'Bash(touch:*)', '--allow', 'Bash(install:*)');
  check('… and what the run itself allowed, where only the organisation allows', !made('r9') && made('r10') && r.refused?.length === 1, r);

  org.write(START);
  mock.state.replies = [calls(becomes({ policy: { use: { model: { deny: ['mock-*'] } } } })), { content: 'done' }];
  r = await run('--mode', 'bypass');
  check('… and a model that is not allowed any more is not asked again', !r.ok && /does not allow the model mock-model/.test(r.error) && chats().length === 1, r);

  // ---------- 2. A thread of an editor ----------
  org.write(START);
  {
    const child = spawn(process.execPath, [silo, 'acp', '--mode', 'bypass'], { cwd: tmp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const open = new Map();
    let rest = '';
    child.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const l of lines) {
        const m = JSON.parse(l);
        open.get(m.id)?.(m);
      }
    });
    let id = 0;
    const ask = (method, params) => new Promise((resolve) => (open.set(++id, resolve), child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)));
    await ask('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const [a, b] = [await ask('session/new', { cwd, mcpServers: [] }), await ask('session/new', { cwd, mcpServers: [] })].map((x) => x.result.sessionId);
    const say = async (sessionId, ...replies) => {
      mock.state.requests.length = 0;
      mock.state.replies = [...replies, { content: 'done' }];
      return ask('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }] });
    };
    await say(a, calls(bash('touch a1')));
    org.write({ permissions: { deny: ['Bash(touch:*)'] }, tools: { off: ['write_file'] } });
    await say(a, calls(bash('touch a2'), call('write_file', { path: 'a3', content: 'x' })));
    check('silo acp: a thread that is open goes on under the new file', made('a1') && !made('a2') && !made('a3') && !offered().includes('write_file'), [made('a1'), made('a2'), made('a3'), offered()]);
    await say(b, calls(bash('touch b1')));
    check('… and so does another of the same editor', !made('b1') && !offered(0).includes('write_file'));
    org.write(START);
    await say(b, calls(bash('touch b2')));
    check('… also when it allows more again, in the mode it was started in', made('b2'));
    child.stdin.end();
    await new Promise((resolve) => child.on('close', resolve));
  }

  // ---------- 3. A run of the app, whose settings are read again by config/setup.ts ----------
  {
    const { settingsLayer } = dist('config/settings.js');
    const { setupSettings } = dist('config/setup.js');
    const { createApp } = dist('app/app.js');
    const { ArtifactStore } = dist('outputs/index.js');
    console.warn = () => {};
    const stored = testConfig({ provider: 'acme', providers: { acme: service, other: { ...service, model: 'another' } }, workingDirectory: cwd, permissionMode: 'bypass', autoTitles: false, autoCompact: false, timingLog: false });
    // (no timing log: nothing waits for its last line, which would come back into a folder that goes)
    const app = createApp({ userData: path.join(tmp, 'app'), appRoot: root, loadConfig: () => settingsLayer.load(stored), saveConfig: () => {}, artifacts: new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(root, 'dist/renderer') }) });
    // (so seldom that only the run itself looks)
    const settings = setupSettings(app, { pollMs: 1_000_000 });
    const id = app.runtime.foregroundId();
    mock.state.requests.length = 0;
    mock.state.replies = [calls(becomes({ provider: 'other', permissions: { deny: ['Bash(touch:*)'] }, tools: { off: ['write_file'] } })), calls(bash('touch w1')), { content: 'done' }];
    app.runtime.send(id, 'go');
    await eventually(() => !app.runtime.running().length, 15000, 'the run to end');
    const models = chats().map((q) => q.payload.model);
    check('the app: the same, by the run itself', !made('w1') && !offered().includes('write_file'), offered());
    check('… which keeps the model it began with', models.every((m) => m === 'mock-model') && app.config().provider === 'other', [models, app.config().provider]);
    settings.dispose();
    await app.runQuit();
  }

  org.end();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  done();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
