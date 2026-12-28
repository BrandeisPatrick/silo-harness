// The tools mods give the agent: contributes.tools in mod.json, the server their tools stand for in a session, the
// cards, rules and modes that decide a call, and the way to the page and back. A real app on a mock model; the window
// is a stand-in that answers the pushes. Run: npm run build && node test/mod-tools.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const { testConfig } = require('./support/config.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-mod-tools-')));
const HOME = path.join(tmp, 'home');
process.env.SILO_HARNESS_CONFIG_DIR = HOME;
const dist = (f) => require(path.join(projectDir, 'dist', 'main', f));
const { createApp } = dist('app/app.js');
const { McpManager } = dist('mcp/index.js');
const { createMods } = dist('mods/mods.js');
const { modServerName, runsFreely } = dist('mods/tools.js');
const { validateManifest } = dist('mods/manifest.js');

const PAGE = '<!doctype html><p>hi</p>';
const count = { name: 'count_words', description: 'Count the words of a text.', readOnly: true, parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } };
const manifest = (id, o = {}) => ({
  protocol: 1,
  id,
  name: o.name ?? id,
  version: '0.1.0',
  permissions: o.permissions ?? ['tools'],
  contributes: { views: o.views ?? [{ id: 'main', title: 'Main', entry: 'page.html', seat: 'worker' }], tools: o.tools ?? [count] },
});
function writeMod(root, id, o) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'page.html'), PAGE);
  fs.writeFileSync(path.join(dir, 'mod.json'), JSON.stringify(manifest(id, o)));
  return dir;
}

(async () => {
  // ---------- mod.json ----------
  {
    const dir = writeMod(path.join(tmp, 'plain'), 'plain');
    const problems = (o) => validateManifest(manifest('plain', o), dir, 'plain').problems;
    const said = (o, re) => problems(o).some((p) => !p.warning && re.test(p.message));
    const good = validateManifest(manifest('plain'), dir, 'plain');
    check('mod.json: a tool is read as written', good.problems.length === 0 && same(good.manifest.contributes.tools, [count].map(({ name, description, parameters, readOnly }) => ({ name, description, parameters, readOnly }))), good);
    check('… without parameters it takes none', same(validateManifest(manifest('plain', { tools: [{ name: 'now', description: 'd' }] }), dir, 'plain').manifest.contributes.tools[0].parameters, { type: 'object', properties: {} }));
    check('… the permission is needed', said({ permissions: [] }, /needs the "tools" permission/));
    check('… and a view that answers', said({ views: [] }, /a view must answer them/));
    check('… a name the model can call', said({ tools: [{ ...count, name: 'Count words' }] }, /tools\[0\]\.name/) && said({ tools: [{ ...count, name: 'a__b' }] }, /tools\[0\]\.name/) && said({ tools: [count, count] }, /used by another tool/));
    check('… a description', said({ tools: [{ ...count, description: ' ' }] }, /tools\[0\]\.description/));
    check('… a schema of an object', said({ tools: [{ ...count, parameters: { type: 'string' } }] }, /JSON schema of an object/));
    check('… that is one: a service refuses every request with a broken one', said({ tools: [{ ...count, parameters: { type: 'object', properties: { a: { type: 'strng' } } } }] }, /not a valid JSON schema/), problems({ tools: [{ ...count, parameters: { type: 'object', properties: { a: { type: 'strng' } } } }] }));
    check('… a time from 1 to 600 seconds', said({ tools: [{ ...count, timeout: 0 }] }, /timeout/) && said({ tools: [{ ...count, timeout: 601 }] }, /timeout/));
    check('… 20 at most', said({ tools: Array.from({ length: 21 }, (_, i) => ({ ...count, name: `t${i}` })) }, /at most 20/));
    check('… only a tab to answer them is a warning', problems({ views: [{ id: 'main', title: 'M', entry: 'page.html', seat: 'tab' }] }).some((p) => p.warning && /only once it was opened/.test(p.message)));
  }

  // ---------- Names and what runs without a card ----------
  check('the server is the mod: a project\'s or a plugin\'s never shares yours', same(['user', 'bundled', 'project', 'plugin'].map((scope) => modServerName({ id: 'words', scope, plugin: 'kit' })), ['mod_words', 'mod_words', 'mod_project_words', 'mod_plugin_kit_words']));
  check('read-only runs freely', runsFreely(count, { granted: ['tools', 'session:read'] }) && !runsFreely({ ...count, readOnly: undefined }, { granted: ['tools'] }));
  check('… but not where what it was handed can leave, or something can change', ['network', 'session:send', 'config:write', 'schedules'].every((p) => !runsFreely(count, { granted: ['tools', p] })));

  // ---------- In a session ----------
  const { state, port, close } = await startMock();
  const baseURL = `http://127.0.0.1:${port}/v1`;
  const project = path.join(tmp, 'project');
  const other = path.join(tmp, 'other');
  for (const d of [project, other]) fs.mkdirSync(d);
  writeMod(path.join(HOME, 'mods'), 'words', { name: 'Word count', tools: [count, { name: 'save_note', description: 'Keep a note.', parameters: { type: 'object', properties: { note: { type: 'string' } } } }, { name: 'slow', description: 'Never answers.', timeout: 1 }] });
  writeMod(path.join(project, '.silo-harness', 'mods'), 'local', { name: 'Local', tools: [{ name: 'where', description: 'Where am I.', readOnly: true }] });
  let cfg = testConfig({ provider: 'portkey', portkey: { baseURL, apiKey: 'k', model: 'mock' }, autoTitles: false, workingDirectory: project, permissionMode: 'ask' });
  const userData = path.join(tmp, 'data');
  let answer = () => ({ result: null });
  const asked = [];
  const app = createApp({
    userData,
    appRoot: projectDir,
    loadConfig: () => cfg,
    saveConfig: (c) => (cfg = c),
    mcp: (self) => new McpManager({ getConfig: () => self.config(), saveConfig: () => undefined, cwd: () => self.config().workingDirectory }),
  });
  // The window: what the app pushes to it, and what a page would answer
  app.setWindow({
    isDestroyed: () => false,
    webContents: {
      send: (_channel, name, p) => {
        if (name !== 'mods:tool') return;
        asked.push(p);
        const r = answer(p);
        if (r) setTimeout(() => void app.invokeRpc('mods.toolResult', [p.id, r]), 5);
      },
    },
  });
  const mods = createMods(app, { trash: async () => undefined, reveal: () => undefined, chooseImage: async () => null });
  const rt = app.runtime;
  const names = (folder) => app.mcp.view(folder).tools().map((t) => t.name).sort();
  check('a mod that is off gives nothing', names(project).length === 0, names(project));
  await app.invokeRpc('mods.setEnabled', ['words', true]);
  check('on: its tools are there, as a server\'s', same(names(project), ['mcp__mod_words__count_words', 'mcp__mod_words__save_note', 'mcp__mod_words__slow']), names(project));
  check('… loaded as a group of their own, which the prompt names', /^- mcp:mod_words \(3 tools\): count_words, save_note, slow$/m.test(app.mcp.view(project).describe(true)), app.mcp.view(project).describe(true));
  check('… and no list of servers shows it', app.mcp.list().length === 0);
  const localKey = mods.registry.list().find((m) => m.id === 'local').key;
  await app.invokeRpc('mods.setEnabled', [localKey, true]);
  check('a project\'s mod gives its tools to sessions of that project', names(project).includes('mcp__mod_project_local__where') && !names(other).includes('mcp__mod_project_local__where') && names(other).includes('mcp__mod_words__count_words'), [names(project), names(other)]);

  const events = [];
  app.events.on((sid, ev) => events.push({ sid, ...ev }));
  const id = rt.create({ cwd: project }).id;
  const idle = () => waitFor(() => !rt.isRunning(id), 10_000, 'the run to end');
  const reply = (r) => state.replies.push({ delayMs: 0, ...r });
  const toolMsg = (call) => rt.get(id).messages.find((m) => m.role === 'tool' && m.tool_call_id === call)?.content;
  const calls = (...list) => list.map(([cid, name, args]) => ({ id: cid, name, args }));
  const cards = () => events.filter((e) => e.type === 'approval_request');

  // A read-only tool: loaded by its name, answered with no card
  answer = (p) => (p.tool === 'count_words' ? { result: { words: p.input.text.split(' ').length } } : { result: 'kept' });
  reply({ toolCalls: calls(['c1', 'mcp__mod_words__count_words', { text: 'one two three' }]) });
  reply({ content: 'Three.' });
  rt.send(id, 'How many words?');
  await idle();
  check('the agent calls it: the page gets the input and the session', asked.length === 1 && asked[0].mod === 'words' && asked[0].tool === 'count_words' && same(asked[0].input, { text: 'one two three' }) && asked[0].sessionId === id, asked);
  check('… its answer is what the agent reads', /"words": ?3/.test(toolMsg('c1')), toolMsg('c1'));
  check('… read-only: no card', cards().length === 0);
  check('… the row names the mod', same(events.find((e) => e.type === 'tool_start' && e.id === 'c1')?.mcp, { server: 'Word count', tool: 'count_words' }), events.find((e) => e.type === 'tool_start'));

  // One that may change something asks, with the mod's name; for the session covers the mod's other tools too
  reply({ toolCalls: calls(['c2', 'mcp__mod_words__save_note', { note: 'x' }]) });
  reply({ toolCalls: calls(['c3', 'mcp__mod_words__save_note', { note: 'y' }]) });
  reply({ content: 'Kept both.' });
  rt.send(id, 'Keep two notes');
  await waitFor(() => cards().length === 1, 5000, 'the card');
  const card = cards()[0];
  check('one that is not read-only asks, by the mod\'s name', card.alwaysLabel === 'Allow Word count for this session' && card.projectLabel === 'Always allow Word count in this project', card);
  check('… and the page hears nothing before the answer', asked.length === 1);
  rt.respondApproval(card.id, true, true);
  await idle();
  check('… allowed for the session: the second runs', cards().length === 1 && asked.length === 3 && toolMsg('c3') === 'kept', [cards().length, asked.length, toolMsg('c3')]);

  // Arguments are checked before a page sees them, as for the app's own tools
  {
    const n = asked.length;
    answer = (p) => ({ result: p.input });
    reply({ toolCalls: calls(['a1', 'mcp__mod_words__count_words', {}], ['a2', 'mcp__mod_words__count_words', { Text: 12 }]) });
    reply({ content: 'One of them ran.' });
    rt.send(id, 'Check the arguments');
    await idle();
    check('a call without what the tool needs never reaches the page, and the agent reads why', /text is missing/.test(toolMsg('a1')) && asked.length === n + 1, toolMsg('a1'));
    check('… one with a single meaning is put right', same(asked.at(-1).input, { text: '12' }), [asked.at(-1).input, toolMsg('a2')]);
  }

  // What a page gets wrong
  answer = () => ({ error: 'no such text' });
  reply({ toolCalls: calls(['c4', 'mcp__mod_words__count_words', { text: 'a' }]) });
  reply({ content: 'It failed.' });
  rt.send(id, 'Again');
  await idle();
  check('a handler that throws is an error to the agent', toolMsg('c4') === 'Error: no such text', toolMsg('c4'));
  answer = () => null;
  reply({ toolCalls: calls(['c5', 'mcp__mod_words__slow', {}]) });
  reply({ content: 'No answer.' });
  rt.send(id, 'Slow one');
  await idle();
  check('no answer in time: the agent is told, and goes on', /Word count.*gave no answer: did not answer within 1 s/.test(toolMsg('c5')), toolMsg('c5'));

  // Stop ends the wait
  answer = () => null;
  const sofar = asked.length;
  reply({ toolCalls: calls(['c6', 'mcp__mod_words__count_words', { text: 'a' }]) });
  rt.send(id, 'Stop me');
  await waitFor(() => asked.length > sofar, 5000, 'the call');
  const at = Date.now();
  rt.stop(id);
  await idle();
  check('Stop ends a call that waits for a page', Date.now() - at < 1500, Date.now() - at);

  // Rules and Plan mode
  app.updateConfig({ permissionMode: 'plan' });
  const planned = () => (state.requests.at(-1).payload.tools ?? []).map((t) => t.function.name);
  reply({ content: 'A plan.' });
  rt.send(id, 'Plan it');
  await idle();
  check('Plan mode offers the read-only one alone', planned().includes('mcp__mod_words__count_words') && !planned().includes('mcp__mod_words__save_note'), planned().filter((n) => n.startsWith('mcp')));
  app.updateConfig({ permissionMode: 'bypass', permissions: { ...(app.config().permissions ?? {}), deny: ['mcp__mod_words__save_note'] } });
  answer = () => ({ result: 'kept' });
  const before = asked.length;
  reply({ toolCalls: calls(['c7', 'mcp__mod_words__save_note', { note: 'z' }]) });
  reply({ content: 'Refused.' });
  rt.send(id, 'Keep one more');
  await idle();
  check('a deny rule holds in every mode', asked.length === before && /deny rule/.test(toolMsg('c7')), toolMsg('c7'));

  // Without the window, and once it is off
  app.setWindow(null);
  const r = await app.mcp.view(project).call('mcp__mod_words__count_words', { text: 'a' }).then(() => 'ok', (e) => e.message);
  check('no window: said so', /the window is not open/.test(r), r);
  await app.invokeRpc('mods.setEnabled', ['words', false]);
  check('turned off: its tools are gone', !names(project).some((n) => n.startsWith('mcp__mod_words')), names(project));

  // mod_check says what the agent may call
  await app.invokeRpc('mods.setEnabled', ['words', true]);
  const checked = (await app.tools.list().find((t) => t.name === 'mod_check').run({ id: 'words' })).content;
  check('mod_check lists the tools and which ask', /mcp__mod_words__count_words · runs without a card/.test(checked) && /mcp__mod_words__save_note · asks first/.test(checked), checked);
  mods.close();
  check('closed: nothing is left', names(project).length === 0);
  await sleep(10);
  close();
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
