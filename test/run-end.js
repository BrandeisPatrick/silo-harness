// How a run ended, and what the window said about it, are kept with the session: an error off screen is there when the
// session is opened, after a relaunch too, no model is sent it, and a run cut by closing the app says that.
// Headless, with the mock model. Run: npm run build && node test/run-end.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { createApp } = require(path.join(projectDir, 'dist/main/app/app.js'));
const { remoteItem } = require(path.join(projectDir, 'dist/main/remote/sanitize.js'));
const { toModTranscript } = require(path.join(projectDir, 'dist/main/mods/bridge.js'));
const { startMock, gate } = require('./support/mock-model.js');
const { check, done, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

(async () => {
  const mock = await startMock();
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-run-end-')));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work);
  let cfg = testConfig({
    provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: work, permissionMode: 'bypass', maxTurns: 2, autoTitles: false, autoCompact: false,
  });
  const open = () => createApp({ userData: tmp, appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  let app = open();
  let rt = app.runtime;
  let ends = [];
  const hear = () => app.events.on((sid, ev) => ev.type === 'run_end' && ends.push({ sid, reason: ev.reason, message: ev.message }));
  hear();
  const run = async (id, text) => {
    const n = ends.length;
    const r = rt.send(id, text);
    if (!r.ok) throw new Error(r.error);
    await waitFor(() => ends.length > n && !rt.isRunning(id), 15000, 'the run to end');
  };
  const items = (id) => app.invokeRpc('sessions.transcript', [id]);
  const shape = async (id) => (await items(id)).map((i) => (i.role === 'note' ? `${i.level}: ${i.text}` : `${i.role}: ${(i.text ?? i.name ?? '').slice(0, 30)}`));
  const refuse = (word) => {
    const when = (p) => JSON.stringify(p.messages.at(-1)).includes(word);
    mock.state.replies.push({ status: 401, error: 'no such key', when }, { nonStream: true, status: 401, error: 'no such key', when });
  };

  // ---- 1: an error, with another session on screen ----
  const A = rt.foregroundId();
  rt.create({ cwd: work, foreground: true });
  refuse('Do the work');
  await run(A, 'Do the work');
  let status = rt.status(A);
  check('1: the session is marked as failed, and says why', status.failed?.includes('refused the key') && status.unread === true, status);
  let t = await shape(A);
  check('1: its transcript ends with the error', t.length === 2 && t[0] === 'user: Do the work' && /^error: .*refused the key/.test(t[1]), t);
  check('1: the end of the run says it too', ends.at(-1).reason === 'error' && ends.at(-1).message?.includes('refused the key'), ends.at(-1));

  // ---- 2: it goes on: the note stays where it was, the mark goes, no model hears of it ----
  await run(A, 'Once more');
  t = await shape(A);
  check('2: the next turn comes after it', /^error:/.test(t[1]) && t[2] === 'user: Once more' && t[3].startsWith('assistant:') && t.length === 4, t);
  check('2: not failed any more', rt.status(A).failed === undefined, rt.status(A));
  check('2: the model was never sent it', !JSON.stringify(mock.state.requests.at(-1).payload.messages).includes('refused the key'));

  // ---- 3: the turn limit, and a stop by the user ----
  for (let i = 0; i < 4; i++) mock.state.replies.push({ content: '', toolCalls: [{ id: `c${i}`, name: 'bash', args: { command: `echo ${i}` } }], when: (p) => JSON.stringify(p.messages).includes('Keep going') && !JSON.stringify(p.messages).includes('Stop here') });
  await run(A, 'Keep going');
  t = await shape(A);
  check('3: the turn limit is said in the transcript', ends.at(-1).reason === 'max_turns' && t.at(-1) === 'info: Stopped at the tool turn limit. Raise it in Settings.' && ends.at(-1).message === 'Stopped at the tool turn limit. Raise it in Settings.', t.slice(-3));
  mock.state.replies.length = 0;
  const held = gate();
  mock.state.replies.push({ held, content: 'late' });
  rt.send(A, 'Stop here');
  await waitFor(() => mock.state.requests.at(-1).payload.messages.at(-1).content === 'Stop here', 5000, 'the request');
  rt.stop(A);
  await waitFor(() => !rt.isRunning(A), 5000, 'the stop');
  held.open();
  t = await shape(A);
  check('3: and so is a stop', t.at(-1) === 'info: Interrupted.', t.slice(-3));

  // ---- 4: a fork has them, a rewind takes those after it along ----
  const F = app.store.fork(A);
  check('4: a fork has them', JSON.stringify((await shape(F.id)).filter((x) => /^(error|info)/.test(x))) === JSON.stringify(t.filter((x) => /^(error|info)/.test(x))));
  const { rewindSession } = require(path.join(projectDir, 'dist/main/sessions/index.js'));
  await rewindSession(app.store.get(F.id), work, 1, app.store);
  t = await shape(F.id);
  check('4: a rewind takes the later ones along', t.length === 2 && /^error:/.test(t[1]), t);

  // ---- 5: the phone page and mods ----
  const note = (await items(A)).find((i) => i.role === 'note');
  check('5: the phone gets it as it is', remoteItem(note).role === 'note' && remoteItem(note).text === note.text);
  check('5: a mod reads the conversation without it', toModTranscript(await items(A)).every((i) => i.role !== 'note'));

  // ---- 7: the turn's time leaves out what the user took to answer ----
  app.updateConfig((c) => ({ ...c, permissionMode: 'ask' }));
  const W = rt.create({ cwd: work, foreground: false }).id;
  mock.state.replies.push({ content: '', toolCalls: [{ id: 'ask', name: 'bash', args: { command: 'touch made.txt' } }], when: (p) => JSON.stringify(p.messages.at(-1)).includes('With a card') });
  rt.send(W, 'With a card');
  await waitFor(() => rt.live(W).approvals.length === 1, 5000, 'the card');
  const worked = () => Date.now() - rt.live(W).startedAt;
  const before = worked();
  await new Promise((r) => setTimeout(r, 1500));
  check('7: the clock stands still while a card waits', Math.abs(worked() - before) < 200, { before, after: worked() });
  rt.respondApproval(rt.live(W).approvals[0].id, true);
  await waitFor(() => !rt.isRunning(W), 5000, 'the run to end');
  const time = (await items(W)).find((i) => i.role === 'user').worked;
  check('7: and the time the turn worked leaves the wait out', time !== undefined && time < before + 1200, { before, time });
  app.updateConfig((c) => ({ ...c, permissionMode: 'bypass' }));

  // ---- 6: the app is closed during a run ----
  mock.state.replies.push({ content: '', toolCalls: [{ id: 'slow', name: 'bash', args: { command: 'sleep 30' } }], when: (p) => JSON.stringify(p.messages.at(-1)).includes('A long command') });
  rt.send(A, 'A long command');
  await waitFor(() => rt.live(A).tools.length === 1, 5000, 'the command');
  await rt.close();
  check('6: closing waits for the runs to be cut', !rt.isRunning(A));
  await app.runQuit();
  app = open();
  rt = app.runtime;
  ends = [];
  hear();
  t = await shape(A);
  check('6: at the next launch: cut by closing the app, not by the user', t.at(-1) === 'info: Stopped: Silo Harness was closed.', t.slice(-3));
  const cut = (await items(A)).filter((i) => i.role === 'tool').at(-1);
  check('6: … and so says the command', /the app closed/.test(cut.result) && !/by the user/.test(cut.result), cut.result);
  check('6: the error before is there too', t.some((x) => /^error: .*refused the key/.test(x)), t);
  refuse('Fail again');
  await run(A, 'Fail again');
  await app.runQuit();
  app = open();
  check('6: a failed session is still marked after a relaunch', app.runtime.status(A).failed?.includes('refused the key'), app.runtime.status(A));

  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
  process.exit(process.exitCode ?? 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
