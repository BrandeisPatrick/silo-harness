// A run the user pauses, ends, or starts once more with the answers it had.
// Run: npm run build && node test/flows-pause.js
const { flowApp, gives, textOf } = require('./support/flow-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');

(async () => {
  const t = await flowApp('flows-pause', { cfg: { sessionTasks: false } });
  t.open();
  const front = t.app.runtime.foregroundId();
  const { script } = t;
  /** What the agent that started it was told, and what the user was notified of */
  const heard = () => (t.app.store.get(front).messages ?? []).filter((m) => m.role === 'user').map(textOf).filter((x) => x.startsWith('[Flow "'));

  // ---------- Pause ----------
  let open;
  const held = new Promise((resolve) => (open = resolve));
  script.Write = ({ n }) => gives('Written.', n === 1 ? { held } : {});
  t.flow('claim', '---\nname: claim\ndescription: A test.\nasks:\n  number: Which claim? (a number, such as 1042)\n  tone: Which tone? (friendly)\n---\n## Write\nWrite {number}, {tone}.\n\n## Send\n- person: you\nGood?');
  const a = await t.start('claim', null, { number: '1042' }, { tell: true });
  await waitFor(() => t.app.runtime.running().length === 1, 5000, 'the step at work');
  const session = t.step(a, 'Write').sessions[0].id;
  const r = await t.rpc('flows.pause', a);
  let run = t.run(a);
  await waitFor(() => !t.app.runtime.running().length, 1000, 'its session to end');
  check('Pause: the step at work stops, and the run is paused and not over', r.ok && run.state === 'paused' && !run.endedAt, [r, run]);
  check('… and says who did it and what comes of going on', run.reason === 'You paused it. Go on, and "Write" takes up where it was.', run.reason);
  open();
  await sleep(150);
  check('who paused it knows: neither a notification nor a message to the agent that started it', !t.notices.length && !heard().length, [t.notices, heard()]);
  check('… a second click changes nothing', (await t.rpc('flows.pause', a)).ok && t.journal(a).filter((x) => x.t === 'pause').length === 1);
  check('Go on: the step goes on in its session', (await t.rpc('flows.resume', a)).ok);
  run = await t.until(a, 'waiting');
  check('… and hands over', t.step(a, 'Write').state === 'done' && same(t.step(a, 'Write').sessions.map((s) => s.id), [session]), run.steps[0]);
  await waitFor(() => heard().length === 1, 5000, 'the agent hears of the signature');
  check('what comes after is told as ever', /waits for a signature/.test(heard()[0]) && t.notices.length === 1, [heard(), t.notices]);
  const no = await t.rpc('flows.pause', a);
  check('a run that waits for a signature has nothing to pause', !no.ok && /waits for you/.test(no.error), no);

  // ---------- Several at work, and a command ----------
  const gate = new Promise((resolve) => (open = resolve));
  script.One = script.Two = ({ n }) => gives('x', n === 1 ? { held: gate } : {});
  const b = await t.start('pair', '## Both\n### One\nDo.\n\n### Two\nDo.');
  await waitFor(() => t.run(b).steps.filter((s) => s.sessions.length).length === 2, 5000, 'both at work');
  await t.rpc('flows.pause', b);
  await waitFor(() => !t.app.runtime.running().length, 5000, 'their sessions to end');
  check('two at work: both stop', t.run(b).state === 'paused' && t.run(b).reason === 'You paused it. Go on, and "One" and "Two" take up where they were.', t.run(b).reason);
  open();
  await t.rpc('flows.stop', b);
  check('a paused run can be ended', t.run(b).state === 'stopped');
  check('… and one that is over can do neither', !(await t.rpc('flows.pause', b)).ok && !(await t.rpc('flows.stop', b)).ok);
  const c = await t.start('command', '## Run\n- run: sleep 20\n');
  await t.untilStep(c, 'Run', 'running');
  await t.rpc('flows.pause', c);
  check('a command runs again from the start, which is said', t.run(c).reason === 'You paused it. Go on, and the command of "Run" runs again.', t.run(c).reason);

  // ---------- /flow, and once more ----------
  let said = await t.rpc('commands.run', 'flow', 'pause');
  check('/flow pause: nothing runs that could be', /No flow is at work/.test(said.notice), said);
  said = await t.rpc('commands.run', 'flow', `end ${c}`);
  check('/flow end ends one', /^Ended "command"/.test(said.notice) && t.run(c).state === 'stopped', said);
  said = await t.rpc('commands.run', 'flow', 'stop');
  check('… and so does /flow stop, as before', /^Ended "claim · 1042, friendly"/.test(said.notice), said);
  check('what a run was started with is there for the next', same(await t.rpc('flows.answers', a), { number: '1042', tone: 'friendly' }) && (await t.rpc('flows.answers', 'nope')) === null, await t.rpc('flows.answers', a));
  await t.end();
  done();
})().catch((err) => {
  check('suite crashed', false, err && err.stack);
  done();
});
