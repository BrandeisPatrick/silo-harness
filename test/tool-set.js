// Which tools a request offers: optional tool families and their prompt sections are dropped with AppConfig.toolSet
// 'essential' and kept with 'auto' and 'all', whatever the window (the families are tool groups now, loaded when
// needed: test/tool-groups.js). Run: node test/tool-set.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { createApp } = require(path.join(projectDir, 'dist/main/app/app.js'));
const { essentialToolsOnly } = require(path.join(projectDir, 'dist/main/agent/agent.js'));
const { ArtifactStore } = require(path.join(projectDir, 'dist/main/outputs/artifacts.js'));
const { startMock } = require('./support/mock-model.js');
const { check, done, sleep } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-toolset-'));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  let config = testConfig({
    provider: 'portkey',
    ollama: { baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock' },
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock', contextWindow: 200000 },
    workingDirectory: project, permissionMode: 'bypass', maxTurns: 6, autoTitles: false, autoCompact: false, toolSet: 'auto',
  });
  const app = createApp({
    userData: tmp,
    appRoot: projectDir,
    loadConfig: () => config,
    saveConfig: (c) => (config = c),
    browser: () => ({ navigate: async () => 'ok' }),
    artifacts: new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(projectDir, 'dist/renderer') }),
  });
  const tool = (name, extra = {}) => ({ name, description: `test tool ${name}`, parameters: { type: 'object', properties: {} }, run: async () => ({ content: 'ok' }), ...extra });
  app.tools.register(tool('always_there'));
  app.tools.register(tool('only_when_room', { optional: true }));
  app.prompt.add('always', () => 'SECTION-ALWAYS');
  app.prompt.add('roomy', () => 'SECTION-OPTIONAL', { optional: true });

  /** One run with this window and setting; returns the tool names and the system prompt the model was sent. */
  async function ask(contextWindow, toolSet) {
    app.updateConfig((c) => ({ ...c, toolSet, portkey: { ...c.portkey, contextWindow } }));
    const before = state.requests.length;
    state.replies.push({ content: 'ok' });
    const s = app.runtime.create({ foreground: false });
    app.runtime.send(s.id, 'hello');
    const until = Date.now() + 5000;
    while (app.runtime.isRunning(s.id) && Date.now() < until) await sleep(15);
    const req = state.requests.slice(before).find((r) => r.url === '/v1/chat/completions' && r.payload.stream);
    return { names: (req?.payload.tools ?? []).map((t) => t.function.name), system: String(req?.payload.messages?.[0]?.content ?? '') };
  }

  // Changed on purpose: the window no longer decides. Below 32k tokens 'auto' used to drop the optional families, since
  // every definition went with every request; as tool groups they cost nothing until a session loads them.
  check('the decision follows the setting alone', essentialToolsOnly({ ...config, toolSet: 'auto', portkey: { ...config.portkey, contextWindow: 16000 } }) === false && essentialToolsOnly({ ...config, toolSet: 'all', portkey: { ...config.portkey, contextWindow: 4096 } }) === false && essentialToolsOnly({ ...config, toolSet: 'essential' }) === true);
  check('a local model with a small num_ctx too', essentialToolsOnly({ ...config, provider: 'ollama', toolSet: 'auto' }) === false);

  const big = await ask(200000, 'auto');
  check('auto with a large window offers every tool', big.names.includes('always_there') && big.names.includes('only_when_room') && big.names.includes('read_file'), big.names);
  check('…and every prompt section, without the note', big.system.includes('SECTION-ALWAYS') && big.system.includes('SECTION-OPTIONAL') && !/turned off/.test(big.system));

  const small = await ask(16000, 'auto');
  // Changed on purpose (see above): a small window under 'auto' keeps them
  check('auto with a small window keeps the optional tools and their sections', small.names.includes('only_when_room') && small.system.includes('SECTION-OPTIONAL') && !/turned off/.test(small.system), small.names);

  const forced = await ask(16000, 'all');
  check('"all" keeps them on a small window', forced.names.includes('only_when_room') && forced.system.includes('SECTION-OPTIONAL') && !/turned off/.test(forced.system), forced.names);

  const trimmed = await ask(200000, 'essential');
  check('"essential" drops them on a large window', !trimmed.names.includes('only_when_room') && trimmed.names.includes('always_there') && !trimmed.system.includes('SECTION-OPTIONAL'), trimmed.names);
  check('…and says what is off', /turned off/.test(trimmed.system) && /Settings/.test(trimmed.system) && trimmed.names.includes('read_file') && trimmed.names.includes('bash'));

  // ---- Registered tools: the app asks for those that do not, and a built-in tool's name is taken ----
  const ran = [];
  const counted = (name, extra) => tool(name, { parameters: { type: 'object', properties: { what: { type: 'string' } } }, run: async (a) => (ran.push([name, a]), { content: `${name} ran` }), ...extra });
  app.tools.register(counted('writes_things', {}));
  app.tools.register(counted('only_reads', { readOnly: true }));
  app.tools.register(counted('asks_alone', { asksItself: true }));
  const events = [];
  let answer = () => ({ approved: true });
  app.events.on((_id, ev) => {
    events.push(ev);
    if (ev.type === 'approval_request') setTimeout(() => { const a = answer(); app.runtime.respondApproval(ev.id, a.approved, !!a.always); }, 5);
  });
  /** One call of `name` in a session: its cards, its result and the tools of the request. */
  async function call(mode, name, args, session) {
    app.updateConfig({ permissionMode: mode, toolSet: 'auto' });
    const from = events.length;
    const at = ran.length;
    const before = state.requests.length;
    state.replies.push({ toolCalls: [{ id: `c${from}`, name, args }] }, { content: 'done' });
    const id = session ?? app.runtime.create({ foreground: false }).id;
    app.runtime.send(id, `use ${name}`);
    const until = Date.now() + 5000;
    while (app.runtime.isRunning(id) && Date.now() < until) await sleep(15);
    const seen = events.slice(from);
    const names = (state.requests.slice(before).find((r) => r.payload.stream)?.payload.tools ?? []).map((t) => t.function.name);
    return { id, names, cards: seen.filter((e) => e.type === 'approval_request'), result: seen.find((e) => e.type === 'tool_end')?.result, ran: ran.slice(at) };
  }

  let r = await call('ask', 'writes_things', { what: 'a file' });
  check('a registered tool that is not read-only and does not ask gets a card', r.cards.length === 1 && r.cards[0].name === 'writes_things' && r.cards[0].detail.includes('"a file"') && r.result === 'writes_things ran', r);
  check('… which can cover the session, and saves nothing for the project', r.cards[0]?.alwaysLabel === 'Allow writes_things for this session' && r.cards[0]?.projectLabel === '', r.cards[0]);
  answer = () => ({ approved: false });
  r = await call('ask', 'writes_things', { what: 'x' });
  check('… a no keeps it from running', r.cards.length === 1 && r.ran.length === 0 && /denied/.test(r.result), r);
  r = await call('acceptEdits', 'writes_things', {});
  check('… Accept edits asks too', r.cards.length === 1 && r.ran.length === 0, r);
  answer = () => ({ approved: true, always: true });
  r = await call('ask', 'writes_things', {});
  r = await call('ask', 'writes_things', {}, r.id);
  check('… after "for this session" it asks no more there', r.cards.length === 0 && r.ran.length === 1, r);
  r = await call('bypass', 'writes_things', {});
  check('… and Bypass runs it as it runs everything', r.cards.length === 0 && r.ran.length === 1, r);
  r = await call('ask', 'only_reads', {});
  check('a read-only one runs without a card', r.cards.length === 0 && r.ran.length === 1, r);
  r = await call('ask', 'asks_alone', {});
  check('one that says it asks for itself gets none from the app', r.cards.length === 0 && r.ran.length === 1, r);

  const refused = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
  check("a built-in tool's name is refused", /built-in/.test(refused(() => app.tools.register(counted('read_file', { readOnly: true })))));
  check('… and load_tools stays the app\'s own whatever is asked', /load_tools/.test(refused(() => app.tools.register(counted('load_tools', {}), { replace: true }))));
  check('… so is the prefix MCP tools have', /mcp__/.test(refused(() => app.tools.register(counted('mcp__github__get', {})))));
  const back = app.tools.register(counted('list_directory', { readOnly: true }), { replace: true });
  r = await call('ask', 'list_directory', { what: 'mine' });
  check('with replace the model has one tool of that name, the new one', r.names.filter((n) => n === 'list_directory').length === 1 && r.ran.length === 1 && r.result === 'list_directory ran', r);
  back();
  r = await call('ask', 'list_directory', { path: project });
  check('… and the built-in again once it is taken back', r.names.filter((n) => n === 'list_directory').length === 1 && r.ran.length === 0, r);
  const mine = app.tools.register(counted('bash', {}), { replace: true });
  r = await call('ask', 'bash', { what: 'ls' });
  check('a replaced tool that is not read-only asks, though the built-in would not have', r.cards.length === 1 && r.ran.length === 1, r);
  mine();

  // ---- tools.off and deny rules that cover a whole tool: the model is not offered them ----
  const lastRequest = () => state.requests.filter((q) => q.payload?.stream).pop()?.payload;
  const promptOf = (payload) => String(payload?.messages?.[0]?.content ?? '');
  app.updateConfig({ tools: { off: ['bash', 'WebSearch', 'web_f*', 'Write', 'submit_plan'] } });
  r = await call('bypass', 'bash', { command: 'echo hello' });
  check('tools.off: the names it lists are not in the request, the others are', !r.names.includes('bash') && !r.names.includes('write_file') && r.names.includes('edit_file') && r.names.includes('writes_things'), r.names);
  check('… a call by name does not run, and the model reads why', /bash is turned off in the settings \(tools\.off\)/.test(r.result ?? '') && !/hello/.test(r.result), r.result);
  check('… the prompt says so, in the names the model knows', /turned these tools off: bash, terminal_\*, web_search, web_f\*, write_file/.test(promptOf(lastRequest())), promptOf(lastRequest()).match(/turned these.*/)?.[0]);
  check('… a group whose tools are all off is not offered to load', !/"web"|web:/.test(JSON.stringify(lastRequest().tools.find((t) => t.function.name === 'load_tools'))) && !JSON.stringify(lastRequest().tools).includes('terminal_run'));
  r = await call('plan', 'glob', { pattern: '*' });
  check('… submit_plan stays: it ends Plan mode', r.names.includes('submit_plan') && !r.names.includes('bash'), r.names);
  app.updateConfig({ tools: { off: ['writes_things'] } });
  r = await call('bypass', 'writes_things', {});
  check('… a registered tool can be off too', !r.names.includes('writes_things') && r.ran.length === 0, r);

  app.updateConfig({ tools: undefined, permissions: { deny: ['Bash', 'WebFetch', 'Edit(secret/**)', 'only_reads', 'Bash(rm:*)'] } });
  r = await call('bypass', 'bash', { command: 'echo hello' });
  check('a deny rule for a whole tool takes its definition out', !r.names.includes('bash') && !r.names.includes('only_reads'), r.names);
  check('… one for some of its calls does not', r.names.includes('edit_file') && r.names.includes('write_file'), r.names);
  check('… a call by name is refused by the rule, as before', /the user's deny rule Bash refuses this/.test(r.result ?? ''), r.result);
  check('… and the prompt does not go on about it', /turned these tools off: bash, terminal_run, web_fetch\./.test(promptOf(lastRequest())), promptOf(lastRequest()).match(/turned these.*/)?.[0]);
  app.updateConfig({ permissions: { deny: ['Read'] } });
  r = await call('bypass', 'glob', { pattern: '*' });
  check('… Read covers what reads files and what writes them, as the rule does', !['read_file', 'glob', 'grep', 'list_directory', 'write_file', 'edit_file'].some((n) => r.names.includes(n)) && r.names.includes('bash'), r.names);
  app.updateConfig({ permissions: { project: { file: '/x/.silo-harness/settings.json', ask: [], deny: ['Bash'] } } });
  r = await call('bypass', 'bash', { command: 'echo hello' });
  check('… and a rule of the project\'s own file, which the refusal names', !r.names.includes('bash') && /deny rule Bash in \/x\/\.silo-harness\/settings\.json/.test(r.result ?? ''), r.result);
  app.updateConfig({ permissions: undefined });

  // Decided once per run: a change while it works counts from the next message on, so the cached prompt stays whole
  const before = state.requests.length;
  const id = app.runtime.create({ foreground: false }).id;
  const off = app.tools.register(tool('flips', { readOnly: true, run: async () => (app.updateConfig({ tools: { off: ['grep'] }, permissions: { deny: ['glob'] } }), { content: 'flipped' }) }));
  state.replies.push({ toolCalls: [{ id: 'f1', name: 'flips', args: {} }] }, { content: 'done' });
  app.runtime.send(id, 'flip');
  while (app.runtime.isRunning(id)) await sleep(15);
  const [one, two] = state.requests.slice(before).filter((q) => q.payload?.stream).map((q) => q.payload);
  check('a change during a run leaves its tools and prompt as they were', JSON.stringify(one.tools) === JSON.stringify(two.tools) && promptOf(one) === promptOf(two) && JSON.stringify(two.tools).includes('"grep"'));
  state.replies.push({ content: 'done' });
  app.runtime.send(id, 'again');
  while (app.runtime.isRunning(id)) await sleep(15);
  const three = lastRequest().tools.map((t) => t.function.name);
  check('… and holds from the next one on', !three.includes('grep') && !three.includes('glob') && three.includes('read_file'), three);
  off();
  app.updateConfig({ tools: undefined, permissions: undefined });

  await app.runQuit?.();
  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
