// For the suites about flows on the command line (test/flows-run*.js): silo run --flow as a script starts it, a child
// process that has no electron, against the mock model, with folders of its own. script[step] is what the step's agent
// says (flow-app.js).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Replies, projectDir } = require('./flow-app.js');
const { done } = require('./check.js');
const { startMock } = require('./mock-model.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-flows-run-')));
const silo = path.join(projectDir, 'bin', 'silo.js');
const config = path.join(tmp, 'config');
const data = path.join(tmp, 'data');
const cwd = path.join(tmp, 'project');
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const noElectron = write(path.join(tmp, 'no-electron.js'), "const M = require('node:module'); const r = M._resolveFilename; M._resolveFilename = function (req, ...a) { if (req === 'electron') throw new Error('electron was asked for'); return r.call(this, req, ...a); };");
const env = { ...process.env, NODE_OPTIONS: `--require ${noElectron}`, SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: data, HOME: path.join(tmp, 'home') };
for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
fs.mkdirSync(env.HOME, { recursive: true });
fs.mkdirSync(cwd);

function start(args, command = 'run') {
  const child = spawn(process.execPath, [silo, command, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  // A flow reads no standard input, so nobody closes it here; a prompt would wait three seconds for more
  if (!args.some((a) => a === '--flow' || a === '--resume')) child.stdin.end();
  const r = { child, out: '', err: '' };
  child.stdout.on('data', (d) => (r.out += d));
  child.stderr.on('data', (d) => (r.err += d));
  r.ended = new Promise((resolve) => child.on('close', (code, sig) => resolve({ code, sig, out: r.out, err: r.err })));
  return r;
}
const run = (...args) => start(args).ended;
/** silo flow record */
const record = (...args) => start(['record', ...args], 'flow').ended;
const flow = (name, body, top = '') => `---\nname: ${name}\ndescription: About ${name}.\n${top}---\n${body}`;
/** A flow of the user's own */
const mine = (name, body, top) => write(path.join(config, 'flows', `${name}.md`), flow(name, body, top));
const runName = (r) => /(\d{8}-\d{6}-[0-9a-f]{6})/.exec(r.err)?.[1];

/** Runs a suite with its mock model: `state` is the mock's, `settings(more)` writes the user's settings.json */
async function suite(fn) {
  try {
    const mock = await startMock();
    const script = {};
    mock.state.replies = new Replies(script);
    const settings = (more = {}) => write(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } }, ...more }));
    settings();
    await fn({ state: mock.state, script, settings });
    mock.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    done();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

module.exports = { tmp, silo, config, data, cwd, env, write, start, run, record, flow, mine, runName, suite };
