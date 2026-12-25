// A session that cannot be saved (a full disk, a folder that cannot be written to; here the sessions folder is
// replaced by a file) never decides a run's life, headless with the real App: the run ends as it would have, Stop and
// the next message work, the user is told once, and the conversation is on disk as soon as it can be: again by itself,
// with the next save, or when the app quits. Run: node test/save-fails.js <projectDir>
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { createApp } = dist('app/app.js');
const { SessionStore } = dist('sessions/sessions.js');
const { startMock, gate } = require('./support/mock-model.js');
const { check, done, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-save-fails-'));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
  const cwd = path.join(tmp, 'project');
  fs.mkdirSync(cwd);
  const cfg = testConfig({
    provider: 'portkey',
    ollama: { baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock', numCtx: 8192 },
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: cwd, permissionMode: 'bypass', maxTurns: 12, autoTitles: false, autoCompact: false,
  });
  const app = createApp({ userData: tmp, appRoot: projectDir, loadConfig: () => cfg, saveConfig: () => {} });
  const rt = app.runtime;
  let events = [];
  app.events.on((sid, ev) => events.push({ sid, ev }));
  const of = (sid, type) => events.filter((e) => e.sid === sid && (!type || e.ev.type === type)).map((e) => e.ev);
  const idle = (id) => waitFor(() => !rt.isRunning(id), 5000, 'the run to end');
  const folder = path.join(tmp, 'sessions');
  const breakIt = () => {
    fs.renameSync(folder, `${folder}-away`);
    fs.writeFileSync(folder, '');
  };
  const mend = () => {
    fs.rmSync(folder);
    fs.renameSync(`${folder}-away`, folder);
  };
  const onDisk = (id) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  };
  const told = (id) => of(id, 'error').filter((e) => /could not be saved/.test(e.message));

  // ---- 1: the save at the start of the run fails ----
  const A = rt.foregroundId();
  breakIt();
  state.replies.push({ content: 'the answer' });
  const sent = rt.send(A, 'hello');
  await idle(A);
  check('1: the run went on and ended as it should', sent.ok && of(A, 'assistant_message')[0]?.text === 'the answer' && of(A, 'run_end')[0]?.reason === 'done', of(A).map((e) => e.type));
  check('1: the user is told once, though both saves failed', told(A).length === 1 && told(A)[0].kind === undefined, of(A, 'error'));
  check('1: what is said is plain', told(A)[0]?.message === 'The conversation could not be saved: its folder cannot be written to. Silo keeps trying; until it works, do not quit.', told(A)[0]?.message);
  check('1: no run slot stays taken', rt.running().length === 0 && !rt.isRunning(A));
  mend();
  check('1: nothing is on disk yet', onDisk(A) === null);

  // ---- 2: the next message works, and its save brings everything to disk ----
  state.replies.push({ content: 'the second answer' });
  const again = rt.send(A, 'and again');
  await idle(A);
  check('2: the next message starts a run', again.ok && !again.queued && of(A, 'assistant_message')[1]?.text === 'the second answer', again);
  check('2: all of it is on disk', ['hello', 'the answer', 'and again', 'the second answer'].every((t) => JSON.stringify(onDisk(A)?.messages ?? []).includes(t)));
  check('2: the user hears that it is saved again', of(A, 'error').filter((e) => e.kind === 'notice' && /saved again/.test(e.message)).length === 1, of(A, 'error'));

  // ---- 3: the save at the end of the run fails; Stop during it works too ----
  for (const [how, stop] of [['ends by itself', false], ['is stopped', true]]) {
    events = [];
    const S = rt.create({ foreground: true }).id;
    const held = gate();
    state.replies.push({ content: 'late answer', held });
    rt.send(S, `a run that ${how}`);
    await waitFor(() => of(S, 'session_changed').length > 0 && state.requests.at(-1)?.payload.messages?.some((m) => String(m.content).includes(how)), 3000, 'the request');
    breakIt();
    if (stop) rt.stop(S);
    held.open();
    await idle(S);
    check(`3: a run that ${how} ends with its run_end`, of(S, 'run_end').map((e) => e.reason).join() === (stop ? 'aborted' : 'done'), of(S).map((e) => e.type));
    check(`3: … and the user is told`, told(S).length === 1);
    const last = of(S).map((e) => e.type);
    check('3: … before the run ends', last.indexOf('error') < last.indexOf('run_end'), last);
    mend();
    await app.invokeRpc('sessions.transcript', S).catch(() => null);
    const n = onDisk(S)?.messages.length ?? 0;
    app.store.saveUnsaved();
    check('3: what is left to save is saved when the app quits', (onDisk(S)?.messages.length ?? 0) >= n && JSON.stringify(onDisk(S)) === JSON.stringify(rt.get(S)), { n });
  }

  // ---- 4: saves in the middle of a run (the task list, a rename, the unread mark) ----
  events = [];
  const T = rt.create({ foreground: false }).id;
  const held = gate();
  state.replies.push({ toolCalls: [{ id: 't1', name: 'update_tasks', args: { tasks: [{ title: 'one', status: 'in_progress' }] } }] }, { content: 'tasks set', held });
  rt.send(T, 'plan the work');
  await waitFor(() => of(T, 'tool_end').length, 3000, 'the task list');
  breakIt();
  app.store.rename(T, 'Its own name');
  held.open();
  await idle(T);
  check('4: a rename that cannot be saved holds in memory', rt.get(T).title === 'Its own name');
  check('4: a run off screen ends and is marked unread', of(T, 'run_end')[0]?.reason === 'done' && rt.status(T).unread === true);
  check('4: the user is told once for all of them', told(T).length === 1, of(T, 'error'));
  mend();

  // ---- 5: the store tries again by itself, less and less often, and forgets a deleted session ----
  const dir = path.join(tmp, 'other');
  const store = new SessionStore(dir, { saveAgainMs: 40 });
  const heard = [];
  store.onSaved((s, problem) => heard.push(problem));
  const s = store.create();
  store.append(s, { role: 'user', content: 'keep this' });
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, '');
  store.save(s);
  const updatedAt = s.updatedAt;
  check('5: save does not throw, and says why it failed', heard.length === 1 && heard[0] === 'its folder cannot be written to', heard);
  await new Promise((r) => setTimeout(r, 150));
  check('5: tried again without telling again', heard.length === 1);
  fs.rmSync(dir);
  await waitFor(() => heard.length === 2, 3000, 'it to be saved');
  check('5: saved as soon as it can be, and told', heard[1] === null && JSON.parse(fs.readFileSync(store.file(s.id), 'utf8')).messages[0].content === 'keep this');
  check('5: … and it does not move in the list for it', s.updatedAt === updatedAt);
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, '');
  store.save(s);
  fs.rmSync(dir);
  store.delete(s.id);
  store.saveUnsaved();
  await new Promise((r) => setTimeout(r, 200));
  check('5: a deleted session does not come back', !fs.existsSync(store.file(s.id)) && heard.length === 3, heard);

  // ---- 6: the disk's own words, in plain ones ----
  const real = fs.openSync;
  const codes = {};
  const q = store.create();
  store.append(q, { role: 'user', content: 'x' });
  for (const code of ['ENOSPC', 'EACCES']) {
    fs.openSync = () => {
      throw Object.assign(new Error(`${code}: something, open '/x'`), { code });
    };
    const off = store.onSaved((_s, problem) => (codes[code] = problem));
    store.save(q);
    fs.openSync = real;
    off();
    store.save(q);
  }
  check('6: a full disk and a folder without access', codes.ENOSPC === 'the disk is full' && codes.EACCES === 'its folder cannot be written to', codes);

  mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
