// Slash commands: the window's own list (src/renderer/composer/window-commands.ts), which the "/" menu, /help and
// docs/coming-from.md all show, whose command it is when somebody made one of the same name, the model a typed name
// means, and a /word nothing knows, which is not sent: in the window (commands.unknown) and in silo run (exit 2).
// Run: npm run build && node test/slash-commands.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-slash-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
process.env.HOME = path.join(tmp, 'home');
const { check, done, same } = require('./support/check.js');
/** A module of the window that imports nothing at run time */
const load = (rel) => import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer', rel), 'utf8'))}`);
const { loadSkills, unknownCommand } = require(path.join(projectDir, 'dist/main/workspace/skills.js'));
const read = (rel) => fs.readFileSync(path.join(projectDir, rel), 'utf8');
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));

(async () => {
  const { WINDOW_COMMANDS, windowCommand, helpText, orderedCommands } = await load('composer/window-commands.js');
  const { modelNamed } = await load('bars/model-name.js');
  const names = WINDOW_COMMANDS.map((c) => c.name);

  // ---------- 1. The list ----------
  check('1: each once, in lower case, with what it does', new Set(names).size === names.length && WINDOW_COMMANDS.every((c) => /^[a-z]+$/.test(c.name) && c.does && !/[.]$/.test(c.does)), names);
  // What people type from habit. /init is a skill that comes with the app, /cost a command of the app's own
  const HABITS = 'clear new model resume rewind context compact permissions memory diff plan config usage cost status agents hooks mcp commit help init'.split(' ');
  const elsewhere = { init: fs.existsSync(path.join(projectDir, 'skills/init/SKILL.md')), cost: /name: 'cost'/.test(read('src/main/providers/setup.ts')) };
  check('1: every command known from other agents is there', HABITS.every((n) => names.includes(n) || elsewhere[n]), HABITS.filter((n) => !names.includes(n) && !elsewhere[n]));
  const table = [...read('docs/coming-from.md').matchAll(/^\| `\/([a-z]+)(?: [^`]*)?` \| (.+) \|$/gm)].map((m) => m[1]);
  check('1: docs/coming-from.md has these and no other', same([...table].sort(), [...HABITS].sort()), table);
  const reference = new Set([...read('docs/reference.md').matchAll(/`\/([a-z]+)(?: [^`]*)?`/g)].map((m) => m[1]));
  check("1: docs/reference.md has every command of the window's", names.every((n) => reference.has(n)), names.filter((n) => !reference.has(n)));

  // ---------- 2. What was typed ----------
  const at = (text) => {
    const c = windowCommand(text);
    return c && [c.command.name, c.words];
  };
  check('2: a command, alone or with words after it', same(at('/clear'), ['clear', '']) && same(at('/model  opus 4 '), ['model', 'opus 4']) && same(at('/plan add a test\nand run it'), ['plan', 'add a test\nand run it']));
  check('2: in capitals too', same(at('/Clear'), ['clear', '']));
  check('2: a longer word, a path and text are none', !at('/clearly') && !at('/diff/x') && !at('/plan:x') && !at('see /clear') && !at('/nosuch'));

  // ---------- 3. The menu and /help ----------
  const own = (name) => ({ name, description: '', path: '', source: 'user', tag: 'mod' });
  const app = (name) => ({ name, description: '', path: '', source: 'bundled', tag: 'command' });
  const order = orderedCommands([app('spawn'), own('zebra'), app('cost'), own('diff')], [{ name: 'agents', off: false }, { name: 'hooks', off: true }]).map((c) => c.name);
  check("3: a mod's commands come first, then all others by name", order[0] === 'diff' && order[1] === 'zebra' && same(order.slice(2), [...order.slice(2)].sort()) && order.includes('spawn') && order.includes('clear'), order);
  check("3: one that a mod or a skill has too is theirs, one that is turned off is not", order.filter((n) => n === 'diff').length === 1 && !order.includes('agents') && order.includes('hooks'), order);
  const help = helpText(orderedCommands([app('spawn')], []));
  check('3: /help names every command once, with what it does', names.every((n) => help.split(`\`/${n}`).length === 2) && help.includes('/spawn') && /⌘K/.test(help) && /⌘\//.test(help), help);

  // ---------- 4. /model <name> ----------
  const providers = [
    { name: 'work', label: 'Work', models: ['claude-opus-4-1', 'claude-sonnet-4-5', 'gpt-5', 'gpt-5-mini'], names: { 'claude-sonnet-4-5': 'Sonnet' } },
    { name: 'local', label: 'Ollama', models: ['qwen3:8b', 'gpt-5'], names: {} },
  ];
  const model = (word) => modelNamed(word, providers);
  check('4: its id, the name it shows, or a part of one that only one has', same(model('gpt-5'), { provider: 'work', model: 'gpt-5' }) && same(model('SONNET'), { provider: 'work', model: 'claude-sonnet-4-5' }) && same(model('opus'), { provider: 'work', model: 'claude-opus-4-1' }));
  check("4: the session's own provider first, then the others", same(model('qwen'), { provider: 'local', model: 'qwen3:8b' }) && same(model('local/gpt-5'), { provider: 'local', model: 'gpt-5' }) && same(model('Ollama/gpt-5'), { provider: 'local', model: 'gpt-5' }));
  check('4: several, and none', same(model('claude').several, ['claude-opus-4-1', 'claude-sonnet-4-5']) && model('llama') === null && model('local/opus') === null);

  // ---------- 5. A /word nothing knows ----------
  const cwd = path.join(tmp, 'project');
  const skill = (name, more = '') => write(path.join(cwd, '.silo-harness/skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Does ${name}. Use for ${name}.\n${more}---\nDo it.\n`);
  skill('deploy');
  skill('lint-all');
  skill('quiet', 'user-invocable: false\n');
  const skills = loadSkills(cwd, projectDir);
  const no = (text, off) => unknownCommand(text, skills, ['clear', 'fork', 'resume'], off);
  check('5: it is named, with the nearest there is', no('/foo') === 'No command /foo.' && no('/reusme the talk') === 'No command /reusme. Did you mean "/resume"?' && no('/deply now') === 'No command /deply. Did you mean "/deploy"?', [no('/foo'), no('/reusme the talk'), no('/deply now')]);
  check('5: what there is goes out: a command, a skill in any case', !no('/clear') && !no('/deploy now') && !no('/Deploy'));
  check('5: a skill that is off, and one only the agent runs', no('/deploy', ['deploy']) === '/deploy is turned off in Settings → Skills.' && no('/quiet').startsWith('No command /quiet.'), [no('/deploy', ['deploy']), no('/quiet')]);
  check('5: a path, a space before it and other text are text', ['/etc/hosts is wrong', '/usr/', ' /foo', '/', '/ foo', '/foo, please', '// a comment', 'and /foo'].every((t) => no(t) === ''), ['/etc/hosts is wrong', '/usr/', ' /foo', '/', '/ foo', '/foo, please', '// a comment', 'and /foo'].filter((t) => no(t)));

  // ---------- 6. silo run ----------
  const { startMock } = require('./support/mock-model.js');
  const mock = await startMock();
  write(path.join(tmp, 'config/settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } }));
  const env = { ...process.env, SILO_HARNESS_USER_DATA: path.join(tmp, 'data') };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'run', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
  });
  const asked = () => mock.state.requests.splice(0).filter((r) => r.payload.messages).map((r) => r.payload.messages.at(-1).content);
  let r = await run(['/deply the site']);
  check('6: silo run says the same and ends with exit 2, and no model is asked', r.code === 2 && r.out === '' && r.err.includes('No command /deply. Did you mean "/deploy"? Put a space before it to send it as text.') && asked().length === 0, r);
  mock.state.replies.push({ content: 'ok' });
  r = await run([' /deply the site']);
  let said = asked();
  check('6: with a space before it, it goes out as text', r.code === 0 && said.length === 1 && JSON.stringify(said[0]).includes('/deply the site') && !JSON.stringify(said[0]).includes('<skill'), { r, said });
  mock.state.replies.push({ content: 'ok' });
  r = await run(['/deploy the site']);
  said = asked();
  check('6: a skill runs as before', r.code === 0 && JSON.stringify(said[0]).includes('<skill name=\\"deploy\\">'), { r, said });
  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
