// The silo command as a package of its own (scripts/cli-package.js): built, unpacked somewhere without the repository's
// node_modules, and run there: its version, a run against the mock model that uses the parts with packages of their own
// (files, a command, a PDF, a schema), and that nothing of it needs Electron or a native module.
// Run: npm run build && node test/cli-package.js
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { pdf } = require('./support/pdf.js');
const { startMock } = require('./support/mock-model.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-cli-')));
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);

(async () => {
  const mock = await startMock();
  const said = execFileSync(process.execPath, [path.join(projectDir, 'scripts', 'cli-package.js'), tmp], { encoding: 'utf8' });
  const version = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')).version;
  const file = path.join(tmp, `silo-cli-${version}.tgz`);
  check('one file, named after the version', fs.existsSync(file) && fs.statSync(file).size < 12 * 1024 * 1024, said);
  execFileSync('tar', ['-xzf', file, '-C', tmp]);
  const at = path.join(tmp, 'package');
  const pkg = JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8'));
  check('its packages are in it, each at the version tested here', same(Object.keys(pkg.dependencies), pkg.bundleDependencies) && Object.entries(pkg.dependencies).every(([n, v]) => JSON.parse(fs.readFileSync(path.join(at, 'node_modules', n, 'package.json'), 'utf8')).version === v), pkg.dependencies);
  const all = fs.readdirSync(at, { recursive: true }).map(String);
  check('no native module, no Electron, no source maps', !all.some((f) => /\.(node|dylib|so|map)$/.test(f) || /(^|\/)node_modules\/(electron|node-pty)(\/|$)/.test(f)), all.filter((f) => /\.(node|dylib|so|map)$/.test(f)).slice(0, 5));

  const cwd = path.join(tmp, 'project');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'doc.pdf'), pdf([['Quarterly report']]));
  write(path.join(tmp, 'config', 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } }));
  const env = { PATH: process.env.PATH, HOME: path.join(tmp, 'home'), TMPDIR: os.tmpdir(), SILO_HARNESS_CONFIG_DIR: path.join(tmp, 'config'), SILO_HARNESS_USER_DATA: path.join(tmp, 'data') };
  fs.mkdirSync(env.HOME);
  const run = (args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(at, 'bin', 'silo.js'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ code, out, err }));
    });
  check('silo --version', (await run(['--version'])).out.trim() === version);
  const call = (id, name, args) => ({ id, name, args });
  mock.state.replies.push(
    { content: '', toolCalls: [call('a', 'write_file', { path: 'a.txt', content: 'hello\n' }), call('b', 'bash', { command: 'cat a.txt; echo from-the-shell' }), call('c', 'read_file', { path: 'doc.pdf' })] },
    { content: '', toolCalls: [call('d', 'give_answer', { fine: true })] },
  );
  const r = await run(['run', '--json', '--mode', 'bypass', '--schema', '{"type":"object","properties":{"fine":{"type":"boolean"}},"required":["fine"]}', 'Try it']);
  const results = mock.state.requests.filter((q) => q.payload.messages).at(-1).payload.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  check('silo run works from it', r.code === 0 && same(JSON.parse(r.out).answer, { fine: true }) && fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8') === 'hello\n', r);
  check('… its shell and its PDF reader too', results.some((t) => t.includes('from-the-shell')) && results.some((t) => t.includes('Quarterly report')), results);
  const setup = await run(['acp', '--setup', '--json']);
  const { command } = JSON.parse(setup.out).zed.agent_servers.Silo;
  check('silo acp --setup names the command in the package, and it starts', command === path.join(at, 'bin', 'silo') && execFileSync(command, ['--version'], { encoding: 'utf8' }).trim() === version, command);
  check('… its bundled skills are there', fs.existsSync(path.join(at, 'skills', 'review', 'SKILL.md')));

  await mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
