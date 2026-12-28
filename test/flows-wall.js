// What a session does as a step of a flow (src/main/agent/flow-wall.ts and its seams): the tools it is offered, what is
// refused whatever the mode, that a card's "for this session" stays in it, the tool handed to it alone, a call made
// without a model, and that nothing in it counts as the user's words.
// Run: npm run build && node test/flows-wall.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { createApp } = dist('app/app.js');
const { decideApproval } = dist('agent/permissions.js');
const { accessOf, offeredIn } = dist('agent/flow-wall.js');
const { userMessages } = dist('agent/classifier.js');
const { SessionStore } = dist('sessions/sessions.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor, same } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flows-wall-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
const project = path.join(tmp, 'project');
fs.mkdirSync(project);

(async () => {
  // ---------- The decision ----------
  const mcp = { mcp__crm__read: { server: 'crm', readOnly: true, destructive: false }, mcp__crm__send: { server: 'crm', readOnly: false, destructive: false } };
  const decide = (may, name, detail, { mode = 'bypass', opts = {}, allow = [] } = {}) =>
    decideApproval(name, detail, name.endsWith('_file') ? path.join(project, 'a.txt') : undefined, opts, { mode, may, cwd: project, rules: { allow }, mcp: () => mcp[name], allowed: { mcp: () => true, reason: () => true, program: () => true } }).kind;
  const row = (may, more) => [decide(may, 'bash', 'ls -la', more), decide(may, 'bash', 'npm test', more), decide(may, 'write_file', '', more), decide(may, 'mcp__crm__read', '{}', more), decide(may, 'mcp__crm__send', '{}', more), decide(may, 'browser_click', '', { ...more, opts: { browser: { card: 'site', site: {} } } })].join(' ');
  check('look: only what reads, Bypass or not', row('look') === 'allow refuse refuse allow refuse refuse', row('look'));
  check('run commands: any command, no edits', row('commands') === 'allow allow refuse allow refuse refuse', row('commands'));
  check('change files: edits too, nothing outside', row('files') === 'allow allow allow allow refuse refuse', row('files'));
  check('act outside: no wall', row('outside') === 'allow allow allow allow allow ask' && row(undefined) === row('outside'), row('outside'));
  check('no rule opens it', decide('look', 'bash', 'npm test', { mode: 'ask', allow: ['Bash(npm test:*)'] }) === 'refuse' && decide('look', 'write_file', '', { mode: 'acceptEdits', allow: ['Edit'] }) === 'refuse');
  check('and it allows nothing by itself', decideApproval('bash', 'npm test', undefined, {}, { mode: 'ask', may: 'outside', cwd: project, rules: {}, mcp: () => undefined, allowed: { mcp: () => false, reason: () => false, program: () => false } }).kind === 'ask');
  check('what a session may do is read from it; without it, a step only looks', accessOf({ flow: { run: 'r', step: 's', may: 'files' }, origin: 'flow' }) === 'files' && accessOf({ origin: 'flow' }) === 'look' && accessOf({ origin: 'user' }) === undefined);

  // ---------- The tools ----------
  const tool = (name, more) => ({ name, description: '', parameters: {}, run: async () => ({ content: '' }), ...more });
  const offered = (may, t, registered = false) => offeredIn(may, t, registered);
  check('no step gets the tools of other sessions, schedules or flows', ['sessions', 'schedules', 'flows', 'mods'].every((group) => !offered('outside', tool('x', { group }), true)) && !offered('outside', tool('next_step')));
  check('a registered tool that does not say it only reads is not for a step that looks', !offered('look', tool('x'), true) && offered('look', tool('x', { readOnly: true }), true) && offered('files', tool('x'), true));

  // ---------- In the app ----------
  const mock = await startMock();
  const { state } = mock;
  let cfg = testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'k', model: 'mock' }, workingDirectory: project, permissionMode: 'ask', maxTurns: 6, autoTitles: false, autoCompact: false });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  const events = [];
  app.events.on((id, ev) => events.push({ ...ev, sid: id }));
  const ended = (id, n = 1) => waitFor(() => events.filter((e) => e.sid === id && e.type === 'run_end').length >= n, 8000, `run ${n} of ${id}`);
  const step = (may, more) => app.runtime.create({ cwd: project, origin: 'flow', title: 'Step', flow: { run: 'r1', step: 'Write', may }, ...more }).id;
  const send = (id, text, more) => app.runtime.send(id, text, [], { origin: 'flow', from: 'flow a', ...more });
  const namesOf = (i) => (state.requests[i].payload.tools ?? []).map((t) => t.function.name);

  app.tools.register(tool('flow_start', { group: 'flows', readOnly: true }));
  const calls = [];
  const finish = tool('finish_step', { readOnly: true, checksArgs: true, run: async (args) => (calls.push(args), { content: 'Handed over.', last: true }) });
  const a = step('look');
  const b = step('files', { agent: { name: 'reader', prompt: 'You read.', tools: ['read_file', 'write_file'] } });
  const dispose = app.runtime.handTool(a, finish);
  app.runtime.handTool(b, finish);
  state.replies.push({ toolCalls: [{ id: 'c1', name: 'finish_step', args: { outcome: 'done' } }] });
  send(a, '[Flow "a", step "Write"] Look.');
  await ended(a);
  const first = namesOf(0);
  check('a step that looks is not offered edits, terminals or next_step', !first.some((n) => ['write_file', 'edit_file', 'next_step', 'flow_start'].includes(n) || n.startsWith('terminal_')) && first.includes('read_file') && first.includes('bash') && first.includes('finish_step'), first);
  check('the tool that hands over ends the run, with no call to the model after it', state.requests.length === 1 && calls.length === 1 && events.find((e) => e.sid === a && e.type === 'run_end').reason === 'done', state.requests.length);
  state.replies.push({ toolCalls: [{ id: 'c2', name: 'finish_step', args: {} }] });
  send(b, 'Go.');
  await ended(b);
  check("an agent's own tool list, narrowed by the step, and the tool to hand over with", same(namesOf(1).sort(), ['finish_step', 'read_file', 'write_file']), namesOf(1));
  const other = app.runtime.create({ cwd: project }).id;
  state.replies.push({ content: 'hello' });
  app.runtime.send(other, 'Hi.');
  await ended(other);
  check('no other session has that tool, and it has the usual ones', !namesOf(2).includes('finish_step') && namesOf(2).includes('write_file') && namesOf(2).includes('next_step'));
  dispose();
  state.replies.push({ content: 'bye' });
  send(a, 'More.');
  await ended(a, 2);
  check('nor the step itself once it is over', !namesOf(3).includes('finish_step'));

  // ---------- A command with no model ----------
  const before = state.requests.length;
  const c = step('commands');
  events.length = 0;
  send(c, '[Flow "a", step "Tests"] npm test', { call: { name: 'bash', args: { command: "sh -c 'echo three passed; exit 3'" } } });
  const card = await waitFor(() => events.find((e) => e.sid === c && e.type === 'approval_request'), 4000, 'the card');
  check('the command meets the same card as any other', card.name === 'bash' && card.detail.includes('echo three passed'), card);
  app.runtime.respondApproval(card.id, true);
  await ended(c);
  const end = events.find((e) => e.sid === c && e.type === 'tool_end');
  check('it runs through the shell tool, and the run ends with no model asked', /three passed/.test(end.result) && /\[exit code: 3\]\s*$/.test(end.result) && state.requests.length === before && events.find((e) => e.type === 'run_end').reason === 'done', end.result);
  check('the call and its result are in the transcript', app.store.get(c).messages.some((m) => m.role === 'tool' && /three passed/.test(m.content)));
  cfg = { ...cfg, portkey: { ...cfg.portkey, model: '' } };
  app.updateConfig(() => cfg);
  events.length = 0;
  const d = step('commands');
  send(d, 'ls', { call: { name: 'bash', args: { command: 'ls' } } });
  app.runtime.respondApproval((await waitFor(() => events.find((e) => e.sid === d && e.type === 'approval_request'), 4000, 'its card')).id, true);
  await ended(d);
  check('even where no model is set', /\[exit code: 0\]/.test(events.find((e) => e.type === 'tool_end').result), events.filter((e) => e.type === 'error'));
  app.updateConfig((x) => ({ ...x, portkey: { ...x.portkey, model: 'mock' } }));

  // ---------- "For this session" ----------
  const e1 = step('files');
  const e2 = step('files');
  const write = (id, file) => ({ toolCalls: [{ id, name: 'write_file', args: { path: path.join(project, file), content: 'x' } }] });
  events.length = 0;
  state.replies.push(write('w1', 'one.txt'), write('w2', 'two.txt'), { content: 'done' });
  send(e1, 'Write two files.');
  const w = await waitFor(() => events.find((e) => e.sid === e1 && e.type === 'approval_request'), 4000, 'the card');
  app.runtime.respondApproval(w.id, true, true, 'session');
  await ended(e1);
  check('edits allowed "for this session" run without a card in that step', fs.existsSync(path.join(project, 'two.txt')) && events.filter((e) => e.type === 'approval_request').length === 1);
  check('and the mode is what it was', app.config().permissionMode === 'ask', app.config().permissionMode);
  state.replies.push(write('w3', 'three.txt'), { content: 'done' });
  send(e2, 'Write one.');
  const w2 = await waitFor(() => events.find((e) => e.sid === e2 && e.type === 'approval_request'), 4000, 'the card of the next step');
  check('the next step asks again', w2.name === 'write_file' && !fs.existsSync(path.join(project, 'three.txt')));

  // ---------- Stopped by the app, not by the user ----------
  let told = 0;
  app.runtime.onStopAll(() => (told = app.runtime.isRunning(e2) ? 1 : 2));
  app.runtime.stopAll();
  await ended(e2);
  check('who watches is told before stopAll ends the runs', told === 1);

  // ---------- Whose words ----------
  const s = app.store.get(a);
  check("a flow's messages are not the user's", userMessages(s).length === 2 && userMessages(s).every((m) => /a flow's step/.test(m.from ?? '')), userMessages(s));
  s.compactions = [{ folded: [{ role: 'user', content: '[Flow "a", step "Write"] Do it.' }] }];
  check('nor when they were folded and lost their origin', /a flow's step/.test(userMessages(s)[0].from));
  const store = new SessionStore(path.join(tmp, 'data', 'sessions'));
  check('what a step may do is kept with its session', store.get(c)?.flow?.may === 'commands' && store.list().find((m) => m.id === c).flow.step === 'Write' && store.list().find((m) => m.id === c).flow.may === undefined);
  check('a fork is a session of its own, not a step', app.store.fork(c).flow === undefined && app.store.fork(c).origin === 'fork');
  await app.runQuit();
  mock.server?.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
