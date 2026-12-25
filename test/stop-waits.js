// Stop while something else than the model is being waited for, headless with the real App and hook engine: a hook of
// any event ends with it at once, without an error; a hook that has to hear of the stopped call (PostToolUse and its
// failure) still runs, for a moment at most; SessionEnd and Notification are nobody's to silence; a message that was not
// in the conversation yet comes back; "Send now" is taken back; and a merge ends. Run: node test/stop-waits.js <projectDir>
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, sleep, waitFor, eventually } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');

/** What a Stop may take: a hook here would go on for seconds */
const SOON = 1500;

(async () => {
  const r = await runApp(projectDir, 'stop-waits');
  const { app, rt, state, of, hooks, ends, idle, texts, call, tmp } = r;
  const { HookEngine } = r.dist('hooks/engine.js');
  const { runHandler } = r.dist('hooks/run.js');
  const fresh = (o = { foreground: true }) => {
    state.requests.length = 0;
    state.replies.length = 0;
    r.events.length = 0;
    return rt.create(o).id;
  };
  const pidFile = path.join(tmp, 'hook.pid');
  const SLOW = `echo $$ > '${pidFile}'; sleep 6; echo late`;
  const hookRuns = async () => {
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim(), 5000, 'the hook to start');
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    fs.rmSync(pidFile);
    return pid;
  };
  const gone = (pid) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  /** Presses Stop and says how long the run went on after it */
  const stop = async (id) => {
    const at = Date.now();
    rt.stop(id);
    await idle(id, 9000);
    return Date.now() - at;
  };
  const problems = (id) => of(id, 'error').map((e) => e.message);

  // ---- 1: Stop while a hook runs, event by event ----
  const tool = { toolCalls: [call('bash', { command: 'echo out' })] };
  const failing = { toolCalls: [call('read_file', { path: 'nowhere.txt' })] };
  for (const [event, replies, sub] of [
    ['SessionStart', [{ content: 'x' }]],
    ['UserPromptSubmit', [{ content: 'x' }]],
    ['PreToolUse', [tool, { content: 'x' }]],
    ['PostToolUse', [tool, { content: 'x' }]],
    ['PostToolUseFailure', [failing, { content: 'x' }]],
    ['Stop', [{ content: 'the answer' }, { content: 'x' }]],
    ['SubagentStop', [{ content: 'the answer' }, { content: 'x' }], true],
  ]) {
    hooks({ [event]: { type: 'command', command: SLOW, ...(event === 'Stop' || event === 'SubagentStop' ? {} : { onFailure: 'block' }) } });
    const S = fresh();
    if (sub) rt.get(S).parentId = rt.create({ foreground: false }).id;
    state.replies.push(...replies.map((x) => ({ ...x })));
    rt.send(S, 'hello');
    const pid = await hookRuns();
    const took = await stop(S);
    check(`1: ${event}: the run ends with Stop`, took < SOON && same(ends(S), ['aborted']), { took, ends: ends(S) });
    check(`1: … the hook's process ends too, and that is no error`, (await eventually(() => gone(pid), 1000)) && !problems(S).length, problems(S));
    check('1: … and the run asked the model for nothing more', state.requests.length === replies.length - 1 || (event === 'Stop' || event === 'SubagentStop' ? state.requests.length === 1 : /^(SessionStart|UserPromptSubmit)$/.test(event) && state.requests.length === 0), state.requests.length);
    if (sub) delete rt.get(S).parentId;
  }

  // ---- 2: an HTTP hook, a mod's, and a hook asked after the Stop ----
  {
    const silent = http.createServer(() => {});
    await new Promise((ok) => silent.listen(0, '127.0.0.1', ok));
    hooks({ Stop: { type: 'http', url: `http://127.0.0.1:${silent.address().port}/` } });
    const S = fresh();
    state.replies.push({ content: 'the answer' });
    rt.send(S, 'hello');
    await waitFor(() => of(S, 'assistant_message').length, 3000, 'the reply');
    await sleep(150);
    const took = await stop(S);
    check('2: an HTTP hook', took < SOON && !problems(S).length, { took, problems: problems(S) });
    silent.closeAllConnections();
    silent.close();
    const engine = new HookEngine({ settings: () => ({ sets: [], disabled: false }), mods: () => [{ key: 'm', name: 'Mod', events: [{ event: 'Stop', timeoutMs: 8000 }] }], runMod: () => new Promise(() => {}) });
    const cut = new AbortController();
    setTimeout(() => cut.abort(), 100);
    const at = Date.now();
    const out = await engine.fire('Stop', { sessionId: 's', cwd: tmp, transcriptPath: '', permissionMode: 'ask', fields: {}, signal: cut.signal });
    check("2: a mod's hook", Date.now() - at < SOON && !out.notices.length && !out.block, out);
    const never = path.join(tmp, 'never');
    const raw = await runHandler({ type: 'command', command: `touch '${never}'` }, '{}', { cwd: tmp, projectDir: tmp, timeoutMs: 5000, signal: AbortSignal.abort() });
    check('2: one with the signal of a run that was stopped before is not started', raw.kind === 'stopped' && !fs.existsSync(never), raw);
  }

  // ---- 3: what must still run after a Stop ----
  {
    const log = path.join(tmp, 'after');
    fs.mkdirSync(log);
    const note = `cat > '${log}'/$$`;
    hooks({ PostToolUse: note, PostToolUseFailure: note, SessionEnd: note });
    let S = fresh();
    state.replies.push({ toolCalls: [call('bash', { command: 'sleep 20' })] });
    rt.send(S, 'go');
    await waitFor(() => of(S, 'tool_start').length, 3000, 'the command');
    await sleep(200);
    await stop(S);
    const heard = () => fs.readdirSync(log).map((f) => JSON.parse(fs.readFileSync(path.join(log, f), 'utf8')));
    check('3: the hook of the stopped command runs, and is told', heard().length === 1 && /^PostToolUse/.test(heard()[0].hook_event_name) && /stopped|interrupted/i.test(heard()[0].tool_response ?? heard()[0].error), heard());
    app.runtime.stopAll();
    await app.runtime.endSessions('quit');
    check('3: SessionEnd runs after everything was stopped', heard().some((h) => h.hook_event_name === 'SessionEnd' && h.session_id === S), heard().map((h) => h.hook_event_name));
    hooks({ PostToolUse: SLOW });
    S = fresh();
    state.replies.push({ toolCalls: [call('bash', { command: 'sleep 20' })] });
    rt.send(S, 'go');
    await waitFor(() => of(S, 'tool_start').length, 3000, 'the command');
    await sleep(200);
    const took = await stop(S);
    check('3: … but the stopped run waits for it only a moment', took > 1000 && took < 3500 && same(ends(S), ['aborted']), took);
  }

  // ---- 4: a message that was not in the conversation yet comes back ----
  const picture = { id: 'p1', name: 'a.png', mime: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
  for (const event of ['SessionStart', 'UserPromptSubmit']) {
    hooks({ [event]: SLOW });
    const S = fresh();
    const ids = [rt.send(S, 'words I typed', [picture]).id];
    await hookRuns();
    ids.push(rt.send(S, 'one more').id);
    await stop(S);
    const back = app.drafts.unsent(S);
    check(`4: ${event}: stopped, the message comes back once with its picture`, back.length === 2 && back[0].text === 'words I typed' && back[0].attachments?.[0]?.id === 'p1', back);
    check('4: … and the one that waited behind it, in order', same(back.map((m) => m.id), ids) && same(of(S, 'queue_dropped').map((e) => e.id), ids) && texts(S).length === 0, of(S, 'queue_dropped'));
    const at = of(S).map((e) => e.type);
    check('4: … before the run ends', at.lastIndexOf('queue_dropped') < at.indexOf('run_end') && at.includes('queue_dropped'), at);
    const log = path.join(tmp, `${event}.log`);
    hooks({ [event]: `echo ran >> '${log}'` });
    state.replies.push({ content: 'fine' });
    rt.send(S, 'again');
    await idle(S);
    check(`4: ${event} runs for the next message`, fs.existsSync(log) && of(S, 'assistant_message').at(-1)?.text === 'fine');
    check('4: a message that arrived is not returned', of(S, 'queue_dropped').length === 2 && app.drafts.unsent(S).length === 2, app.drafts.unsent(S));
  }
  {
    hooks({ UserPromptSubmit: 'echo no >&2; exit 2' });
    const S = fresh();
    rt.send(S, 'refused');
    await idle(S);
    check('4: one a hook refused comes back once too, and the hook says why', same(app.drafts.unsent(S).map((m) => m.text), ['refused']) && of(S, 'queue_dropped').length === 1 && same(ends(S), ['done']) && problems(S).length === 1, problems(S));
  }
  {
    // Queued during a run, stopped in the hook at its delivery: it and the one behind it go back, in order
    hooks({ UserPromptSubmit: `grep -q WAITS || exit 0; ${SLOW}` });
    const S = fresh();
    state.replies.push({ toolCalls: [call('bash', { command: 'sleep 0.4' })] }, { content: 'x' });
    rt.send(S, 'go');
    await waitFor(() => of(S, 'tool_start').length, 3000, 'the command');
    const ids = [rt.send(S, 'WAITS one').id, rt.send(S, 'two').id];
    await hookRuns();
    const took = await stop(S);
    check('4: a queued message stopped in its hook goes back', took < SOON && same(of(S, 'queue_dropped').map((e) => e.id), ids) && !of(S, 'queue_delivered').length && !texts(S).some((t) => t.includes('two')), { took, back: of(S, 'queue_dropped').length });
  }

  // ---- 5: Stop right after "Send now" ----
  {
    hooks({});
    const S = fresh();
    state.replies.push({ content: 'never', delayMs: 3000 }, { content: 'never either' });
    rt.send(S, 'first');
    await waitFor(() => state.requests.length === 1, 3000, 'the request');
    const now = rt.send(S, 'send this now').id;
    const later = rt.send(S, 'and this later').id;
    check('5: Send now takes it', rt.agentFor(S).sendNow(now) === true);
    const took = await stop(S);
    await sleep(100);
    check('5: Stop takes it back: no other run starts', took < SOON && same(ends(S), ['aborted']) && !of(S, 'run_end')[0].continued && state.requests.length === 1, { ends: ends(S), requests: state.requests.length });
    check('5: … and both go back to the composer, in order and once', same(of(S, 'queue_dropped').map((e) => e.id), [now, later]) && same(app.drafts.unsent(S).map((m) => m.id), [now, later]));
    state.replies.length = 0;
    state.replies.push({ content: 'never', delayMs: 3000 }, { content: 'answered now' });
    rt.send(S, 'second');
    await waitFor(() => state.requests.length === 2, 3000, 'the request');
    rt.agentFor(S).sendNow(rt.send(S, 'send that now').id);
    await waitFor(() => of(S, 'assistant_message').length, 4000, 'the answer');
    await idle(S);
    check('5: without a Stop it starts the next run, as before', of(S, 'assistant_message').at(-1).text === 'answered now' && same(ends(S), ['aborted', 'aborted', 'done']));
  }

  // ---- 6: Stop during session_merge ----
  {
    const { setupSubagents } = r.dist('subagents/setup.js');
    setupSubagents(app, { retryMs: 50 });
    const S = fresh();
    const child = rt.get(rt.create({ foreground: false }).id);
    Object.assign(child, { parentId: S, origin: 'spawn' });
    app.store.append(child, { role: 'user', content: 'count' });
    app.store.append(child, { role: 'assistant', content: 'counted 42' });
    app.store.save(child);
    state.replies.push({ toolCalls: [call('session_merge', { id: child.id })], when: (p) => p.stream }, { nonStream: true, content: '## Result\n42', delayMs: 4000 });
    rt.send(S, 'merge it');
    await waitFor(() => state.requests.length === 2, 4000, 'the summary to be asked for');
    const took = await stop(S);
    check('6: the merge ends with Stop', took < SOON && same(ends(S), ['aborted']), took);
    await sleep(100);
    check('6: … and what was not merged is not marked so', !rt.get(child.id).mergedInto && !problems(S).length, problems(S));
    state.replies.length = 0;
    state.replies.push({ toolCalls: [call('session_merge', { id: child.id })], when: (p) => p.stream }, { nonStream: true, content: '## Result\n42 of them' }, { content: 'merged', when: (p) => p.stream });
    rt.send(S, 'merge it now');
    await idle(S);
    check('6: it can be merged afterwards', rt.get(child.id).mergedInto === S && texts(S).some((t) => t.includes('42 of them')));
  }

  r.mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
