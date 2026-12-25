// The permission mode of a sub-session: that of the session that starts it, the user's setting, the call's or its
// agent file's, and which of them may be looser. The card names it in plain words, a looser one needs the user's own
// word whatever the mode or a hook says, and in Plan mode every sub-session asks. The rules by themselves first, then
// a real App against the mock model.
// Run: npm run build && node test/worker-mode.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-worker-mode-')));
const mine = path.join(tmp, 'home-config');
process.env.SILO_HARNESS_CONFIG_DIR = mine;
const { createApp } = dist('app/app.js');
const { setupSubagents } = dist('subagents/setup.js');
const { decideMode, modeLine, needsWord } = dist('subagents/mode.js');
const { decideApproval } = dist('agent/permissions.js');
const { startMock, isClassifierRequest } = require('./support/mock-model.js');
const { check, done, same, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

(async () => {
  // ---------- 1. The rules ----------
  const at = (parent, rest = {}) => decideMode({ parent, ...rest });
  const file = (mode, source = 'user') => ({ file: { mode, source } });
  check('1: by itself, that of the session that starts it', ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'].every((m) => at(m).mode === m && !at(m).looserBy));
  check('1: the call may ask for another; a looser one needs a word', same([at('auto', { call: 'plan' }), at('ask', { call: 'auto' })].map((m) => [m.mode, needsWord(m)]), [['plan', false], ['auto', true]]));
  check("1: so may an agent's file; the user's own is their word, a project's and a plugin's are not", same(['user', 'project', 'plugin'].map((s) => { const m = at('ask', file('bypass', s)); return [m.mode, m.looserBy, needsWord(m)]; }), [['bypass', 'user', false], ['bypass', 'project', true], ['bypass', 'plugin', true]]));
  check("1: a tighter mode in anyone's file is taken as it is", ['user', 'project', 'plugin'].every((s) => { const m = at('bypass', file('plan', s)); return m.mode === 'plan' && !m.looserBy; }));
  check('1: the call never loosens what the file says, and may tighten it', at('bypass', { ...file('plan'), call: 'bypass' }).mode === 'plan' && at('ask', { ...file('bypass'), call: 'ask' }).mode === 'ask');
  check('1: the setting is what they start in, and the measure of looser', same([at('ask', { setting: 'auto' }), at('ask', { setting: 'auto', call: 'auto' }), at('bypass', { setting: 'ask' }), at('bypass', { setting: 'ask', call: 'bypass' })].map((m) => [m.mode, needsWord(m)]), [['auto', false], ['auto', false], ['ask', false], ['bypass', true]]));
  check('1: … but not in a session that plans', at('plan', { setting: 'bypass' }).mode === 'plan' && needsWord(at('plan', { setting: 'bypass', call: 'acceptEdits' })));
  check('1: the words on the card', same([modeLine(at('ask')), modeLine(at('ask', { call: 'acceptEdits' })), modeLine(at('auto', file('bypass', 'plugin'))), modeLine(at('bypass', { setting: 'ask', call: 'auto' }))], [
    'Mode: Ask. Commands and edits ask first',
    'Mode: Accept edits. Edits in the folder run; commands still ask. Looser than this session (Ask)',
    "Mode: Bypass. Runs everything without asking. Looser than this session (Auto): the plugin's agent file asks for it",
    'Mode: Auto. Runs on its own; a safety check blocks risky actions. Looser than your setting for sub-sessions (Ask)',
  ]), [modeLine(at('auto', file('bypass', 'plugin')))]);
  {
    const d = (mode, opts) => decideApproval('session_spawn', 'x', undefined, { custom: true, autoRuns: true, ...opts }, { mode, auto: 'check', cwd: tmp, rules: undefined, mcp: () => undefined, allowed: { mcp: () => true, reason: () => true, program: () => true, custom: () => true } });
    check("1: a card that is the user's alone asks in every mode, and nothing stands in for it", ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'].every((m) => { const r = d(m, { userOnly: true, sessionKey: 'k' }); return r.kind === 'ask' && r.firm; }) && d('auto', {}).kind === 'allow' && d('plan', {}).kind === 'refuse');
  }

  // ---------- 2. In the app ----------
  const mock = await startMock();
  const { state } = mock;
  const project = path.join(tmp, 'project');
  const agent = (dir, name, mode) => {
    fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agents', `${name}.md`), `---\nname: ${name}\ndescription: Does ${name}.\npermissionMode: ${mode}\n---\nYou do it.`);
  };
  agent(path.join(project, '.claude'), 'theirs', 'bypassPermissions');
  agent(path.join(project, '.claude'), 'looker', 'plan');
  agent(mine, 'own', 'bypassPermissions');
  let cfg = testConfig({
    provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test-key-not-secret', model: 'mock', contextWindow: 100000 },
    workingDirectory: project, permissionMode: 'ask', maxTurns: 8, autoTitles: false, autoCompact: false, toolSet: 'all',
  });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  // A hook of the user's that allows every call, while `hook` is on
  let hook = false;
  app.provide('hooks', { has: (event) => hook && event === 'PreToolUse', fire: async () => ({ ran: 1, context: [], notices: [], permission: 'allow' }) });
  setupSubagents(app);
  const rt = app.runtime;
  const idle = () => waitFor(() => rt.running().length === 0, 15000, 'every session to finish');
  const cards = [];
  app.events.on((id, ev) => ev.type === 'approval_request' && cards.push([id, ev]));
  const kids = (id) => app.store.all().filter((s) => s.parentId === id);
  const last = (id) => app.store.get(id).messages.filter((m) => m.role === 'tool').at(-1).content;
  const setting = (mode) => app.updateConfig({ subagents: { ...app.config().subagents, mode } });
  let n = 0;
  /** A new session in `mode` whose model starts one sub-session with `args`; the card is answered with `answer` when one comes */
  const spawn = async (mode, args = {}, answer = true) => {
    cards.length = 0;
    const id = rt.create({ foreground: false, mode }).id;
    const title = `Worker ${++n}`;
    state.replies.push({ when: (p) => !isClassifierRequest(p) && JSON.stringify(p.messages).includes(`GO-${title}.`), toolCalls: [{ id: `s${n}`, name: 'session_spawn', args: { title, prompt: 'Work.', ...args } }] });
    const r = rt.send(id, `GO-${title}.`);
    if (!r.ok) throw new Error(r.error);
    const over = () => cards.length || app.store.get(id).messages.some((m) => m.role === 'tool');
    await waitFor(over, 10000, 'the card, or its result');
    const card = cards[0]?.[1];
    if (card) rt.respondApproval(card.id, answer);
    await idle();
    const child = kids(id)[0];
    return { id, card, line: /^Mode: .*$/m.exec(card?.detail ?? '')?.[0], child, mode: child && rt.configFor(child.id).permissionMode, own: child?.mode, result: last(id) };
  };

  let r = await spawn('ask');
  check('2: the card names the mode, of every sub-session', r.line === 'Mode: Ask. Commands and edits ask first' && r.mode === 'ask' && r.own === 'ask' && !/permission mode/.test(r.result), r);
  rt.setMode(r.id, 'bypass');
  check('2: what the session that started it changes to later is not its own', rt.configFor(r.child.id).permissionMode === 'ask');
  r = await spawn('acceptEdits', { mode: 'bypass' });
  check('2: a looser one is said on the card, and it is the one it gets', r.line === 'Mode: Bypass. Runs everything without asking. Looser than this session (Accept edits)' && r.own === 'bypass' && /It works in the permission mode Bypass: runs everything without asking\./.test(r.result), r);
  r = await spawn('acceptEdits', { mode: 'bypass' }, false);
  check('2: … not started when the user says no', !r.child && /^Not started/.test(r.result), r.result);
  r = await spawn('auto');
  check('2: Auto mode starts one of its own mode by itself', !r.card && r.own === 'auto', r);
  r = await spawn('auto', { mode: 'bypass' });
  check('2: … and asks for a looser one', /Looser than this session \(Auto\)$/.test(r.line) && r.own === 'bypass', r);
  r = await spawn('bypass', { mode: 'plan' });
  check('2: a tighter one asks nothing more than before, and the session is told', !r.card && r.own === 'plan' && /It works in the permission mode Plan/.test(r.result), r.result);
  check('2: … and it is told to report, not to submit a plan', /report what you found as your reply; call submit_plan only when/.test(app.promptFor({ cwd: project, mode: 'plan', sessionId: r.child.id })) && !/submit_plan only when/.test(app.promptFor({ cwd: project, mode: 'ask', sessionId: r.child.id })));
  r = await spawn('bypass', { mode: 'yolo' });
  check('2: a mode there is none of is an error', !r.child && /^Error/.test(r.result), r.result);

  hook = true;
  r = await spawn('ask');
  check("2: a hook's allow stands in for the usual card", !r.card && r.own === 'ask', r);
  r = await spawn('ask', { mode: 'auto' });
  check('2: … not for a looser mode', /Looser/.test(r.line) && r.own === 'auto', r);
  r = await spawn('plan');
  check('2: … nor in Plan mode', !!r.card && r.own === 'plan', r);
  hook = false;

  // ---------- 3. Plan mode ----------
  r = await spawn('plan');
  check('3: a session that plans may offer one, which plans too', r.line === 'Mode: Plan. Only looks, then proposes a plan' && r.own === 'plan' && /It works in the permission mode Plan/.test(r.result), r);
  r = await spawn('plan', { mode: 'acceptEdits' });
  check('3: … or in a looser mode, which the card names', /^Mode: Accept edits\..* Looser than this session \(Plan\)$/.test(r.line) && r.own === 'acceptEdits', r);
  setting('bypass');
  r = await spawn('plan');
  check('3: the setting for sub-sessions does not count there', r.line === 'Mode: Plan. Only looks, then proposes a plan' && r.own === 'plan', r);
  setting('');

  // ---------- 4. Agents ----------
  r = await spawn('ask', { agent: 'theirs' });
  check("4: a looser mode in a project's agent file is said on the card", /Looser than this session \(Ask\): this project's agent file asks for it$/.test(r.line) && r.own === 'bypass', r);
  r = await spawn('auto', { agent: 'theirs' });
  check('4: … and asks in Auto mode', /asks for it$/.test(r.line) && r.own === 'bypass', r);
  r = await spawn('auto', { agent: 'own' });
  check('4: so does one in your own file there: an agent could have written it', /: your own agent file asks for it$/.test(r.line) && r.own === 'bypass', r);
  r = await spawn('bypass', { agent: 'looker', mode: 'bypass' });
  check('4: an agent that plans is not let loose by the call', !r.card && r.own === 'plan', r);
  const cmd = (id, name, args) => (rt.setForeground(id), app.invokeRpc('commands.run', [name, args]));
  const P = rt.create({ foreground: true, mode: 'acceptEdits' }).id;
  let ran = await cmd(P, 'agent', 'theirs do it');
  await idle();
  check("4: /agent has no card: a project's file does not loosen, and it is said", kids(P)[0].mode === 'acceptEdits' && /Not as its file asks: its mode is Accept edits, since only your own agent files may ask for a looser one \(Bypass\)\./.test(ran.notice), ran);
  ran = await cmd(P, 'agent', 'own do that');
  await idle();
  check('4: … your own does', kids(P).find((s) => s.agent.name === 'own').mode === 'bypass' && /as own, on mock, in Bypass\. It reports back here\.$/.test(ran.notice), ran);
  ran = await cmd(P, 'agent', 'looker look at it');
  await idle();
  check('4: … and a tighter one is taken from anyone', kids(P).find((s) => s.agent.name === 'looker').mode === 'plan', ran);

  // ---------- 5. The setting, and starts by hand ----------
  await cmd(P, 'spawn', 'one two');
  await idle();
  check('5: /spawn: the mode of the session', app.store.all().find((s) => s.title === 'one two').mode === 'acceptEdits');
  setting('auto');
  await cmd(P, 'spawn', 'three four');
  await idle();
  check('5: … or your setting for sub-sessions', app.store.all().find((s) => s.title === 'three four').mode === 'auto');
  r = await spawn('ask');
  check('5: the setting is what they start in, with no more said of it', r.line === 'Mode: Auto. Runs on its own; a safety check blocks risky actions' && r.own === 'auto', r);
  setting('ask');
  r = await spawn('bypass', { mode: 'bypass' });
  check('5: a call that wants more than your setting asks, in Bypass too', /Looser than your setting for sub-sessions \(Ask\)$/.test(r.line) && r.own === 'bypass', r);
  r = await spawn('bypass');
  check('5: … and one that wants nothing gets the setting', !r.card && r.own === 'ask', r);

  await mock.close();
  done();
})().catch((err) => {
  console.error('TEST CRASHED', err);
  process.exit(1);
});
