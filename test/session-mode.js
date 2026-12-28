// A permission mode per session (Session.mode, laid over the config in SessionRuntime.configFor), in a real App against
// the mock model: a session without one follows the app's; one that was given one decides by it alone, for its cards,
// tools, prompt, hooks and goal; an answer on a card or a plan changes the session that asked; what the window, the
// phone page and mods are told; "Use for new sessions"; what a scheduled run and a dream start in; and that it survives
// a fork, a restart and a rebuild from the history log.
// Run: npm run build && node test/session-mode.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-session-mode-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
const { createApp } = dist('app/app.js');
const { settingsLayer } = dist('config/settings.js');
const { setupProviders } = dist('providers/setup.js');
const { acceptFromWindow } = dist('providers/providers.js');
const { createHistory } = dist('history/service.js');
const { setupSchedules } = dist('schedules/setup.js');
const { setupDreaming } = dist('dreaming/setup.js');
const { setupGoal } = dist('agent/setup.js');
const { publicConfig } = dist('mods/public-config.js');
const { Api } = dist('remote/api.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, same, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const userData = path.join(tmp, 'data');
  let cfg = testConfig({
    provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test-key-not-secret', model: 'mock', contextWindow: 100000 },
    workingDirectory: project, permissionMode: 'ask', maxTurns: 8, autoTitles: false, autoCompact: false,
  });
  let clock = Date.now();
  const fired = [];
  const open = () => {
    const app = createApp({ userData, appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
    const sent = [];
    app.setWindow({ isDestroyed: () => false, webContents: { send: (channel, name, payload) => channel === 'rpc:push' && sent.push({ name, payload }) } });
    // Hooks that only note the mode they are told
    app.provide('hooks', { has: (event) => event === 'PostToolUse', fire: async (_event, ctx) => (fired.push([ctx.sessionId, ctx.permissionMode]), { ran: 1, context: [], notices: [] }) });
    setupProviders(app, { pathOf: async () => '' });
    setupGoal(app);
    const history = createHistory(app, { noticeDelayMs: 5 });
    return { app, rt: app.runtime, sent, history };
  };
  let { app, rt, sent, history } = open();
  const rpc = (m, ...a) => app.invokeRpc(m, a);
  const refused = (p) => p.then(() => '', (e) => e.message);
  const idle = () => waitFor(() => rt.running().length === 0, 15000, 'every session to finish');
  const mode = (id) => rt.configFor(id).permissionMode;
  const own = (id) => app.store.get(id).mode;
  const fresh = (opts = {}) => rt.create({ foreground: false, ...opts }).id;
  let n = 0;
  const call = (name, args) => ({ toolCalls: [{ id: `c${++n}`, name, args }] });
  const events = [];
  const watch = () => app.events.on((id, ev) => events.push([id, ev]));
  watch();
  const cardsOf = (id) => events.filter(([sid, ev]) => sid === id && ev.type === 'approval_request').map(([, ev]) => ev);
  const cardOf = (id) => waitFor(() => cardsOf(id).at(-1), 5000, 'a card');
  const resultsOf = (id) => app.store.get(id).messages.filter((m) => m.role === 'tool').map((m) => m.content);
  /** One run of a session, its replies in order; the last one is plain */
  const say = async (id, text, ...replies) => {
    events.length = 0;
    state.requests.length = 0;
    state.replies.push(...replies, { content: 'Done.' });
    const r = rt.send(id, text);
    if (!r.ok) throw new Error(r.error);
    await idle();
  };
  const offered = () => (state.requests[0].payload.tools ?? []).map((t) => t.function.name);
  /** What the chat bar shows (src/renderer/bars/modes.ts modeOf) */
  const chip = () => app.windowConfig().sessionMode ?? app.windowConfig().permissionMode;

  // ---------- 1. No mode of its own: the app's, whatever it is ----------
  const A = rt.foregroundId();
  const B = fresh();
  check("1: a new session has none, and works in the app's", !own(A) && mode(A) === 'ask' && rt.configFor(A) === app.config() && chip() === 'ask');
  app.updateConfig({ permissionMode: 'acceptEdits' });
  check('1: … also when that changes', mode(A) === 'acceptEdits' && mode(B) === 'acceptEdits');
  app.updateConfig({ permissionMode: 'ask' });

  // ---------- 2. One of its own ----------
  sent.length = 0;
  await rpc('sessions.setMode', A, 'bypass');
  const pushed = sent.filter((x) => x.name === 'config:changed');
  check('2: it is that session\'s alone', mode(A) === 'bypass' && mode(B) === 'ask' && app.config().permissionMode === 'ask' && !own(B));
  check('2: the window is told', pushed.length === 1 && pushed[0].payload.sessionMode === 'bypass' && pushed[0].payload.permissionMode === 'ask' && chip() === 'bypass', pushed.length);
  await rpc('sessions.setMode', B, 'plan');
  check('2: … and hears nothing of a session that is not on screen', sent.filter((x) => x.name === 'config:changed').length === 1 && chip() === 'bypass');
  app.showSession(B);
  check('2: another session comes on screen: its mode', chip() === 'plan' && sent.at(-1).payload.sessionMode === 'plan', sent.at(-1).payload.sessionMode);
  // (as app/setup.ts config:set does it: the window sends its whole copy back with the one field it changes)
  app.updateConfig((c) => ({ ...c, ...acceptFromWindow(c, { ...app.windowConfig(), theme: 'dark' }) }));
  check("2: the window's copy sent back makes it nobody else's", app.config().theme === 'dark' && app.config().permissionMode === 'ask' && !('sessionMode' in cfg), app.config().permissionMode);
  check('2: a mode there is not, and a session there is not', /no permission mode "yolo"/.test(await refused(rpc('sessions.setMode', A, 'yolo'))) && mode(A) === 'bypass' && /No conversation/.test(await refused(rpc('sessions.setMode', 'zzz', 'plan'))));

  // ---------- 3. What a session does follows its own ----------
  const command = 'touch made.txt';
  await say(A, 'Make it', call('bash', { command }));
  check('3: in Bypass a command runs with no card', !cardsOf(A).length && fs.existsSync(path.join(project, 'made.txt')));
  check('3: … and its hooks are told of Bypass', same(fired.splice(0), [[A, 'bypass']]), fired);
  await say(B, 'Make it', call('bash', { command: 'touch planned.txt' }), call('read_file', { path: 'made.txt' }));
  check('3: beside it, in Plan mode, one that changes something is refused', !fs.existsSync(path.join(project, 'planned.txt')) && /plan mode/i.test(resultsOf(B)[0]), resultsOf(B)[0]);
  check('3: … the tools and the prompt are those of Plan mode', offered().includes('submit_plan') && !offered().includes('write_file') && JSON.stringify(state.requests[0].payload.messages).includes('PLAN MODE: '), offered());
  check('3: … and its hooks are told of Plan', fired.length > 0 && fired.splice(0).every(([id, m]) => id === B && m === 'plan'));
  const C = fresh();
  {
    // Both at once: C asks, A does not
    events.length = 0;
    state.replies.push({ ...call('bash', { command: 'touch from-c.txt' }), when: (p) => JSON.stringify(p.messages).includes('I am C') }, { ...call('bash', { command: 'touch from-a.txt' }), when: (p) => JSON.stringify(p.messages).includes('I am A') }, { content: 'Done.' }, { content: 'Done.' });
    rt.send(C, 'I am C');
    rt.send(A, 'I am A');
    const card = await cardOf(C);
    await waitFor(() => !rt.isRunning(A), 8000, 'A to finish');
    check('3: two at work at once: one asks, the other does not', card.mode === 'ask' && !cardsOf(A).length && fs.existsSync(path.join(project, 'from-a.txt')) && !fs.existsSync(path.join(project, 'from-c.txt')));
    // The mode changes while its card waits and the run goes on
    rt.respondApproval(card.id, true);
    await idle();
  }
  {
    // A switch in the middle of a run counts from the next step on
    events.length = 0;
    state.replies.push(call('bash', { command: 'touch one.txt' }), call('bash', { command: 'touch two.txt' }), { content: 'Done.' });
    rt.send(C, 'Two of them');
    const card = await cardOf(C);
    rt.setMode(C, 'bypass');
    rt.respondApproval(card.id, true);
    await idle();
    check('3: a switch during a run counts from its next step on', cardsOf(C).length === 1 && fs.existsSync(path.join(project, 'two.txt')) && mode(B) === 'plan', cardsOf(C).length);
  }
  {
    // A goal is not checked in Plan mode; the app's mode is Ask all along
    const G = fresh();
    rt.setMode(G, 'plan');
    rt.setForeground(G);
    await say(G, (await rpc('commands.run', 'goal', 'it works')).send);
    check("3: a goal waits in its own session's Plan mode", app.store.get(G).goal?.waiting === 'plan', app.store.get(G).goal);
  }

  // ---------- 4. An answer changes the session that asked ----------
  {
    const D = fresh();
    app.showSession(A);
    events.length = 0;
    state.replies.push(call('write_file', { path: 'd1.txt', content: 'x\n' }), call('write_file', { path: 'd2.txt', content: 'x\n' }), { content: 'Done.' });
    rt.send(D, 'Two files');
    const card = await cardOf(D);
    rt.respondApproval(card.id, true, true, 'session');
    await idle();
    check('4: "Allow edits for this session" is one session\'s Accept edits', own(D) === 'acceptEdits' && cardsOf(D).length === 1 && fs.existsSync(path.join(project, 'd2.txt')) && app.config().permissionMode === 'ask' && mode(A) === 'bypass', own(D));
    await say(B, 'Plan it', call('submit_plan', { title: 'P', plan: '1. Do it' }));
    const plan = Object.values(app.store.get(B).plans).at(-1);
    state.replies.splice(0);
    state.replies.push({ content: 'Built.' });
    rt.respondPlan(B, plan.id, 'build-acceptEdits');
    await idle();
    check('4: … and a plan is built in the mode chosen for it, in its session alone', own(B) === 'acceptEdits' && app.config().permissionMode === 'ask' && mode(A) === 'bypass', own(B));
  }

  // ---------- 5. Who else is told ----------
  {
    const state = new Api(app, { sessionsMoved: () => {}, mark: () => 0 }).state();
    check("5: the phone page: each session's own, and the app's for the others", state.permissionMode === 'ask' && state.sessions.find((s) => s.id === A).mode === 'bypass' && state.sessions.find((s) => s.id === B).mode === 'acceptEdits');
    check('5: a mod reads the mode of the session on screen', publicConfig(app.configFor(rt.foregroundId()), app.store.get(A)).permissionMode === 'bypass');
  }

  // ---------- 6. Without the user: the app's, not that of the session on screen ----------
  {
    app.showSession(A);
    let tick;
    const schedules = setupSchedules(app, { now: () => clock, setInterval: (fn) => (tick = fn), clearInterval: () => {} });
    const s = schedules.create({ name: 'Nightly', prompt: 'Look around', when: { kind: 'every', minutes: 60 } }, 'user');
    state.replies.push(call('bash', { command: 'touch scheduled.txt' }), { content: 'Done.' });
    events.length = 0;
    clock += 61 * 60_000;
    tick();
    const id = await waitFor(() => schedules.get(s.id).lastSessionId, 5000, 'the scheduled run');
    const card = await cardOf(id);
    check("6: a schedule that starts while a session in Bypass is on screen works in the app's mode", chip() === 'bypass' && card.mode === 'ask' && !own(id) && !fs.existsSync(path.join(project, 'scheduled.txt')), [chip(), card.mode]);
    rt.respondApproval(card.id, false);
    await idle();
    const dreams = setupDreaming(app, { now: () => clock, startDelayMs: 0, setInterval: () => 0, clearInterval: () => {}, notify: () => {} });
    state.replies.push({ content: 'Nothing to propose.' });
    dreams.start('manual');
    await idle();
    const dream = dreams.state().dreams[0];
    check('6: … and so does a dream', dream && !own(dream.sessionId) && mode(dream.sessionId) === 'ask', dream);
  }

  // ---------- 7. Use for new sessions ----------
  {
    const W = fresh();
    events.length = 0;
    state.replies.push(call('bash', { command: 'touch w1.txt' }), call('bash', { command: 'touch w2.txt' }), { content: 'Done.' });
    rt.send(W, 'Work');
    const card = await cardOf(W);
    await rpc('sessions.useModeForNew', A);
    check('7: new sessions start in it', app.config().permissionMode === 'bypass' && mode(fresh()) === 'bypass' && cfg.permissionMode === 'bypass');
    check('7: one at work keeps the mode it runs in', own(W) === 'ask' && mode(W) === 'ask');
    rt.respondApproval(card.id, true);
    const next = await waitFor(() => cardsOf(W)[1], 5000, 'the second card');
    check('7: … and goes on asking', next.mode === 'ask' && !fs.existsSync(path.join(project, 'w2.txt')));
    rt.respondApproval(next.id, false);
    await idle();
    check('7: the others keep theirs', mode(B) === 'acceptEdits' && mode(A) === 'bypass');

    // Where your settings.json sets it, it is set there
    const file = settingsLayer.userFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ permissionMode: 'plan', theme: 'dark' }));
    app.updateConfig((c) => settingsLayer.recompute(c));
    check('7: (a settings.json that sets it)', app.config().permissionMode === 'plan');
    await rpc('sessions.useModeForNew', B);
    check('7: … in the settings.json that sets it', JSON.parse(fs.readFileSync(file, 'utf8')).permissionMode === 'acceptEdits' && app.config().permissionMode === 'acceptEdits', fs.readFileSync(file, 'utf8'));
    fs.rmSync(file);
    app.updateConfig((c) => ({ ...settingsLayer.recompute(c), permissionMode: 'ask' }));
  }

  // ---------- 8. A fork, a restart, a rebuilt session ----------
  {
    const F = app.store.fork(A).id;
    check('8: a fork has the mode of its source, and then its own', own(F) === 'bypass' && (rt.setMode(F, 'plan'), own(A) === 'bypass'));
    rt.setMode(B, 'auto');
    // B's file is lost: its log has the messages and the mode
    history.dispose();
    fs.rmSync(path.join(userData, 'sessions', `${B}.json`));
    ({ app, rt, sent, history } = open());
    await waitFor(() => app.store.get(B), 5000, 'the lost session').catch(() => {});
    check('8: after a restart each has its mode, the one rebuilt from its log too', own(A) === 'bypass' && own(F) === 'plan' && app.store.get(B)?.mode === 'auto', [own(A), own(F), app.store.get(B)?.mode]);
    app.store.get(F).mode = 'yolo';
    check("8: one that is no mode counts as none", mode(F) === app.config().permissionMode);
  }

  history.dispose();
  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
