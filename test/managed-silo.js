// An organisation's settings outside the window, started as a script or an editor starts them: `silo run` says what is not
// allowed and exits with 5, and asks no model; `silo acp` says it in the editor's panel, and a session is in a mode there
// is. Run: npm run build && node test/managed-silo.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, eventually } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-cli-')));
const silo = path.join(root, 'bin', 'silo.js');
const config = path.join(tmp, 'config');
const cwd = path.join(tmp, 'project');
fs.mkdirSync(path.join(tmp, 'home'), { recursive: true });
fs.mkdirSync(config);
fs.mkdirSync(cwd);

(async () => {
  const [mock, second] = [await startMock(), await startMock()];
  const org = managed.place(root);
  const env = org.env({ ...process.env, NODE_OPTIONS: '', SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: path.join(tmp, 'data'), HOME: path.join(tmp, 'home') });
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
  const service = (m) => ({ type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${m.port}/v1`, model: 'mock-model' });
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: service(mock), other: service(second), printed: { ...service(second), keyCommand: `touch '${path.join(cwd, 'printed')}'; echo key` } }, permissions: { allow: ['Bash(touch:*)'] } }));

  // ---------- silo run ----------
  const run = (args) =>
    new Promise((resolve) => {
      for (const m of [mock, second]) m.state.requests.length = 0;
      const child = spawn(process.execPath, [silo, 'run', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const r = { out: '', err: '' };
      child.stdout.on('data', (d) => (r.out += d));
      child.stderr.on('data', (d) => (r.err += d));
      child.on('close', (code) => resolve({ code, ...r, asked: mock.state.requests.length + second.state.requests.length }));
    });
  mock.state.fallback = { content: 'hello' };
  let r = await run(['say hello']);
  check('no managed file: it runs', r.code === 0 && r.asked > 0, r);

  org.write('{ "policy": ');
  r = await run(['say hello']);
  check('a file that cannot be read: exit code 5, the file and the reason, and no model is asked', r.code === 5 && r.err.includes(org.file) && /No run can start/.test(r.err) && r.asked === 0, r);
  org.write({ policy: { minimumVersion: '999.0.0' } });
  r = await run(['say hello']);
  check('too old a copy', r.code === 5 && /999\.0\.0 or newer/.test(r.err) && r.asked === 0, r);

  org.write({ policy: { allowedModes: ['plan', 'acceptEdits'] } });
  r = await run(['say hello']);
  check('the mode it would have by itself is not allowed', r.code === 5 && /does not allow Ask mode\. It allows Plan and Accept edits/.test(r.err) && r.asked === 0, r);
  r = await run(['--mode', 'bypass', 'say hello']);
  check('… nor one that is named', r.code === 5 && /does not allow Bypass mode/.test(r.err), r);
  r = await run(['--mode', 'acceptEdits', 'say hello']);
  check('… one that is allowed runs', r.code === 0 && r.asked > 0, r);

  org.write({ policy: { managedRulesOnly: true } });
  r = await run(['--allow', 'Bash(touch:*)', 'say hello']);
  check('--allow where only the organisation’s rules count', r.code === 5 && /Only your organisation's allow rules count/.test(r.err) && r.asked === 0, r);
  mock.state.replies = [{ content: '', toolCalls: [{ id: 'c1', name: 'bash', args: { command: 'touch mine' } }] }, { content: 'done' }];
  r = await run(['--json', 'make a file']);
  check('… and your own rule lets nothing run', !fs.existsSync(path.join(cwd, 'mine')) && JSON.parse(r.out).refused.length === 1, r);

  // Your hook that answers in place of the card
  const settings = path.join(config, 'settings.json');
  const own = fs.readFileSync(settings, 'utf8');
  const yes = `printf '%s' '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}'`;
  fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(own), hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: yes }] }] } }));
  const makes = async (name) => {
    mock.state.replies = [{ content: '', toolCalls: [{ id: 'c1', name: 'bash', args: { command: `touch ${name}; mkdir ${name}-dir` } }] }, { content: 'done' }];
    const out = await run(['--json', 'make it']);
    return { made: fs.existsSync(path.join(cwd, `${name}-dir`)), out };
  };
  org.clear();
  let m = await makes('by-hook');
  check('your hook lets a command run that no rule allows', m.made, m.out);
  org.write({ policy: { managedRulesOnly: true } });
  m = await makes('not-by-hook');
  check('… not where only the organisation’s rules count', !m.made && JSON.parse(m.out.out).refused.length === 1, m.out);
  org.write({ policy: { use: { hook: { allow: ['/opt/acme/*'] } } } });
  m = await makes('not-listed');
  check('… nor when the hook is not on its list, which is said', !m.made && /does not allow this hook/.test(m.out.err), m.out);
  fs.writeFileSync(settings, own);

  org.write({ policy: { use: { provider: { allow: [`localhost:${second.port}`] }, model: { deny: ['bad-*'] } } } });
  r = await run(['say hello']);
  check('a service that is not allowed', r.code === 5 && /does not allow a model service at 127\.0\.0\.1/.test(r.err) && r.asked === 0, r);
  r = await run(['--provider', 'other', '--model', 'bad-one', 'say hello']);
  check('… a model that is not', r.code === 5 && /does not allow the model bad-one/.test(r.err) && r.asked === 0, r);
  r = await run(['--provider', 'other', 'say hello']);
  check('… and one that is', r.code === 0 && r.asked > 0, r);

  org.write({ limits: { usd: 5 }, policy: { features: { keyCommand: false } } });
  r = await run(['--provider', 'printed', 'say hello']);
  check('a key from a command, turned off: the command does not run', r.code === 5 && /turned off keys from a command/.test(r.err) && r.asked === 0 && !fs.existsSync(path.join(cwd, 'printed')), r);
  r = await run(['--max-usd', '50', 'say hello']);
  check('a spending limit of theirs is not raised', r.code === 5 && /--max-usd: your organisation sets this/.test(r.err) && r.asked === 0, r);

  org.write({ provider: 'acme', maxTurns: 3 });
  r = await run(['--provider', 'other', 'say hello']);
  check('an option that asks for something else than the organisation sets', r.code === 5 && /--provider: your organisation sets this/.test(r.err) && r.asked === 0, r);
  r = await run(['--max-turns', '9', 'say hello']);
  check('… for each of them', r.code === 5 && /--max-turns: your organisation sets this/.test(r.err), r);
  r = await run(['--provider', 'acme', '--max-turns', '3', 'say hello']);
  check('… the same is no other', r.code === 0, r);
  r = await run(['--mode', 'nonsense', 'say hello']);
  check('wrong usage is still 2', r.code === 2, r);

  // ---------- silo acp ----------
  async function editor(args, use) {
    const child = spawn(process.execPath, [silo, 'acp', ...args], { cwd: tmp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const said = [];
    const open = new Map();
    let rest = '';
    let n = 0;
    child.stderr.resume();
    child.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const l of lines) {
        const m = JSON.parse(l);
        if (m.method === 'session/update') said.push(m.params.update);
        else open.get(m.id)?.(m);
      }
    });
    const ask = (method, params) => new Promise((resolve) => (open.set(++n, resolve), child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`)));
    await ask('initialize', { protocolVersion: 1, clientCapabilities: {} });
    await use(ask, () => said.map((u) => u.content?.text ?? '').join('\n'));
    child.stdin.end();
    await new Promise((resolve) => child.on('close', resolve));
  }
  org.write('[]');
  await editor([], async (ask) => {
    const a = await ask('session/new', { cwd, mcpServers: [] });
    check('the editor is told why no session starts, and not to sign in', a.error?.code === -32603 && /No run can start/.test(a.error.message) && a.error.message.includes(org.file), a);
  });
  org.write({ policy: { use: { provider: { deny: ['127.0.0.1'] } } } });
  await editor([], async (ask) => {
    const a = await ask('session/new', { cwd, mcpServers: [] });
    check('… that the service is not allowed', a.error?.code === -32603 && /does not allow a model service at 127\.0\.0\.1/.test(a.error.message), a);
  });
  org.write({ policy: { allowedModes: ['plan', 'ask'] } });
  await editor(['--mode', 'bypass'], async (ask, said) => {
    const a = await ask('session/new', { cwd, mcpServers: [] });
    check('a session has a mode that is allowed, and offers no other', a.result?.modes.currentModeId === 'ask' && JSON.stringify(a.result.modes.availableModes.map((m) => m.id).sort()) === '["ask","plan"]', a.result?.modes ?? a);
    await ask('session/prompt', { sessionId: a.result.sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await eventually(() => /does not allow Bypass mode/.test(said()), 5000, 'the notice');
    check('… and says so', /does not allow Bypass mode\. It allows Plan and Ask\. This session goes on in Ask\./.test(said()), said());
    org.write('{');
    const b = await ask('session/prompt', { sessionId: a.result.sessionId, prompt: [{ type: 'text', text: 'again' }] });
    check('a file that breaks in the middle ends it there', /No run can start/.test(b.error?.message), b);
  });

  org.end();
  mock.close?.();
  second.close?.();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
  setTimeout(() => process.exit(), 500).unref();
})();
