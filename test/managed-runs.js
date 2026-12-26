// What an organisation allows, where runs start and models are asked (policy.why in runtime.ts and src/main/providers): no
// run while its file cannot be kept, a mode that is not allowed, and services and models, for a session, a sub-session's
// agent, Auto mode's check, voice, a mod's call and the lists. Two servers: what the forbidden one gets is a failure.
// Run: npm run build && node test/managed-runs.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, eventually } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { startMock } = require('./support/mock-model.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-runs-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
const { settingsLayer } = dist('config/settings.js');
const { createApp } = dist('app/app.js');
const { ArtifactStore } = dist('outputs/index.js');
const { policy, forgetPolicy } = dist('config/policy.js');
const providers = { ...dist('providers/index.js'), ...dist('providers/providers.js') };
const { classifierTarget } = dist('agent/classifier.js');
const { completeOnce } = dist('mods/model.js');
const { ollamaChat, ollamaComplete } = dist('providers/ollama.js');
const { setupProviders } = dist('providers/setup.js');
console.warn = () => {};

const failed = async (fn) => {
  try {
    await fn();
    return '';
  } catch (err) {
    return err.message;
  }
};

(async () => {
  const [good, bad] = [await startMock(), await startMock()];
  const at = (m) => `http://127.0.0.1:${m.port}/v1`;
  const org = managed.place(root);
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const cfg = (more = {}) =>
    testConfig({
      provider: 'good',
      ollama: { baseURL: at(bad), model: 'qwen3:8b' },
      providers: { good: { type: 'openai-compatible', baseURL: at(good), model: 'fine' }, bad: { type: 'openai-compatible', baseURL: at(bad), model: 'fine' }, claude: { type: 'anthropic', apiKey: 'sk-ant-1', model: 'claude-opus-4-8' } },
      workingDirectory: project, permissionMode: 'ask', autoTitles: false, autoCompact: false, ...more,
    });
  let app;
  let events = [];
  const open = (c) => {
    app = createApp({ userData: path.join(tmp, 'data'), appRoot: root, loadConfig: () => settingsLayer.load(c), saveConfig: () => {}, artifacts: new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(root, 'dist/renderer') }) });
    events = [];
    app.events.on((_id, ev) => events.push(ev));
    return app;
  };
  const errors = () => events.filter((e) => e.type === 'error').map((e) => e.message);
  const say = async (text) => {
    const sent = app.runtime.send(app.runtime.foregroundId(), text);
    if (sent.ok) await eventually(() => !app.runtime.running().length, 15000, 'the run to end');
    return sent;
  };
  const uses = (use, more = {}) => org.write({ ...more, policy: { use } });

  // ---------- Runs ----------
  open(cfg());
  org.write('{');
  forgetPolicy();
  let sent = await say('hello');
  check('a file that cannot be read: no run starts, and the reason is what send says', !sent.ok && sent.reason === 'managed' && /^No run can start: .*managed-settings\.json.* is not valid JSON/.test(sent.error), sent);
  check('… and no model is asked by any other way', !!(await failed(() => providers.makeClient(app.config()))) && !good.state.requests.length);
  org.clear();
  sent = await say('hello');
  check('with the file gone it runs', sent.ok && !errors().length && good.state.requests.length > 0, errors());

  // ---------- A copy that is too old ----------
  {
    org.write({ policy: { minimumVersion: '99.0.0' } });
    good.state.requests.length = bad.state.requests.length = 0;
    const c = app.config();
    const on = providers.resolveProvider({ ...c, provider: 'good' });
    const jobs = {
      'the test of a service': async () => {
        const t = await providers.testProvider(on);
        if (!t.ok) throw new Error(t.error);
      },
      'its list of models': () => providers.listModels({ ...on, models: [] }),
      'a title': () => dist('agent/titles.js').generateTitle({ ...c, provider: 'good' }, 'A title for: hello'),
      'a commit message': () => dist('agent/commit-message.js').writeCommitMessage({ ...c, provider: 'good' }, 'one change'),
      voice: () => providers.transcribe({ ...c, voice: { provider: 'good' } }, new Uint8Array(50)),
      'a mod’s call': () => completeOnce({ ...c, provider: 'good' }, [{ role: 'user', content: 'x' }], 10, new AbortController().signal, () => {}),
      'Ollama': () => ollamaComplete({ baseURL: at(bad), model: 'fine', messages: [], options: {} }),
      'a client that is there already': () => providers.clientFor({ ...on, error: undefined, refused: undefined }),
    };
    for (const [what, job] of Object.entries(jobs)) {
      const e = await failed(job);
      check(`too old a copy: ${what} asks no model`, /asks for Silo Harness 99\.0\.0 or newer/.test(e), e);
    }
    check('… and no server was asked', !good.state.requests.length && !bad.state.requests.length);
    org.clear();
  }

  // ---------- Modes ----------
  app = open(cfg({ permissionMode: 'bypass' }));
  await say('first');
  org.write({ policy: { allowedModes: ['plan', 'ask', 'acceptEdits'] } });
  check('a session that is open drops to the nearest stricter mode at once', app.configFor(app.runtime.foregroundId()).permissionMode === 'acceptEdits');
  check('… and its config stays one object from step to step', app.configFor(app.runtime.foregroundId()) === app.configFor(app.runtime.foregroundId()));
  await say('second');
  check('… and says so when it goes on', errors().includes('Your organisation does not allow Bypass mode. It allows Plan, Ask and Accept edits. This session goes on in Accept edits.'), errors());
  await say('third');
  check('… once', errors().filter((e) => /does not allow Bypass/.test(e)).length === 1);
  open(cfg({ permissionMode: 'bypass' }));
  app.runtime.setForeground(app.store.all().find((s) => s.messages.length).id);
  await say('again');
  check('a stored session, after a start of the app: the same', app.config().permissionMode === 'acceptEdits' && errors().some((e) => /goes on in Accept edits/.test(e)), errors());
  app.runtime.create({ foreground: true });
  await say('new');
  check('a new session has nothing to be told', errors().filter((e) => /goes on in/.test(e)).length === 1);

  await say('again');
  check('… nor at its second message, the first of them came after the change', errors().filter((e) => /goes on in/.test(e)).length === 1, errors());
  open(cfg({ permissionMode: 'bypass' }));
  app.updateConfig((c) => ({ ...c, permissionMode: 'ask' }));
  app.runtime.setForeground(app.store.all().find((s) => s.messages.length).id);
  await say('chosen');
  check('… nor one whose mode you chose since', !errors().some((e) => /goes on in/.test(e)), errors());

  // What changes the mode in passing: a plan that is approved, and "for this session" on an edit
  const call = (name, args) => ({ content: '', toolCalls: [{ id: `c-${name}`, name, args }] });
  org.write({ policy: { allowedModes: ['plan', 'ask'] } });
  open(cfg({ permissionMode: 'plan' }));
  good.state.replies.push(call('submit_plan', { title: 'P', markdown: '1. Do it.' }), { content: 'There.' });
  await say('plan it');
  const here = app.runtime.foregroundId();
  const plan = () => Object.values(app.runtime.get(here).plans ?? {})[0];
  let no = await failed(() => app.runtime.respondPlan(here, plan().id, 'build-acceptEdits'));
  check('a plan is not built in a mode that is not allowed, and it stays open', /does not allow Accept edits mode/.test(no) && plan().status === 'proposed', [no, plan()]);
  no = await failed(() => app.runtime.respondPlan(here, plan().id, 'build-ask'));
  await eventually(() => !app.runtime.running().length, 15000, 'the build to end');
  check('… in one that is, it is', !no && plan().status === 'approved' && app.configFor(here).permissionMode === 'ask', no);
  good.state.replies.push(call('write_file', { path: 'a.txt', content: 'a' }), { content: 'Done.' });
  app.runtime.send(here, 'write');
  await eventually(() => events.some((e) => e.type === 'approval_request'), 15000, 'the card');
  const card = events.find((e) => e.type === 'approval_request');
  check('an edit: no "for this session" where that mode is not allowed, and why', card.alwaysLabel === '' && /does not allow Accept edits mode/.test(card.once), card);
  app.runtime.respondApproval(card.id, true, true, 'session');
  await eventually(() => !app.runtime.running().length, 15000, 'the run to end');
  check('… an answer that says so anyway changes no mode', app.runtime.get(here).mode === 'ask' && fs.existsSync(path.join(project, 'a.txt')));

  // A session has a mode of its own, and starts others in one (docs/agents.md)
  no = await failed(() => app.runtime.setMode(here, 'auto'));
  check('a session is not given a mode that is not allowed', /does not allow Auto mode/.test(no) && app.runtime.get(here).mode === 'ask', no);
  app.store.setMode(app.runtime.get(here), 'auto');
  const inList = app.runtime.list().find((s) => s.id === here);
  check('one that has it from before works in the nearest stricter, and every list says that one', app.configFor(here).permissionMode === 'ask' && inList.mode === 'ask' && app.windowConfig().sessionMode === 'ask', [inList.mode, app.windowConfig().sessionMode]);
  check('… and keeps its own for the day it is allowed again', app.runtime.get(here).mode === 'auto');
  const { workerMode, needsWord, modeLine } = require(path.join(root, 'dist/main/subagents/mode.js'));
  let works = workerMode(app, here, { call: 'bypass' });
  check('a sub-session is asked for in a mode that is not allowed: the card names the one it gets', works.mode === 'ask' && !needsWord(works) && /^Mode: Ask\./.test(modeLine(works)), works);
  works = workerMode(app, here, { file: { mode: 'auto', source: 'user' } });
  check('… and so with an agent’s own file', works.mode === 'ask' && !works.looserBy, works);
  open(cfg({ subagents: { mode: 'auto' } }));
  works = workerMode(app, app.runtime.foregroundId());
  check('… and with your setting for sub-sessions', works.mode === 'ask' && works.usual === 'ask', works);
  org.clear();

  // ---------- Services and models ----------
  good.state.requests.length = bad.state.requests.length = 0;
  uses({ provider: { allow: [`127.0.0.1:${good.port}`, 'api.anthropic.com'] }, model: { deny: ['*haiku*', 'secret*'] } });
  open(cfg({ provider: 'bad' }));
  await say('hello');
  check('a service that is not allowed is not asked, and the session says why', errors().some((e) => e.includes('Your organisation does not allow a model service at 127.0.0.1.')) && !bad.state.requests.length, errors());
  open(cfg());
  await say('hello');
  check('one that is allowed runs', !errors().length && good.state.requests.length === 1, errors());
  const c = app.config();
  const by = (name, model) => providers.resolveProvider(model ? providers.withModel(c, name, model) : c, name);
  check('a model that is not allowed is refused by its id', by('good', 'secret-1').error === 'Your organisation does not allow the model secret-1.', by('good', 'secret-1').error);
  const ways = {
    'the client': () => providers.clientFor(by('bad')),
    'the list of models': () => providers.listModels(by('bad')),
    'Ollama’s list': () => providers.listOllamaModels(at(bad)),
    'Ollama’s chat': () => ollamaChat({ baseURL: at(bad), model: 'fine', messages: [], tools: [], think: 'auto', numCtx: 4096, onText() {}, turn: 0 }),
    'one question to Ollama': () => ollamaComplete({ baseURL: at(bad), model: 'fine', messages: [], options: {} }),
    'a mod’s call': () => completeOnce(providers.withModel(c, 'bad', 'fine'), [{ role: 'user', content: 'x' }], 10, new AbortController().signal, () => {}),
    'voice': () => providers.transcribe({ ...c, voice: { provider: 'bad' } }, new Uint8Array(50)),
  };
  for (const [what, fn] of Object.entries(ways)) {
    const e = await failed(fn);
    check(`${what} refuses the service`, /Your organisation does not allow a model service at/.test(e), e);
  }
  const test = await providers.testProvider(by('bad'));
  const cat = await providers.providerCatalog(by('bad'));
  check('its test and its catalog say so', !test.ok && /does not allow/.test(test.error) && !cat.listed && /does not allow/.test(cat.error), [test, cat]);
  await providers.modelCapabilities({ ...c, provider: 'ollama' });
  check('the forbidden server never got a request', bad.state.requests.length === 0, bad.state.requests.map((r) => r.url));
  good.state.models = ['fine', 'secret-2', 'old-haiku'];
  const listed = await providers.providerCatalog(by('good'));
  check('a list says which of its models are not allowed', listed.models.length === 3 && Object.keys(listed.refused).sort().join() === 'old-haiku,secret-2' && /does not allow the model secret-2/.test(listed.refused['secret-2']), listed);
  check('what the window gets of a provider says it too', /does not allow/.test(providers.providerView(by('bad')).refused) && !providers.providerView(by('good')).refused);

  // ---------- The ones that choose a model themselves ----------
  const base = { provider: 'good', model: 'fine' };
  const agent = (wish) => providers.agentModel(c, base, wish);
  let a = await agent({ model: 'good:secret-9', own: true });
  check('an agent whose file asks for a model that is not allowed runs on the session’s, and says so', a.model.model === 'fine' && /your organisation does not allow good:secret-9/.test(a.note), a);
  a = await agent({ picked: 'bad:fine' });
  check('… and one picked in Settings on such a service', a.model.provider === 'good' && /your organisation does not allow bad:fine/.test(a.note), a);
  a = await agent({ model: 'good:other', own: true });
  check('… while an allowed one is used', a.model.model === 'other' && !a.note, a);
  const claude = { ...c, provider: 'claude' };
  check('Auto mode’s check stays on the session’s model when the faster one is not allowed', classifierTarget(claude, 'claude-haiku-4-5').cfg.providers.claude.model === 'claude-opus-4-8');
  check('… and has none when its own is not: then it asks', classifierTarget({ ...c, autoMode: { ...c.autoMode, model: 'bad:fine' } }) === null);

  // The small jobs, each with a model of its own (`models`), and what they fall back to
  {
    const jobs = {
      title: (on) => dist('agent/titles.js').generateTitle(on, 'A title for: hello'),
      commit: (on) => dist('agent/commit-message.js').writeCommitMessage(on, 'one change'),
      report: (on) => dist('subagents/summary.js').writeMergeReport(on, 'A job', 'fork', [{ role: 'user', content: 'hello' }]),
      goal: (on) => dist('agent/goal-check.js').checkGoal(on, { condition: 'it works' }, { checks: 0 }, [{ role: 'user', content: 'hello' }], new AbortController().signal, () => {}),
      compaction: (on) => providers.askFor(on, 'compaction', (use) => providers.askText(use, [{ role: 'user', content: 'Sum it up' }], { maxTokens: 50, tries: 1 })),
    };
    for (const [job, run] of Object.entries(jobs)) {
      for (const [what, spec] of [['service', 'bad:fine'], ['model', 'good:secret-1']]) {
        const n = good.state.requests.length;
        good.state.replies.push({ nonStream: true, content: job === 'goal' ? '{"decision":"met","reason":""}' : 'Done here' });
        const e = await failed(() => run({ ...c, provider: 'good', models: { [job]: spec } }));
        const got = good.state.requests.slice(n).map((r) => r.payload.model);
        check(`${job}: a ${what} that is not allowed is not asked, the session’s does it`, !e && got.join() === 'fine' && bad.state.requests.length === 0, [e, got]);
      }
      const n = good.state.requests.length;
      const e = await failed(() => run({ ...c, provider: 'bad', models: {} }));
      check(`${job}: … and when that is not allowed either, nobody is`, !!e && good.state.requests.length === n && bad.state.requests.length === 0, e);
    }
    const lines = providers.modelProblems({ ...c, models: { title: 'bad:fine', goal: 'good:secret-1', commit: 'good:fine' } });
    check('Settings says so of each', lines.length === 2 && lines.every((l) => /^Your organisation does not allow [^.]*(\d+\.){0,3}[^.]*\. The session's model is used\.$/.test(l.message)), lines);
  }

  // ---------- Adding and choosing ----------
  const off = setupProviders(app);
  const rpc = (m, ...args) => failed(() => app.invokeRpc(m, args));
  check('a service cannot be added', /does not allow a model service at/.test(await rpc('providers.add', { type: 'openai-compatible', name: 'more', baseURL: at(bad) })));
  check('… nor put in use', /does not allow a model service at/.test(await rpc('providers.use', 'bad')) && app.config().provider === 'good');
  check('… nor chosen for a session, nor a model', /model service/.test(await rpc('sessions.setModel', app.runtime.foregroundId(), 'bad', 'fine')) && /the model secret-1/.test(await rpc('sessions.setModel', app.runtime.foregroundId(), 'good', 'secret-1')) && /the model secret-1/.test(await rpc('providers.setModel', 'good', 'secret-1')));
  off?.();

  // ---------- A limit in dollars, and the prices it is counted with ----------
  {
    good.state.replies.length = 0;
    const known = 'claude-sonnet-4-5';
    const on = (model, more = {}) => cfg({ providers: { good: { type: 'openai-compatible', baseURL: at(good), model } }, ...more });
    const asks = async (c, file) => {
      org.write(file);
      open(c);
      good.state.requests.length = 0;
      await say('hello');
      return { requests: good.state.requests.filter((q) => q.payload?.messages).length, prices: app.config().prices, errors: errors() };
    };
    const free = { input: 0, output: 0 };
    let r = await asks(on('fine', { prices: { fine: free } }), {});
    check('nobody limits it: a price of your own is what counts', r.requests === 1 && r.prices.fine.input === 0, r);
    r = await asks(on('fine', { prices: { fine: free } }), { limits: { usd: 1 } });
    check('a limit in dollars of the organisation’s: a price only you set is none, and a model without one is not asked', !r.requests && /the price of fine is not known, so it is not asked\. Ask whoever looks after this .*"prices" in the managed settings/.test(r.errors[0]), r);
    r = await asks(on('fine', { prices: { fine: free } }), { limits: { usd: 1, tokens: 5_000_000 } });
    check('… but where they limit the tokens too, which hold for any', r.requests === 1, r);
    r = await asks(on('fine', { prices: { fine: free } }), { limits: { usd: 1 }, prices: { fine: { input: 2, output: 2 } } });
    check('… and with a price of theirs, which is the one that counts', r.requests === 1 && r.prices.fine.input === 2, r);
    r = await asks(on(known, { prices: { [known]: free } }), { limits: { usd: 1 } });
    check('of a model with a known price yours counts where it is no lower', r.requests === 1 && r.prices[known].input === 3 && r.prices[known].output === 15 && r.prices[known].cacheRead === 0.3, r);
    r = await asks(on(known, { prices: { [known]: { input: 9, output: 1 } } }), { limits: { usd: 1 } });
    check('… number by number', r.prices[known].input === 9 && r.prices[known].output === 15, r);
    org.write({ limits: { usd: 1 } });
    const c3 = app.config();
    const by3 = (name, model) => providers.resolveProvider(providers.withModel(c3, name, model), name).refused;
    check('Ollama and Claude’s own service are asked as before', !by3('ollama', 'qwen3:8b') && !providers.resolveProvider({ ...c3, providers: { claude: { type: 'anthropic', apiKey: 'sk-ant-1', model: 'claude-opus-4-8' } } }, 'claude').refused);
    check('… and a ChatGPT plan, whose calls have no price', !providers.resolveProvider({ ...c3, providers: { plan: { type: 'chatgpt', model: 'gpt-6-sol' } } }, 'plan').refused);
    const mend = await failed(() => completeOnce(providers.withModel(c3, 'good', 'other'), [{ role: 'user', content: 'x' }], 10, new AbortController().signal, () => {}));
    check('a mod’s call neither, nor anything else that asks a model', /the price of other is not known/.test(mend), mend);
    // At a limit: who set it says who can raise it
    const ls = (n) => ({ content: '', toolCalls: [{ id: `l${n}`, name: 'list_directory', args: { path: '.' } }], usage: { prompt_tokens: 5000, completion_tokens: 0 } });
    const ends = async (file, own) => {
      good.state.replies.push(ls(1));
      await asks(on('fine', own), file);
      good.state.replies.length = 0;
      return [...errors(), ...events.filter((e) => e.type === 'run_end').map((e) => e.message)].filter(Boolean).join(' ');
    };
    const ASK = /sk whoever looks after this (Mac|computer) to raise it: your organisation sets it\.$/;
    let text = await ends({}, { limits: { tokens: 1000 } });
    check('your own spending limit: where to raise it', /Write again to go on, or raise "limits" in settings\.json\.$/.test(text), text);
    text = await ends({ limits: { tokens: 1000 } });
    check('theirs: whom to ask', /Write again to go on, or a/.test(text) && ASK.test(text) && !/settings\.json/.test(text), text);
    text = await ends({}, { maxTurns: 1 });
    check('your own turn limit', text === 'Stopped at the tool turn limit. Raise it in Settings.', text);
    text = await ends({ maxTurns: 1 });
    check('theirs', /^Stopped at the tool turn limit\. A/.test(text) && ASK.test(text), text);
  }

  // ---------- A provider of theirs ----------
  org.write({ provider: 'org', providers: { org: { type: 'openai-compatible', baseURL: at(good), model: 'fine', apiKey: 'org-secret-key-1' } }, policy: { use: { provider: { allow: ['localhost'] } } } });
  open(cfg({ provider: 'bad' }));
  await say('hello');
  check('a service they set up is the one in use', app.config().provider === 'org' && !errors().length && good.state.requests.at(-1).headers.authorization === 'Bearer org-secret-key-1', errors());
  const off2 = setupProviders(app);
  const said = [await rpc('providers.use', 'good'), await rpc('providers.remove', 'org'), await rpc('providers.setKey', 'org', 'mine')];
  check('… and cannot be changed, removed or given another key here', said.every((e) => /[Yy]our organisation/.test(e)) && app.config().provider === 'org', said);
  check('… and its key is theirs in the window', app.windowConfig().providerView.all.find((p) => p.name === 'org').keyFrom === 'managed' && !JSON.stringify(app.windowConfig()).includes('org-secret-key-1'));
  off2?.();
  check('nothing reached the forbidden server but what was allowed', bad.state.requests.length === 0);

  // ---------- A key from a command ----------
  const mark = path.join(tmp, 'command-ran');
  const prints = (key) => `echo ran >> '${mark}'; echo ${key}`;
  const ran = () => (fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').trim().split('\n').length : 0);
  const withCommand = cfg({ provider: 'mine', providers: { mine: { type: 'openai-compatible', baseURL: at(good), model: 'fine', keyCommand: prints('my-token') } } });
  org.write({ policy: { features: { keyCommand: false } } });
  open(withCommand);
  await say('hello');
  check('keys from a command turned off: the session says why, and the command does not run', errors().some((e) => e.includes('Your organisation has turned off keys from a command.')) && !ran(), errors());
  const mineNow = providers.resolveProvider(app.config());
  const asked = good.state.requests.length;
  const tried = await providers.testProvider({ ...mineNow, error: undefined });
  const listed2 = await providers.providerCatalog({ ...mineNow, error: undefined });
  const sent2 = await failed(() => providers.clientFor(mineNow).models.list({ maxRetries: 0 }));
  check('… nor for a test, a list of models or a client that is there already', /turned off keys from a command/.test(tried.error) && /turned off keys from a command/.test(listed2.error) && /turned off keys from a command/.test(sent2) && !ran() && good.state.requests.length === asked, [tried, listed2, sent2]);
  check('… and the window has the reason', /turned off keys from a command/.test(app.windowConfig().providerView.all.find((p) => p.name === 'mine').refused));
  org.write({ provider: 'org', providers: { org: { type: 'openai-compatible', baseURL: at(good), model: 'fine', keyCommand: prints('org-token') } }, policy: { features: { keyCommand: false } } });
  open(withCommand);
  await say('hello');
  check('a command of the organisation’s own runs', !errors().length && ran() === 1 && good.state.requests.at(-1).headers.authorization === 'Bearer org-token', errors());
  const theirs = app.config().providers.org.keyCommand;
  org.write({ providers: { org: { type: 'openai-compatible', baseURL: at(good), model: 'fine', keyCommand: theirs } }, policy: { features: { keyCommand: false } } });
  open(cfg({ provider: 'mine', providers: { mine: { type: 'openai-compatible', baseURL: at(bad), model: 'fine', keyCommand: theirs } } }));
  const [badBefore, ranBefore] = [bad.state.requests.length, ran()];
  await say('hello');
  check('… but gives its key to no other address, whoever writes the same command there', errors().some((e) => e.includes('Your organisation has turned off keys from a command.')) && bad.state.requests.length === badBefore && ran() === ranBefore, errors());

  org.end();
  good.server?.close?.();
  bad.server?.close?.();
  good.close?.();
  bad.close?.();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
