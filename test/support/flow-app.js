// For the suites about flows: an app on the mock model, and the agents of a flow as a script. script[step] is what the
// step's agent says: a reply, or a function of { n (its nth request), text (the last message from the flow), entry
// (from 1, with each), messages }. `pushes` is what the window would get.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..', '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { startMock } = require('./mock-model.js');
const { testConfig } = require('./config.js');
const { waitFor } = require('./check.js');

let calls = 0;
const call = (name, args, more = {}) => ({ content: '', toolCalls: [{ id: `c${++calls}`, name, args }], ...more });
const finish = (args, more) => call('finish_step', args, more);
/** The step is done with this result */
const gives = (result, more) => finish({ outcome: 'done', result }, more);
const approves = (result = 'Looked at all of it.', more) => finish({ outcome: 'done', result, approved: true }, more);
const refuses = (...problems) => finish({ outcome: 'done', result: 'Looked at all of it.', approved: false, problems });
const stuck = (why) => finish({ outcome: 'stuck', why });

const FRAME = /^\[Flow "([^"]+)", step "([^"]+)"(?:, [\w-]+ (\d+))?\]/;
const textOf = (m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join('\n'));

/** The mock's list of replies: what a test pushed first, then the script */
class Replies extends Array {
  constructor(script) {
    super();
    const counts = new Map();
    this.push({
      script: true,
      when: (p) => {
        const framed = (p.messages ?? []).filter((m) => m.role === 'user' && FRAME.test(textOf(m)));
        const last = framed[framed.length - 1];
        if (!last) return false;
        const [, flow, step, entry] = FRAME.exec(textOf(last));
        const said = script[`${flow}/${step}`] ?? script[step];
        if (!said) return false;
        const key = `${flow}/${step}/${entry ?? ''}`;
        this.next = () => {
          const n = (counts.get(key) ?? 0) + 1;
          counts.set(key, n);
          return typeof said === 'function' ? said({ n, step, text: textOf(last), entry: entry && Number(entry), messages: p.messages, model: p.model }) : { ...said, toolCalls: said.toolCalls?.map((c) => ({ ...c, id: `c${++calls}` })) };
        };
        return true;
      },
    });
  }
  static get [Symbol.species]() {
    return Array;
  }
  splice(at, n, ...more) {
    if (!this[at]?.script) return super.splice(at, n, ...more);
    const reply = this.next();
    // (a call that fails is tried once more without streaming: that one fails too. One that passes is tried again as it was)
    if (reply.status && !reply.passes) super.push({ nonStream: true, status: reply.status, error: reply.error });
    return [reply];
  }
  /** One reply, asked for before the script */
  first(reply) {
    this.unshift(reply);
  }
}

/** `hooks`: the user's hooks run too (settings.json in `home`) */
async function flowApp(name, { cfg: over = {}, places, mcp, hooks, ...more } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)));
  const home = path.join(tmp, 'home-config');
  process.env.SILO_HARNESS_CONFIG_DIR = home;
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(home, 'flows'), { recursive: true });
  const mock = await startMock();
  const script = {};
  const replies = new Replies(script);
  mock.state.replies = replies;
  let cfg = testConfig({
    provider: 'portkey',
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'k', model: 'mock' },
    workingDirectory: project,
    permissionMode: 'bypass',
    maxTurns: 6,
    autoTitles: false,
    autoCompact: false,
    prices: { mock: { input: 1, output: 1 } },
    ...over,
  });
  const { createApp } = dist('app/app.js');
  const { setupFlows } = dist('flows/setup.js');
  const { setupSubagents } = dist('subagents/setup.js');
  const t = { tmp, home, project, state: mock.state, script, replies, port: mock.port, pushes: [], events: [], notices: [], cfg: () => cfg };
  /** An app on the same folder: the second one is a restart */
  t.open = (opts = {}) => {
    const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c), ...(mcp ? { mcp } : {}) });
    app.setWindow({ isDestroyed: () => false, webContents: { send: (_c, channel, payload) => t.pushes.push({ channel, payload, at: Date.now() }) } });
    if (hooks) dist('hooks/setup.js').setupHooks(app);
    setupSubagents(app);
    const flows = setupFlows(app, { wakeMs: 5, everyMs: 20, pollMs: 50, ...(places ? { places } : {}), notify: (session, title, body) => t.notices.push({ session, title, body }), ...more, ...opts });
    app.events.on((id, ev) => t.events.push({ ...ev, sid: id }));
    Object.assign(t, { app, flows, runs: flows.runs });
    return t;
  };
  t.quit = async () => {
    t.app.runtime.stopAll();
    await t.app.runQuit();
  };
  t.rpc = (method, ...args) => t.app.invokeRpc(method, args);
  t.flow = (id, text, dir = path.join(home, 'flows')) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.md`), /^---/.test(text) ? text : `---\nname: ${id}\ndescription: A test.\n---\n${text}`);
    return path.join(dir, `${id}.md`);
  };
  /** Writes the flow as the user's own and starts it from the session on screen */
  t.start = async (id, text, answers = {}, more = {}) => {
    if (text) t.flow(id, text);
    const r = await t.flows.start({ name: id, cwd: project, sessionId: t.app.runtime.foregroundId(), answers, ...more });
    if (!r.ok) throw new Error(r.error);
    return r.runId;
  };
  t.run = (id) => t.runs.run(id);
  t.step = (id, step) => t.run(id).steps.find((s) => s.step === step);
  /** Waits until the run is in one of these states, and gives it (long: on a busy machine twenty runs at once take their time) */
  t.until = (id, ...states) => waitFor(() => (states.includes(t.run(id)?.state) ? t.run(id) : null), 45000, `${states.join(' or ')} (it is ${t.run(id)?.state}: ${t.run(id)?.reason ?? ''} ${JSON.stringify(t.run(id)?.steps.map((s) => [s.step, s.state]))})`).catch((err) => {
    throw new Error(`${err.message}; now ${t.run(id)?.state} ${t.run(id)?.reason ?? ''} ${JSON.stringify(t.run(id)?.steps.map((s) => [s.step, s.state, s.note]))}`);
  });
  t.untilStep = (id, step, ...states) => waitFor(() => states.includes(t.step(id, step).state), 15000, `"${step}" ${states.join(' or ')}`);
  t.sign = (id, approve, note) => {
    const { step, hash } = t.run(id).signoff;
    return t.rpc('flows.sign', id, { step, hash, approve, ...(note ? { note } : {}) });
  };
  t.requestsOf = (step) => mock.state.requests.filter((r) => (r.payload.messages ?? []).some((m) => m.role === 'user' && FRAME.exec(textOf(m))?.[2] === step));
  /** The messages a step's session got, in order */
  t.toldTo = (session) => (t.app.store.get(session)?.messages ?? []).filter((m) => m.role === 'user').map(textOf).filter((x) => FRAME.test(x));
  t.journal = (id) => fs.readFileSync(path.join(tmp, 'data', 'flows', id, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t.end = async () => {
    await t.quit();
    mock.close?.();
    // (the timing log of the last run may still be on its way to the disk)
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return t;
}

module.exports = { flowApp, Replies, call, finish, gives, approves, refuses, stuck, textOf, projectDir, dist };
