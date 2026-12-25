// A command terminal_run left running, in a real zsh tab: when it ends its session is told (exit code, output, time),
// idle or running; not after an interrupt, a closed tab or a Stop; never without end. No model: the mock's.
// Run: npm run build && node test/command-ends.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { createApp } = dist('app/app.js');
const { TerminalManager } = dist('tools/terminal-manager.js');
const { MAX_WAKES, setupCommandEnds } = dist('agent/command-ends.js');
const { userMessages } = dist('agent/classifier.js');
const { setupSubagents } = dist('subagents/setup.js');
const { toTranscript } = dist('sessions/sessions.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-ends-'));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
  const mock = await startMock();
  const { state } = mock;
  let cfg = testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' }, workingDirectory: tmp, permissionMode: 'bypass', maxTurns: 8, autoTitles: false, autoCompact: false, toolSet: 'all' });
  const terminal = new TerminalManager({ dataDir: path.join(tmp, 'term'), cwd: () => tmp, shell: '/bin/zsh' });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c), terminal });
  setupSubagents(app);
  const ends = setupCommandEnds(app);
  const rt = app.runtime;
  const events = [];
  app.events.on((id, ev) => events.push({ ...ev, id }));
  const idle = () => waitFor(() => rt.running().length === 0, 15_000, 'every session to finish');
  const told = (id) => app.store.get(id).messages.filter((m) => m.role === 'user' && String(m.content).startsWith('[Terminal ')).map((m) => m.content);
  const session = (extra = {}) => rt.create({ cwd: tmp, foreground: false, ...extra }).id;
  let n = 0;
  /** The agent starts `command`, waits a second for it, then ends its turn */
  const leave = async (id, command) => {
    state.replies.push({ toolCalls: [{ id: `t${++n}`, name: 'terminal_run', args: { command, timeout_ms: 1000 } }] }, { content: 'It is running.' });
    rt.send(id, 'start it');
    await idle();
    const result = app.store.get(id).messages.filter((m) => m.role === 'tool').at(-1).content;
    return { result, tab: /\[terminal (tab-\d+)/.exec(result)?.[1] };
  };

  // 1. An idle session goes on by itself
  const a = session();
  const one = await leave(a, 'echo compiling; sleep 2.5; echo built; exit_code() { return 3 }; exit_code');
  check('1: the result says a message will come', /still running after 1\.\d s — a message will tell you when it ends;/.test(one.result), one.result);
  state.replies.push({ content: 'The build failed; I will fix it.' });
  await waitFor(() => told(a).length, 8000, 'the news');
  await idle();
  check('1: an idle session is told when it ends: the command, exit code, time and output', /^\[Terminal tab-\d+: "echo compiling; .*" ended with exit code 3 after [234] s\]\ncompiling\nbuilt$/.test(told(a)[0]), told(a));
  check('1: and goes on by itself', app.store.get(a).messages.at(-1).content === 'The build failed; I will fix it.' && events.some((e) => e.id === a && e.type === 'user_message' && e.origin === 'terminal' && e.from === one.tab));
  const item = toTranscript(app.store.get(a)).find((t) => t.origin === 'terminal');
  check('1: the transcript knows it for what it is', item?.from === one.tab, item);
  check("1: Auto mode's check does not take it for the user's words", userMessages(app.store.get(a)).map((m) => m.text).join() === 'start it', userMessages(app.store.get(a)));

  // 2. A command that ends within the call tells nothing more
  const b = session();
  state.replies.push({ toolCalls: [{ id: 'q1', name: 'terminal_run', args: { command: 'echo quick', timeout_ms: 5000 } }] }, { content: 'ok' });
  rt.send(b, 'go');
  await idle();
  check('2: a command that ends in time is not told again', told(b).length === 0 && /\[exit code: 0\]/.test(app.store.get(b).messages.find((m) => m.role === 'tool').content));

  // 3. A session at work gets it at its next step
  const c = session();
  state.replies.push(
    { toolCalls: [{ id: 'r1', name: 'terminal_run', args: { command: 'sleep 1.6; echo over', timeout_ms: 1000 } }] },
    { toolCalls: [{ id: 'r2', name: 'bash', args: { command: 'sleep 2' } }] },
    { content: 'Both done.' },
  );
  rt.send(c, 'go');
  await idle();
  check('3: a session at work gets it at its next step, in the same run', told(c).length === 1 && events.filter((e) => e.id === c && e.type === 'run_start').length === 1 && app.store.get(c).messages.at(-1).content === 'Both done.', told(c));

  // 4. Interrupted, or the tab closed: whoever did it knows
  const d = session();
  const s1 = await leave(d, 'sleep 30');
  terminal.interrupt(s1.tab);
  const s2 = await leave(d, 'sleep 31');
  terminal.close(s2.tab);
  const s3 = await leave(d, 'sleep 32');
  terminal.write(s3.tab, '\x03');
  await new Promise((r) => setTimeout(r, 700));
  check('4: nothing after terminal_stop, a closed tab or Ctrl-C in it', told(d).length === 0 && !rt.isRunning(d) && !terminal.get(s3.tab).running, told(d));

  // 5. After Stop it starts nothing, and goes along with the next message
  const e = session();
  state.replies.push({ toolCalls: [{ id: 'e1', name: 'terminal_run', args: { command: 'sleep 2; echo late', timeout_ms: 1000 } }] }, { toolCalls: [{ id: 'e2', name: 'bash', args: { command: 'sleep 20' } }] });
  rt.send(e, 'go');
  await waitFor(() => events.some((x) => x.id === e && x.type === 'tool_start' && x.name === 'bash'), 8000, 'the second call');
  rt.stop(e);
  await idle();
  await new Promise((r) => setTimeout(r, 1800));
  check('5: after Stop it starts nothing', told(e).length === 0 && !rt.isRunning(e), told(e));
  state.replies.push({ content: 'I see it ended.' }, { content: 'I see it ended.' });
  rt.send(e, 'what now?');
  await idle();
  check('5: the next message takes it along', told(e).length === 1 && /late$/.test(told(e)[0]), told(e));

  // 6. Never without end
  const f = session();
  state.replies.push({ content: 'hi' });
  rt.send(f, 'hello');
  await idle();
  const ended = { command: 'x', output: '', exitCode: 0, elapsedMs: 1 };
  for (let i = 0; i < MAX_WAKES + 3; i++) {
    ends.follow(f, 'tab-9', Promise.resolve(ended));
    await new Promise((r) => setTimeout(r, 0));
    await idle();
  }
  check(`6: ${MAX_WAKES} in a row, then it waits for the user`, told(f).length === MAX_WAKES, told(f).length);
  rt.send(f, 'go on');
  await idle();
  check('6: whose message brings the rest', told(f).length === MAX_WAKES + 3, told(f).length);

  // 7. A sub-session reports what came of it
  const parent = session();
  state.replies.push({ content: 'ok' });
  rt.send(parent, 'hello');
  await idle();
  const svc = app.service('subagents');
  state.replies.push(
    { when: (p) => JSON.stringify(p.messages).includes('BUILD-IT') && !JSON.stringify(p.messages).includes('"tool"'), toolCalls: [{ id: 'g1', name: 'terminal_run', args: { command: 'sleep 1.8; echo green', timeout_ms: 1000 } }] },
    { when: (p) => p.messages.at(-1).role === 'tool' && JSON.stringify(p.messages).includes('BUILD-IT'), content: 'Waiting for the build.' },
    { when: (p) => String(p.messages.at(-1).content).startsWith('[Terminal '), content: 'The build is green.' },
  );
  svc.spawn(parent, { title: 'Builder', prompt: 'BUILD-IT' });
  const reports = () => app.store.get(parent).messages.filter((m) => m.role === 'user' && String(m.content).startsWith('[Sub-session "Builder"')).map((m) => m.content);
  await waitFor(() => reports().length === 2, 15_000, 'both reports');
  check('7: a sub-session told of its command reports to its parent again', reports()[0].includes('Waiting for the build.') && reports()[1].includes('The build is green.'), reports());

  // 8. A deleted session
  await idle();
  rt.forget(f);
  app.store.delete(f);
  ends.follow(f, 'tab-9', Promise.resolve(ended));
  await new Promise((r) => setTimeout(r, 50));
  check('8: a deleted session is told nothing', !app.store.get(f) && !rt.isRunning(f));

  // 9. No room: every run slot busy. Held with the session, and it goes when there is room
  app.updateConfig({ subagents: { ...app.config().subagents, maxTotal: 1 } });
  const news = (id, name) => ends.follow(id, 'tab-9', Promise.resolve({ ...ended, command: name }));
  const tick = () => new Promise((r) => setTimeout(r, 30));
  const busy = async () => {
    let free;
    const id = session();
    state.replies.push({ content: 'ok', when: (p) => JSON.stringify(p.messages).includes('KEEP-BUSY') && !JSON.stringify(p.messages).includes('[Terminal'), held: new Promise((r) => (free = r)) });
    rt.send(id, 'KEEP-BUSY');
    await waitFor(() => rt.isRunning(id), 4000, 'the busy session');
    return free;
  };
  const g = session();
  rt.send(g, 'hello');
  await idle();
  let free = await busy();
  news(g, 'first');
  news(g, 'second');
  await tick();
  const onDisk = () => JSON.parse(fs.readFileSync(app.store.file(g), 'utf8')).held ?? [];
  check('9: no run slot: both are kept, on disk', told(g).length === 0 && onDisk().length === 2 && onDisk().every((h) => h.origin === 'terminal' && h.from === 'tab-9'), onDisk());
  free();
  await waitFor(() => told(g).length === 2, 4000, 'the news');
  await idle();
  check('9: … and go in order once there is one, in one run', /"first"/.test(told(g)[0]) && /"second"/.test(told(g)[1]) && !onDisk().length && events.filter((x) => x.id === g && x.type === 'run_start').length === 2, told(g));
  check('9: … as what they are', app.store.get(g).turns.slice(-2).every((t) => t.origin === 'terminal' && t.from === 'tab-9'));

  // The user stops the session while the news waits for room: it starts nothing any more
  free = await busy();
  news(g, 'third');
  await tick();
  app.runtime.emit(g, { type: 'run_end', reason: 'aborted' });
  free();
  await idle();
  await tick();
  check('9: stopped meanwhile: it starts nothing', told(g).length === 2 && onDisk().length === 1 && !rt.isRunning(g), told(g).length);

  // 10. Through a quit
  rt.shutDown();
  news(g, 'fourth');
  await tick();
  check('10: a command that ends as the app closes is kept too', onDisk().length === 2);
  await app.runQuit();
  const next = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c), terminal });
  setupCommandEnds(next);
  setupSubagents(next);
  await tick();
  check('10: the next start runs nothing by itself', next.runtime.running().length === 0);
  next.runtime.send(g, 'I am back');
  await waitFor(() => next.runtime.running().length === 0 && !next.store.get(g).held, 8000, 'the run');
  const said = next.store.get(g).messages.filter((m) => m.role === 'user').map((m) => String(m.content));
  check('10: … and the news goes along with the next message', said.findIndex((t) => t === 'I am back') < said.findIndex((t) => /"third"/.test(t)) && said.some((t) => /"fourth"/.test(t)), said.slice(-4));

  terminal.closeAll();
  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
