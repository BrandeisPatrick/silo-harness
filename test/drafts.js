// What the user typed and no agent has got: drafts, and messages that did not arrive, kept on disk per session
// (src/main/sessions/drafts.ts). Headless, with the mock model. Run: npm run build && node test/drafts.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { createApp } = require(path.join(projectDir, 'dist/main/app/app.js'));
const { startMock, gate } = require('./support/mock-model.js');
const { check, done, sleep, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const image = (id) => ({ id, name: `${id}.png`, mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA', width: 1, height: 1, size: 3 });

(async () => {
  const mock = await startMock();
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-drafts-')));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work);
  let cfg = testConfig({
    provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: work, permissionMode: 'bypass', maxTurns: 8, autoTitles: false, autoCompact: false,
  });
  const open = () => createApp({ userData: tmp, appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  let app = open();
  let rt = app.runtime;
  const rpc = (m, ...a) => app.invokeRpc(m, a);
  const events = [];
  const hear = () => app.events.on((sid, ev) => events.push({ sid, ...ev }));
  hear();
  const idle = (id) => waitFor(() => !rt.isRunning(id), 10000, 'the run to end');
  const files = () => (fs.existsSync(path.join(tmp, 'sessions', 'drafts')) ? fs.readdirSync(path.join(tmp, 'sessions', 'drafts')).sort() : []);
  const texts = async (id) => (await rpc('drafts.get', id)).unsent.map((m) => m.text);

  // ---- 1: a message queued when the run ends ----
  const A = rt.foregroundId();
  mock.state.replies.push({ delayMs: 500, status: 401, error: 'key refused' }, { nonStream: true, status: 401, error: 'key refused' });
  rt.send(A, 'Start slow job');
  const queued = rt.send(A, 'And then the long follow-up', [image('shot')]);
  check('1: queued', queued.ok && queued.queued);
  await sleep(120);
  check('1: on disk while it waits', fs.readFileSync(path.join(tmp, 'sessions', 'drafts', `${A}.unsent.json`), 'utf8').includes('And then the long follow-up'));
  check('1: … and not called undelivered yet', (await texts(A)).length === 0 && !rt.meta(A).draft);
  rt.create({ cwd: work, foreground: true });
  await idle(A);
  check('1: the run ended in an error while its session was not on screen', events.some((e) => e.sid === A && e.type === 'run_end' && e.reason === 'error'));
  let kept = await rpc('drafts.get', A);
  check('1: the message is kept, with its image', kept.unsent.length === 1 && kept.unsent[0].text === 'And then the long follow-up' && kept.unsent[0].attachments[0].id === 'shot' && kept.unsent[0].id === queued.id, kept);
  check('1: the session list knows', rt.meta(A).draft === true && rt.meta(A).title === 'Start slow job', rt.meta(A));

  // ---- 2: the chat bar takes it: the draft and the message change hands in one step ----
  await rpc('drafts.save', A, { text: 'And then the long follow-up', images: [image('shot')] }, [queued.id]);
  kept = await rpc('drafts.get', A);
  check('2: in the draft now, once', kept.text === 'And then the long follow-up' && kept.images.length === 1 && kept.unsent.length === 0, kept);
  const stamp = fs.statSync(path.join(tmp, 'sessions', 'drafts', `${A}.images.json`)).mtimeMs;
  await sleep(20);
  await rpc('drafts.save', A, { text: 'And then a longer follow-up' });
  check('2: typing on does not write the images again', fs.statSync(path.join(tmp, 'sessions', 'drafts', `${A}.images.json`)).mtimeMs === stamp && (await rpc('drafts.get', A)).images.length === 1);
  await rpc('drafts.save', A, { text: '', images: [] });
  check('2: an empty draft leaves nothing behind', files().length === 0 && !rt.meta(A).draft, files());

  // ---- 3: delivered, taken back, or another's: nothing to keep ----
  let held = gate();
  mock.state.replies.push({ held, content: 'one' }, { content: 'two' });
  rt.send(A, 'Once more');
  const back = rt.send(A, 'Never mind this one');
  rt.send(A, 'Read this too');
  rt.send(A, 'from a schedule', [], { origin: 'schedule', from: 'nightly' });
  check('3: taken out of the queue', rt.unqueue(back.id) === true && rt.unqueue(back.id) === false);
  held.open();
  await idle(A);
  await sleep(80);
  check('3: nothing is left of what arrived or was taken back', (await texts(A)).length === 0 && files().length === 0 && rt.get(A).messages.some((m) => m.content === 'Read this too'), files());

  // ---- 4: a hook refuses a message, or a stop comes first ----
  fs.writeFileSync(path.join(tmp, 'no.sh'), 'cat | grep -q secret && { echo "no secrets" >&2; exit 2; }; exit 0\n');
  // A hooks service of its own: refuses a prompt with "secret" in it
  const hook = { has: (event) => event === 'UserPromptSubmit', fire: async (event, ctx) => (await sleep(String(ctx.fields.prompt).includes('slow') ? 1500 : 30), { ran: 1, context: [], notices: [], ...(String(ctx.fields.prompt).includes('secret') ? { block: 'no secrets' } : {}) }) };
  app.provide('hooks', hook);
  events.length = 0;
  const sent = rt.send(A, 'the secret plan');
  await waitFor(() => events.some((e) => e.type === 'run_end'), 8000, 'the refused run');
  const order = events.filter((e) => e.type === 'queue_dropped' || e.type === 'run_end').map((e) => e.type);
  check('4: a refused message is undelivered, said before the run ends', sent.id && events.some((e) => e.type === 'queue_dropped' && e.id === sent.id) && order[0] === 'queue_dropped', [sent, order]);
  check('4: … and kept', (await texts(A)).join() === 'the secret plan');
  await rpc('drafts.release', A, sent.id);
  mock.state.replies.push({ content: 'fine' });
  rt.send(A, 'the open plan');
  await idle(A);
  check('4: one the hook lets through is not', (await texts(A)).length === 0);

  // ---- 5: a session with only a draft ----
  const fresh = rt.create({ cwd: work, foreground: true }).id;
  check('5: an empty session is not in the list', !rt.list(true).some((m) => m.id === fresh));
  await rpc('drafts.save', fresh, { text: 'Please rewrite the whole\nbilling page so that it' });
  let meta = rt.list(true).find((m) => m.id === fresh);
  check('5: with a draft it is, under its first words', meta?.draft === true && meta.title === 'Please rewrite the whole billing page so that it' && meta.messageCount === 0, meta);
  check('5: the features that read conversations do not see it', !app.store.list().some((m) => m.id === fresh));
  await rpc('drafts.hold', fresh, { id: 'w1', text: 'Sent with a picture still being made smaller', attachments: [], createdAt: 1 });

  // ---- 6: quit with a message in the queue, and open again ----
  held = gate();
  mock.state.replies.push({ held, content: 'late' });
  rt.send(A, 'A long job');
  await waitFor(() => rt.get(A).messages.at(-1).content === 'A long job', 3000, 'the message to be in the conversation');
  rt.send(A, 'and tell me when it is done');
  // And one that started a run in a new session and is still with its hook
  const slow = rt.create({ cwd: work, foreground: false }).id;
  rt.send(slow, 'a slow start', [image('plan')]);
  await sleep(120);
  // (a kill: the runs are not even told to stop)
  await app.runQuit();
  app = open();
  rt = app.runtime;
  check('6: the queued message is there at the next launch', (await texts(A)).join() === 'and tell me when it is done' && rt.meta(A).draft === true, await texts(A));
  kept = (await rpc('drafts.get', slow)).unsent;
  check('6: so is the one whose hook still ran, once and with its image', kept.length === 1 && kept[0].text === 'a slow start' && kept[0].attachments[0].id === 'plan' && !rt.get(slow)?.messages.length && rt.list(true).some((m) => m.id === slow && m.draft), kept);
  await rpc('drafts.save', slow, { text: '' }, [kept[0].id]);
  meta = rt.list(true).find((m) => m.id === fresh);
  kept = await rpc('drafts.get', fresh);
  check('6: and so is the session with only a draft', meta?.title.startsWith('Please rewrite the whole') && kept.text.includes('\nbilling') && kept.unsent[0]?.id === 'w1', [meta, kept]);
  await rpc('drafts.save', fresh, { text: '' }, ['w1']);
  check('6: emptied, it leaves nothing', !rt.list(true).some((m) => m.id === fresh) && !fs.existsSync(path.join(tmp, 'sessions', `${fresh}.json`)));

  // ---- 7: deleted, forked ----
  const fork = app.store.fork(A);
  check('7: a fork does not take the draft', !fork.drafted && (await texts(fork.id)).length === 0);
  rt.forget(A);
  app.store.delete(A);
  check('7: a deleted session takes its draft along', files().length === 0, files());

  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
  process.exit(process.exitCode ?? 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
