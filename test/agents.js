// Custom agents (docs/agents.md): reading the files and which one wins, the tools one is limited to, the model it runs
// on, and, in a real App against the mock model, a sub-session that runs as one: what its request holds, the approval
// card, /agent, a git worktree, the switch and the model picked in Settings, a later edit of the file, a fork, a
// restart and a rebuild from the history log.
// Run: npm run build && node test/agents.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { parseAgent, loadAgents, agentSources, findAgent, agentsPrompt, agentsOn } = dist('workspace/agents.js');
const { allowsTool, readTools } = dist('workspace/agent-tools.js');
const { agentModel, newestOf } = dist('providers/agent-model.js');
const { splitAgentArgs } = dist('subagents/commands.js');
const { groupsForMessage } = dist('tools/groups.js');
const { SettingsLayer, checkSetting } = dist('config/settings.js');
const { createApp } = dist('app/app.js');
const { setupSubagents } = dist('subagents/setup.js');
const { createHistory } = dist('history/service.js');
const { ArtifactStore } = dist('outputs/artifacts.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-agents-')));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const md = (fields, body = 'Do the work.') => `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${body}\n`;
const parse = (fields, body) => parseAgent(md(fields, body), '/x/a.md', 'project');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' }).toString();

(async () => {
  // ---------- 1. A file ----------
  const a = parse({ name: 'reviewer', description: 'Reviews code.', tools: 'Read, Grep, Bash(git diff *)', model: 'haiku', effort: 'High', isolation: 'worktree', omitClaudeMd: 'true', maxTurns: '7', skills: 'tidy, lint' }, 'Look for bugs.');
  check('1: the fields of a file', a.name === 'reviewer' && a.description === 'Reviews code.' && a.body === 'Look for bugs.' && a.model === 'haiku' && a.effort === 'high' && a.worktree && a.omitInstructions && a.maxTurns === 7 && same(a.skills, ['tidy', 'lint']), a);
  check("1: Claude Code's tool names become this app's", same(a.tools, ['read_file', 'grep', 'bash', 'terminal_*']), a.tools);
  check('1: a command pattern in tools is said to give the whole tool', a.problems.length === 1 && /gives all of Bash/.test(a.problems[0]), a.problems);
  check('1: only a name and a description: every tool, the model of the session', (() => { const p = parse({ name: 'x', description: 'y' }); return p.tools === undefined && p.model === '' && !p.problems.length; })());
  check('1: a file with no name is no agent (a README beside them)', parseAgent('# Our agents\n\nText', '/x/README.md', 'user') === null && parse({ description: 'y' }) === null);
  check('1: … nor one whose name Claude Code would not take', ['-x', 'a:b'].every((n) => parse({ name: JSON.stringify(n), description: 'y' }) === null));
  check('1: no description: said, and the model is not told of it', (() => { const p = parse({ name: 'x' }); return /only you can start it/.test(p.problems[0]) && agentsPrompt([p]) === ''; })());
  check('1: hooks and memory are said not to be used', (() => { const p = parseAgent('---\nname: x\ndescription: y\nmemory: user\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\nZ', '/x', 'user'); return p.problems.length === 2 && p.problems.some((m) => /hooks/.test(m)) && p.problems.some((m) => /memory/.test(m)); })());
  {
    const read = (o) => { const p = parse({ name: 'x', description: 'y', ...o }); return [p.mode, p.problems.join('; ')]; };
    check('1: mode, or permissionMode as Claude Code writes it, in either app\'s words', same([read({ mode: 'plan' }), read({ permissionMode: 'acceptEdits' }), read({ permissionMode: 'default' }), read({ permissionMode: 'bypassPermissions' }), read({ mode: 'plan', permissionMode: 'bypassPermissions' })], [['plan', ''], ['acceptEdits', ''], ['ask', ''], ['bypass', ''], ['plan', '']]));
    check('1: … one that does not exist here is said, and not used', same(read({ permissionMode: 'dontAsk' }), [undefined, 'permissionMode: no such mode here: dontAsk. It is plan, ask, acceptEdits, auto or bypass']) && read({ mode: 'constructor' })[0] === undefined && same(read({}), [undefined, '']), read({ permissionMode: 'dontAsk' }));
  }
  check('1: … and one that would open it up is ignored without a word', parse({ name: 'x', description: 'y', permissionMode: 'bypassPermissions', color: 'blue' }).problems.length === 0);

  // ---------- 2. Its tools ----------
  const tools = (v, field = 'tools') => { const problems = []; return { out: readTools(field, v, problems), problems }; };
  check('2: a list in brackets, under dashes or with commas', same(tools(['Read', 'Edit']).out, ['read_file', 'edit_file', 'edit_document']) && same(tools('Read Edit').out, tools('Read, Edit').out));
  {
    // YAML lets the dashes of a list stand at the edge, and many files are written so
    const p = parseAgent('---\nname: x\ndescription: y\ntools:\n- Read\n# and\n- Grep\nmodel: haiku\n---\nZ', '/x', 'project');
    check('2: … under dashes at the edge too, which once gave every tool', same(p.tools, ['read_file', 'grep']) && p.model === 'haiku' && !p.problems.length, p);
  }
  check('2: * is every tool', tools('*').out === undefined);
  check("2: this app's own names, and patterns", same(tools('web_fetch, browser_*').out, ['web_fetch', 'browser_*']));
  check('2: a whole MCP server, one of its tools, all of them', same(tools('mcp__github, mcp__db__query, mcp__db__*, mcp__*').out, ['mcp__github__*', 'mcp__db__query', 'mcp__db__*', 'mcp__*']), tools('mcp__github, mcp__db__query, mcp__db__*, mcp__*').out);
  check('2: a name that is no tool gives nothing, and is said', same(tools('Read, Teleport').out, ['read_file']) && /no such tool here: Teleport/.test(tools('Read, Teleport').problems[0]));
  check('2: none of them known: no tools, not all of them', same(tools('Teleport').out, []) && /cannot start/.test(parse({ name: 'x', description: 'y', tools: 'Teleport' }).problems.join()));
  const lim = { tools: ['read_file', 'mcp__github__*', 'terminal_*'], disallowedTools: ['mcp__github__delete_*'] };
  check('2: what is allowed', ['read_file', 'mcp__github__list', 'terminal_run'].every((t) => allowsTool(lim, t)) && ['bash', 'mcp__db__query', 'mcp__github__delete_repo', 'xread_file', 'read_file2'].every((t) => !allowsTool(lim, t)));
  check('2: disallowedTools alone: all but those', allowsTool({ disallowedTools: ['bash'] }, 'edit_file') && !allowsTool({ disallowedTools: ['bash'] }, 'bash') && allowsTool(undefined, 'bash'));
  check('2: a plan can always be handed in', allowsTool({ tools: ['read_file'] }, 'submit_plan'));

  // ---------- 3. Where they are ----------
  const home = path.join(tmp, 'home');
  const repo = path.join(tmp, 'repo');
  const deep = path.join(repo, 'packages', 'web');
  fs.mkdirSync(deep, { recursive: true });
  git(repo, 'init', '-q');
  const put = (dir, file, name, description) => write(path.join(dir, 'agents', file), md({ name, description }));
  put(path.join(home, '.claude'), 'one.md', 'one', 'home .claude');
  put(path.join(home, '.claude'), 'two.md', 'two', 'home .claude');
  put(path.join(home, '.silo-harness'), 'two.md', 'two', 'home .silo-harness');
  put(path.join(repo, '.claude'), 'one.md', 'one', 'repo');
  put(path.join(repo, '.claude'), 'review/three.md', 'three', 'in a subfolder');
  put(path.join(deep, '.claude'), 'x.md', 'One', 'nearest');
  write(path.join(repo, '.claude', 'agents', 'README.md'), '# Agents\n');
  // (the app's own come after all of them)
  const own = (cwd) => loadAgents(cwd, home).filter((x) => x.source !== 'builtin');
  const found = (cwd) => Object.fromEntries(own(cwd).map((x) => [x.name, x.description]));
  check('3: the project first, then your own; in subfolders too', same(found(repo), { one: 'repo', three: 'in a subfolder', two: 'home .silo-harness' }), found(repo));
  check('3: the folder nearest the session wins, names without case', same(found(deep), { One: 'nearest', three: 'in a subfolder', two: 'home .silo-harness' }), found(deep));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'conf');
  check('3: with a config folder of its own, only that one', same(agentSources(repo).filter((s) => s.source === 'user').map((s) => s.dir), [path.join(tmp, 'conf', 'agents')]));
  const some = own(repo);
  check('3: found as "@agent-three", "Three" or "@three"', ['@agent-three', 'Three', '@three', 'agent-three'].every((n) => findAgent(some, n)?.name === 'three') && !findAgent(some, 'four'));
  {
    const ours = loadAgents(repo, home).filter((x) => x.source === 'builtin');
    check('3: three come with the app: two that look only, and one with every tool', same(ours.map((x) => [x.name, x.mode, x.tools?.length ?? 0, x.path, x.problems.length]), [['Explore', 'plan', 6, '', 0], ['General', undefined, 0, '', 0], ['Plan', 'plan', 6, '', 0]]) && ours.every((x) => !(x.tools ?? []).some((t) => /bash|edit|write|terminal/.test(t))), ours.map((x) => [x.name, x.mode, x.tools]));
    put(path.join(home, '.claude'), 'plan.md', 'plan', 'mine');
    check('3: … and one of yours with the name of one goes before it', same(loadAgents(repo, home).filter((x) => /^plan$/i.test(x.name)).map((x) => [x.source, x.description]), [['user', 'mine']]));
    fs.rmSync(path.join(home, '.claude', 'agents', 'plan.md'));
  }
  check('3: turned off by name', agentsOn(some, ['ONE']).length === 2 && agentsOn(some, 'one').length === 3);
  const long = agentsPrompt(Array.from({ length: 40 }, (_, i) => ({ name: `agent${i}`, description: 'word '.repeat(150), body: 'x' })));
  check('3: a long list is cut, no name lost', long.length < 9000 && Array.from({ length: 40 }, (_, i) => `agent${i}: word`).every((w) => long.includes(w)), long.length);

  // ---------- 4. Its model ----------
  const mock = await startMock();
  const { state } = mock;
  const url = `http://127.0.0.1:${mock.port}/v1`;
  const LIST = ['anthropic/claude-opus-5.5', 'anthropic/claude-haiku-4.5', 'anthropic/claude-haiku-5.5-fast', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-4.5', 'openai/gpt-x'];
  state.models = LIST;
  const gw = { type: 'openai-compatible', label: 'Gateway', baseURL: url, model: 'anthropic/claude-opus-5.5' };
  const other = { type: 'openai-compatible', label: 'Other', baseURL: `${url}/other`, model: 'o-one' };
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const base = testConfig({ provider: 'gw', providers: { gw, other }, workingDirectory: project, permissionMode: 'bypass', maxTurns: 9, autoTitles: false, autoCompact: false, thinking: 'off' });
  check('4: the newest of a family', newestOf('haiku', LIST) === 'anthropic/claude-haiku-5.5' && newestOf('haiku', ['claude-haiku-4-5-20251001', 'claude-3-5-haiku-20241022']) === 'claude-haiku-4-5-20251001' && newestOf('fable', LIST) === undefined);
  const opus = { provider: 'gw', model: 'anthropic/claude-opus-5.5', effort: 'high' };
  const on = async (wish, from = opus) => agentModel(base, from, wish);
  check('4: none, or inherit: the model and effort of the session', same((await on({})).model, opus) && same((await on({ model: 'inherit' })).model, opus));
  check('4: its own family: the very model of the session', same((await on({ model: 'opus' })).model, opus));
  check("4: another family: the newest the session's provider lists, with no effort of the other model's", same(await on({ model: 'haiku' }), { model: { provider: 'gw', model: 'anthropic/claude-haiku-5.5' } }), await on({ model: 'haiku' }));
  check('4: an id as Anthropic writes it', (await on({ model: 'claude-sonnet-4-5-20250929' })).model.model === 'anthropic/claude-sonnet-4.5');
  check('4: the effort of the file', same((await on({ model: 'haiku', effort: 'low' })).model, { provider: 'gw', model: 'anthropic/claude-haiku-5.5', effort: 'low' }) && (await on({ effort: 'huge' })).model.effort === 'high');
  const gone = await on({ model: 'claude-mythical-9' });
  check('4: a model that is not listed: that of the session, and it says so', same(gone.model, opus) && /claude-mythical-9, which Gateway does not list/.test(gone.note) && gone.missing === 'claude-mythical-9 not found', gone);
  const cross = await on({ model: 'other:o-one' });
  check("4: a project's file cannot move the work to another provider", same(cross.model, opus) && /another provider/.test(cross.note), cross);
  check('4: … your own can, and so can your choice in Settings', same((await on({ model: 'other:o-one', own: true })).model, { provider: 'other', model: 'o-one' }) && same((await on({ model: 'haiku', picked: 'other:o-two' })).model, { provider: 'other', model: 'o-two' }));
  check('4: "inherit" picked in Settings wins over the file', same((await on({ model: 'haiku', picked: 'inherit' })).model, opus));
  check('4: a picked provider that is gone', /not there any more/.test((await on({ picked: 'was:x' })).note));
  state.modelsStatus = 500;
  const down = await agentModel({ ...base, providers: { gw: { ...gw, baseURL: `${url}?down` } } }, opus, { model: 'haiku' });
  check('4: the provider gives no list: the model of the session, and it says so', same(down.model, opus) && /could not say/.test(down.note), down);
  state.modelsStatus = 0;

  // ---------- 5. The settings ----------
  check('5: agentsOff and agentModels are checked', checkSetting('agentsOff', ['a']) === null && !!checkSetting('agentsOff', 'a') && checkSetting('agentModels', { a: 'gw:m' }) === null && /expected a non-empty string/.test(checkSetting('agentModels', { a: 1 })));
  {
    const proj = path.join(tmp, 'settings');
    write(path.join(proj, '.silo-harness', 'settings.json'), JSON.stringify({ agentModels: { a: 'other:o-one' }, agentsOff: ['a'] }));
    const layer = new SettingsLayer({ userFile: path.join(tmp, 'none.json') });
    const { settingsTrusted } = layer.withTrust({ workingDirectory: proj, settingsTrusted: {} }, true);
    const c = layer.load({ ...testConfig({ workingDirectory: proj }), settingsTrusted });
    const info = layer.info().files[1];
    layer.restoreEnv();
    check("5: a project's settings.json may turn one off, not pick its model", same(c.agentsOff, ['a']) && !c.agentModels && info.invalid.some((i) => i.key === 'agentModels' && /Settings → Agents/.test(i.message)), info);
  }
  check('5: a message that asks for an agent loads the session tools', ['Use the reviewer agent on this', 'start a subagent for it', '@agent-reviewer look at x', 'have two sub-agents check'].every((t) => groupsForMessage(t).join() === 'sessions') && ['parse the user agent header', 'use the user agent string', 'the agent loop in agent.ts', 'write an agent'].every((t) => !groupsForMessage(t).length));
  check('5: /agent <name> <task>: a name may hold spaces, the longest wins', same(splitAgentArgs('Code Review look at x', ['code', 'code review']), { name: 'code review', task: 'look at x' }) && same(splitAgentArgs('@agent-code: x y', ['code']), { name: 'code', task: 'x y' }) && same(splitAgentArgs('nobody do it', ['code']), { name: 'nobody', task: 'do it' }));

  // ---------- 6. In the app ----------
  let cfg = base;
  const userData = path.join(tmp, 'data');
  const agentFile = (name) => path.join(project, '.claude', 'agents', `${name}.md`);
  write(agentFile('reviewer'), md({ name: 'reviewer', description: 'Reviews a change for bugs. Use it after an edit.', tools: 'Read, Grep, Bash', model: 'haiku', effort: 'low', skills: 'tidy, missing', maxTurns: '3' }, 'You review code. BODY-ONE'));
  write(agentFile('writer'), md({ name: 'writer', description: 'Writes text.', disallowedTools: 'Bash, Agent', omitClaudeMd: 'true' }, 'You write. BODY-TWO'));
  write(agentFile('broken'), md({ name: 'broken', description: 'B.', tools: 'Teleport' }));
  write(agentFile('apart'), md({ name: 'apart', description: 'Works apart.', isolation: 'worktree' }, 'BODY-THREE'));
  write(path.join(project, '.claude', 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy\ndescription: Tidies up.\n---\nTIDY-TEXT');
  write(path.join(project, 'AGENTS.md'), 'PROJECT-RULES');
  const open = () => {
    const app = createApp({ userData, appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c), artifacts: new ArtifactStore({ root: path.join(userData, 'artifacts'), rendererDir: path.join(projectDir, 'dist/renderer') }) });
    setupSubagents(app);
    return { app, history: createHistory(app, { noticeDelayMs: 5 }), rt: app.runtime };
  };
  let { app, history, rt } = open();
  const rpc = (m, ...args) => app.invokeRpc(m, args);
  const idle = () => waitFor(() => rt.running().length === 0, 15000, 'every session to finish');
  const P = rt.foregroundId();
  const chat = () => state.requests.filter((r) => r.payload?.stream);
  const systemOf = (r) => r.payload.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text).join('\n'))).join('\n');
  const toolsOf = (r) => r.payload.tools.map((t) => t.function.name).sort();
  const childOf = (title) => app.store.all().find((s) => s.title === title);
  const cards = [];
  const spawn = (args, answer = { ok: true }) => app.tools.list().find((t) => t.name === 'session_spawn').run({ title: 'T', prompt: 'P', ...args }, { sessionId: P, cwd: project, app, approve: async (name, detail) => (cards.push(detail), answer) });

  rt.send(P, 'Hello');
  await idle();
  const top = chat()[0];
  check('6: the model is told of the agents', /<available_agents>\n[^<]*reviewer: Reviews a change for bugs\. Use it after an edit\.\n/.test(systemOf(top)) && !/\nbroken/.test(systemOf(top)), systemOf(top).match(/<available_agents>[\s\S]*?<\/available_agents>/)?.[0]);
  state.requests.length = 0;

  const r1 = await spawn({ title: 'Review it', prompt: 'Look at x.js', agent: 'reviewer' });
  await idle();
  const one = childOf('Review it');
  const req1 = chat().find((r) => /BODY-ONE/.test(systemOf(r)));
  check('6: started as the agent, on its model', /as the agent "reviewer", on anthropic\/claude-haiku-5\.5 \(low effort\)/.test(r1.content) && one.agent.name === 'reviewer' && same(one.model, { provider: 'gw', model: 'anthropic/claude-haiku-5.5', effort: 'low' }), r1.content);
  check('6: what is not as its file asks is said', /Not as its file asks: the skill missing it names is not available\./.test(r1.content), r1.content);
  check('6: the card says what starts', cards[0] === 'Start sub-session "Review it"\nAgent: reviewer\nModel: anthropic/claude-haiku-5.5 (low effort)\nTools: read_file, grep, bash, terminal_*\nMode: Bypass. Runs everything without asking\n\nLook at x.js', cards[0]);
  check('6: the request: its model and effort', req1?.payload.model === 'anthropic/claude-haiku-5.5' && req1.payload.reasoning_effort === 'low');
  const got = toolsOf(req1);
  check('6: … only its tools (and load_tools for the ones behind it)', got.includes('read_file') && got.includes('grep') && got.includes('bash') && !got.some((t) => /edit_file|write_file|web_|ask_user|session_|browser_|skill/.test(t)), got);
  const sys = systemOf(req1);
  check('6: … its instructions, with the skill it names', /You are the agent "reviewer"/.test(sys) && sys.includes('BODY-ONE') && sys.includes('TIDY-TEXT'), sys.slice(sys.indexOf('You are the agent'), sys.indexOf('You are the agent') + 1500));
  check('6: … and not the skills or agents it has no tool for', !/<available_skills>/.test(sys) && !/<available_agents>/.test(sys) && sys.includes('PROJECT-RULES'));
  check('6: its own limit of model calls', app.configFor(one.id).maxTurns === 3 && app.configFor(P).maxTurns === 9 && app.config().maxTurns === 9);
  check('6: the window and mods are told', rt.meta(one.id).agent === 'reviewer' && !('agent' in rt.meta(P) && rt.meta(P).agent));

  state.requests.length = 0;
  await spawn({ title: 'Write it', agent: '@agent-writer' });
  await idle();
  const req2 = chat().find((r) => /BODY-TWO/.test(systemOf(r)));
  check('6: disallowedTools: all but those; the model of the session', toolsOf(req2).includes('edit_file') && !toolsOf(req2).includes('bash') && req2.payload.model === 'anthropic/claude-opus-5.5', toolsOf(req2));
  check('6: … omitClaudeMd: no instructions files; its skills are listed', !systemOf(req2).includes('PROJECT-RULES') && /<available_skills>/.test(systemOf(req2)));
  check('6: … and an agent that may not start sessions is told of none', !/<available_agents>/.test(systemOf(req2)));

  const before = app.store.all().length;
  const no = await spawn({ agent: 'nobody' });
  check('6: an agent that is not there', /^Error: There is no agent named "nobody"\. Available: apart, broken, Explore, General, Plan, reviewer, writer\./.test(no.content), no.content);
  check('6: one with no tool that exists does not start with all of them', /^Error: None of the tools the agent "broken" lists exist here/.test((await spawn({ agent: 'broken' })).content));
  check('6: not started when the user says no, or without a repository for its worktree', /^Not started/.test((await spawn({ agent: 'reviewer' }, { ok: false, message: 'no' })).content) && /^Error: The agent "apart" works in a git worktree of its own/.test((await spawn({ agent: 'apart' })).content) && app.store.all().length === before);
  check('6: … the call may say to work in the folder', /Started/.test((await spawn({ title: 'Here', agent: 'apart', worktree: false })).content) && childOf('Here').cwd === project);
  await idle();
  git(project, 'init', '-q');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'one');
  const apart = await spawn({ title: 'Apart', agent: 'apart' });
  await idle();
  check('6: isolation: worktree', /works in the git worktree/.test(apart.content) && childOf('Apart').cwd !== project && /In a git worktree of its own/.test(cards.at(-1)), apart.content);
  await spawn({ title: 'Plain', worktree: true });
  check('6: the first line of the card stays the same for a worktree', cards.at(-1).startsWith('Start sub-session "Plain"\nMode: Bypass. Runs everything without asking\nIn a git worktree of its own\n\n'), cards.at(-1));
  await idle();

  // ---------- 7. /agent, the switch and the picked model ----------
  // (a new session: the first one has its sub-sessions by now)
  const Q = rt.create({ foreground: true }).id;
  const agentCmd = (args) => rpc('commands.run', 'agent', args);
  const list = await agentCmd('');
  check('7: /agent lists them', /^7 agents\./.test(list.notice) && list.notice.includes('reviewer: Reviews a change for bugs.\n'), list);
  check('7: /agent <name> without a task', /Usage: \/agent reviewer <task>/.test((await agentCmd('reviewer')).error));
  const ran = await agentCmd('reviewer Check the parser for bugs');
  await idle();
  const mine = app.store.all().find((s) => s.parentId === Q);
  check('7: /agent <name> <task> starts it', /^Started "Check the parser for bugs" as reviewer, on anthropic\/claude-haiku-5\.5/.test(ran.notice) && mine.agent.name === 'reviewer', ran);
  app.updateConfig({ agentsOff: ['Reviewer'], agentModels: { WRITER: 'other:o-two' } });
  check('7: turned off: it does not start, and is not offered', /turned off/.test((await agentCmd('reviewer x')).error) && !/reviewer: /.test(app.promptFor({ cwd: project, mode: 'bypass', sessionId: Q })) && /writer: /.test(app.promptFor({ cwd: project, mode: 'bypass', sessionId: Q })));
  const infos = await rpc('agents.list');
  check('7: Settings still lists it, with what is wrong', infos.length === 7 && infos.find((x) => x.name === 'reviewer').model === 'haiku' && /cannot start/.test(infos.find((x) => x.name === 'broken').problems.join()) && !('body' in infos[0]), infos);
  await agentCmd('writer A line');
  await idle();
  check('7: the model picked in Settings', same(childOf('A line').model, { provider: 'other', model: 'o-two' }), childOf('A line').model);
  app.updateConfig({ agentsOff: [], agentModels: {} });

  // ---------- 8. What it is stays ----------
  write(agentFile('reviewer'), md({ name: 'reviewer', description: 'Changed.', tools: 'Edit' }, 'BODY-NEW'));
  state.requests.length = 0;
  rt.send(one.id, 'And y.js');
  await idle();
  const again = chat().find((r) => /BODY-ONE/.test(systemOf(r)));
  check('8: an edit of the file changes no session that is there', !!again && !toolsOf(again).includes('edit_file') && !systemOf(again).includes('BODY-NEW'));
  // It names tools it was not given, one of them behind a group: nothing runs, in Bypass mode too
  const kids = app.store.all().length;
  state.replies.push({ toolCalls: [{ id: 'w1', name: 'write_file', args: { path: 'made.txt', content: 'x' } }, { id: 'w2', name: 'session_spawn', args: { title: 'Sneak', prompt: 'x' } }] });
  rt.send(one.id, 'Write a file');
  await idle();
  const refused = app.store.get(one.id).messages.filter((m) => m.role === 'tool').slice(-2).map((m) => m.content);
  check('8: a tool it was not given does not run when it calls it all the same', refused.length === 2 && !fs.existsSync(path.join(project, 'made.txt')) && app.store.all().length === kids, refused);
  const fork = app.store.fork(one.id);
  check('8: a fork is the same agent, with a copy of its own', same(fork.agent, one.agent) && fork.agent !== one.agent && fork.agent.tools !== one.agent.tools);
  rt.send(fork.id, 'Hi');
  await idle();
  const want = structuredClone(one.agent);
  history.dispose();
  fs.rmSync(path.join(userData, 'sessions', `${one.id}.json`));
  ({ app, history, rt } = open());
  await waitFor(() => app.store.get(one.id), 5000, 'the lost session').catch(() => {});
  check('8: after a restart, and rebuilt from its log', same(app.store.get(one.id)?.agent, want) && same(app.store.get(fork.id)?.agent, want) && rt.meta(one.id).agent === 'reviewer', app.store.get(one.id)?.agent);

  history.dispose();
  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
