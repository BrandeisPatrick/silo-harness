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

  // ---------- Limits ----------
  const asks = /ask whoever looks after this (Mac|computer) to raise it: your organisation sets it/;
  const tool = (n) => ({ content: '', toolCalls: [{ id: `t${n}`, name: 'bash', args: { command: `echo ${n}` } }] });
  org.write({ limits: { tokens: 1000 } });
  mock.state.replies = [{ ...tool(1), usage: { prompt_tokens: 5000, completion_tokens: 0 } }];
  r = await run(['go on and on']);
  check('at the organisation’s spending limit: whom to ask, and no option that is refused', r.code === 4 && /spending limit \(1,000 tokens\)/.test(r.err) && asks.test(r.err) && !/--max/.test(r.err), r);
  org.write({ maxTurns: 1 });
  mock.state.replies = [tool(1), tool(2), tool(3)];
  r = await run(['go on and on']);
  check('… and at its turn limit', r.code === 3 && /turn limit \(1\)/.test(r.err) && asks.test(r.err) && !/--max/.test(r.err), r);
  org.write({ limits: { usd: 5 } });
  mock.state.replies = [{ ...tool(1), usage: { prompt_tokens: 5000, completion_tokens: 0 } }];
  org.write({ limits: { usd: 5 }, prices: { 'mock-model': { input: 1, output: 1 } } });
  r = await run(['--max-tokens', '1000', 'go on and on']);
  check('a limit of your own beside it: how you raise that', r.code === 4 && /raise it with --max-usd or --max-tokens/.test(r.err) && !asks.test(r.err), r);
  mock.state.replies = [];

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

  // ---------- --agent, and the sessions a run starts ----------
  const agentFile = (name, front, body = 'You look at code.') => {
    const file = path.join(config, 'agents', `${name}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `---\nname: ${name}\ndescription: d\n${front}---\n${body}\n`);
  };
  const models = () => [...new Set(mock.state.requests.map((q) => q.payload.model).filter(Boolean))].join();
  const start = (r) => JSON.parse(r.out.trim().split('\n')[0]);
  const notices = (r) => r.out.trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'notice').map((e) => e.text).join('\n');
  agentFile('planner', 'mode: plan\n');
  agentFile('careful', 'mode: ask\n');
  agentFile('big', 'model: acme:big-model\n');
  org.clear();
  r = await run(['--stream', '--mode', 'acceptEdits', '--agent', 'careful', 'look']);
  check('nothing managed: the agent has the mode of its file', r.code === 0 && start(r).mode === 'ask', r);
  org.write({ policy: { allowedModes: ['ask', 'acceptEdits'] } });
  r = await run(['--stream', '--agent', 'planner', 'look']);
  check('--agent whose file asks for Plan, which is closed: it runs in a mode there is, and says so', r.code === 0 && start(r).mode === 'ask' && /does not allow Plan mode\. It allows Ask and Accept edits\. This run goes on in Ask\./.test(notices(r)), r);
  r = await run(['--show-prompt', '--agent', 'planner']);
  check('… and its prompt can be shown', r.code === 0 && r.out.includes('You look at code.') && r.asked === 0, r);
  org.write({ policy: { allowedModes: ['plan', 'acceptEdits'] } });
  r = await run(['--stream', '--mode', 'acceptEdits', '--agent', 'careful', 'look']);
  check('… for Ask, which is closed: the nearest stricter one', r.code === 0 && start(r).mode === 'plan', r);
  org.write({ policy: { use: { model: { deny: ['big-*'] } } } });
  r = await run(['--stream', '--agent', 'big', 'look']);
  check('… for a model that is not allowed: it runs on the one of the run, and says so', r.code === 0 && models() === 'mock-model' && /your organisation does not allow acme:big-model/.test(notices(r)), [models(), r]);
  mock.state.replies = [{ content: '', toolCalls: [{ id: 's1', name: 'session_spawn', args: { title: 'Look', prompt: 'Look at it.', agent: 'big' } }] }, { content: 'started' }];
  r = await run(['--stream', '--mode', 'bypass', 'start one']);
  check('a session the run starts has the same lists', r.code === 0 && models() === 'mock-model' && mock.state.requests.some((q) => ['Look at it.', 'You look at code.'].every((t) => JSON.stringify(q.payload).includes(t))), [models(), r]);
  org.write({ policy: { allowedModes: ['ask', 'acceptEdits'] } });
  agentFile('loose', 'mode: bypass\n');
  mock.state.replies = [{ content: '', toolCalls: [{ id: 's1', name: 'session_spawn', args: { title: 'Make', prompt: 'Make it.', agent: 'loose' } }] }, { content: '', when: (p) => JSON.stringify(p.messages).includes('Make it.'), toolCalls: [{ id: 's2', name: 'bash', args: { command: 'mkdir by-loose' } }] }, { content: 'started' }];
  r = await run(['--mode', 'acceptEdits', 'start one']);
  check('… and no looser mode than there is', r.code === 0 && !fs.existsSync(path.join(cwd, 'by-loose')), r);
  org.write({ agentsOff: ['big'] });
  r = await run(['--agent', 'big', 'look']);
  check('an agent the organisation turned off', r.code === 5 && /--agent: your organisation has turned off the agent big/i.test(r.err) && r.asked === 0, r);

  // What a run would refuse, its prompt does too
  for (const [what, data, args, says] of [
    ['no run may start', '{', [], /No run can start/],
    ['the mode is closed', { policy: { allowedModes: ['acceptEdits'] } }, [], /does not allow Ask mode/],
    ['the service is not allowed', { policy: { use: { provider: { deny: ['127.0.0.1'] } } } }, [], /does not allow a model service/],
    ['the model is not allowed', { policy: { use: { model: { deny: ['mock-*'] } } } }, [], /does not allow the model mock-model/],
    ['the agent is turned off', { agentsOff: ['big'] }, [], /turned off the agent big/],
  ]) {
    org.write(data);
    r = await run(['--show-prompt', '--agent', 'big', ...args]);
    check(`--show-prompt --agent, ${what}: refused as the run is`, r.code === 5 && says.test(r.err) && !r.out && r.asked === 0, r);
  }

  // ---------- --flow ----------
  const flow = (name, body) => {
    fs.mkdirSync(path.join(config, 'flows'), { recursive: true });
    fs.writeFileSync(path.join(config, 'flows', `${name}.md`), `---\nname: ${name}\ndescription: d\n---\n${body}\n`);
  };
  const SIGNED = '## Write\nWrite it.\n\n## Look\n- person: you\nGood?\n\n## Send\nSend it.';
  flow('signed', SIGNED);
  flow('large', '## Write\n- model: acme:big-model\nWrite it.');
  const finish = { content: '', toolCalls: [{ id: 'f1', name: 'finish_step', args: { outcome: 'done', result: 'Written.' } }] };
  org.write({ policy: { features: { flows: false } } });
  r = await run(['--flow', 'signed']);
  check('flows are turned off: --flow starts none', r.code === 5 && /turned off flows/.test(r.err) && r.asked === 0, r);
  org.write({ policy: { use: { model: { deny: ['big-*'] } } } });
  r = await run(['--flow', 'large']);
  check('… nor one with a step on a model that is not allowed', r.code === 5 && /"Write" cannot start\. Your organisation does not allow the model big-model/.test(r.err) && r.asked === 0, r);
  org.clear();
  mock.state.replies = [finish];
  r = await run(['--flow', 'signed', '--mode', 'bypass', '--json']);
  const waits = JSON.parse(r.out).run;
  check('a run that waits for a signature', !!waits && JSON.parse(r.out).state === 'waiting', r);
  org.write({ policy: { features: { flows: false } } });
  r = await run(['--resume', waits, '--approve']);
  check('… is not signed while flows are off', r.code === 5 && /turned off flows/.test(r.err) && r.asked === 0, r);
  org.write({ policy: { allowedModes: ['plan', 'ask'] } });
  r = await run(['--resume', waits, '--approve', '--mode', 'bypass']);
  check('… nor in a mode that is named and not allowed', r.code === 5 && /does not allow Bypass mode/.test(r.err) && r.asked === 0, r);
  mock.state.replies = [finish];
  r = await run(['--resume', waits, '--approve', '--stream']);
  check('… in the one it was in, which is closed now, it goes on in a stricter one and says so', r.code === 0 && start(r).mode === 'ask' && /does not allow Bypass mode\. .*This run goes on in Ask\./.test(notices(r)), r);

  // ---------- silo acp ----------
  async function editor(args, use) {
    const child = spawn(process.execPath, [silo, 'acp', ...args], { cwd: tmp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const said = [];
    /** What the editor is asked: a sub-session may start, and nobody answers the rest */
    const cards = [];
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
        else if (m.method) {
          cards.push(JSON.stringify(m.params));
          // The first choice is this once
          if (cards.at(-1).includes('session_spawn')) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'selected', optionId: m.params.options[0].optionId } } })}\n`);
        }
        else open.get(m.id)?.(m);
      }
    });
    const ask = (method, params) => new Promise((resolve) => (open.set(++n, resolve), child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`)));
    await ask('initialize', { protocolVersion: 1, clientCapabilities: {} });
    await use(ask, () => said.map((u) => u.content?.text ?? '').join('\n'), cards);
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
  org.write({ policy: { use: { model: { deny: ['big-*'] } }, allowedModes: ['ask', 'acceptEdits'] } });
  await editor(['--mode', 'acceptEdits'], async (ask, said, cards) => {
    const a = await ask('session/new', { cwd, mcpServers: [] });
    for (const m of [mock, second]) m.state.requests.length = 0;
    const sub = (agent, title) => ({ content: '', toolCalls: [{ id: `s-${agent}`, name: 'session_spawn', args: { title, prompt: `${title} it.`, agent } }] });
    mock.state.replies = [sub('big', 'Look'), sub('loose', 'Make'), { content: '', when: (p) => JSON.stringify(p.messages).includes('Make it.') && !JSON.stringify(p.messages).includes('s-loose'), toolCalls: [{ id: 's2', name: 'bash', args: { command: 'mkdir by-panel' } }] }, { content: 'started' }];
    void ask('session/prompt', { sessionId: a.result.sessionId, prompt: [{ type: 'text', text: 'start them' }] });
    const asks = await eventually(() => cards.some((c) => c.includes('mkdir by-panel')), 15_000);
    const agents = mock.state.requests.filter((q) => JSON.stringify(q.payload).includes('You look at code.')).length;
    check('the sessions a panel starts have the same lists, and no looser mode', !!asks && agents > 1 && models() === 'mock-model' && !fs.existsSync(path.join(cwd, 'by-panel')), [agents, models(), cards, said()]);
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
