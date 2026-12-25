// The system prompt (src/main/agent/prompt.ts), pinned byte for byte in test/fixtures/prompt: as the window's session, a
// script's (`silo run`) and an editor's panel get it, with the tool groups loaded when needed and with all of them up
// front, for a session with a tool set of its own and for a custom agent; and as `silo run` really sends it.
// A change of the words is a change of these files: WRITE=1 node test/prompt.js, and read the diff.
// Run: npm run build && node test/prompt.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-prompt-')));
const config = path.join(tmp, 'config');
process.env.SILO_HARNESS_CONFIG_DIR = config;
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { systemPrompt } = dist('agent/prompt.js');
const { TOOL_GROUPS } = dist('tools/groups.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, same } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const WRITE = process.env.WRITE === '1';
const fixture = (name) => path.join(__dirname, 'fixtures', 'prompt', `${name}.txt`);
/** Whether `text` is what the file `name` holds, and where it first differs */
function pinned(what, name, text) {
  if (WRITE) fs.mkdirSync(path.dirname(fixture(name)), { recursive: true }), fs.writeFileSync(fixture(name), text);
  const want = fs.existsSync(fixture(name)) ? fs.readFileSync(fixture(name), 'utf8') : '';
  let i = 0;
  while (i < want.length && want[i] === text[i]) i++;
  check(what, text === want, text === want ? undefined : { at: i, want: want.slice(Math.max(0, i - 40), i + 80), got: text.slice(Math.max(0, i - 40), i + 80) });
}

(async () => {
  const cwd = path.join(tmp, 'project');
  fs.mkdirSync(cwd);
  const cfg = testConfig({ workingDirectory: cwd, systemPromptExtra: 'Our house rule: British spelling.' });
  const skills = [{ name: 'release', description: 'Cut a release', path: '/s/release/SKILL.md', source: 'user', modelInvocable: true, userInvocable: true }];
  const mcp = { describe: () => '- tracker (2 tools): find_issue, add_note', serverInstructions: () => [{ server: 'tracker', instructions: 'Look an issue up before you add to it.' }], lookup: () => null };
  const extra = { shared: 'To show the user an image inline in your reply, call show_image with its path.', session: 'not in the prompt' };
  const agent = { name: 'reviewer', prompt: 'You review changes.\nName the file and the line.', tools: ['read_file', 'grep', 'mcp__tracker'], disallowedTools: ['bash'] };
  const prompt = (over = {}) => {
    const o = { cfg, skills, mcp, extra, own: undefined, groups: TOOL_GROUPS, place: 'window', agent: undefined, ...over };
    return systemPrompt(o.cfg, o.skills, o.mcp, o.extra, o.own, o.groups, o.place, o.agent);
  };

  // ---------- 1. Today's text ----------
  pinned('1: the window', 'window', prompt());
  pinned('1: the window, with every tool group up front', 'window-all', prompt({ groups: undefined }));
  pinned('1: a script', 'script', prompt({ place: 'script', groups: ['web'] }));
  pinned('1: a script, with every group up front', 'script-all', prompt({ place: 'script', groups: undefined }));
  pinned("1: an editor's panel", 'editor', prompt({ place: 'editor', groups: ['web'] }));
  pinned("1: an editor's panel, with every group up front", 'editor-all', prompt({ place: 'editor', groups: undefined }));
  pinned('1: a session with a tool set of its own', 'own-tools', prompt({ own: ['remember', 'recall'] }));
  pinned('1: a custom agent, and tools that are off', 'agent', prompt({ agent, cfg: { ...cfg, tools: { off: ['web_search'] } } }));

  // ---------- 2. As silo run sends it ----------
  const mock = await startMock();
  const env = { ...process.env, SILO_HARNESS_USER_DATA: path.join(tmp, 'data') };
  for (const k of Object.keys(env)) if (/(_KEY|_TOKEN|_SECRET)$/.test(k)) delete env[k];
  fs.mkdirSync(config, { recursive: true });
  const settings = (more = {}) => fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } }, ...more }));
  const silo = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const r = { out: '', err: '' };
      child.stdout.on('data', (d) => (r.out += d));
      child.stderr.on('data', (d) => (r.err += d));
      child.on('close', (code) => resolve({ ...r, code }));
    });
  /** The system message of each request since the last call */
  const systems = () => mock.state.requests.splice(0).filter((r) => r.payload.messages).map((r) => r.payload.messages[0].content);
  settings();
  mock.state.replies.push({ content: '', toolCalls: [{ id: 'c1', name: 'glob', args: { pattern: '*' } }] }, { content: 'Hello.' });
  const r = await silo('run', '--no-mcp', 'hello');
  const [first, second] = systems();
  // (the skills the app comes with are described in their own files)
  pinned('2: silo run sends that', 'silo-run', (first ?? '').replace(/(<available_skills>\n)[^]*?(\n<\/available_skills>)/, '$1…$2'));
  check('2: … and the same in the next request, so a prompt cache keeps it', r.code === 0 && first === second, r);

  await mock.close();
  done();
})().catch((err) => {
  console.error('FAIL', err);
  process.exit(1);
});
