// For the tests of cases (docs/cases.md): a project, the user's settings and a mock model that answers by what it is
// asked, and `silo` as a script starts it, a child process without electron.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startMock } = require('./mock-model.js');

const projectDir = process.argv[2] || path.join(__dirname, '..', '..');
const JUDGE = 'You are the judge of a case';
const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((p) => p.text ?? '').join('\n'));
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
let calls = 0;
const call = (name, args, more = {}) => ({ content: '', toolCalls: [{ id: `call${++calls}`, name, args }], ...more });

/**
 * What the model says: `say(asked, n, messages, payload)` for the agent, where `asked` is the first message of a person and `n` how
 * often it was asked before in this conversation; `judge(text, payload)` for the judge.
 */
class Answers extends Array {
  constructor(o) {
    super();
    const one = (nonStream, when) => {
      const entry = { script: true, ...(nonStream ? { nonStream } : {}), when: (p) => ((this.now = p), when(p)) };
      this.push(entry);
    };
    const judged = (p) => textOf(p.messages?.[0]).startsWith(JUDGE);
    // (a call that fails is tried once more without streaming: that one fails too)
    one(true, (p) => judged(p) || !!this.failed);
    one(false, (p) => !judged(p));
    this.o = o;
  }
  static get [Symbol.species]() {
    return Array;
  }
  splice(at, n) {
    const p = this.now;
    if (this[at].nonStream && this.failed) return [{ ...this.failed }];
    if (this[at].nonStream) return [{ content: this.o.judge(textOf(p.messages.at(-1)), p) }];
    const people = p.messages.filter((m) => m.role === 'user').map(textOf);
    const turns = p.messages.filter((m) => m.role === 'assistant').length;
    const said = this.o.say(people.join('\n'), turns, p.messages, p);
    const reply = typeof said === 'string' ? { content: said } : said;
    this.failed = reply.status ? reply : null;
    return [reply];
  }
}

async function casesApp(name) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)));
  const config = path.join(tmp, 'config');
  const data = path.join(tmp, 'data');
  const cwd = path.join(tmp, 'project');
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.join(tmp, 'home'));
  const noElectron = write(path.join(tmp, 'no-electron.js'), "const M = require('node:module'); const r = M._resolveFilename; M._resolveFilename = function (req, ...a) { if (req === 'electron') throw new Error('electron was asked for'); return r.call(this, req, ...a); };");
  const env = { ...process.env, NODE_OPTIONS: `--require ${noElectron}`, SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: data, HOME: path.join(tmp, 'home'), TMPDIR: path.join(tmp, 'tmp') };
  fs.mkdirSync(env.TMPDIR);
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
  const mock = await startMock();
  const o = { say: () => 'Done.', judge: () => '{"answer":"yes","reason":"It does."}' };
  mock.state.replies = new Answers(o);
  const settings = (more = {}) => write(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } }, prices: { 'mock-model': { input: 1, output: 10 } }, ...more }));
  settings();
  const stored = (more = {}) => write(path.join(data, 'config.json'), JSON.stringify({ schemaVersion: 4, permissionMode: 'ask', workingDirectory: tmp, ...more }));
  stored();
  const start = (args, more = {}) => {
    const child = spawn(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], ...more });
    const r = { child, out: '', err: '' };
    child.stdout.on('data', (d) => (r.out += d));
    child.stderr.on('data', (d) => (r.err += d));
    r.ended = new Promise((resolve) => child.on('close', (code, sig) => resolve({ code, sig, out: r.out, err: r.err })));
    return r;
  };
  return {
    tmp, config, data, cwd, env, mock, o, settings, stored, start, write,
    silo: (...args) => start(args).ended,
    /** Runs cases and gives the result as --json prints it */
    async cases(...args) {
      const r = await start(['cases', '--json', ...args]).ended;
      let json = null;
      try {
        json = JSON.parse(r.out);
      } catch {
        /* it did not come to a result */
      }
      return { ...r, json };
    },
    file: (rel, text) => write(path.join(cwd, rel), text),
    /** A case of the project: its header and its text */
    case: (n, top, text = '') => write(path.join(cwd, '.silo-harness', 'cases', `${n}.md`), `---\n${top}\n---\n${text}\n`),
    noCases: () => fs.rmSync(path.join(cwd, '.silo-harness', 'cases'), { recursive: true, force: true }),
    end: () => (mock.close(), fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  };
}

module.exports = { casesApp, call, projectDir, textOf };
