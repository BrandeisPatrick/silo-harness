// The App with the mock model and hooks the suite sets as it goes, for the suites about a run's life (how it ends, what
// comes in meanwhile, Stop): runApp(projectDir, name, config fields, more for createApp) -> the pieces they drive and read.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startMock } = require('./mock-model.js');
const { waitFor } = require('./check.js');

async function runApp(projectDir, name, fields = {}, more = {}) {
  const dist = (p) => require(path.join(projectDir, 'dist/main', p));
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `silo-${name}-`)));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
  const { createApp } = dist('app/app.js');
  const { HookEngine } = dist('hooks/engine.js');
  const { validateHooks } = dist('hooks/config.js');
  const { testConfig } = require('./config.js');
  const mock = await startMock();
  const { state } = mock;
  const cwd = path.join(tmp, 'project');
  fs.mkdirSync(cwd);
  let cfg = testConfig({
    provider: 'portkey',
    ollama: { baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock', numCtx: 8192 },
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: cwd, permissionMode: 'bypass', maxTurns: 12, autoTitles: false, autoCompact: false, ...fields,
  });
  const app = createApp({ userData: tmp, appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c), ...more });
  const events = [];
  app.events.on((sid, ev) => events.push({ sid, ...ev }));
  /**
   * The hooks block of a settings.json that counts now: hooks({ Stop: 'sleep 1' }) for one shell line per event, a
   * handler, a matcher group or a list of these. hooksOf: the same by whose they are, hooksOf({ user: { Stop: … }, project: { … } })
   */
  let sets = [];
  app.provide('hooks', new HookEngine({ settings: () => ({ sets, disabled: false }) }));
  const hooksOf = (byOwner) => {
    sets = Object.entries(byOwner).map(([source, byEvent]) => {
      const { groups, problems } = validateHooks(Object.fromEntries(Object.entries(byEvent).map(([event, h]) => [event, [].concat(h).map((x) => (x.hooks ? x : { hooks: [typeof x === 'string' ? { type: 'command', command: x } : x] }))])));
      if (problems.length) throw new Error(JSON.stringify(problems));
      return { groups, source, label: 'test' };
    });
  };
  const hooks = (byEvent) => hooksOf({ user: byEvent });
  const rt = app.runtime;
  const of = (id, ...types) => events.filter((e) => e.sid === id && (!types.length || types.includes(e.type)));
  return {
    app, rt, mock, state, tmp, cwd, dist, events, of, hooks, hooksOf,
    /** How the session's runs ended */
    ends: (id) => of(id, 'run_end').map((e) => e.reason),
    idle: (id, ms = 8000) => waitFor(() => !rt.isRunning(id), ms, 'the run to end'),
    idleAll: (ms = 8000) => waitFor(() => rt.running().length === 0, ms, 'every run to end'),
    /** The text of every message the model was sent in its request number `i` */
    sent: (i) => (state.requests.filter((r) => r.payload.messages).at(i)?.payload.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))),
    texts: (id) => rt.get(id).messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))),
    call: (tool, args, id = `c${Math.random().toString(36).slice(2, 8)}`) => ({ id, name: tool, args }),
  };
}

module.exports = { runApp };
