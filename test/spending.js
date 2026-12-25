// What a request may cost (`limits` in settings.json), headless with the real App: the run ends before the model call after
// the one that reached the limit, with a reason to read; the user's next message has the whole of it again; what
// sub-sessions, a goal's rounds and checks, titles and compactions cost counts too; and a model without a price is named
// before the run. `silo run` with it: test/silo-run.js. Run: node test/spending.js <projectDir>
const fs = require('node:fs');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, waitFor } = require('./support/check.js');
const { gate } = require('./support/mock-model.js');
const { runApp } = require('./support/run-app.js');

/** A dollar is a million tokens, so a call of 400K costs $0.40 */
const PRICES = { mock: { input: 1, output: 1 } };
const K = 1000;

(async () => {
  const r = await runApp(projectDir, 'spending', { prices: PRICES, limits: { usd: 1 } });
  const { app, rt, state, of, ends, idle, idleAll, texts, call } = r;
  const { requestCost, callSource } = r.dist('providers/cost.js');
  const { unpricedNote, limitText } = r.dist('agent/spending.js');
  const svc = r.dist('subagents/setup.js').setupSubagents(app, { retryMs: 50 });
  fs.writeFileSync(path.join(r.cwd, 'a.txt'), 'a\n');
  let n = 0;
  /** A reply that costs `k` thousand tokens and calls a tool (each time another one, so that nothing repeats) */
  const works = (k, more = {}) => ({ toolCalls: [call('bash', { command: `echo ${++n}` })], usage: { prompt_tokens: k * K, completion_tokens: 0 }, ...more });
  const says = (content, k = 1, more = {}) => ({ content, usage: { prompt_tokens: k * K, completion_tokens: 0 }, ...more });
  const fresh = (o = {}) => {
    state.requests.length = 0;
    state.replies.length = 0;
    r.events.length = 0;
    return rt.create({ foreground: false, ...o }).id;
  };
  const notices = (S) => of(S, 'error').map((e) => `${e.kind ?? 'error'}: ${e.message}`);
  const calls = () => state.requests.filter((q) => q.payload.messages && q.payload.stream).length;
  const spent = (S) => requestCost(rt.get(S), app.config().prices);

  // ---- 1: dollars ----
  let S = fresh();
  state.replies.push(works(400), works(400), works(400), works(400));
  rt.send(S, 'go');
  await idle(S);
  check('1: no call after the one that reached the limit', same(ends(S), ['max_spend']) && calls() === 3, [ends(S), calls()]);
  check('1: … and why is said', same(notices(S), ['notice: Stopped at the spending limit: this request cost $1.20 of $1.00. Write again to go on, or raise "limits" in settings.json.']), notices(S));
  const kept = r.dist('sessions/sessions.js').toTranscript(rt.get(S)).filter((i) => i.role === 'note');
  check('1: … in the session too, once, and it is no failure', kept.length === 1 && kept[0].level === 'notice' && /^Stopped at the spending limit/.test(kept[0].text) && rt.get(S).lastRun.reason === 'max_spend' && !rt.status(S).failed, kept);
  const last = rt.get(S).messages.slice(-2);
  check('1: … with the last call answered, so that it can go on', last[0].tool_calls?.length === 1 && last[1].tool_call_id === last[0].tool_calls[0].id, last);
  state.replies.length = 0;
  state.replies.push(works(400), says('Done now.'));
  rt.send(S, 'go on');
  await idle(S);
  check('1: the next message is a request of its own', same(ends(S), ['max_spend', 'done']) && spent(S).tokens === 401 * K, [ends(S), spent(S)]);

  // ---- 2: tokens, with those read from the cache ----
  app.updateConfig({ limits: { tokens: 500 * K } });
  S = fresh();
  state.replies.push(works(300, { usage: { prompt_tokens: 300 * K, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 290 * K } } }), works(300), works(300));
  rt.send(S, 'go');
  await idle(S);
  check('2: the tokens of every call count, cached ones too', same(ends(S), ['max_spend']) && calls() === 2 && /this request used 600,000 of 500,000 tokens\. Write again/.test(notices(S)[0]), [ends(S), notices(S)]);
  app.updateConfig({ limits: undefined });
  S = fresh();
  state.replies.push(works(9000), works(9000), says('Done.'));
  rt.send(S, 'go');
  await idle(S);
  check('2: without limits nothing ends it', same(ends(S), ['done']) && !notices(S).length);

  // ---- 3: a model whose price is not known ----
  app.updateConfig({ prices: {}, limits: { usd: 1 } });
  S = fresh();
  state.replies.push(works(9000), says('Done.'), says('Again.'));
  rt.send(S, 'go');
  await idle(S);
  const said = 'notice: The price of mock is not known, so the limit of $1.00 cannot hold. Set its price under "prices" in settings.json, or limits.tokens.';
  check('3: said before the run, which goes on', same(notices(S), [said]) && same(ends(S), ['done']) && r.events.findIndex((e) => e.type === 'error') < r.events.findIndex((e) => e.type === 'tool_start'), notices(S));
  rt.send(S, 'and again');
  await idle(S);
  check('3: … once', same(notices(S), [said]), notices(S));
  app.updateConfig({ limits: { usd: 1, tokens: 500 * K } });
  S = fresh();
  state.replies.push(works(600), works(600));
  rt.send(S, 'go');
  await idle(S);
  check('3: the limit in tokens holds', /only the limit of 500,000 tokens holds\. Set its price/.test(notices(S)[0]) && same(ends(S), ['max_spend']) && calls() === 1, [notices(S), calls()]);
  const cfg = app.config();
  check('3: a ChatGPT plan has no price to set', unpricedNote({ ...cfg, limits: { usd: 5 } }, { model: 'gpt', anthropic: false, plan: true }) === 'Calls on your ChatGPT plan have no price, so the limit of $5.00 cannot hold. Set limits.tokens instead.');
  check('3: nothing is said of a local model, a priced one or without a limit in dollars', !unpricedNote({ ...cfg, provider: 'ollama' }, callSource({ ...cfg, provider: 'ollama' })) && !unpricedNote({ ...cfg, prices: PRICES }, callSource(cfg)) && !unpricedNote({ ...cfg, limits: { tokens: 5 } }, callSource(cfg)) && !unpricedNote(cfg, { model: 'claude-opus-5-5', anthropic: true }));
  check('3: the limits in words', limitText({ usd: 0.002 }) === '$0.002' && limitText({ usd: 5, tokens: 200 * K }) === '$5.00 or 200,000 tokens' && limitText(undefined) === '');
  app.updateConfig({ prices: PRICES, limits: { usd: 1 } });

  // ---- 4: sub-sessions ----
  S = fresh();
  const held = gate();
  const to = (word) => (p) => p.messages.some((m) => m.role === 'user' && String(m.content).includes(word));
  const child = (reply) => ({ ...reply, when: (p) => to('CHILD-TASK')(p) && !to('PARENT')(p) });
  const parent = (reply) => ({ ...reply, when: to('PARENT') });
  state.replies.push(parent({ toolCalls: [call('session_spawn', { title: 'Helper', prompt: 'CHILD-TASK' })], usage: { prompt_tokens: 300 * K, completion_tokens: 0 } }));
  state.replies.push(child(works(400)), child(works(400)), child(works(400)));
  state.replies.push(parent(says('Waiting for it.', 100, { held })), parent(says('Read it.')));
  rt.send(S, 'PARENT');
  const C = await waitFor(() => rt.list().find((m) => m.parentId === S)?.id, 5000, 'the sub-session');
  await waitFor(() => ends(C).length, 5000, 'the sub-session to end');
  check('4: what it costs counts toward the request that started it', same(ends(C), ['max_spend']) && of(C, 'tool_start').length === 2 && spent(S).tokens === spent(C).tokens, [ends(C), spent(S), spent(C)]);
  held.open();
  await waitFor(() => ends(S).length && !rt.isRunning(S), 5000, 'the parent to end');
  await idleAll();
  check('4: its report says why it ended', texts(S).some((t) => /finished a turn: the request reached its spending limit\]/.test(t)), texts(S).slice(-2));
  check('4: … and starts no more calls of the request', ends(S).at(-1) === 'max_spend' && state.replies.some((x) => x.content === 'Read it.'), [ends(S), state.replies.map((x) => x.content ?? 'calls')]);
  state.replies.length = 0;
  // The user starts one from a session whose request is used up
  state.replies.push(child(works(400)), child(says('Helped.')), parent(says('Read it.')));
  const D = svc.spawn(S, { title: 'Another', prompt: 'CHILD-TASK again' }).id;
  await waitFor(() => ends(D).length, 5000, 'the second sub-session');
  await idleAll();
  check('4: one the user starts is a new request, its report too', same(ends(D), ['done']) && ends(S).at(-1) === 'done' && spent(S).tokens === 402 * K && spent(D).tokens === 402 * K, [ends(D), ends(S), spent(S), spent(D)]);

  // ---- 5: a message of the user's that waits when the limit is reached ----
  S = fresh();
  const last5 = gate();
  state.replies.push(works(1100, { held: last5 }), says('Second done.'));
  rt.send(S, 'first');
  await waitFor(() => state.requests.length === 1, 3000, 'the call');
  rt.send(S, 'second');
  last5.open();
  await idle(S);
  check('5: it is answered, as a request of its own', same(ends(S), ['done']) && of(S, 'run_end')[0].text === 'Second done.' && spent(S).tokens === 1 * K, [ends(S), spent(S), notices(S)]);

  // ---- 6: a goal's rounds are one request, its checks and a compaction count ----
  S = fresh();
  const { newGoal } = r.dist('agent/goal.js');
  rt.get(S).goal = newGoal('the tests pass');
  const notMet = { nonStream: true, content: JSON.stringify({ decision: 'not_yet', reason: 'Not yet.' }), usage: { prompt_tokens: 100 * K, completion_tokens: 0 } };
  for (let i = 0; i < 4; i++) state.replies.push(works(200), says('Tried.', 200), notMet);
  rt.send(S, 'make them pass');
  await idle(S);
  const goal = rt.get(S).goal;
  check('6: a goal does not go past it', same(ends(S), ['max_spend']) && goal.state === 'paused' && goal.paused === 'The spending limit was reached.' && spent(S).usd >= 1 && spent(S).usd < 1.5, [ends(S), goal, spent(S)]);
  delete rt.get(S).goal;
  const before = spent(S).tokens;
  state.replies.length = 0;
  state.summary = '## Goal\nMake the tests pass: what was tried, what is left to do and which files it touched.';
  const compacted = await rt.agentFor(S).compactNow();
  check('6: a compaction counts', compacted.ok && spent(S).tokens > before, [compacted, before, spent(S)]);

  r.mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
