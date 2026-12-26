// A skill's allowed-tools and paths: reading them, which files a pattern covers, and in the agent loop what they do.
// allowed-tools counts only while the skill is in use and only once the user agreed on a card; a skill cannot give
// itself more, a deny rule, sudo and protected files stay as they are. paths keeps a skill out of the model's list and
// offers it with a file it is for, once. Run: node test/skill-rules.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-skill-rules-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
const { check, done, same, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { startMock } = require('./support/mock-model.js');
const S = dist('workspace/skills.js');
const K = dist('workspace/skill-rules.js');
const { SessionRuntime } = dist('agent/runtime.js');
const { skillKey } = dist('agent/skill-use.js');
const { SessionStore, displayText, toTranscript } = dist('sessions/sessions.js');
const { ArtifactStore } = dist('outputs/artifacts.js');
const { SettingsLayer } = dist('config/settings.js');
const { readStoredConfig, readBundledDefaults } = dist('config/config.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const read = (fm, dir = '/p/.claude/skills/notes') => S.parseSkill(`---\nname: notes\ndescription: Does it.\n${fm}\n---\nStep 1.`, 'notes', `${dir}/SKILL.md`, 'project');

(async () => {
  // ---------- 1. allowed-tools ----------
  const tools = (fm) => read(fm).allowedTools;
  check('separated by spaces or commas, spaces inside ( ) kept', same(tools('allowed-tools: Bash(git add *) Bash(git commit *), Edit(docs/**)'), ['Bash(git add *)', 'Bash(git commit *)', 'Edit(docs/**)']));
  check('a YAML list', same(tools('allowed-tools:\n  - Bash(npm test)\n  - mcp__github__get_issue'), ['Bash(npm test)', 'mcp__github__get_issue']) && same(tools('allowed-tools: [Read, Write]'), ['Read', 'Write']));
  check("this app's names mean the same", same(tools('allowed-tools: bash(npm test) write_file edit_file(src/**)'), ['Bash(npm test)', 'Write', 'Edit(src/**)']));
  let s = read('allowed-tools: Read, Grep, Glob, Task, WebFetch(domain:example.com), WebSearch');
  check('tools no allow rule can name are left out without a problem', same(s.allowedTools, ['Read']) && !s.problems.length, s.problems);
  s = read('allowed-tools: Bash(git add, Edit(../x) Bash()');
  check('a rule that cannot be read is a problem, never a broader rule', !s.allowedTools && s.problems.length >= 1 && s.problems.every((p) => p.startsWith('allowed-tools: ')), s.problems);
  check('a map is a problem', same(read('allowed-tools:\n  Bash: true').problems, ['allowed-tools must be text or a list']));
  check("${CLAUDE_SKILL_DIR} is the skill's folder", same(tools('allowed-tools: Bash(${CLAUDE_SKILL_DIR}/run.sh *)'), ['Bash(/p/.claude/skills/notes/run.sh *)']));
  check('a skill without it has none', read('license: MIT').allowedTools === undefined);

  // ---------- 2. paths ----------
  const root = path.join(tmp, 'mono');
  const pkg = path.join(root, 'packages/api');
  const covers = (patterns, file, cwd = root, dir = path.join(root, '.claude/skills/notes')) => K.skillCovers(read(`paths: ${JSON.stringify(patterns)}`, dir), path.resolve(root, file), cwd);
  check('** at any depth, * in one folder', covers('src/**/*.ts', 'src/a.ts') && covers('src/**/*.ts', 'src/x/y/a.ts') && covers('*.md', 'README.md') && !covers('*.md', 'docs/a.md') && !covers('src/*.ts', 'src/x/a.ts'));
  check('several, separated by commas, and {a,b}', covers('docs/**, src/**/*.{ts,tsx}', 'src/App.tsx') && covers('docs/**, src/**/*.{ts,tsx}', 'docs/x.md') && !covers('docs/**, src/**/*.{ts,tsx}', 'src/a.js'));
  check("a folder's name covers what is in it", covers('migrations/', 'migrations/001.sql') && covers('db/migrations', 'db/migrations/a/b.sql') && !covers('migrations', 'migrations.md'));
  check("a file outside the folder is not covered, whatever the pattern", !covers('**', '../elsewhere.ts') && !covers('**/*.ts', path.join(os.tmpdir(), 'x.ts')));
  check("a session in a package: patterns from the project skill's root count, and from the session's folder", covers('packages/api/**', 'packages/api/a.ts', pkg) && covers('src/**', 'packages/api/src/a.ts', pkg));
  s = read('paths: ["../x/**", "src/[ab", "ok/**"]');
  check('a pattern that cannot be read is a problem; the rest count', same(s.paths, ['ok/**']) && s.problems.length === 2, s.problems);
  const both = [read(''), { ...read('paths: src/**'), name: 'for-src' }];
  check('a skill with paths is not in the list the model gets', /\nnotes: Does it\./.test(S.skillsPrompt(both)) && !/for-src/.test(S.skillsPrompt(both)));
  check('a command file has no paths, but may list tools', same((({ paths, allowedTools }) => [paths ?? null, allowedTools])(S.parseCommand('---\npaths: src/**\nallowed-tools: Bash(npm test)\n---\nRun.', ['t'], '/p/.claude/commands/t.md', 'project')), [null, ['Bash(npm test)']]));

  // ---------- 3. In the agent loop ----------
  const mock = await startMock();
  const { state } = mock;
  const cwd = path.join(tmp, 'project');
  const skillFile = (name, fm, body = `Do ${name}.`) => write(path.join(cwd, '.claude/skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Does ${name}. Use when asked.\n${fm}\n---\n${body}\n`);
  const REL = skillFile('release', 'allowed-tools: Bash(make notes *) Edit(CHANGELOG.md) Bash(sudo *) Edit(.git/**)');
  skillFile('plain', 'license: MIT');
  skillFile('limits', 'paths: src/api/**');
  for (const f of ['src/api/a.ts', 'src/api/b.ts', 'src/web.ts', 'CHANGELOG.md', 'other.md']) write(path.join(cwd, f), `text of ${f}\n`);
  write(path.join(cwd, 'Makefile'), 'notes:\n\t@echo made\n');
  let config = testConfig({
    provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: cwd, permissionMode: 'ask', autoTitles: false, autoCompact: false, maxTurns: 12,
  });
  const store = new SessionStore(path.join(tmp, 'sessions'));
  const artifacts = new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(projectDir, 'dist/renderer') });
  const load = () => S.loadSkills(cwd, '', { home: path.join(tmp, 'home') });
  const rt = new SessionRuntime({ store, config: () => config, skills: load, browser: () => null, artifacts, updateConfig: (fn) => (config = fn(config)) });
  const sid = rt.foregroundId();
  const session = () => store.get(sid);
  let cards = [];
  let ended = 0;
  /** How each card is answered */
  let answer = () => [false];
  rt.onEvent((id, ev) => {
    if (ev.type === 'approval_request') {
      cards.push(ev);
      setImmediate(() => rt.respondApproval(ev.id, ...answer(ev)));
    }
    if (ev.type === 'run_end') ended++;
  });
  let n = 0;
  const call = (name, args) => ({ toolCalls: [{ id: `c${++n}`, name, args: JSON.stringify(args) }] });
  /** One run: the message, then the model's calls one after another; gives the cards it showed */
  const run = async (text, ...calls) => {
    cards = [];
    const before = ended;
    state.replies.push(...calls, { content: 'Done.' });
    rt.send(sid, text);
    await waitFor(() => ended > before && !rt.isRunning(sid), 8000, `the run "${text}"`);
    return cards;
  };
  const make = (what = 'v2') => call('bash', { command: `make notes ${what}` });
  const skillCall = (name) => call('skill', { name });
  const lastTool = () => session().messages.filter((m) => m.role === 'tool').at(-1).content;

  let c = await run('make them', make());
  check('without the skill: an ordinary card, no word of it', c.length === 1 && !c[0].skill && c[0].alwaysLabel === 'Allow make notes v2 for this session', c[0]);
  c = await run('/release v2', make());
  check('a skill in use whose list covers the call: still a card, which names the whole list', c.length === 1 && c[0].skill?.name === 'release' && same(c[0].skill.tools, ['Bash(make notes *)', 'Edit(CHANGELOG.md)', 'Bash(sudo *)', 'Edit(.git/**)']), c[0]);
  check('… Deny refuses it, nothing is saved', /denied/.test(lastTool()) && config.skillTools === undefined);
  c = await run('/release v2', call('bash', { command: 'ls /nope; touch other.txt' }));
  check('… a call the list does not cover has the ordinary card', c.length === 1 && !c[0].skill);
  answer = () => [true, true, 'skill'];
  c = await run('/plain', call('bash', { command: 'touch one.txt' }), call('bash', { command: 'touch two.txt' }));
  check("the skill answer on a card that did not offer it allows that call alone", c.length === 2 && config.skillTools === undefined && fs.existsSync(path.join(cwd, 'one.txt')), c.length);
  c = await run('/release v2', make(), make('v3'), call('edit_file', { path: 'CHANGELOG.md', old_string: 'text', new_string: 'news' }));
  check('agreed on the card: the call runs, and the next ones the list covers without a card', c.length === 1 && /news of/.test(fs.readFileSync(path.join(cwd, 'CHANGELOG.md'), 'utf8')), c.map((x) => x.detail));
  check('… saved under the skill, rule by rule', same(config.skillTools, { [REL]: ['Bash(make notes *)', 'Edit(CHANGELOG.md)', 'Bash(sudo *)', 'Edit(.git/**)'] }), config.skillTools);
  answer = () => [false];
  c = await run('and now', make());
  check("the next message ends it: the skill is no longer in use", c.length === 1 && !c[0].skill, c.length);
  c = await run('go', skillCall('release'), make(), call('edit_file', { path: 'other.md', old_string: 'text', new_string: 'x' }));
  check('loaded by the model with the skill tool: the same; a file it does not list asks', c.length === 1 && c[0].name === 'edit_file' && !c[0].skill, c.map((x) => x.name));

  // What no list can loosen
  c = await run('/release', call('bash', { command: 'sudo true' }));
  check('a listed sudo still asks', c.length === 1 && c[0].reason === 'uses sudo' && !c[0].skill, c[0]);
  c = await run('/release', call('write_file', { path: '.git/hooks/pre-commit', content: 'x' }));
  check('a listed protected path still asks, Allow and Deny only', c.length === 1 && !c[0].skill && c[0].alwaysLabel === '', c[0]);
  config = { ...config, permissions: { deny: ['Bash(make:*)'] } };
  c = await run('/release', make());
  check('a deny rule wins', c.length === 0 && /deny rule/.test(lastTool()), lastTool());
  config = { ...config, permissions: {} };
  config = { ...config, permissionMode: 'plan' };
  c = await run('/release', make());
  check('Plan mode refuses it all the same', c.length === 0 && /plan mode/.test(lastTool()), lastTool());
  config = { ...config, permissionMode: 'ask' };

  // The skill changes: what it lists now, and was agreed to
  skillFile('release', 'allowed-tools: Bash(make notes *) Bash');
  c = await run('/release', make(), call('bash', { command: 'touch three.txt' }));
  check('a rule added to the file later is asked about; the agreed ones hold', c.length === 1 && c[0].detail === 'touch three.txt' && same(c[0].skill?.tools, ['Bash(make notes *)', 'Bash']), c.map((x) => x.detail));
  skillFile('release', 'allowed-tools: Bash(npm test)');
  c = await run('/release', make());
  check('a rule taken out of the file holds no more', c.length === 1);
  check("a worktree's copy of the skill is the project's", skillKey({ path: path.join(cwd, '.claude/worktrees/w1/.claude/skills/release/SKILL.md') }) === REL);

  // ---------- 4. Only a card can agree ----------
  const cfgFile = write(path.join(tmp, 'cfg/config.json'), JSON.stringify({ skillTools: { a: ['Bash'], b: 'Bash', c: [1] } }));
  check('config.json is read, what is malformed left out', same(readStoredConfig(cfgFile).skillTools, { a: ['Bash'] }), readStoredConfig(cfgFile).skillTools);
  check('an app bundle cannot carry it', readBundledDefaults(cfgFile).skillTools === undefined);
  const layer = new SettingsLayer({ configDir: path.join(tmp, 'sl'), cwd: () => cwd, trusted: () => ({}) });
  check('settings.json cannot set it', !dist('config/settings.js').settableFields().some((f) => f.startsWith('skillTools')), typeof layer);

  // ---------- 5. Skills for files ----------
  config = { ...config, permissionMode: 'bypass' };
  const noteCount = () => session().messages.filter((m) => typeof m.content === 'string' && m.content.includes('<skills_for_file')).length;
  await run('look', call('read_file', { path: 'src/web.ts' }));
  check('a file it is not for: no word of the skill', noteCount() === 0 && !/limits/.test(state.requests.at(-1).payload.messages[0].content));
  await run('look', call('read_file', { path: 'src/api/a.ts' }), call('edit_file', { path: 'src/api/b.ts', old_string: 'text', new_string: 'x' }));
  const noted = session().messages.find((m) => m.role === 'tool' && /<skills_for_file/.test(m.content));
  check('a file it is for: the result carries the skill with its description', /text of src\/api\/a\.ts[\s\S]*<skills_for_file path="src\/api\/a\.ts">[\s\S]*\nlimits: Does limits\. Use when asked\.\n<\/skills_for_file>$/.test(noted?.content ?? ''), noted?.content);
  check('… once in a conversation', noteCount() === 1, noteCount());
  check('… for the model only: the transcript has the file alone', !JSON.stringify(toTranscript(session())).includes('skills_for_file'));
  await run('again', call('read_file', { path: 'src/api/b.ts' }));
  check('… not in the next run either', noteCount() === 1);
  noted.content = 'cleared';
  await run('later', call('read_file', { path: 'src/api/a.ts' }));
  check('… and again once the note left the conversation', noteCount() === 1);
  // A fresh session: with a mention, together with /name
  const mention = store.create({ cwd, origin: 'user' }).id;
  state.replies.push({ content: 'Done.' });
  const before = ended;
  rt.send(mention, '/plain see @src/api/a.ts');
  await waitFor(() => ended > before, 5000, 'the mention run');
  const msg = store.get(mention).messages[0].content;
  check('an @-mentioned file brings it too', /<skill name="plain">/.test(msg) && /\nlimits: Does limits/.test(msg), msg);
  check('… and the bubble shows what was typed', displayText(msg) === '/plain see @src/api/a.ts', displayText(msg));
  const fresh = store.create({ cwd, origin: 'user' }).id;
  state.replies.push(skillCall('limits'), call('read_file', { path: 'src/api/a.ts' }), { content: 'Done.' });
  const b4 = ended;
  rt.send(fresh, 'limits please');
  await waitFor(() => ended > b4, 5000, 'the loaded run');
  check('a skill already loaded is not offered; the skill tool loads one with paths', !JSON.stringify(store.get(fresh).messages).includes('skills_for_file') && /Do limits\./.test(JSON.stringify(store.get(fresh).messages)));

  mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
