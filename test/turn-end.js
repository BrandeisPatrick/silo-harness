// What comes in while the end of a turn is still being decided, headless with the real App and hook engine: a message
// that arrives while a Stop hook or the goal's check runs is delivered in the same run, wherever it is from (the user, a
// sub-session's report, a schedule), one that waits when the model calls are used up gets calls of its own, and a hook
// that refuses it, or a Stop, still ends the run. Run: node test/turn-end.js <projectDir>
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');

(async () => {
  const r = await runApp(projectDir, 'turn-end');
  const { app, rt, state, of, hooks, ends, idle, idleAll, sent, call } = r;
  const { setupSubagents } = r.dist('subagents/setup.js');
  const { setupGoal } = r.dist('agent/setup.js');
  const { GOAL_CHECK_MARK } = r.dist('agent/goal-check.js');
  r.dist('providers/retry.js').retryTiming.sleep = async () => {};
  setupSubagents(app, { retryMs: 50 });
  setupGoal(app);
  const fresh = () => {
    state.requests.length = 0;
    state.replies.length = 0;
    r.events.length = 0;
    return rt.create({ foreground: true }).id;
  };
  const replied = (id, n = 1) => waitFor(() => of(id, 'assistant_message').length >= n, 5000, 'the reply');

  // ---- 1: the user writes while the Stop hook runs ----
  hooks({ Stop: 'sleep 0.5' });
  let S = fresh();
  state.replies.push({ content: 'first answer' }, { content: 'second answer' });
  rt.send(S, 'hello');
  await replied(S);
  await sleep(100);
  const q = rt.send(S, 'one more thing');
  check('1: it is queued while the hook runs', q.ok && !!q.queued, q);
  await idle(S);
  check('1: it is delivered in the same run', of(S, 'queue_delivered').length === 1 && !of(S, 'queue_dropped').length && same(ends(S), ['done']), of(S).map((e) => e.type));
  check('1: … and answered', of(S, 'assistant_message').at(-1).text === 'second answer' && sent(1).some((t) => t.includes('one more thing')));
  check('1: the hook runs again at the end of that turn', app.service('hooks').recentRuns().filter((x) => x.event === 'Stop' && x.sessionId === S).length === 2);

  // ---- 2: a sub-session's report comes in while the parent's Stop hook runs ----
  hooks({ Stop: 'sleep 0.8' });
  S = fresh();
  const asked = (text) => (p) => JSON.stringify(p.messages).includes(text);
  state.replies.push(
    { toolCalls: [call('session_spawn', { title: 'Counter', prompt: 'Count the things [CHILD]' })], when: asked('start [PARENT]') },
    { content: 'child answer: 42 things', delayMs: 300, when: (p) => asked('[CHILD]')(p) && !asked('[PARENT]')(p) },
    { content: 'waiting for its report', when: asked('[PARENT]') },
    { content: 'the parent read the report', when: asked('42 things') },
  );
  rt.send(S, 'start [PARENT]');
  await waitFor(() => of(S, 'assistant_message').some((e) => e.text === 'waiting for its report'), 5000, 'the parent to wait');
  await idleAll();
  check('2: the report wakes the parent at once', of(S, 'assistant_message').at(-1).text === 'the parent read the report' && !of(S, 'queue_dropped').length, of(S).filter((e) => /queue|assistant|run_end/.test(e.type)));
  check('2: … in the same run', same(ends(S), ['done']), ends(S));

  // ---- 3: a UserPromptSubmit hook refuses it: the run ends, and nothing is asked of the model ----
  hooks({ Stop: 'sleep 0.4', UserPromptSubmit: 'grep -q REFUSED && { echo no >&2; exit 2; }; exit 0' });
  S = fresh();
  state.replies.push({ content: 'an answer' }, { content: 'never asked for' });
  rt.send(S, 'hello');
  await replied(S);
  await sleep(50);
  rt.send(S, 'REFUSED');
  await idle(S);
  check('3: a refused one goes back, and the run ends', of(S, 'queue_dropped').length === 1 && same(ends(S), ['done']) && state.requests.length === 1, { ends: ends(S), requests: state.requests.length });

  // ---- 4: the goal's check: a message that comes in meanwhile is delivered, whatever the check says ----
  const judge = (content, more = {}) => state.replies.push({ nonStream: true, when: (p) => String(p.messages?.[0]?.content).startsWith(GOAL_CHECK_MARK), content: JSON.stringify(content), delayMs: 400, ...more });
  for (const [what, verdict, more, state4] of [
    ['holds', { decision: 'met', reason: 'It does.' }, {}, 'met'],
    ['needs the user', { decision: 'user', reason: 'Which one?' }, {}, 'met'],
    ['does not hold yet', { decision: 'not_yet', reason: 'One is missing.' }, {}, 'met'],
    ['cannot be checked', {}, { status: 500 }, 'paused'],
  ]) {
    hooks({});
    S = fresh();
    judge(verdict, more);
    for (let i = 0; i < 2 && more.status; i++) judge(verdict, { ...more, delayMs: 0 });
    // (still at work after the message is answered: checked once more)
    if (what === 'needs the user' || what === 'does not hold yet') judge({ decision: 'met', reason: 'Now it does.' }, { delayMs: 0 });
    state.replies.push({ content: 'a step', when: (p) => p.stream }, { content: 'the message answered', when: (p) => p.stream });
    const g = await (rt.setForeground(S), app.invokeRpc('commands.run', ['goal', 'the list is complete']));
    rt.send(S, g.send);
    await waitFor(() => state.requests.length === 2, 5000, 'the check');
    rt.send(S, 'and what is this?', [], { origin: 'schedule' });
    await idle(S);
    check(`4: the goal ${what}: the message is delivered`, of(S, 'assistant_message').some((e) => e.text === 'the message answered') && !of(S, 'queue_dropped').length && sent(-1).length > 0, of(S).filter((e) => /queue|assistant|run_end/.test(e.type)));
    check('4: … and the goal is what the check said', rt.get(S).goal?.state === state4, rt.get(S).goal);
  }

  // ---- 5: the model calls are used up while a message waits: it has calls of its own ----
  app.updateConfig({ maxTurns: 2 });
  S = fresh();
  const step = () => ({ toolCalls: [call('bash', { command: 'sleep 0.3' })] });
  state.replies.push(step(), step(), { content: 'the waiting one answered' });
  rt.send(S, 'work');
  await waitFor(() => of(S, 'tool_start').length === 2, 5000, 'the last call');
  rt.send(S, 'a message that waits');
  await idle(S);
  check('5: a message that waits at the limit is delivered', of(S, 'assistant_message').at(-1).text === 'the waiting one answered' && same(ends(S), ['done']), ends(S));
  S = fresh();
  state.replies.push(step(), step(), step());
  rt.send(S, 'work');
  await idle(S);
  check('5: without one the run ends at the limit, as before', same(ends(S), ['max_turns']) && state.requests.length === 2, ends(S));
  app.updateConfig({ maxTurns: 12 });

  r.mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
