// silo acp: the agent in an editor's own panel, driven as an editor drives it (a child process that has no electron,
// JSON-RPC over its standard input and output, against the mock model). The handshake, what a turn shows, permission
// requests, plans, questions, modes and models, files and pictures in a message, commands, MCP servers the editor
// passes on, stopping, sub-sessions and custom agents, conversations opened again, two folders at once, and that nothing of the app's is written.
// Run: npm run build && node test/acp.js      (SILO_ACP_WIRE=<file> keeps every message that went over the wire)
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, sleep, eventually } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-acp-')));
const silo = path.join(projectDir, 'bin', 'silo.js');
const config = path.join(tmp, 'config');
const data = path.join(tmp, 'data');
const cwd = path.join(tmp, 'project');
const other = path.join(tmp, 'other');
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const read = (f) => fs.readFileSync(path.join(cwd, f), 'utf8');
const noElectron = write(path.join(tmp, 'no-electron.js'), "const M = require('node:module'); const r = M._resolveFilename; M._resolveFilename = function (req, ...a) { if (req === 'electron') throw new Error('electron was asked for'); return r.call(this, req, ...a); };");
const env = { ...process.env, NODE_OPTIONS: `--require ${noElectron}`, SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: data, HOME: path.join(tmp, 'home') };
for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
fs.mkdirSync(env.HOME, { recursive: true });

const wire = [];
/** An editor: it starts the agent, asks it things and answers what it asks */
function editor(args = []) {
  const child = spawn(process.execPath, [silo, 'acp', ...args], { cwd: tmp, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const e = { child, err: '', stray: [], updates: [], asked: [], answer: {}, open: new Map(), next: 1 };
  const send = (m) => (wire.push({ from: 'editor', m }), child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`));
  let rest = '';
  child.stderr.on('data', (d) => (e.err += d));
  child.stdout.on('data', (d) => {
    const lines = (rest + d).split('\n');
    rest = lines.pop();
    for (const l of lines) {
      let m;
      try {
        m = JSON.parse(l);
      } catch {
        e.stray.push(l);
        continue;
      }
      wire.push({ from: 'silo', m });
      if (m.method === 'session/update') e.updates.push({ session: m.params.sessionId, ...m.params.update });
      else if (m.method) {
        e.asked.push({ method: m.method, ...m.params });
        const a = e.answer[m.method];
        Promise.resolve(typeof a === 'function' ? a(m.params) : a).then((result) => result !== undefined && send({ id: m.id, result }));
      } else e.open.get(m.id)?.(m);
    }
  });
  e.notify = (method, params) => send({ method, params });
  /** The whole answer: { result } or { error } */
  e.ask = (method, params) => {
    const id = e.next++;
    return new Promise((resolve) => {
      e.open.set(id, resolve);
      send({ id, method, params });
    });
  };
  e.raw = (line) => child.stdin.write(`${line}\n`);
  e.ended = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  e.of = (kind, session) => e.updates.filter((u) => u.sessionUpdate === kind && (!session || u.session === session));
  e.said = (session, kind = 'agent_message_chunk') => e.of(kind, session).map((u) => u.content.text).join('');
  e.clear = () => void ((e.updates.length = 0), (e.asked.length = 0));
  return e;
}
const CAN = { fs: { readTextFile: true, writeTextFile: true }, terminal: true, elicitation: { form: {} }, session: { notices: {}, compaction: {} } };
const text = (t) => [{ type: 'text', text: t }];
const pick = (optionId) => ({ outcome: { outcome: 'selected', optionId } });
let n = 0;
const call = (name, args) => ({ id: `c${++n}`, name, args });
const calls = (...toolCalls) => ({ content: '', toolCalls });

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const settings = (more = {}, provider = {}) =>
    write(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model', models: ['second-model'], ...provider } }, ...more }));
  const reply = (...list) => state.replies.push(...list);
  const requests = () => state.requests.filter((r) => r.payload.messages);
  const last = () => requests().at(-1).payload;
  const lastUser = () => JSON.stringify(last().messages.filter((m) => m.role === 'user').at(-1).content);
  write(path.join(cwd, 'a.txt'), 'one\ntwo\nthree\n');
  write(path.join(cwd, 'src', 'b.js'), 'export const b = 1;\n');
  write(path.join(cwd, '.claude', 'skills', 'greet', 'SKILL.md'), '---\nname: greet\ndescription: Say hello\nargument-hint: <who>\n---\nGreet $ARGUMENTS warmly.\n');
  write(path.join(other, 'o.txt'), 'other\n');
  write(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1` } } }));

  // ---------- The handshake ----------
  const e = editor();
  let r = await e.ask('session/new', { cwd, mcpServers: [] });
  check('nothing works before initialize', r.error?.code === -32600, r);
  r = await e.ask('initialize', { protocolVersion: 2, clientCapabilities: CAN, clientInfo: { name: 'test', version: '1' } });
  const init = r.result;
  check('initialize answers with version 1, whatever was asked for', init?.protocolVersion === 1 && init.agentInfo.name === 'silo' && /^\d+\.\d+\.\d+/.test(init.agentInfo.version), r);
  check('… and says what it takes: pictures, files brought along, opening again, listing', init.agentCapabilities.loadSession && init.agentCapabilities.promptCapabilities.image && init.agentCapabilities.promptCapabilities.embeddedContext && 'list' in init.agentCapabilities.sessionCapabilities);
  r = await e.ask('session/nonsense', {});
  check('an unknown method is refused by the protocol\'s code', r.error?.code === -32601, r);
  e.raw('{nope');
  check('a line that is no JSON too', await eventually(() => wire.some((w) => w.from === 'silo' && w.m.error?.code === -32700)));
  r = await e.ask('session/new', { cwd, mcpServers: [] });
  check('without a model a session asks the user to set one up', r.error?.code === -32000 && /Settings → Models/.test(r.error.message), r);
  r = await e.ask('authenticate', { methodId: 'model' });
  check('… and so does authenticate', r.error?.code === -32000, r);
  settings();
  r = await e.ask('authenticate', { methodId: 'model' });
  check('… until one is', r.result && !r.error, r);
  r = await e.ask('session/new', { cwd: 'project', mcpServers: [] });
  check('a folder has to be an absolute path', r.error?.code === -32602, r);
  r = await e.ask('session/new', { cwd: path.join(tmp, 'nowhere'), mcpServers: [] });
  check('… and has to be there', r.error?.code === -32602 && r.error.message.includes('nowhere'), r);

  // ---------- A session ----------
  r = await e.ask('session/new', { cwd, mcpServers: [] });
  const s = r.result.sessionId;
  const option = (id, list = r.result.configOptions) => list.find((o) => o.id === id);
  check('a session has its modes', r.result.modes.currentModeId === 'ask' && same(r.result.modes.availableModes.map((m) => m.id), ['ask', 'acceptEdits', 'auto', 'plan', 'bypass']), r.result.modes);
  check('… and its models, by provider', same(option('model').options, [{ group: 'acme', name: 'Acme', options: [{ value: 'acme/mock-model', name: 'mock-model' }, { value: 'acme/second-model', name: 'second-model' }] }]), option('model'));
  await eventually(() => e.of('available_commands_update', s).length);
  const commands = e.of('available_commands_update', s)[0].availableCommands;
  check('… and its commands: Silo\'s own and the project\'s skills', ['compact', 'goal', 'greet'].every((c) => commands.some((x) => x.name === c)) && commands.find((c) => c.name === 'greet').input.hint === '<who>', commands.map((c) => c.name));
  check('nothing is kept of a session nobody wrote in', same((await e.ask('session/list', {})).result, { sessions: [] }));

  // ---------- A turn ----------
  e.clear();
  reply({ reasoning: ['Let me ', 'look.'], ...calls(call('read_file', { path: 'a.txt', offset: 2 }), call('update_tasks', { tasks: [{ title: 'Read', status: 'completed' }, { title: 'Say', status: 'in_progress' }] })) }, { chunks: ['It has ', 'three lines.'] });
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('What is in a.txt?') });
  check('a turn ends with end_turn', same(r.result, { stopReason: 'end_turn' }), r);
  check('the reply comes as it is written', e.said(s) === 'It has three lines.' && e.of('agent_message_chunk').length === 2 && new Set(e.of('agent_message_chunk').map((u) => u.messageId)).size === 1, e.said(s));
  check('… and the thinking', e.said(s, 'agent_thought_chunk') === 'Let me look.', e.said(s, 'agent_thought_chunk'));
  let tool = e.of('tool_call')[0];
  check('a call says what it does, and which file to follow', tool.title === 'Read a.txt' && tool.kind === 'read' && same(tool.locations, [{ path: path.join(cwd, 'a.txt'), line: 2 }]), tool);
  let end = e.of('tool_call_update')[0];
  check('… and what came of it', end.toolCallId === tool.toolCallId && end.status === 'completed' && end.content[0].content.text.includes('two'), end);
  check('the steps of the work are the editor\'s plan, and no call beside it', same(e.of('plan')[0]?.entries, [{ content: 'Read', priority: 'medium', status: 'completed' }, { content: 'Say', priority: 'medium', status: 'in_progress' }]) && e.of('tool_call').length === 1, e.of('plan'));
  check('how full the context is comes along', e.of('usage_update').some((u) => u.used > 0 && u.size > u.used), e.of('usage_update'));
  check('the conversation has a name', e.of('session_info_update').at(-1)?.title === 'What is in a.txt?', e.of('session_info_update'));
  const system = last().messages[0].content;
  const tools = last().tools.map((t) => t.function.name);
  check('the model is told it is in an editor', system.includes("in the user's code editor") && !system.includes('browser pane'), system.slice(0, 300));
  check('… and is offered nothing that needs the window', !tools.some((t) => /^(browser_|terminal_|create_artifact|next_step)/.test(t)) && tools.includes('ask_user'), tools);

  // ---------- Permission ----------
  e.clear();
  e.answer['session/request_permission'] = pick('no');
  reply(calls(call('edit_file', { path: 'a.txt', old_string: 'two', new_string: 'TWO' })), { content: 'Fine.' });
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('Change it') });
  let asked = e.asked[0];
  check('an edit asks, with its diff', asked.method === 'session/request_permission' && asked.sessionId === s && same(asked.toolCall.content.at(-1), { type: 'diff', path: path.join(cwd, 'a.txt'), oldText: 'two', newText: 'TWO' }), asked);
  check('… for this time, for this session, or not', same(asked.options.map((o) => o.kind), ['allow_once', 'allow_always', 'reject_once']), asked.options);
  check('… and the request is about the call on screen', asked.toolCall.toolCallId === e.of('tool_call')[0].toolCallId);
  check('Deny leaves the file', read('a.txt') === 'one\ntwo\nthree\n' && e.of('tool_call_update').at(-1).status === 'failed', e.of('tool_call_update'));
  e.clear();
  e.answer['session/request_permission'] = pick('once');
  reply(calls(call('edit_file', { path: 'a.txt', old_string: 'two', new_string: 'TWO' })), { content: 'Done.' });
  await e.ask('session/prompt', { sessionId: s, prompt: text('Change it now') });
  end = e.of('tool_call_update').at(-1);
  check('Allow makes the edit, and its diff has the whole file', read('a.txt') === 'one\nTWO\nthree\n' && end.status === 'completed' && same(end.content, [{ type: 'diff', path: path.join(cwd, 'a.txt'), oldText: 'one\ntwo\nthree\n', newText: 'one\nTWO\nthree\n' }]), end);
  e.clear();
  e.answer['session/request_permission'] = pick('session');
  reply(calls(call('write_file', { path: 'new.txt', content: 'new\n' })), calls(call('write_file', { path: 'new2.txt', content: 'new\n' })), { content: 'Done.' });
  await e.ask('session/prompt', { sessionId: s, prompt: text('Two files') });
  check('… for the session asks once', e.asked.length === 1 && read('new2.txt') === 'new\n', e.asked);
  check('… and the editor learns that the mode is another', e.of('current_mode_update')[0]?.currentModeId === 'acceptEdits' && option('mode', e.of('config_option_update').at(-1).configOptions).currentValue === 'acceptEdits', e.of('current_mode_update'));
  check('a new file\'s diff has no old side', e.of('tool_call_update').at(-1).content[0].oldText === null, e.of('tool_call_update').at(-1));
  e.clear();
  reply(calls(call('bash', { command: 'echo hi > made.txt && cat made.txt' })), calls(call('bash', { command: 'pwd' })), { content: 'Done.' });
  await e.ask('session/prompt', { sessionId: s, prompt: text('Run it') });
  tool = e.of('tool_call')[0];
  check('a command asks, and is said once', e.asked[0].toolCall.title.startsWith('echo hi') && !e.asked[0].toolCall.content.length && tool.kind === 'execute' && read('made.txt') === 'hi\n', e.asked[0]);
  check('… and its output, set as output', e.of('tool_call_update').some((u) => u.content?.[0]?.content?.text?.includes(`\n${cwd}\n`)), e.of('tool_call_update'));

  // ---------- Mode, model ----------
  r = await e.ask('session/set_mode', { sessionId: s, modeId: 'nonsense' });
  check('an unknown mode is refused', r.error?.code === -32602, r);
  await e.ask('session/set_mode', { sessionId: s, modeId: 'ask' });
  r = await e.ask('session/set_config_option', { sessionId: s, configId: 'model', value: 'acme/second-model' });
  check('the model is chosen in the panel', option('model').currentValue === 'acme/second-model', r);
  reply({ content: 'Hello.' });
  await e.ask('session/prompt', { sessionId: s, prompt: text('Hi') });
  check('… and answers from then on', last().model === 'second-model', last().model);
  r = await e.ask('session/set_config_option', { sessionId: s, configId: 'model', value: 'acme/nonsense' });
  check('… one that is not there is refused', r.error?.code === -32602, r);

  // ---------- A plan ----------
  e.clear();
  await e.ask('session/set_config_option', { sessionId: s, configId: 'mode', value: 'plan' });
  e.answer['session/request_permission'] = pick('build-acceptEdits');
  reply(calls(call('submit_plan', { title: 'Write p.txt', plan: '1. Write p.txt\n2. Done' })), calls(call('write_file', { path: 'p.txt', content: 'p\n' })), { content: 'Built.' });
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('Plan it') });
  asked = e.asked[0];
  check('a plan is shown and asks what to do with it', asked?.toolCall.kind === 'switch_mode' && asked.toolCall.title === 'Write p.txt' && asked.toolCall.content[0].content.text.includes('1. Write p.txt'), asked);
  check('… and is built in the same turn, in the mode chosen', r.result?.stopReason === 'end_turn' && e.asked.length === 1 && read('p.txt') === 'p\n' && e.of('current_mode_update').at(-1).currentModeId === 'acceptEdits', r);
  e.clear();
  await e.ask('session/set_mode', { sessionId: s, modeId: 'plan' });
  e.answer['session/request_permission'] = pick('keep');
  reply(calls(call('submit_plan', { title: 'Another', plan: 'Something' })));
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('Plan it') });
  check('… or stays a plan', r.result?.stopReason === 'end_turn' && e.of('current_mode_update').length === 1, e.of('current_mode_update'));
  await e.ask('session/set_mode', { sessionId: s, modeId: 'ask' });

  // ---------- Questions ----------
  e.clear();
  e.answer['elicitation/create'] = (p) => ({ action: 'accept', content: { q0: p.requestedSchema.properties.q0.oneOf[1].const, q1_other: 'Neither' } });
  const questions = [
    { question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cold' }], multiSelect: false },
    { question: 'Which sizes?', header: 'Sizes', options: [{ label: 'S', description: 'Small' }, { label: 'L', description: 'Large' }], multiSelect: true },
  ];
  reply(calls(call('ask_user', { questions })), { content: 'Blue it is.' });
  await e.ask('session/prompt', { sessionId: s, prompt: text('Ask me') });
  const answered = JSON.stringify(last().messages.filter((m) => m.role === 'tool').at(-1).content);
  check('a question is a form of the editor\'s, and its answer reaches the model', e.asked[0].method === 'elicitation/create' && e.asked[0].mode === 'form' && answered.includes('Blue') && answered.includes('Neither') && e.asked[0].message === '2 questions', { asked: e.asked[0], answered });
  e.answer['elicitation/create'] = { action: 'cancel' };
  reply(calls(call('ask_user', { questions: [questions[0]] })), { content: 'As you like.' });
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('Ask me again') });
  check('… and one left unanswered does not hold the turn', r.result?.stopReason === 'end_turn', r);

  // ---------- What comes with a message ----------
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  reply({ content: 'I see.' });
  await e.ask('session/prompt', {
    sessionId: s,
    prompt: [
      { type: 'text', text: 'Look at ' },
      { type: 'resource_link', name: 'b.js', uri: pathToFileURL(path.join(cwd, 'src/b.js')).href },
      { type: 'text', text: ' and ' },
      { type: 'resource', resource: { uri: `${pathToFileURL(path.join(cwd, 'a.txt')).href}#L2-3`, mimeType: 'text/plain', text: 'TWO (unsaved)\nthree' } },
      { type: 'text', text: ' and ' },
      { type: 'resource_link', name: 'docs', uri: 'https://example.com/docs' },
      { type: 'image', mimeType: 'image/png', data: PNG },
    ],
  });
  let sent = lastUser();
  check('a linked file is mentioned, and its text comes along', sent.includes('Look at @src/b.js') && sent.includes('export const b = 1'), sent);
  check('… a passage the editor brings is there as it is in the editor', sent.includes('a.txt (lines 2-3)') && sent.includes('TWO (unsaved)'), sent);
  check('… a page is a link, and a picture a picture', sent.includes('[docs](https://example.com/docs)') && sent.includes(`data:image/png;base64,${PNG}`), sent.slice(0, 400));
  r = await e.ask('session/prompt', { sessionId: s, prompt: [{ type: 'image', mimeType: 'image/png', data: 'bm90IGEgcGljdHVyZQ==' }] });
  check('… what is no picture is refused', r.error?.code === -32602, r);
  r = await e.ask('session/prompt', { sessionId: s, prompt: [] });
  check('an empty message too', r.error?.code === -32602, r);

  // ---------- Commands ----------
  reply({ content: 'Hello, Ada!' });
  await e.ask('session/prompt', { sessionId: s, prompt: text('/greet Ada') });
  check('/greet uses the skill', lastUser().includes('Greet Ada warmly.'), lastUser());
  e.clear();
  const judge = (decision, reason) => ({ nonStream: true, when: (p) => String(p.messages[0].content).startsWith('You are the goal check of Silo Harness'), content: JSON.stringify({ decision, reason }) });
  reply({ content: 'Working.' }, judge('not_yet', 'no tests yet'), { content: 'Tests added.' }, judge('met', 'they are there'));
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('/goal the tests exist') });
  check('/goal goes on until it is met, in one turn', r.result?.stopReason === 'end_turn' && e.said(s).includes('Tests added.') && e.of('notice', s).some((u) => u.title.includes('no tests yet')), { said: e.said(s), notices: e.of('notice', s) });
  e.clear();
  state.summary = 'The user changed a.txt, wrote some files and asked about colours; everything is done.';
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('/compact') });
  const folded = e.of('compaction_update');
  check('/compact shortens the conversation and shows it', r.result?.stopReason === 'end_turn' && same(folded.map((u) => u.status), ['in_progress', 'completed']) && folded[1].summary[0].text.includes('colours'), { r, folded });

  // ---------- Stopping, failing ----------
  e.clear();
  e.answer['session/request_permission'] = () => undefined;
  reply(calls(call('bash', { command: 'touch never.txt' })));
  let turn = e.ask('session/prompt', { sessionId: s, prompt: text('Run something') });
  await eventually(() => e.asked.length);
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('And this') });
  check('a second message during a turn is refused', r.error?.code === -32600, r);
  e.notify('session/cancel', { sessionId: s });
  r = await turn;
  check('Stop during a permission request ends the turn as cancelled', same(r.result, { stopReason: 'cancelled' }) && !fs.existsSync(path.join(cwd, 'never.txt')), r);
  reply({ content: 'Too late', delayMs: 5000 });
  turn = e.ask('session/prompt', { sessionId: s, prompt: text('Slowly') });
  await sleep(300);
  e.notify('session/cancel', { sessionId: s });
  const at = Date.now();
  r = await turn;
  check('… and so does Stop while the model answers', same(r.result, { stopReason: 'cancelled' }) && Date.now() - at < 2500, { r, ms: Date.now() - at });
  reply({ status: 400, error: 'mock says no' }, { nonStream: true, status: 400, error: 'mock says no' });
  r = await e.ask('session/prompt', { sessionId: s, prompt: text('Fail') });
  check('a failed call is the turn\'s error, with what the service said', r.error?.code === -32603 && r.error.message.includes('mock says no') && r.error.message.includes('(HTTP 400 · '), r);
  state.replies.length = 0;

  // ---------- Sub-sessions and custom agents ----------
  e.clear();
  const BRIEF = 'Look into it for me.';
  const isSub = (p) => p.messages.some((m) => m.role === 'user' && JSON.stringify(m.content).includes(BRIEF));
  const mainSays = (...list) => reply(...list.map((x) => ({ ...x, when: (p) => !isSub(p) })));
  const subSays = (...list) => reply(...list.map((x) => ({ ...x, when: isSub })));
  const spawns = (more = {}) => calls(call('session_spawn', { title: 'Helper', prompt: BRIEF, ...more }));
  write(path.join(cwd, '.claude', 'agents', 'looker.md'), '---\nname: looker\ndescription: Looks\nmodel: second-model\n---\nYou only look.\n');
  r = await e.ask('session/new', { cwd, mcpServers: [] });
  const s4 = r.result.sessionId;
  await eventually(() => e.of('available_commands_update', s4).length);
  const names = e.of('available_commands_update', s4)[0].availableCommands.map((c) => c.name);
  check('the commands for sub-sessions are there', ['agent', 'spawn', 'merge', 'sessions'].every((c) => names.includes(c)), names);
  e.answer['session/request_permission'] = pick('once');
  mainSays(spawns(), { content: 'I wait for it.' }, { content: 'It is written, says the helper.' });
  subSays(calls(call('write_file', { path: 'helped.txt', content: 'x\n' })), { content: 'I wrote helped.txt.', delayMs: 300 });
  r = await e.ask('session/prompt', { sessionId: s4, prompt: text('Have it written') });
  const cards = e.asked.map((a) => a.toolCall.title);
  check('a sub-session starts after a card, and its own cards are asked in the panel by its name', cards.length === 2 && cards[0].includes('Helper') && cards[1].startsWith('Helper: ') && cards[1].includes('helped.txt') && e.asked[1].toolCall.content.some((c) => c.type === 'diff') && read('helped.txt') === 'x\n', e.asked);
  check('the turn lasts until it is done and its report is answered', r.result?.stopReason === 'end_turn' && e.said(s4).endsWith('It is written, says the helper.') && !e.said(s4).includes('I wrote helped.txt') && lastUser().includes('I wrote helped.txt.'), [r, e.said(s4)]);
  tool = e.of('tool_call', s4).find((u) => u.title.startsWith('Helper: '));
  check('… and what it does is shown, with its name', tool && e.of('tool_call_update', s4).some((u) => u.toolCallId === tool.toolCallId && u.status === 'completed') && e.asked[1].toolCall.toolCallId === tool.toolCallId, e.of('tool_call', s4));
  e.clear();
  mainSays({ content: 'It looked.' });
  subSays({ content: 'Nothing there.', delayMs: 200 });
  r = await e.ask('session/prompt', { sessionId: s4, prompt: text(`/agent looker ${BRIEF}`) });
  check('/agent starts a custom agent, and the turn has what comes of it', r.result?.stopReason === 'end_turn' && e.said(s4).includes('as looker, on second-model') && e.said(s4).endsWith('It looked.') && requests().some((q) => q.payload.model === 'second-model' && JSON.stringify(q.payload.messages).includes('You only look.')), [r, e.said(s4)]);
  r = await e.ask('session/prompt', { sessionId: s4, prompt: text('/rename') });
  check('/rename without a name says what it takes', r.error?.message.includes('/rename <new name>'), r);
  e.clear();
  e.answer['session/request_permission'] = (p) => pick(p.toolCall.kind === 'switch_mode' ? 'build-acceptEdits' : 'once');
  mainSays(spawns({ title: 'Planner', mode: 'plan' }), { content: 'It plans.' }, { content: 'Its plan is up to you.' });
  subSays(calls(call('submit_plan', { title: 'Write q.txt', plan: '1. Write q.txt' })), calls(call('write_file', { path: 'q.txt', content: 'q\n' })), { content: 'Built.' });
  r = await e.ask('session/prompt', { sessionId: s4, prompt: text('Have it planned') });
  check('the plan of a sub-session is shown by its name, and built when you say so', r.result?.stopReason === 'end_turn' && e.asked.some((a) => a.toolCall.title === 'Planner: Write q.txt' && a.toolCall.kind === 'switch_mode') && read('q.txt') === 'q\n', e.asked);
  e.clear();
  e.answer['session/request_permission'] = pick('once');
  mainSays(spawns(), { content: 'I wait.' }, { content: 'Must not be asked.' });
  subSays({ content: 'Too late.', delayMs: 8000 });
  const before = requests().length;
  turn = e.ask('session/prompt', { sessionId: s4, prompt: text('Start one') });
  await eventually(() => e.said(s4).includes('I wait.') && requests().length === before + 3);
  e.notify('session/cancel', { sessionId: s4 });
  const stop = Date.now();
  r = await turn;
  await sleep(300);
  check('Stop while only a sub-session works ends it too, and starts nothing', same(r.result, { stopReason: 'cancelled' }) && Date.now() - stop < 2500 && requests().length === before + 3 && state.replies.length === 1, [r, requests().length - before, state.replies]);
  state.replies.length = 0;
  reply({ content: 'Right.' }, { content: 'I see it was stopped.' });
  r = await e.ask('session/prompt', { sessionId: s4, prompt: text('Never mind') });
  check('… which the agent hears with your next message', r.result?.stopReason === 'end_turn' && JSON.stringify(last().messages).includes('it was stopped'), lastUser());
  state.replies.length = 0;
  r = await e.ask('session/load', { sessionId: s4, cwd, mcpServers: [] });
  check('opened again, it is the conversation and not that of a sub-session', !r.error && e.of('user_message_chunk', s4).some((u) => u.content.text === 'Have it written') && !e.of('user_message_chunk', s4).some((u) => u.content.text === BRIEF), e.of('user_message_chunk', s4));

  // ---------- A sub-session gets no more than its thread ----------
  const threadFiles = (id) => fs.readdirSync(path.join(data, 'editor', id)).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(data, 'editor', id, f), 'utf8')));
  const helper = () => threadFiles(tight).find((x) => x.parentId)?.mode;
  let loose = editor(['--mode', 'bypass']);
  await loose.ask('initialize', { protocolVersion: 1, clientCapabilities: CAN });
  const tight = (await loose.ask('session/new', { cwd, mcpServers: [] })).result.sessionId;
  mainSays(spawns(), { content: 'I wait.' }, { content: 'Good.' });
  subSays({ content: 'Looked.' });
  await loose.ask('session/prompt', { sessionId: tight, prompt: text('Start one') });
  const wide = helper();
  await loose.ask('session/set_mode', { sessionId: tight, modeId: 'acceptEdits' });
  check('a thread put into a tighter mode takes its sub-sessions along, which the panel does not show', wide === 'bypass' && helper() === 'acceptEdits', [wide, helper()]);
  loose.child.stdin.end();
  await loose.ended;
  loose = editor(['--mode', 'bypass']);
  await loose.ask('initialize', { protocolVersion: 1, clientCapabilities: CAN });
  const later = (await loose.ask('session/new', { cwd, mcpServers: [] })).result.sessionId;
  mainSays(spawns(), { content: 'I wait.' }, { content: 'Good.' });
  subSays({ content: 'Looked.' });
  await loose.ask('session/prompt', { sessionId: later, prompt: text('Start one') });
  loose.child.stdin.end();
  await loose.ended;
  r = await e.ask('session/load', { sessionId: later, cwd, mcpServers: [] });
  await eventually(() => threadFiles(later).find((x) => x.parentId)?.mode === 'ask', 3000);
  check('… and so does one that is opened again where less is allowed', r.result?.modes.currentModeId === 'ask' && threadFiles(later).find((x) => x.parentId)?.mode === 'ask', [r.result?.modes, threadFiles(later).map((x) => x.mode)]);
  state.replies.length = 0;
  for (const sessionId of [tight, later]) await e.ask('session/delete', { sessionId });

  // ---------- Two folders at once, with the editor's servers ----------
  const server = { name: 'tester', command: process.execPath, args: [path.join(projectDir, 'test/support/test-mcp-server.js')], env: [{ name: 'MARK', value: 'x' }] };
  const gone = { name: 'gone', command: path.join(tmp, 'no-such-server'), args: [], env: [] };
  write(path.join(other, '.silo-harness', 'settings.json'), JSON.stringify({ disabledTools: ['web_fetch'] }));
  e.clear();
  r = await e.ask('session/new', { cwd: other, mcpServers: [server, gone] });
  const s2 = r.result.sessionId;
  reply({ when: (m) => JSON.stringify(m).includes('SECOND'), ...calls(call('load_tools', { groups: ['mcp:tester'] }), call('read_file', { path: 'o.txt' })) }, { when: (m) => JSON.stringify(m).includes('SECOND'), content: 'Two.' }, { content: 'One.', delayMs: 200 });
  const both = await Promise.all([e.ask('session/prompt', { sessionId: s, prompt: text('The first') }), e.ask('session/prompt', { sessionId: s2, prompt: text('SECOND') })]);
  check('two threads run at once, each in its folder', both.every((x) => x.result?.stopReason === 'end_turn') && e.said(s) === 'One.' && e.said(s2).includes('Two.') && e.of('tool_call', s2).some((u) => u.locations?.[0].path === path.join(other, 'o.txt')), { one: e.said(s), two: e.said(s2) });
  // (its title is asked for without tools, and may come last)
  const second = requests().filter((q) => q.payload.tools && JSON.stringify(q.payload.messages).includes('SECOND')).at(-1).payload;
  check('… the second with the servers the editor passed on', JSON.stringify(second.tools).includes('mcp__tester__'), second.tools.map((t) => t.function.name));
  check('… told which one is not there', e.of('notice', s2).some((u) => u.title.includes('gone is not available')), e.of('notice', s2));
  await e.ask('session/set_mode', { sessionId: s2, modeId: 'auto' });
  check('… and with a mode of its own', !e.updates.some((u) => u.session === s && u.sessionUpdate === 'current_mode_update'));

  // ---------- Conversations kept ----------
  let list = (await e.ask('session/list', {})).result.sessions;
  check('the conversations are listed, those of sub-sessions not', same(list.map((x) => x.sessionId).sort(), [s, s2, s4].sort()) && list.every((x) => x.cwd === (x.sessionId === s2 ? other : cwd) && x.title && Date.parse(x.updatedAt)), list);
  list = (await e.ask('session/list', { cwd: other })).result.sessions;
  check('… or one folder\'s', same(list.map((x) => x.sessionId), [s2]), list);
  e.child.stdin.end();
  check('the editor leaving ends the agent', (await e.ended) === 0, e.err);
  check('nothing but the protocol was on standard output', e.stray.length === 0, e.stray);
  check('… and nothing went wrong on the other', !/rror/.test(e.err), e.err);

  const f = editor(['--model', 'second-model', '--mode', 'acceptEdits']);
  await f.ask('initialize', { protocolVersion: 1, clientCapabilities: {} });
  r = await f.ask('session/load', { sessionId: s2, cwd: other, mcpServers: [] });
  check('a conversation is opened again, and told from the start', f.said(s2, 'user_message_chunk') === 'SECOND' && f.said(s2).includes('Two.') && f.of('tool_call', s2).some((u) => u.title === 'Read o.txt' && u.status === 'completed'), f.updates);
  check('… in the mode it was given', r.result.modes.currentModeId === 'auto', r.result.modes);
  reply({ content: 'Go on.' });
  await f.ask('session/prompt', { sessionId: s2, prompt: text('And then?') });
  check('… and goes on where it was', last().messages.some((m) => JSON.stringify(m).includes('SECOND')) && last().messages.some((m) => JSON.stringify(m).includes('And then?')), last().messages.length);
  f.clear();
  r = await f.ask('session/resume', { sessionId: s, cwd, mcpServers: [] });
  await sleep(100);
  check('… or goes on without the telling', r.result && !f.of('user_message_chunk').length && !f.of('agent_message_chunk').length, r);
  r = await f.ask('session/new', { cwd, additionalDirectories: [other], mcpServers: [] });
  const s3 = r.result.sessionId;
  check('--mode and --model are what a new thread starts with', option('mode').currentValue === 'acceptEdits' && option('model').currentValue === 'acme/second-model', r.result.configOptions);
  reply(calls(call('write_file', { path: path.join(other, 'w.txt'), content: 'w\n' })), { content: 'Ok.' });
  await f.ask('session/prompt', { sessionId: s3, prompt: text('Write there') });
  check('a second folder of the thread is worked in as the first', fs.existsSync(path.join(other, 'w.txt')) && !f.asked.length, f.asked);
  check('an editor without forms is offered no questions', !last().tools.some((t) => t.function.name === 'ask_user'), last().tools.map((t) => t.function.name));
  await f.ask('session/delete', { sessionId: s2 });
  list = (await f.ask('session/list', {})).result.sessions;
  check('a deleted one is gone', !list.some((x) => x.sessionId === s2) && !fs.existsSync(path.join(data, 'editor', s2)), list);
  r = await f.ask('session/load', { sessionId: s2, cwd: other, mcpServers: [] });
  check('… and is not found', r.error?.code === -32002, r);
  r = await f.ask('session/load', { sessionId: '../../config', cwd: other, mcpServers: [] });
  check('… nor is what is no session\'s id', r.error?.code === -32002, r);
  await f.ask('session/close', { sessionId: s3 });
  r = await f.ask('session/prompt', { sessionId: s3, prompt: text('Still there?') });
  check('a closed one takes no message', r.error?.code === -32002, r);

  // An editor that quits in the middle of a turn
  reply(calls(call('bash', { command: `node -e "setInterval(() => require('fs').writeFileSync('${path.join(tmp, 'alive')}', String(Date.now())), 50)"` })));
  f.answer['session/request_permission'] = pick('once');
  void f.ask('session/prompt', { sessionId: s, prompt: text('Start it') });
  await eventually(() => fs.existsSync(path.join(tmp, 'alive')));
  f.child.kill('SIGTERM');
  await f.ended;
  const stamp = fs.existsSync(path.join(tmp, 'alive')) && fs.readFileSync(path.join(tmp, 'alive'), 'utf8');
  await sleep(300);
  check('a command that was running ends with the editor', stamp && fs.readFileSync(path.join(tmp, 'alive'), 'utf8') === stamp, f.err);

  // ---------- The app's own files ----------
  check('nothing of the app\'s is written: its settings, its sessions, what Auto mode learned', !['config.json', 'sessions', 'auto-learned.json'].some((x) => fs.existsSync(path.join(data, x))), fs.readdirSync(data));
  const noted = fs.readdirSync(path.join(data, 'audit')).flatMap((n) => fs.readFileSync(path.join(data, 'audit', n), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  check('its runs are in the audit log, and what a person allowed in the editor', noted.every((l) => l.source === 'silo acp') && noted.some((l) => l.event === 'run.start') && noted.some((l) => l.event === 'tool' && l.by === 'person' && l.from === 'editor' && l.decision === 'allowed') && noted.some((l) => l.by === 'person' && l.decision === 'refused'), noted.slice(0, 3));
  const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
  check('the conversations are the user\'s alone', mode(path.join(data, 'editor')) === '700' && mode(path.join(data, 'editor', s)) === '700', mode(path.join(data, 'editor')));

  if (process.env.SILO_ACP_WIRE) fs.writeFileSync(process.env.SILO_ACP_WIRE, JSON.stringify(wire));
  await mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
