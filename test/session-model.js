// A model per session (src/main/providers/session-model.ts), in a real App against the mock model: a session keeps
// what its first reply came from, a choice is one session's, what a fork, a sub-session, a worktree session and a
// scheduled one start with, "Use for new sessions", /effort, a provider that is gone, what the window, the phone page
// and mods are told, and that all of it survives a restart and a rebuild from the history log.
// Run: npm run build && node test/session-model.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { createApp } = dist('app/app.js');
const { setupProviders } = dist('providers/setup.js');
const { setupSubagents } = dist('subagents/setup.js');
const { createHistory } = dist('history/service.js');
const { ArtifactStore } = dist('outputs/artifacts.js');
const { sessionConfig, modelOf } = dist('providers/session-model.js');
const { classifierTarget } = dist('agent/classifier.js');
const { publicConfig } = dist('mods/public-config.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-session-model-'));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');

(async () => {
  const mock = await startMock();
  const { state } = mock;
  state.summary = '## Result\nDONE';
  const url = `http://127.0.0.1:${mock.port}/v1`;
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const claude = { type: 'anthropic', baseURL: url, apiKey: 'sk-mock-0123456789', model: 'claude-haiku-5-5', effort: 'low' };
  const gw = { type: 'openai-compatible', label: 'Example gateway', baseURL: url, model: 'gw-one' };
  const base = testConfig({
    provider: 'gw', providers: { claude, gw }, portkey: { baseURL: url, apiKey: '', model: '' },
    workingDirectory: project, permissionMode: 'bypass', maxTurns: 8, autoTitles: false, autoCompact: false, thinking: 'off',
  });

  // ---------- 1. The config of one session ----------
  check('1: no model of its own: the very same config', sessionConfig(base, undefined) === base);
  const own = sessionConfig(base, { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' });
  check('1: its own provider, model and effort', same(modelOf(own), { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' }), modelOf(own));
  check("1: the app's config and the other providers are as they were", base.provider === 'gw' && base.providers.claude.model === 'claude-haiku-5-5' && own.providers.gw === base.providers.gw);
  check("1: no effort of its own is the model's default, not the app's effort", modelOf(sessionConfig(base, { provider: 'claude', model: 'claude-haiku-5-5' })).effort === undefined);
  check('1: the built-in providers too', modelOf(sessionConfig(base, { provider: 'ollama', model: 'qwen3:8b' })).model === 'qwen3:8b' && modelOf(sessionConfig(base, { provider: 'portkey', model: '@x/y' })).model === '@x/y');
  const gone = sessionConfig(base, { provider: 'was-here', model: 'm' });
  check('1: a provider that is gone is not swapped for another', gone.provider === 'was-here' && modelOf(gone).provider === 'was-here');
  {
    const label = (cfg) => classifierTarget(cfg)?.label;
    const checked = { ...base, autoMode: { ...base.autoMode, model: 'gw-check' } };
    check("1: Auto mode's check, a model id of the app's provider, stays with that provider", label(sessionConfig(checked, { provider: 'claude', model: 'claude-opus-5-5' })) === 'Example gateway · gw-check' && label(checked) === 'Example gateway · gw-check', label(sessionConfig(checked, { provider: 'claude', model: 'claude-opus-5-5' })));
    const named = { ...base, autoMode: { ...base.autoMode, model: 'claude:claude-haiku-5-5' } };
    check('1: … and "<provider>:<model>" is left as it is', sessionConfig(named, { provider: 'gw', model: 'gw-two' }).autoMode.model === 'claude:claude-haiku-5-5');
  }

  // ---------- 2. In the app ----------
  let cfg = base;
  const userData = path.join(tmp, 'data');
  const open = () => {
    const app = createApp({ userData, appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c), artifacts: new ArtifactStore({ root: path.join(userData, 'artifacts'), rendererDir: path.join(projectDir, 'dist/renderer') }) });
    const sent = [];
    app.setWindow({ isDestroyed: () => false, webContents: { send: (channel, name, payload) => channel === 'rpc:push' && sent.push({ name, payload }) } });
    setupProviders(app, { pathOf: async () => '' });
    setupSubagents(app, { retryMs: 20 });
    const history = createHistory(app, { noticeDelayMs: 5 });
    return { app, sent, history, rt: app.runtime };
  };
  let { app, sent, history, rt } = open();
  const rpc = (m, ...a) => app.invokeRpc(m, a);
  const idle = () => waitFor(() => rt.running().length === 0, 15000, 'every session to finish');
  const modelIn = (id) => app.store.get(id).model;
  /** The model of each request since the last call, in order (the wire's names) */
  const asked = () => state.requests.splice(0).filter((r) => r.payload?.stream).map((r) => r.payload.model);
  const say = async (id, text) => (rt.send(id, text), await idle(), asked());
  const fresh = () => rt.create({ foreground: true }).id;
  /** What the pills under the chat bar show */
  const pills = () => {
    const v = app.windowConfig().providerView;
    const p = v.session ?? v.active;
    return `${p.name} ${p.model} ${p.effort?.chosen ?? '-'}`;
  };

  const A = rt.foregroundId();
  check("2: a new session has no model of its own, and shows the app's", !modelIn(A) && !app.windowConfig().providerView.session && pills() === 'gw gw-one -', pills());
  await rpc('providers.setModel', 'gw', 'gw-two');
  check("2: before its first reply it follows the app's model", same(await say(A, 'Hello'), ['gw-two']) && app.configFor(A).provider === 'gw');
  check('2: after it, it has what answered', same(modelIn(A), { provider: 'gw', model: 'gw-two' }), modelIn(A));
  await rpc('providers.use', 'claude');
  check("2: another provider for new sessions: this one stays where it was", same(await say(A, 'And again'), ['gw-two']) && pills() === 'gw gw-two -', pills());

  const B = fresh();
  check('2: a new one starts with the new provider, its model and effort', pills() === 'claude claude-haiku-5-5 low', pills());
  state.requests.length = 0;
  rt.send(B, 'Hello');
  await idle();
  const first = state.requests.find((r) => r.url.startsWith('/v1/messages'));
  check('2: … and runs on it', first?.payload.model === 'claude-haiku-5-5' && first.payload.output_config?.effort === 'low' && same(modelIn(B), { provider: 'claude', model: 'claude-haiku-5-5', effort: 'low' }), modelIn(B));
  asked();

  // Side by side: both run at once, each on its own
  rt.send(A, 'One');
  rt.send(B, 'Two');
  await idle();
  check('2: two sessions running at once, each on its own model', same(asked().sort(), ['claude-haiku-5-5', 'gw-two']));

  // ---------- 3. Choosing under the chat bar ----------
  const pushed = () => sent.splice(0).filter((x) => x.name === 'config:changed');
  sent.length = 0;
  await rpc('sessions.setModel', B, 'claude', 'claude-opus-5-5');
  check("3: a choice is the session's alone", same(modelIn(B), { provider: 'claude', model: 'claude-opus-5-5', effort: 'low' }) && app.config().providers.claude.model === 'claude-haiku-5-5' && same(modelIn(A), { provider: 'gw', model: 'gw-two' }));
  const told = pushed();
  check('3: the window is told, with the choice apart from the app\'s', told.length === 1 && told[0].payload.providerView.session.model === 'claude-opus-5-5' && told[0].payload.providerView.active.model === 'claude-haiku-5-5' && told[0].payload.providers.claude.model === 'claude-haiku-5-5', told.length);
  check('3: … and never the key', !JSON.stringify(told).includes('sk-mock-0123456789'));
  await rpc('sessions.setModel', A, 'gw', 'gw-three');
  check('3: a session that is not on screen: nothing for the window', pushed().length === 0 && modelIn(A).model === 'gw-three');
  check('3: the next message has the choice', same(await say(B, 'Three'), ['claude-opus-5-5']));
  app.showSession(A);
  check('3: switching sessions: the pills follow', pills() === 'gw gw-three -' && pushed().at(-1)?.payload.providerView.session.model === 'gw-three', pills());
  await rpc('sessions.setModel', A, 'claude', '');
  check('3: another provider: its own model and effort to start with', pills() === 'claude claude-haiku-5-5 low', pills());
  await rpc('sessions.setModel', A, 'gw', 'gw-three');
  check('3: … which do not stay with the next one', same(modelIn(A), { provider: 'gw', model: 'gw-three' }), modelIn(A));
  const bad = await rpc('sessions.setModel', A, 'nobody', 'm').then(() => '', (e) => e.message);
  check('3: an unknown provider is refused', /no provider named "nobody"/.test(bad) && modelIn(A).provider === 'gw', bad);
  check('3: … and an unknown session', /No conversation/.test(await rpc('sessions.setModel', 'zzz', 'gw', 'm').then(() => '', (e) => e.message)));

  // During a run: what it began with, then the choice
  state.replies.push({ content: 'Slow.', delayMs: 400 });
  rt.send(A, 'Four');
  await waitFor(() => state.requests.length > 0, 5000, 'the call');
  await rpc('sessions.setModel', A, 'gw', 'gw-four');
  await idle();
  check('3: a choice during a run: that run ends on its model, the next message has the choice', same(asked(), ['gw-three']) && same(await say(A, 'Five'), ['gw-four']));

  // ---------- 4. Effort ----------
  app.showSession(B);
  const effort = (args) => rpc('commands.run', 'effort', args);
  check('4: /effort shows the effort of the session on screen', /Effort: Low\./.test((await effort('')).notice));
  check('4: /effort high sets it there alone', /High/.test((await effort('high')).notice) && modelIn(B).effort === 'high' && app.config().providers.claude.effort === 'low');
  await rpc('sessions.setEffort', B, 'max');
  check('4: the pill does the same', pills() === 'claude claude-opus-5-5 max', pills());
  await effort('default');
  check("4: default: the model's own, whatever the app's is", modelIn(B).effort === undefined && pills() === 'claude claude-opus-5-5 -' && app.config().providers.claude.effort === 'low', pills());
  check('4: a level that does not exist is refused', /Choose low/.test(await rpc('sessions.setEffort', B, 'huge').then(() => '', (e) => e.message)));
  const C = fresh();
  await rpc('sessions.setEffort', C, 'high');
  check('4: chosen before the first message: the session has its model from then on', same(modelIn(C), { provider: 'claude', model: 'claude-haiku-5-5', effort: 'high' }), modelIn(C));

  // ---------- 5. Sessions that come from another ----------
  app.showSession(B);
  await rpc('sessions.setEffort', B, 'xhigh');
  const own5 = { provider: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' };
  const fork = app.store.fork(B);
  check("5: a fork has its source's model, as its own copy", same(fork.model, own5) && fork.model !== modelIn(B));
  asked();
  await rpc('commands.run', 'spawn', 'Reply with the word PONG');
  await idle();
  const child = app.store.all().find((s) => s.parentId === B);
  check("5: a sub-session starts with its parent's", same(child.model, own5) && asked()[0] === 'claude-opus-5-5', child.model);
  const D = rt.create({ foreground: false, origin: 'schedule', title: 'Nightly' }).id;
  check("5: a scheduled session starts with the app's", same(await say(D, 'Go'), ['claude-haiku-5-5']));
  state.requests.length = 0;
  await rpc('sessions.setModel', B, 'gw', 'gw-merge');
  const merged = await rpc('sessions.merge', B, child.id).catch((e) => ({ ok: false, error: e.message }));
  await rpc('sessions.setModel', B, own5.provider, own5.model);
  await rpc('sessions.setEffort', B, own5.effort);
  const report = state.requests.find((r) => /merge report/.test(JSON.stringify(r.payload.messages ?? '')));
  check('5: a merge report is written by the model of the session it goes into', !!report && report.payload.model === 'gw-merge', { merged, models: state.requests.map((r) => r.payload.model) });

  // ---------- 6. Use for new sessions ----------
  app.showSession(B);
  await rpc('sessions.useForNew', B);
  const c6 = app.config();
  check('6: the app has the provider, model and effort of this session', c6.provider === 'claude' && c6.providers.claude.model === 'claude-opus-5-5' && c6.providers.claude.effort === 'xhigh', c6.providers.claude);
  check('6: … the key and the rest of the entry as they were', c6.providers.claude.apiKey === claude.apiKey && c6.providers.claude.baseURL === url);
  const E = fresh();
  check('6: a new session starts with it, the others keep theirs', !modelIn(E) && pills() === 'claude claude-opus-5-5 xhigh' && modelIn(A).model === 'gw-four' && modelIn(D).model === 'claude-haiku-5-5', pills());
  app.showSession(A);
  await rpc('sessions.useForNew', A);
  check('6: from a session on another provider: that provider too', app.config().provider === 'gw' && app.config().providers.gw.model === 'gw-four' && app.config().providers.claude.model === 'claude-opus-5-5');
  // Nothing chosen in the app yet: the first choice is the app's too, or every new session would ask for one
  app.updateConfig((c) => ({ ...c, providers: { ...c.providers, gw: { ...c.providers.gw, model: '' } } }));
  const F = fresh();
  await rpc('sessions.setModel', F, 'gw', 'gw-first');
  check('6: the first model ever chosen is what new sessions start with', app.config().providers.gw.model === 'gw-first' && modelIn(F).model === 'gw-first');

  // ---------- 7. What reads the model elsewhere ----------
  app.showSession(B);
  check("7: a mod reads the model of the session on screen", publicConfig(app.configFor(rt.foregroundId())).model === 'claude-opus-5-5' && publicConfig(app.config()).model === 'gw-first');
  check('7: the list of sessions has it (the phone page shows it)', same(rt.list().find((m) => m.id === B).model, own5));
  const meter = [];
  const off = app.events.on((id, ev) => ev.type === 'context' && meter.push([id, ev.info?.limit ?? ev.limit]));
  await rpc('sessions.setModel', B, 'claude', 'claude-haiku-4-5');
  off();
  check('7: the context meter counts again after a choice', meter.length === 1 && meter[0][0] === B, meter);
  await rpc('sessions.setModel', B, 'claude', 'claude-opus-5-5');

  // ---------- 8. A provider that is gone ----------
  const G = fresh();
  await rpc('sessions.setModel', G, 'claude', 'claude-haiku-5-5');
  await say(G, 'Hello');
  await rpc('providers.remove', 'claude');
  const errors = [];
  const stop = app.events.on((id, ev) => id === G && ev.type === 'error' && errors.push(ev.message));
  const after = await say(G, 'Still there?');
  stop();
  check('8: its sessions say so, and nothing is sent to another service', after.length === 0 && errors.some((m) => /no provider named "claude"/.test(m)), { after, errors });
  check('8: the window is told why', /no provider named "claude"/.test(app.windowConfig().providerView.session.error ?? ''), app.windowConfig().providerView.session);
  await rpc('sessions.setModel', G, 'gw', 'gw-first');
  check('8: another model, and it goes on', same(await say(G, 'And now?'), ['gw-first']));

  // ---------- 9. After a restart ----------
  const want = Object.fromEntries([A, B, D, G].map((id) => [id, modelIn(id)]));
  // A's file is lost: its log has the messages and the model
  history.dispose();
  fs.rmSync(path.join(userData, 'sessions', `${A}.json`));
  ({ app, sent, history, rt } = open());
  await waitFor(() => app.store.get(A), 5000, 'the lost session').catch(() => {});
  const kept = Object.fromEntries([A, B, D, G].map((id) => [id, app.store.get(id)?.model]));
  check('9: every session has its model again, the one rebuilt from its log too', same(kept, want), { kept, want });
  check('9: a session from before this change follows the app, then keeps what answers next', await (async () => {
    const old = rt.create({ foreground: true }).id;
    await say(old, 'Hello');
    delete app.store.get(old).model;
    app.updateConfig((c) => ({ ...c, providers: { ...c.providers, gw: { ...c.providers.gw, model: 'gw-later' } } }));
    return same(await say(old, 'Again'), ['gw-later']) && modelIn(old).model === 'gw-later';
  })());

  history.dispose();
  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
