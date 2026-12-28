// A flow under an organisation's settings: it does not start where no run may, where flows are off, nor on a model that is
// not allowed; a step that would begin after the file changed does not either; its steps work in a mode there is. The same
// when a schedule starts it, and when it is signed on the phone. Run: npm run build && node test/managed-flows.js
const fs = require('node:fs');
const { flowApp, dist, gives, projectDir } = require('./support/flow-app.js');
const { check, done, eventually } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const managed = require('./support/managed.js');

const { forgetPolicy } = dist('config/policy.js');
const { settingsLayer } = dist('config/settings.js');
const { setupSchedules } = dist('schedules/setup.js');
const { setupRemote } = dist('remote/setup.js');

(async () => {
  const org = managed.place(projectDir);
  const t = await flowApp('managed-flows', { cfg: { permissionMode: 'auto' } });
  t.open();
  t.state.models = ['mock', 'mock-large'];
  const start = (id, text) => t.start(id, text).then(() => '', (err) => err.message);
  t.script.One = gives('1');
  t.script.Two = gives('2');

  org.write('{');
  forgetPolicy();
  let no = await start('plain', '## One\nDo it.\n');
  check('a file that cannot be used: the flow does not start, and says why', /^No run can start: .*managed-settings\.json/.test(no) && !t.runs.list?.().length, no);
  org.clear();

  org.write({ policy: { use: { model: { deny: ['mock-large'] } } } });
  no = await start('large', '## One\nDo it.\n\n## Two\n- model: portkey:mock-large\nGo on.\n');
  check('a step on a model that is not allowed: it does not start, and names the step', no === '"Two" cannot start. Your organisation does not allow the model mock-large.', no);
  check('… and no model was asked', t.state.requests.length === 0, t.state.requests.length);

  // Allowed at the start, not any more at the second step
  org.clear();
  let gate;
  const held = new Promise((r) => (gate = r));
  t.script.One = () => (org.write({ policy: { use: { provider: { deny: ['*'] } } } }), gate(), gives('1'));
  const id = await t.start('later', '## One\nDo it.\n\n## Two\nGo on.\n');
  await held;
  const run = await t.until(id, 'failed', 'stuck', 'paused', 'stopped', 'waiting', 'done');
  check('the list closes while it runs: the next step asks no service, and the run says why', run.state !== 'done' && t.requestsOf('Two').length === 0 && /does not allow a model service/.test(JSON.stringify(run)), run);

  // ---------- Flows turned off ----------
  const OFF = 'Your organisation has turned off flows.';
  const off = () => (org.write({ policy: { features: { flows: false } } }), forgetPolicy());
  const free = () => (org.clear(), forgetPolicy());
  off();
  t.script.One = gives('1');
  no = await start('off', '## One\nDo it.\n');
  check('flows are turned off: none starts', no === OFF, no);
  const said = await t.rpc('commands.run', 'flow', 'off');
  check('… nor with /flow', said.error === OFF, said);
  const tools = settingsLayer.load(testConfig()).tools?.off ?? [];
  check('… and the agent has no tools for them', tools.join() === 'flow_*', tools);
  free();

  t.script.One = () => (off(), gives('1'));
  const cut = await t.start('cut', '## One\nDo it.\n\n## Two\nGo on.\n');
  const stands = await t.until(cut, 'paused', 'failed', 'done');
  check('they are turned off while one runs: it stands still before the next step, and says why', stands.state === 'paused' && stands.reason.startsWith(OFF) && !t.requestsOf('Two').length, stands);
  no = t.runs.resume(cut);
  check('… nobody goes on with it', no.error === OFF, no);
  free();
  check('allowed again: it goes on', t.runs.resume(cut).ok && (await t.until(cut, 'done')).state === 'done');

  t.script.One = gives('1');
  const SIGNED = '## One\nDo it.\n\n## Look\n- person: you\nGood?\n\n## Two\nGo on.\n';
  const waits = await t.start('signed', SIGNED);
  await t.until(waits, 'waiting');
  off();
  no = await t.sign(waits, true);
  check('… nor signs what waits', no.error === OFF && t.run(waits).state === 'waiting', no);
  free();

  // ---------- The phone ----------
  setupRemote(t.app);
  const { urls } = await t.rpc('remote.start');
  const phone = async (route, body) => {
    const r = await fetch(`${urls[0]}api/${route}`, body && { method: 'POST', headers: { 'content-type': 'application/json', 'x-silo-harness-remote': '1' }, body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  };
  const { hash } = await phone(`signoff?run=${waits}`);
  const answer = { run: waits, step: 'Look', hash, approve: true };
  org.write({ policy: { features: { remoteControl: false } } });
  // (the server stops when the app has looked at the file; a phone that is quicker gets nothing either)
  forgetPolicy();
  no = await phone('sign', answer);
  check('remote control is turned off: a phone that is still there signs nothing', no.status === 403 && no.error === 'Your organisation has turned off remote control.' && t.run(waits).state === 'waiting', no);
  no = await phone(`signoff?run=${waits}`);
  check('… and reads nothing', no.status === 403 && !JSON.stringify(no).includes('Good?'), no);
  free();
  no = await phone('sign', answer);
  check('allowed again: it does', no.ok === true && (await t.until(waits, 'done')).state === 'done', no);
  await t.rpc('remote.stop');

  // ---------- The mode ----------
  const modes = (...allowedModes) => (org.write({ policy: { allowedModes } }), forgetPolicy());
  const modeOf = (run, step) => t.app.store.get(t.step(run, step).sessions[0].id).mode;
  modes('plan', 'ask', 'acceptEdits');
  const named = await t.start('named', '## One\nDo it.\n', {}, { mode: 'bypass' });
  await t.until(named, 'done');
  check('started in a mode that is not allowed, whoever names it: it works in the nearest stricter one', modeOf(named, 'One') === 'acceptEdits', modeOf(named, 'One'));
  free();
  t.script.One = () => (modes('plan', 'ask'), gives('1'));
  const drops = await t.start('drops', '## One\nDo it.\n\n## Two\nGo on.\n', {}, { mode: 'bypass' });
  await t.until(drops, 'done');
  check('its mode is closed while it runs: the next step has the stricter one', modeOf(drops, 'Two') === 'ask', [modeOf(drops, 'One'), modeOf(drops, 'Two')]);
  free();
  t.script.One = () => (modes('plan'), gives('1'));
  const plan = await t.start('looks', '## One\nDo it.\n\n## Two\nGo on.\n', {}, { mode: 'bypass' });
  const still = await t.until(plan, 'paused', 'failed', 'done');
  check('… only Plan is left: it stands still', still.state === 'paused' && /Plan mode/.test(still.reason), still);
  t.runs.stop(plan);
  free();
  t.script.One = gives('1');

  // ---------- The limit for one request ----------
  org.write({ limits: { tokens: 1000 } });
  forgetPolicy();
  t.app.updateConfig({ limits: { tokens: 1000 } });
  t.script.One = () => ({ content: '', toolCalls: [{ id: 'c1', name: 'list_directory', args: { path: '.' } }], usage: { prompt_tokens: 60_000, completion_tokens: 0 } });
  const dear = await t.start('dear', '## One\nDo it.\n');
  const spent = await t.until(dear, 'paused', 'stuck', 'failed', 'done');
  check('at the organisation’s spending limit: whose it is and whom to ask', spent.state === 'paused' && /^"One" stopped at your organisation's spending limit: .* if that is too little, ask whoever looks after this (Mac|computer) to raise it; or end the run\.$/.test(spent.reason) && !/settings\.json/.test(spent.reason), [spent.state, spent.reason]);
  t.runs.stop(dear);
  t.app.updateConfig({ limits: undefined });
  free();
  t.script.One = gives('1');

  // ---------- A schedule ----------
  const clock = { t: Date.now() };
  let tick = () => {};
  const HOUR = 3_600_000;
  const svc = setupSchedules(t.app, { now: () => clock.t, setInterval: (fn) => ((tick = fn), 1), clearInterval: () => {} });
  svc.start();
  const make = (name) => svc.create({ name, flow: { name }, when: { kind: 'every', minutes: 60 }, cwd: t.project }, 'user');
  const says = (fn) => {
    try {
      return fn(), '';
    } catch (err) {
      return err.message.replace(/^not_allowed: /, '');
    }
  };
  t.flow('plain', '## One\nDo it.\n');
  t.flow('large', '## One\nDo it.\n\n## Two\n- model: portkey:mock-large\nGo on.\n');
  const s = make('plain');
  const large = make('large');
  const due = (ms = HOUR) => ((clock.t += ms), tick());
  const last = (x) => svc.get(x.id);
  org.write({ policy: { features: { flows: false }, use: { model: { deny: ['mock-large'] } } } });
  forgetPolicy();
  check('a schedule takes no flow while they are off', says(() => make('plain')) === OFF && svc.list().length === 2, svc.list().length);
  org.write({ policy: { use: { model: { deny: ['mock-large'] } } } });
  forgetPolicy();
  no = says(() => make('large'));
  check('… nor one on a model that is not allowed', no === '"Two" cannot start. Your organisation does not allow the model mock-large.', no);
  off();
  due();
  check('one that is due while they are off waits for its turn, and is not counted as a failure', last(s).lastStatus === 'waiting' && !last(s).runs && !last(s).history?.length, last(s));
  check('… by hand it says why', says(() => svc.runNow(s.id)) === OFF && !last(s).runs, last(s));
  org.write('{');
  forgetPolicy();
  tick();
  check('… and so where no run may start', last(s).lastStatus === 'waiting' && /^No run can start/.test(says(() => svc.runNow(s.id))), last(s));
  org.write({ policy: { use: { model: { deny: ['mock-large'] } }, allowedModes: ['plan', 'ask'] } });
  forgetPolicy();
  tick();
  await eventually(() => last(s).lastStatus === 'ok', 15000);
  check('allowed again: it catches up, in a mode there is', last(s).lastStatus === 'ok' && last(s).runs === 1 && modeOf(last(s).history[0].runId, 'One') === 'ask', last(s));
  check('… the one on the model that is not allowed waits still', last(large).lastStatus === 'waiting' && !last(large).runs, last(large));
  org.write({ policy: { features: { schedules: false } } });
  forgetPolicy();
  due();
  check('schedules are turned off: none starts a flow', last(s).runs === 1 && /turned off schedules/.test(says(() => svc.runNow(s.id))), last(s));
  free();

  await t.end();
  org.end();
  fs.rmSync(org.dir, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
