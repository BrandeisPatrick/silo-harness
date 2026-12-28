// Two projects at once: a session works with its own project's settings, variables, hooks and MCP servers, whichever
// project is on screen, and keeps them when the window moves to another in the middle of a run. No model: the mock's.
// Run: npm run build && node test/session-folders.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor, eventually } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const TEST_SERVER = path.join(__dirname, 'support', 'test-mcp-server.js');

(async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-two-')));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
  process.env.SHARED = 'from the shell';
  const { createApp } = dist('app/app.js');
  const { TerminalManager } = dist('tools/terminal-manager.js');
  const { McpManager } = dist('mcp/manager.js');
  const { setupSettings } = dist('config/setup.js');
  const { setupHooks } = dist('hooks/setup.js');
  const { settingsLayer, contentHash, withoutSettings, applySettings } = dist('config/settings.js');
  const { envOf, projectFolder } = dist('platform/index.js');
  const mock = await startMock();
  const { state } = mock;

  const trusted = {};
  const servers = {};
  const project = (name, settings, trust = true) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, '.silo-harness'), { recursive: true });
    const raw = JSON.stringify(settings);
    fs.writeFileSync(path.join(dir, '.silo-harness', 'settings.json'), raw);
    // The same server name in every project
    fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { tracker: { command: 'node', args: [TEST_SERVER], env: { OC_PROJECT: projectDir, OC_TEST_EXTRA: '1', LABEL: 'tracker of ${WHERE}' } } } }));
    if (trust) {
      trusted[dir] = contentHash(raw);
      servers[dir] = ['tracker'];
    }
    return dir;
  };
  const hook = { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo "hook of $WHERE"' }] }] };
  const A = project('a', { permissionMode: 'plan', portkey: { model: 'model-a' }, systemPromptExtra: 'RULES OF A', env: { WHERE: 'A', ONLY_A: '1', SHARED: 'from A' } });
  const B = project('b', { systemPromptExtra: 'RULES OF B', env: { WHERE: 'B' }, hooks: hook, skillsOff: ['review'] });
  const C = project('c', { systemPromptExtra: 'RULES OF C', permissionMode: 'bypass', env: { WHERE: 'C' } }, false);

  let saved;
  const app = createApp({
    userData: path.join(tmp, 'data'),
    appRoot: projectDir,
    loadConfig: () => applySettings(testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' }, workingDirectory: A, permissionMode: 'bypass', maxTurns: 8, autoTitles: false, autoCompact: false, toolSet: 'all', settingsTrusted: trusted, mcpTrusted: servers })),
    saveConfig: (c) => (saved = withoutSettings(c)),
    terminal: new TerminalManager({ dataDir: path.join(tmp, 'term'), cwd: () => tmp, shell: '/bin/zsh' }),
    mcp: (self) => new McpManager({
      getConfig: () => self.config(),
      saveConfig: (patch) => void self.updateConfig(patch),
      cwd: () => projectFolder(self.config().workingDirectory),
      busy: () => self.runtime.busyFolders(),
      env: (folder) => envOf(self.configIn(folder)),
      keepMs: 1500,
    }),
  });
  const { runtime: rt, store, mcp } = app;
  // As app/setup.ts registerCoreIpc wires it
  app.onConfig((next, prev) => next.workingDirectory !== prev.workingDirectory && void mcp.reload());
  app.events.on((id, ev) => ev.type === 'run_end' && mcp.ended(projectFolder(store.get(id).cwd)));
  const settings = setupSettings(app, { pollMs: 60_000 });
  setupHooks(app);
  await mcp.reload();
  const idle = () => waitFor(() => rt.running().length === 0, 30_000, 'every session to finish');
  const results = (id) => store.get(id).messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  const call = (id, name, args) => ({ id, name, args });
  const look = (n) => [
    call(`${n}1`, 'bash', { command: 'echo "$WHERE/$ONLY_A/$SHARED"' }),
    call(`${n}2`, 'mcp__tracker__env', { name: 'LABEL' }),
    call(`${n}3`, 'mcp__tracker__cwd', {}),
    call(`${n}4`, 'mcp__tracker__pid', {}),
  ];

  // 1. A session works in B while A is on screen
  check('1: the window has A: its mode, its model', app.config().permissionMode === 'plan' && app.config().portkey.model === 'model-a' && process.env.WHERE === 'A');
  const a = rt.foregroundId();
  const b = rt.create({ cwd: B, foreground: false }).id;
  state.replies.push({ toolCalls: [...look('b'), call('b5', 'terminal_run', { command: 'echo "tab of $WHERE."', timeout_ms: 8000 })] }, { content: 'Looked.' });
  rt.send(b, 'look around');
  await idle();
  const got = results(b);
  const request = state.requests.at(-1).payload ?? state.requests.at(-1).body ?? state.requests.at(-1);
  check("1: its commands get B's variables, and the shell's own where only A sets them", got[0].startsWith('B//from the shell\n'), got[0]);
  check("1: its server is B's, though A has one of the same name", got[1] === 'tracker of B' && got[2] === B, got.slice(1, 3));
  check('1: its terminal tab too', got[4].includes('tab of B.'), got[4]);
  check('1: its hook as well', store.get(b).messages.some((m) => String(m.content).includes('hook of B')), store.get(b).messages.map((m) => String(m.content).slice(0, 80)));
  check("1: B's instructions, not A's; the model the user picked, not A's", JSON.stringify(request).includes('RULES OF B') && !JSON.stringify(request).includes('RULES OF A') && request.model === 'mock', request.model);
  check("1: not in A's Plan mode", rt.configFor(b).permissionMode === 'bypass' && rt.configFor(a).permissionMode === 'plan');
  check("1: a skill B turns off is off there only", app.configIn(B).skillsOff.includes('review') && !app.config().skillsOff?.includes('review'));
  check("1: the window's list still shows A's server only", mcp.list().length === 1 && mcp.list()[0].status === 'connected' && mcp.view(B).tools().length > 0 && mcp.view(B).names('mcp__tracker__env').server === 'tracker');

  // 2. The window moves to B in the middle of a run in A
  app.updateConfig({ permissionMode: 'bypass' }); // picked in the window, over A's file
  state.replies.push({ toolCalls: [call('s1', 'mcp__tracker__pid', {}), call('s2', 'bash', { command: 'sleep 1.5' })] }, { toolCalls: look('a') }, { content: 'Done.' });
  rt.send(a, 'work');
  await waitFor(() => results(a).length >= 1, 10_000, "A's first result");
  rt.setForeground(b);
  await waitFor(() => process.env.WHERE === 'B', 3000, "the window to have B's settings");
  check('2: the window has B now', app.config().workingDirectory === B && app.config().systemPromptExtra === 'RULES OF B' && app.config().portkey.model === 'mock' && process.env.ONLY_A === undefined && process.env.SHARED === 'from the shell');
  check('2: the run in A keeps the mode picked for it', rt.configFor(a).permissionMode === 'bypass' && rt.isRunning(a), rt.configFor(a).permissionMode);
  await idle();
  const ga = results(a);
  check('2: it goes on with the variables of A', ga[2].startsWith('A/1/from A\n'), ga[2]);
  check('2: and with the same server, not started anew', ga[3] === 'tracker of A' && ga[4] === A && ga[5] === ga[0] && /^\d+$/.test(ga[0]), ga);
  check('2: nothing of a project is written to config.json', !JSON.stringify(saved).includes('RULES OF') && saved.portkey.model === 'mock' && saved.permissionMode === 'bypass', saved.permissionMode);

  // 3. A's server stops when nobody has worked there for a while; B's, on screen, stays
  const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
  const pidB = got[3];
  check("3: A's server stops a while after the run", alive(ga[5]) && (await eventually(() => !alive(ga[5]), 6000)));
  check("3: B's runs on, the one it had", alive(pidB) && mcp.list()[0].status === 'connected');

  // 4. An answer given in a session that is not on screen counts there, over its project's file
  rt.setMode(a, 'acceptEdits');
  check('4: a mode answered in a session off screen holds there, and there only', rt.configFor(a).permissionMode === 'acceptEdits' && rt.configFor(b).permissionMode === 'bypass', [rt.configFor(a).permissionMode, rt.configFor(b).permissionMode]);

  // 5. A project nobody trusted: nothing of its file, none of its servers
  const c = rt.create({ cwd: C, foreground: false }).id;
  state.replies.push({ content: 'Hello.' });
  rt.send(c, 'hi');
  await idle();
  const rc = JSON.stringify(state.requests.at(-1));
  check('5: a project whose settings are not trusted changes nothing', !rc.includes('RULES OF') && rt.configFor(c).permissionMode === 'bypass' && envOf(rt.configFor(c)).WHERE === undefined, rt.configFor(c).permissionMode);
  check('5: nor do its servers run', !rc.includes('mcp__tracker') && mcp.view(C).tools().length === 0);

  // 6. A server that hangs in one project does not hold up another's
  fs.writeFileSync(path.join(C, '.mcp.json'), JSON.stringify({ mcpServers: { stuck: { command: 'sleep', args: ['30'] } } }));
  const D = project('d', { env: { WHERE: 'D' } });
  app.updateConfig((x) => ({ ...x, settingsTrusted: { ...x.settingsTrusted, ...trusted }, mcpTrusted: { ...x.mcpTrusted, [C]: ['stuck'], [D]: ['tracker'] } }));
  void mcp.start(C);
  const t0 = Date.now();
  await mcp.start(D);
  check('6: a server that hangs in one project does not hold up another', mcp.view(D).tools().length > 0 && Date.now() - t0 < 10_000, Date.now() - t0);

  settings.dispose();
  await mcp.close();
  check("7: its variables are gone when the layer lets go of them", (settingsLayer.restoreEnv(), process.env.WHERE === undefined));
  app.terminal?.closeAll();
  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
  process.exit(process.exitCode ?? 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
