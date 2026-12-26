// Settings → Agents, its main side: what the form reads of an agent's file, and what a save writes. Only the lines of what
// changed; a new file and a copy; what is refused and why; the models that are not there; and "Try it", a session that
// runs as the agent. In a real App against the mock model.
// Run: npm run build && node test/agent-edit.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-agent-edit-')));
const mine = path.join(tmp, 'home-config');
process.env.SILO_HARNESS_CONFIG_DIR = mine;
const { editFrontmatter, parseFrontmatter } = dist('platform/frontmatter.js');
const { createApp } = dist('app/app.js');
const { setupWorktrees } = dist('app/worktrees.js');
const { setupSubagents } = dist('subagents/setup.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, same, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
const read = (file) => fs.readFileSync(file, 'utf8');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' }).toString();

(async () => {
  // ---------- 1. The header of a file ----------
  const raw = "---\n# Ours, ask Kim\nname: reviewer\ndescription: >\n  Reviews code.\n  Use it often.\ntools:\n- Read   # only looking\n- Grep\n\ncolor: blue\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\n\nYou review.\n";
  check('1: nothing changed, nothing written', editFrontmatter(raw, {}) === raw && editFrontmatter(raw, {}, 'You review.') === raw);
  check('1: one key changes its own lines only', editFrontmatter(raw, { description: 'Reviews.' }) === raw.replace('>\n  Reviews code.\n  Use it often.', 'Reviews.'), editFrontmatter(raw, { description: 'Reviews.' }));
  check('1: … a list under it too, the blank line after it stays', editFrontmatter(raw, { tools: 'Read, Edit' }) === raw.replace('\n- Read   # only looking\n- Grep', ' Read, Edit'), editFrontmatter(raw, { tools: 'Read, Edit' }));
  check('1: taken out, and one added at the end', editFrontmatter(raw, { color: null, model: 'haiku' }) === raw.replace('color: blue\n', '').replace('---\n\nYou', 'model: haiku\n---\n\nYou'));
  check('1: another text under it', editFrontmatter(raw, {}, 'You look.\n\nTwice.') === raw.replace('You review.', 'You look.\n\nTwice.'));
  check('1: a file with \\r\\n and a mark at its start keeps both', editFrontmatter(`\uFEFF${raw.replace(/\n/g, '\r\n')}`, { color: 'red' }) === `\uFEFF${raw.replace('blue', 'red').replace(/\n/g, '\r\n')}`);
  check('1: a text without a header gets one', editFrontmatter('', { name: 'x' }, 'Do it.') === '---\nname: x\n---\nDo it.\n', editFrontmatter('', { name: 'x' }, 'Do it.'));
  const odd = ['Use it: always', '- a dash', 'yes', '42', '2026-01-02', 'say "hi" # not a comment', "it's", 'back\\slash', '[a, b]', '{x}', 'öäü 你好', 'One line.\n\n  Indented, then\n"quoted": x', 'ends with:', '@me', 'a\tb', '*', 'C:\\x'];
  const back = odd.map((v) => parseFrontmatter(editFrontmatter('---\nname: x\n---\n', { description: v })).data.description);
  check('1: any text comes back as it was written', same(back, odd), back.filter((b, i) => b !== odd[i]));

  // ---------- 2. In the app ----------
  const mock = await startMock();
  const { state } = mock;
  state.models = ['mock-model', 'claude-haiku-5-5'];
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  write(path.join(project, 'a.txt'), 'a\n');
  git(project, 'init', '-q');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'one');
  const gw = { type: 'openai-compatible', label: 'Gateway', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' };
  let cfg = testConfig({ provider: 'gw', providers: { gw }, workingDirectory: project, permissionMode: 'acceptEdits', maxTurns: 5, autoTitles: false, autoCompact: false });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  setupWorktrees(app);
  setupSubagents(app);
  const rpc = (m, ...args) => app.invokeRpc(m, args);
  const fails = (m, ...args) => rpc(m, ...args).then(() => null, (e) => e.message);
  const draft = (o = {}) => ({ name: 'reviewer', description: 'Reviews code. Use it after an edit.', instructions: 'You review code.', tools: '', model: '', mode: '', worktree: false, ...o });
  const byName = async (n) => (await rpc('agents.list')).find((a) => a.name === n);

  // ---------- 2a. A new one ----------
  const made = await rpc('agents.save', draft({ tools: 'Read Grep,Bash', model: 'haiku', mode: 'plan', worktree: true }), { scope: 'user' });
  const file = path.join(mine, 'agents', 'reviewer.md');
  check('2: a new one of yours is a file in your folder', read(file) === '---\nname: reviewer\ndescription: Reviews code. Use it after an edit.\ntools: Read, Grep, Bash\nmodel: haiku\nmode: plan\nisolation: worktree\n---\nYou review code.\n', read(file));
  check('2: … and in the list that comes back', made.name === 'reviewer' && same(made.agents.filter((a) => a.source !== 'builtin').map((a) => [a.name, a.source, a.path, a.mode]), [['reviewer', 'user', file, 'plan']]), made);
  await rpc('agents.save', draft({ name: 'Writer', description: '' }), { scope: 'project' });
  check('2: one of the project: its own folder, and only the keys that say something', read(path.join(project, '.silo-harness/agents/writer.md')) === '---\nname: Writer\n---\nYou review code.\n');
  fs.rmSync(path.join(project, '.silo-harness'), { recursive: true });
  write(path.join(project, '.claude/agents/README.md'), '# Ours\n');
  await rpc('agents.save', draft({ name: 'writer' }), { scope: 'project' });
  check('2: … beside the ones it has already', fs.existsSync(path.join(project, '.claude/agents/writer.md')));
  check('2: a name is letters, numbers and dashes, and not taken', /letters, numbers and dashes/.test(await fails('agents.save', draft({ name: 'code reviewer' }), { scope: 'user' })) && /Give it a name/.test(await fails('agents.save', draft({ name: ' ' }), { scope: 'user' })) && /named reviewer already/.test(await fails('agents.save', draft({ name: 'Reviewer' }), { scope: 'user' })) && /letters/.test(await fails('agents.save', draft({ name: '../x' }), { scope: 'user' })));
  check('2: … one of yours that the project has would never be read', /goes before yours/.test(await fails('agents.save', draft({ name: 'writer' }), { scope: 'user' })));
  check('2: no instructions, and a tool that is none, are refused', /Write its instructions/.test(await fails('agents.save', draft({ name: 'x', instructions: ' \n' }), { scope: 'user' })) && /no tool named Teleport\./.test(await fails('agents.save', draft({ name: 'x', tools: 'Read, Teleport' }), { scope: 'user' })) && !fs.existsSync(path.join(mine, 'agents/x.md')));
  write(path.join(mine, 'agents', 'notes.md'), 'not an agent');
  await rpc('agents.save', draft({ name: 'notes' }), { scope: 'user' });
  check('2: a file that is there is never written over', read(path.join(mine, 'agents', 'notes.md')) === 'not an agent' && fs.existsSync(path.join(mine, 'agents', 'notes-2.md')));

  // ---------- 2b. A change ----------
  const theirs = path.join(project, '.claude/agents/team/old.md');
  const before = '---\r\nname: old\r\ndescription: Old one.\r\ntools: Read, Teleport\r\npermissionMode: default\r\neffort: high\r\nskills: tidy\r\n---\r\n\r\nYou do it.\r\n';
  write(theirs, before);
  const opened = await rpc('agents.open', 'old');
  check('3: what the form gets of a file', same({ ...opened, raw: '' }, { name: 'old', description: 'Old one.', instructions: 'You do it.', tools: 'Read, Teleport', model: '', mode: 'ask', worktree: false, also: ['effort', 'skills'], raw: '' }) && opened.raw === before, opened);
  const edit = (o, was = opened.raw, name = 'old') => rpc('agents.save', { ...opened, ...o }, { edit: name, was });
  await edit({});
  check('3: saved as it was: the same bytes', read(theirs) === before);
  await edit({ mode: 'bypass', description: 'New: one.' });
  const after = before.replace('Old one.', '"New: one."').replace('permissionMode: default', 'permissionMode: bypassPermissions');
  check('3: two fields: their lines, in the words the file uses; the rest stays, a tool it cannot know too', read(theirs) === after, read(theirs));
  check('3: a file somebody changed since is left alone', /changed while you were writing/.test(await edit({ name: 'other' }).catch((e) => e.message)) && read(theirs) === after);
  app.updateConfig({ agentsOff: ['OLD', 'reviewer'], agentModels: { old: 'gw:mock-model' } });
  const re = await edit({ name: 'newer', mode: '', description: 'Old one.' }, after);
  check('3: another name: the same file, and what you set for it goes with it', re.name === 'newer' && /^name: newer\r$/m.test(read(theirs)) && !/permissionMode/.test(read(theirs)) && same(app.config().agentsOff, ['newer', 'reviewer']) && same(app.config().agentModels, { newer: 'gw:mock-model' }), app.config().agentsOff);
  app.updateConfig({ agentsOff: [], agentModels: {} });
  const outside = path.join(tmp, 'outside.md');
  write(outside, '---\nname: linked\ndescription: L.\n---\nL.\n');
  fs.symlinkSync(outside, path.join(project, '.claude/agents/linked.md'));
  const l = await rpc('agents.open', 'linked');
  check("3: a link in the project that leads out of it is not written through", /link to a file outside this project/.test(await fails('agents.save', { ...l, description: 'x' }, { edit: 'linked', was: l.raw })) && /L\./.test(read(outside)));
  fs.rmSync(path.join(project, '.claude/agents/linked.md'));
  const old = path.join(project, '.claude/agents/prüfer.md');
  const bytes = (text) => Buffer.from(text, 'latin1');
  fs.writeFileSync(old, bytes('---\nname: pruefer\ndescription: Prüft.\n---\nGrüße.\n'));
  const p = await rpc('agents.open', 'pruefer');
  await rpc('agents.save', { ...p, model: 'haiku' }, { edit: 'pruefer', was: p.raw });
  check('3: a file that is not UTF-8 is read as it is meant, and keeps its bytes', p.instructions === 'Grüße.' && fs.readFileSync(old).equals(bytes('---\nname: pruefer\ndescription: Prüft.\nmodel: haiku\n---\nGrüße.\n')), p);
  fs.rmSync(old);

  // ---------- 2bb. A form left open while another project comes on screen ----------
  const second = path.join(tmp, 'customer-b');
  const b = path.join(second, '.silo-harness/agents/newer.md');
  write(b, '---\nname: newer\n---\nOf B.\n');
  const here = await rpc('agents.open', 'newer');
  app.updateConfig({ workingDirectory: second });
  const there = await rpc('agents.save', { ...here, instructions: 'Of A.' }, { edit: 'newer', was: here.raw }, project);
  check('3: a change goes to the project its form was opened in, not to the one on screen', /Of A\./.test(read(theirs)) && read(b) === '---\nname: newer\n---\nOf B.\n' && there.agents.find((a) => a.name === 'newer').path === b, there.agents);
  await rpc('agents.save', draft({ name: 'acme-only' }), { scope: 'project' }, project);
  check('3: … a new one too, and a session that tries it starts there', fs.existsSync(path.join(project, '.claude/agents/acme-only.md')) && !fs.existsSync(path.join(second, '.silo-harness/agents/acme-only.md')) && app.store.get(await rpc('agents.try', 'acme-only', project)).cwd === project);
  check('3: … and one whose project is gone is refused', /gone is not there any more\. Nothing was written/.test(await fails('agents.save', draft({ name: 'x' }), { scope: 'project' }, path.join(tmp, 'gone'))));
  app.updateConfig({ workingDirectory: project });
  fs.rmSync(path.join(project, '.claude/agents/acme-only.md'));

  // ---------- 2c. The app's own, and copies ----------
  const explore = await rpc('agents.open', 'Explore');
  check("4: the app's own can be read", explore.mode === 'plan' && explore.tools === 'Read, Grep, Glob, WebFetch, WebSearch' && /You change nothing/.test(explore.instructions) && (await byName('Explore')).source === 'builtin');
  check('4: … and not written, only copied', /Copy it\./.test(await fails('agents.save', { ...explore, description: 'x' }, { edit: 'Explore', was: explore.raw })));
  await rpc('agents.save', { ...explore, model: 'haiku' }, { scope: 'user', like: 'Explore' });
  check('4: a copy with its name takes its place', (await byName('Explore')).source === 'user' && (await rpc('agents.list')).filter((a) => a.name === 'Explore').length === 1 && read(path.join(mine, 'agents/explore.md')) === explore.raw.replace('mode: plan\n', 'mode: plan\nmodel: haiku\n'), read(path.join(mine, 'agents/explore.md')).slice(0, 400));
  const from = await rpc('agents.open', 'newer');
  await rpc('agents.save', { ...from, name: 'newer-copy' }, { scope: 'project', like: 'newer' });
  check('4: a copy keeps what the form does not know', /effort: high\r\nskills: tidy\r\n/.test(read(path.join(project, '.claude/agents/newer-copy.md'))));

  // Import…: the file is read for the form, and only a save writes it
  const { readAgentText } = dist('workspace');
  const brought = '---\n# From elsewhere\ndescription: Tests.\ntools: Read\ncolor: green\n---\nYou test.\n';
  const got = readAgentText(brought, '/elsewhere/tester.md');
  check("4: a file from elsewhere: the form's fields, its file's name where it has none, and what the form does not know", got.name === 'tester' && got.description === 'Tests.' && got.tools === 'Read' && same(got.also, ['color']) && got.raw === brought && !(await byName('tester')), got);
  await rpc('agents.save', { ...got, description: 'Writes tests.' }, { scope: 'user', raw: got.raw });
  check('4: … saved with all of it', read(path.join(mine, 'agents/tester.md')) === brought.replace('Tests.', 'Writes tests.').replace('color: green\n', 'color: green\nname: tester\n'), read(path.join(mine, 'agents/tester.md')));

  // ---------- 3. A model that is not there ----------
  await rpc('agents.save', draft({ name: 'sonneteer', model: 'sonnet', mode: 'bypass' }), { scope: 'project' });
  const missing = await rpc('agents.missingModels');
  check('5: said in Settings, for those only', same(missing, { sonneteer: 'sonnet not found, uses mock-model' }), missing);
  const cards = [];
  await app.tools.list().find((t) => t.name === 'session_spawn').run({ title: 'T', prompt: 'P', agent: 'sonneteer' }, { sessionId: app.runtime.foregroundId(), cwd: project, app, approve: async (_n, detail) => (cards.push(detail), { ok: false, message: 'no' }) });
  check('5: … and on the card, in the same words', /\nModel: sonnet not found, uses mock-model\n/.test(cards[0]), cards[0]);

  // ---------- 4. Try it ----------
  const P = app.runtime.foregroundId();
  const id = await rpc('agents.try', 'Explore');
  const s = app.store.get(id);
  check('6: a session of yours that runs as the agent, in this folder', s.agent.name === 'Explore' && s.origin === 'user' && !s.parentId && s.cwd === project && s.model.model === 'claude-haiku-5-5' && s.mode === 'plan' && app.runtime.foregroundId() === P, s);
  app.showSession(id);
  app.runtime.send(id, 'Where is a.txt?');
  await waitFor(() => !app.runtime.running().length, 15000, 'the run');
  const sent = state.requests.filter((r) => r.payload?.stream).at(-1).payload;
  check('6: … with its instructions and its tools', /You explore code/.test(JSON.stringify(sent.messages)) && sent.tools.some((t) => t.function.name === 'grep') && !sent.tools.some((t) => /edit_file|bash/.test(t.function.name)), sent.tools.map((t) => t.function.name));
  app.showSession(P);
  check('6: it stays when something was said in it', !!app.store.get(id));
  const loose = app.store.get(await rpc('agents.try', 'sonneteer'));
  check("6: a project's file loosens nothing here either", loose.mode === 'acceptEdits' && loose.model.model === 'mock-model');
  const apart = await rpc('agents.try', 'reviewer');
  const dir = app.store.get(apart).cwd;
  check('6: one that works apart gets its worktree', dir !== project && fs.existsSync(path.join(dir, 'a.txt')), dir);
  app.showSession(apart);
  app.showSession(P);
  await waitFor(() => !fs.existsSync(dir), 10000, 'the worktree to go');
  check('6: … and left without a word it is gone, with the worktree', !app.store.get(apart));
  app.updateConfig({ agentsOff: ['Explore'] });
  check('6: one that is off says so', /turned off/.test(await fails('agents.try', 'Explore')));

  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
