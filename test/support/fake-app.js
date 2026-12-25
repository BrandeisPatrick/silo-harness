// Stand-ins for the App container (src/main/app/app.ts) for headless suites. fakeApp: a real SessionStore in a temp folder,
// a config with updateConfig/onConfig, an event emitter, a runtime that records every call, and push/rpc recorders.
// Only what the remote feature uses is filled in; the rest throws so a suite notices when it reaches further.
// fakeModsApp (below) is the one the mods suites use.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { testConfig } = require('./config.js');

function fakeApp(projectDir, opts = {}) {
  const { SessionStore, toMeta } = require(path.join(projectDir, 'dist/main/sessions/sessions.js'));
  const userData = opts.userData || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-remote-'));
  const store = new SessionStore(path.join(userData, 'sessions'));
  let config = {
    provider: 'portkey',
    ollama: { baseURL: 'http://localhost:11434/v1', model: 'qwen3:8b', numCtx: 16384, think: 'auto' },
    portkey: { baseURL: 'https://gateway.example.com/v1', apiKey: 'pk-SECRET-KEY', model: '@anthropic/claude-sonnet-5', virtualKey: 'vk-SECRET', provider: '', providerApiKey: 'sk-SECRET-UPSTREAM', configId: '', contextWindow: 200000 },
    workingDirectory: '/Users/someone/project',
    permissionMode: 'ask',
    maxTurns: 40,
    allowRules: { '/Users/someone/project': { programs: ['git'] } },
    remote: { enabled: false, bind: 'localhost', port: 0, ...(opts.remote || {}) },
  };
  const configSubs = new Set();
  const eventSubs = new Set();
  const handlers = {};
  const services = {};
  const quit = [];
  const pushes = [];
  const calls = [];
  const status = new Map(); // id -> SessionStatus
  const live = new Map(); // id -> LiveState
  let foreground = null;

  const emptyLive = () => ({ running: false, text: '', thinking: '', tools: [], approvals: [], queue: [] });
  const runtime = {
    foregroundId: () => foreground,
    setForeground: (id) => ((foreground = id), store.get(id)),
    create: (o = {}) => {
      calls.push(['create', o]);
      const s = store.create();
      if (o.foreground !== false) foreground = s.id;
      return s;
    },
    send: (id, text, attachments, o) => {
      calls.push(['send', id, text, attachments, o]);
      return opts.onSend ? opts.onSend(id, text, attachments, o) : { ok: true };
    },
    stop: (id) => {
      calls.push(['stop', id]);
      if (opts.onStop) opts.onStop(id);
    },
    isRunning: (id) => !!status.get(id)?.running,
    running: () => [...status].filter(([, s]) => s.running).map(([id]) => id),
    status: (id) => status.get(id) || { running: false },
    live: (id) => live.get(id) || emptyLive(),
    list: () => store.list().map((m) => ({ ...m, status: status.get(m.id) || { running: false } })),
    respondApproval: (id, ok, always, scope, from) => {
      calls.push(['respondApproval', id, ok, always, scope, from]);
      return opts.onApproval ? opts.onApproval(id, ok, always, scope) : id !== 'gone';
    },
    allowBlocked: (sessionId, id) => {
      calls.push(['allowBlocked', sessionId, id]);
      return id === 'gone' ? { ok: false, error: 'This block is from before the app started; ask the agent to try again.' } : { ok: true };
    },
    respondQuestion: (id, answers) => {
      calls.push(['respondQuestion', id, answers]);
      return id !== 'gone';
    },
    respondPlan: (sessionId, planId, decision) => {
      calls.push(['respondPlan', sessionId, planId, decision]);
      if (opts.onPlan) opts.onPlan(sessionId, planId, decision);
    },
    agentFor: () => {
      throw new Error('fake: agentFor');
    },
  };

  const app = {
    userData,
    appRoot: projectDir,
    config: () => config,
    updateConfig(change) {
      const prev = config;
      config = typeof change === 'function' ? change(config) : { ...config, ...change };
      for (const cb of configSubs) cb(config, prev);
      return config;
    },
    onConfig(cb) {
      configSubs.add(cb);
      return () => configSubs.delete(cb);
    },
    window: () => null,
    push: (channel, payload) => pushes.push([channel, payload]),
    rpc: {
      handle(method, fn) {
        handlers[method] = fn;
        return () => delete handlers[method];
      },
    },
    store,
    runtime,
    events: {
      on(cb) {
        eventSubs.add(cb);
        return () => eventSubs.delete(cb);
      },
    },
    tools: { register: () => () => {}, list: () => [] },
    prompt: { add: () => () => {} },
    commands: { register: () => () => {}, list: () => [] },
    provide(name, service) {
      services[name] = service;
      return () => delete services[name];
    },
    service: (name) => services[name],
    onQuit: (fn) => quit.unshift(fn),
  };

  return {
    app,
    handlers,
    services,
    pushes,
    calls,
    status,
    live,
    toMeta,
    emit: (sessionId, ev) => {
      for (const cb of eventSubs) cb(sessionId, ev);
    },
    setForeground: (id) => (foreground = id),
    quit: async () => {
      for (const fn of quit) await fn();
    },
  };
}

/**
 * The App as the mods suites fake it: temp folders for the user data, the app root (its mods/ are the built-in mods)
 * and a project, the user mods under `home`; the app's default config; recorders for pushes ({ channel, payload }),
 * tools, prompt sections, commands, services and what reaches the runtime; a host whose trash records each folder and
 * removes it.
 */
function fakeModsApp(projectDir, home) {
  const { SessionStore } = require(path.join(projectDir, 'dist/main/sessions/sessions.js'));
  const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  const userData = tmp('oa-mods-data-');
  const appRoot = tmp('oa-mods-app-');
  const project = tmp('oa-mods-project-');
  let config = testConfig({ workingDirectory: project });
  const pushes = [];
  const handlers = {};
  const cfgSubs = [];
  const evSubs = [];
  const tools = [];
  const prompts = {};
  const commands = new Map();
  const services = new Map();
  const quits = [];
  const store = new SessionStore(path.join(userData, 'sessions'));
  const session = store.create();
  const sent = [];
  const stopped = [];
  const compacted = [];
  const emits = [];
  const agent = { contextInfo: () => ({ tokens: 4000, limit: 16384, threshold: 0.8, autoCompact: true }), compactNow: async (f) => (compacted.push(f), { ok: true }) };
  const runtime = {
    fg: session.id,
    foregroundId: () => runtime.fg,
    onForeground: () => () => {},
    onModel: () => () => {},
    setForeground: (id) => ((runtime.fg = id), store.get(id)),
    agentFor: () => agent,
    create: () => store.create(),
    send: (id, text, att, opts) => (sent.push({ id, text, opts }), { ok: true }),
    stop: (id) => stopped.push(id),
    emit: (id, ev) => emits.push([id, ev]),
    isRunning: () => false,
    running: () => [],
    status: () => ({ running: false }),
    live: () => ({ running: false, text: '', thinking: '', tools: [], approvals: [], queue: [] }),
    list: () => store.list().map((m) => ({ ...m, status: { running: false } })),
  };
  const app = {
    userData,
    appRoot,
    config: () => config,
    configFor: () => config,
    updateConfig(change) {
      const prev = config;
      config = typeof change === 'function' ? change(config) : { ...config, ...change };
      for (const cb of cfgSubs) cb(config, prev);
      return config;
    },
    onConfig: (cb) => (cfgSubs.push(cb), () => cfgSubs.splice(cfgSubs.indexOf(cb), 1)),
    window: () => null,
    push: (channel, payload) => pushes.push({ channel, payload }),
    rpc: { handle: (m, fn) => ((handlers[m] = fn), () => delete handlers[m]) },
    store,
    runtime,
    events: { on: (cb) => (evSubs.push(cb), () => evSubs.splice(evSubs.indexOf(cb), 1)) },
    tools: { register: (t) => (tools.push(t), () => tools.splice(tools.indexOf(t), 1)), list: () => tools },
    prompt: { add: (id, f) => ((prompts[id] = f), () => delete prompts[id]) },
    commands: { register: (c) => (commands.set(c.name, c), () => commands.delete(c.name)), list: () => [...commands.values()] },
    provide: (n, s) => (services.set(n, s), () => services.delete(n)),
    service: (n) => services.get(n),
    onQuit: (fn) => quits.push(fn),
  };
  const trashed = [];
  const host = { trash: async (d) => (trashed.push(d), fs.rmSync(d, { recursive: true, force: true })), reveal: () => {}, chooseImage: async () => host.picked ?? null };
  const roots = { bundled: path.join(appRoot, 'mods'), user: path.join(home, 'mods'), project: path.join(project, '.silo-harness', 'mods') };
  return { app, host, userData, appRoot, project, roots, pushes, handlers, evSubs, tools, prompts, commands, services, quits, store, session, sent, stopped, compacted, emits, trashed, runtime, setConfig: (c) => (config = c) };
}

module.exports = { fakeApp, fakeModsApp };
