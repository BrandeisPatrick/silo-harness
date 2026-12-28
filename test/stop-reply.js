// Stop while the model writes, on each provider path (OpenAI-compatible, Ollama, Anthropic), headless with the real App:
// the text the user saw stays in the conversation with its thinking and a short note for the model, which the window
// does not show; calls that had not arrived whole are not kept; and a Stop before the first word leaves nothing behind,
// above all no "You returned an empty response". Run: node test/stop-reply.js <projectDir>
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');

(async () => {
  const r = await runApp(projectDir, 'stop-reply', { toolSet: 'all' });
  const { app, rt, state, of, ends, idle, texts, call } = r;
  const { SessionStore, toTranscript } = r.dist('sessions/sessions.js');
  const url = `http://127.0.0.1:${r.mock.port}`;
  const providers = {
    openai: { provider: 'portkey' },
    ollama: { provider: 'ollama' },
    anthropic: { provider: 'ant', providers: { ant: { type: 'anthropic', label: 'A', baseURL: url, apiKey: 'k', model: 'claude-sonnet-5' } } },
  };
  const NOTE = '[The user stopped your last reply before it was complete.]';
  const fresh = () => {
    state.requests.length = 0;
    state.replies.length = 0;
    r.events.length = 0;
    return rt.create({ foreground: true }).id;
  };
  const roles = (id) => rt.get(id).messages.filter((m) => !String(m.content).startsWith('[Session context]')).map((m) => `${m.role}: ${m.content}`);
  const shown = (id) => toTranscript(rt.get(id)).filter((i) => i.role === 'user' || i.role === 'assistant').map((i) => i.text);
  /** The conversation of the newest request, as one text */
  const lastSent = () => JSON.stringify(state.requests.at(-1).payload.messages);

  for (const [name, fields] of Object.entries(providers)) {
    app.updateConfig(fields);
    // ---- before the first word ----
    let S = fresh();
    state.replies.push({ content: 'never', opening: true, silenceMs: 3000, ...(name === 'ollama' ? { chunks: ['', ''], chunkDelayMs: 1500 } : {}) });
    rt.send(S, 'first question');
    await waitFor(() => state.requests.some((q) => q.payload.messages), 3000, 'the request');
    await sleep(250);
    rt.stop(S);
    await idle(S);
    check(`${name}: stopped before the first word, only the question is there`, same(roles(S), ['user: first question']) && same(ends(S), ['aborted']), roles(S));

    // ---- in the middle of the text ----
    S = fresh();
    state.replies.push({ chunks: ['The answer ', 'is forty', '-two because', ' of', ' the', ' long', ' reason'], chunkDelayMs: 150 });
    rt.send(S, 'question two');
    await waitFor(() => of(S, 'text_delta').map((e) => e.text).join('').includes('forty'), 4000, 'the text');
    rt.stop(S);
    await idle(S);
    const seen = of(S, 'text_delta').map((e) => e.text).join('');
    check(`${name}: stopped in the text, what was shown is kept with a note`, seen.startsWith('The answer is forty') && !seen.includes('reason') && same(roles(S), ['user: question two', `assistant: ${seen}`, `user: ${NOTE}`]), roles(S));
    check(`${name}: the window shows the text and not the note`, same(shown(S), ['question two', seen]), shown(S));
    const onDisk = new SessionStore(path.join(r.tmp, 'sessions')).get(S);
    check(`${name}: it is saved`, onDisk.messages.some((m) => m.role === 'assistant' && m.content === seen));
    state.replies.push({ content: 'going on' });
    rt.send(S, 'go on from there');
    await idle(S);
    check(`${name}: the next request has both`, lastSent().includes(seen) && lastSent().includes('The user stopped your last reply') && of(S, 'assistant_message').at(-1).text === 'going on' && !of(S, 'error').length, of(S, 'error'));
    check(`${name}: … and the message is a turn of its own`, rt.get(S).turns.map((t) => t.text).join() === 'question two,go on from there' && same(shown(S), ['question two', seen, 'go on from there', 'going on']), shown(S));
  }

  app.updateConfig(providers.openai);
  // ---- "Send now" cuts the reply the same way ----
  let S = fresh();
  state.replies.push({ chunks: ['One, ', 'two, ', 'three, ', 'four, ', 'five'], chunkDelayMs: 150 }, { content: 'as you say' });
  rt.send(S, 'count');
  await waitFor(() => of(S, 'text_delta').length >= 2, 4000, 'the text');
  rt.agentFor(S).sendNow(rt.send(S, 'backwards please').id);
  await waitFor(() => of(S, 'assistant_message').some((e) => e.text === 'as you say'), 4000, 'the next run');
  await idle(S);
  check('Send now: the cut text is kept before the message', /^user: count\|assistant: One, two, .*\|user: \[The user stopped .*\|user: backwards please\|assistant: as you say$/.test(roles(S).join('|')), roles(S));

  // ---- text, then a call that was still being written ----
  S = fresh();
  state.replies.push({ chunks: ['Let me look.'], toolCalls: [call('bash', { command: 'echo a long command that takes its time' })], argChunks: 8, chunkDelayMs: 150 });
  rt.send(S, 'look');
  await waitFor(() => of(S, 'text_delta').length, 4000, 'the text');
  await sleep(200);
  rt.stop(S);
  await idle(S);
  check('a call that was still being written is not kept', same(roles(S), ['user: look', 'assistant: Let me look.', `user: ${NOTE}`]) && !rt.get(S).messages.some((m) => m.tool_calls), roles(S));

  // ---- a Stop during a tool: the reply was whole ----
  S = fresh();
  state.replies.push({ content: 'I run it.', toolCalls: [call('bash', { command: 'sleep 9' })] });
  rt.send(S, 'run');
  await waitFor(() => of(S, 'tool_start').length, 4000, 'the command');
  rt.stop(S);
  await idle(S);
  check('a Stop during a command adds no note: its result says it', !texts(S).includes(NOTE) && rt.get(S).messages.at(-1).role === 'tool', roles(S));

  // ---- an empty reply that nobody stopped is still asked again ----
  S = fresh();
  state.replies.push({ content: '' }, { content: 'here it is' });
  rt.send(S, 'say something');
  await idle(S);
  check('an empty reply is still asked for once more', texts(S).some((t) => t.startsWith('You returned an empty response.')) && of(S, 'assistant_message').at(-1).text === 'here it is');

  r.mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
