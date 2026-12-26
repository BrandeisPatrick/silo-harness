// Sub-sessions, messages between sessions, reports back and merge, headless: the real App and SessionRuntime with the
// mock model (replies matched to their session by a tag in its first message, delayed per reply).
// Run: node test/subagents.js <projectDir>
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { createApp } = require(path.join(projectDir, 'dist/main/app/app.js'));
const { setupSubagents } = require(path.join(projectDir, 'dist/main/subagents/setup.js'));
const { toTranscript } = require(path.join(projectDir, 'dist/main/sessions/sessions.js'));
const { titleFromTask } = require(path.join(projectDir, 'dist/main/subagents/commands.js'));
const { NOTE_CAP } = require(path.join(projectDir, 'dist/main/subagents/service.js'));
const MAX_RUNNING = require(path.join(projectDir, 'dist/main/config/index.js')).subagentLimits().maxTotal;
const { startMock, classifierReply, isClassifierRequest } = require('./support/mock-model.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

// The waits of the retry loop return at once
require(path.join(projectDir, 'dist/main/providers/retry.js')).retryTiming.sleep = async () => {};

(async () => {
  const mock = await startMock();
  const { state } = mock;
  state.summary = '## Asked\nX\n## Result\nSUMMARY-OK';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-subagents-'));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
  const dir = path.join(tmp, 'project');
  const other = path.join(tmp, 'other');
  fs.mkdirSync(dir);
  fs.mkdirSync(other);
  const base = testConfig({
    provider: 'portkey',
    ollama: { baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock', numCtx: 4096 },
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: dir, permissionMode: 'bypass', maxTurns: 12, autoTitles: false, autoCompact: false,
  });
  const app = createApp({ userData: tmp, appRoot: projectDir, loadConfig: () => base, saveConfig: () => {} });
  const svc = setupSubagents(app);
  const rt = app.runtime;
  let events = [];
  app.events.on((sid, ev) => events.push({ sid, ev }));
  const of = (sid, type) => events.filter((e) => e.sid === sid && (!type || e.ev.type === type)).map((e) => e.ev);
  let callId = 0;
  const call = (name, args) => ({ id: `c${++callId}`, name, args });
  const firstUser = (payload) => (payload.messages || []).find((m) => m.role === 'user' && !String(m.content).startsWith('[Session context]'));
  const lastUser = (payload) => [...(payload.messages || [])].reverse().find((m) => m.role === 'user');
  const has = (m, tag) => typeof m?.content === 'string' && m.content.includes(tag);
  const reply = (tag, r) => state.replies.push({ ...r, when: (p) => has(firstUser(p), tag) });
  const replyLast = (tag, r) => state.replies.push({ ...r, when: (p) => has(lastUser(p), tag) });
  const idle = (id) => waitFor(() => !rt.isRunning(id), 15000, `session ${id} to finish`);
  const allIdle = () => waitFor(() => rt.running().length === 0, 20000, 'every session to finish');
  // Changed on purpose: the session tools are a tool group now, and calling one first loads the group with a load_tools
  // call of the agent's own (tools/groups.ts), whose result is left out here
  const toolMsgs = (id) => rt.get(id).messages.filter((m) => m.role === 'tool' && !String(m.content).startsWith('Loaded ')).map((m) => m.content);
  const tool = (name) => app.tools.list().find((t) => t.name === name);
  /** A ToolContext for calling a tool directly; approvals are recorded and answered with `answer`. */
  const ctxFor = (sessionId, answer = { ok: true }) => {
    const asked = [];
    return { asked, ctx: { sessionId, cwd: dir, app, approve: async (...a) => (asked.push(a), answer) } };
  };
  const summaryRequests = () => state.requests.filter((r) => r.url === '/v1/chat/completions' && r.payload.stream === false);
  const notesTo = (id) => of(id, 'user_message').filter((e) => e.origin === 'session' && /^\[Sub-session "/.test(e.text));
  const cmd = (name, args = '') => app.invokeRpc('commands.run', [name, args]);

  // ---- 0: wiring ----
  for (const t of ['session_spawn', 'session_send', 'session_list', 'session_read', 'session_merge']) check(`0: tool ${t} registered`, !!tool(t));
  check('0: list and read are read-only, the others not', tool('session_list').readOnly && tool('session_read').readOnly && !tool('session_spawn').readOnly && !tool('session_merge').readOnly && !tool('session_send').readOnly);
  check('0: spawn description asks for a self-contained brief', /self-contained/.test(tool('session_spawn').description) && /whole brief/.test(tool('session_spawn').description));
  check('0: merge description says files need no merging', /same folder/.test(tool('session_merge').description) && /not a git merge/.test(tool('session_merge').description));
  const names = app.commands.list().map((c) => c.name);
  for (const c of ['spawn', 'merge', 'sessions', 'send']) check(`0: /${c} registered (source app)`, names.includes(c) && app.commands.list().find((x) => x.name === c).source === 'app');
  const service = app.service('subagents');
  check('0: service provided', service && typeof service.spawn === 'function' && typeof service.merge === 'function' && typeof service.related === 'function');
  check('0: prompt section', /## Sub-sessions/.test(app.promptFor({ cwd: dir, mode: 'bypass', sessionId: rt.foregroundId() })));

  // ---- 1: spawn from a tool call; the child runs while the parent goes on; the note wakes the idle parent ----
  const P = rt.foregroundId();
  const otherRepo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-other-')));
  rt.setFolders(P, [otherRepo]);
  reply('[P]', { toolCalls: [call('session_spawn', { title: 'Counter', prompt: 'Count the things [C1]' })] });
  reply('[P]', { content: 'spawned it, waiting', delayMs: 250 });
  reply('[C1]', { content: 'child answer: 42 things', delayMs: 700 });
  reply('[P]', { content: 'parent read the note' });
  rt.send(P, 'hello [P]');
  const C = await waitFor(() => rt.list().find((m) => m.parentId === P)?.id, 5000, 'the sub-session');
  const cMeta = rt.meta(C);
  check('1: sub-session meta: parentId, origin spawn, title, same folder', cMeta.parentId === P && cMeta.origin === 'spawn' && cMeta.title === 'Counter' && cMeta.cwd === dir, cMeta);
  check('1: … and the same other folders', same(rt.get(C).folders, [otherRepo]), rt.get(C).folders);
  await waitFor(() => toolMsgs(P).length === 1, 5000, 'the spawn result');
  check('1: spawn returns at once with id, title and "background"', toolMsgs(P)[0].includes(C) && /"Counter"/.test(toolMsgs(P)[0]) && /background/.test(toolMsgs(P)[0]), toolMsgs(P)[0]);
  check('1: the child runs while the parent run goes on', rt.isRunning(C) && rt.isRunning(P));
  const cu = of(C, 'user_message')[0];
  check('1: the child got the prompt as its first message, from the parent', cu && cu.text === 'Count the things [C1]' && cu.origin === 'session' && cu.from === P, cu);
  check('1: the child is not on screen', rt.foregroundId() === P);
  await waitFor(() => !rt.isRunning(P) && rt.isRunning(C), 5000, 'the parent to finish first');
  check('1: parent idle while the child still runs', true);
  await waitFor(() => notesTo(P).length === 1, 5000, 'the note');
  const note = notesTo(P)[0];
  check('1: note heading with title, id and reason', note.text.startsWith(`[Sub-session "Counter" (${C}) finished a turn: done]`), note.text);
  check('1: note carries the reply and the next steps', /child answer: 42 things/.test(note.text) && /session_read/.test(note.text) && /session_send/.test(note.text) && /session_merge/.test(note.text));
  check('1: note from the child', note.from === C);
  await idle(P);
  check('1: the idle parent continued from the note on its own', of(P, 'assistant_message').some((e) => e.text === 'parent read the note'));
  check('1: one note for one child run', notesTo(P).length === 1);
  check('1: sub-session prompt tells it it reports back', /sub-session of "/.test(app.promptFor({ cwd: dir, mode: 'bypass', sessionId: C })));

  // ---- 2: limits ----
  const G = svc.spawn(C, { title: 'Grandchild', prompt: 'nested [G1]' }).id;
  check('2: a sub-session can spawn (depth 2)', rt.meta(G).parentId === C);
  await allIdle();
  let r = await tool('session_spawn').run({ title: 'x', prompt: 'y' }, ctxFor(G).ctx);
  check('2: depth 3 refused with a clear error', /^Error: .*cannot start sub-sessions/.test(r.content), r.content);
  const Q = rt.create({ cwd: dir }).id;
  for (let i = 0; i < 4; i++) reply(`[Q${i}]`, { content: `q${i}`, delayMs: 1200 });
  for (let i = 0; i < 4; i++) svc.spawn(Q, { title: `Q child ${i}`, prompt: `work [Q${i}]` });
  check('2: four running children', svc.children(Q).filter((s) => rt.isRunning(s.id)).length === 4);
  const qc = ctxFor(Q);
  r = await tool('session_spawn').run({ title: 'fifth', prompt: 'more' }, qc.ctx);
  check('2: a fifth running one refused, before any approval', /^Error: 4 sub-sessions/.test(r.content) && qc.asked.length === 0, r.content);
  await allIdle();
  for (let i = 0; i < 8; i++) {
    const s = app.store.create({ cwd: dir, parentId: Q, origin: 'spawn', title: `old ${i}` });
    app.store.append(s, { role: 'user', content: 'x' });
    app.store.save(s);
  }
  r = await tool('session_spawn').run({ title: 'thirteenth', prompt: 'more' }, ctxFor(Q).ctx);
  check('2: a thirteenth refused (12 in all)', /^Error: .*12 sub-sessions/.test(r.content), r.content);
  let threw = '';
  try {
    svc.spawn(Q, { title: 't', prompt: 'p' });
  } catch (err) {
    threw = err.message;
  }
  check('2: the service refuses the same way', /12 sub-sessions/.test(threw), threw);
  const ac = ctxFor(P);
  reply('[A1]', { content: 'ok' });
  r = await tool('session_spawn').run({ title: 'Asked', prompt: 'brief text [A1]' }, ac.ctx);
  check('2: spawn asks a custom approval with title and brief', ac.asked.length === 1 && ac.asked[0][0] === 'session_spawn' && /Asked/.test(ac.asked[0][1]) && /brief text \[A1\]/.test(ac.asked[0][1]) && ac.asked[0][3]?.custom === true, ac.asked);
  const dc = ctxFor(P, { ok: false, message: 'User denied.' });
  const before = svc.children(P).length;
  r = await tool('session_spawn').run({ title: 'Denied', prompt: 'no' }, dc.ctx);
  check('2: a denied spawn starts nothing', /^Not started/.test(r.content) && svc.children(P).length === before, r.content);
  await allIdle();

  // ---- 2b: the limits are the user's settings (subagents), read for every spawn, every send and the tool's text ----
  {
    const limited = (subagents) => app.updateConfig({ subagents: { ...app.config().subagents, ...subagents } });
    const refused = async (id) => (await tool('session_spawn').run({ title: 'x', prompt: 'y [none]' }, ctxFor(id).ctx)).content;
    check('2b: the usual limits, in the words of the tool', / Limits: at most 4 running and 12 in all per session; a sub-session of a sub-session cannot start more\.$/.test(tool('session_spawn').description), tool('session_spawn').description.slice(-140));
    limited({ maxDepth: 3, maxRunning: 1, maxChildren: 2, maxTotal: 2 });
    check('2b: new ones are in the text at once', / Limits: at most 1 running and 2 in all per session; one that is 3 levels deep cannot start more\.$/.test(tool('session_spawn').description), tool('session_spawn').description.slice(-140));
    const deep = [rt.create({ cwd: dir, foreground: false }).id];
    for (let i = 0; i < 3; i++) {
      reply(`[D${i}]`, { content: 'deep' });
      deep.push(svc.spawn(deep.at(-1), { title: `Level ${i + 1}`, prompt: `work [D${i}]` }).id);
      await allIdle();
    }
    check('2b: maxDepth 3: three levels, no fourth', /^Error: .*nested as deep as allowed \(3\); it cannot start sub-sessions/.test(await refused(deep[3])), await refused(deep[3]));
    const agentsSection = (id) => app.promptFor({ cwd: dir, mode: 'bypass', sessionId: id });
    check('2b: … and only the last is told it is nested as deep as allowed', /nested as deep as allowed/.test(agentsSection(deep[3])) && !/nested as deep as allowed/.test(agentsSection(deep[2])));
    const top = deep[0];
    reply('[L1]', { content: 'l1', delayMs: 300 });
    svc.spawn(top, { title: 'second', prompt: 'work [L1]' });
    check('2b: maxChildren 2', /^Error: This session has already started 2 sub-sessions, the limit/.test(await refused(top)), await refused(top));
    limited({ maxChildren: 5 });
    check('2b: maxRunning 1', /^Error: 1 sub-session of this session is running, the limit/.test(await refused(top)), await refused(top));
    // maxTotal counts every session, and a report that waited for a slot goes when the user allows more
    const others = [0, 1].map(() => rt.create({ cwd: dir, foreground: false }).id);
    others.forEach((id, i) => reply(`[T${i}]`, { content: 't', delayMs: 1500 }));
    check('2b: maxTotal 2: the second session starts', rt.send(others[0], 'hold [T0]').ok);
    check('2b: … a third does not', /^2 sessions are already running/.test(rt.send(others[1], 'hold [T1]').error));
    const parentNotes = notesTo(top).length;
    const off = app.events.on((sid, ev) => sid !== others[0] && ev.type === 'session_changed' && !rt.isRunning(sid) && rt.send(others[1], 'hold [T1]'));
    await waitFor(() => svc.heldFor(top) === 1, 5000, 'the report to be held');
    off();
    // (its answer comes at once: by the time the report is seen here, the run it started may be over)
    let most = 0;
    const count = app.events.on(() => (most = Math.max(most, rt.running().length)));
    limited({ maxTotal: 3 });
    await waitFor(() => notesTo(top).length === parentNotes + 1, 1000, 'the report');
    count();
    check('2b: … one more slot: the report that waited is delivered', most === 3 && svc.heldFor(top) === 0, most);
    await allIdle();
    app.updateConfig({ subagents: undefined });
    check('2b: a config without them has the usual ones', same(svc.limits(), { maxDepth: 2, maxRunning: 4, maxChildren: 12, maxTotal: 6 }), svc.limits());
  }

  // ---- 3: session_send and its approval rule ----
  const U = rt.create({ cwd: other }).id;
  reply('[U1]', { content: 'u first' });
  rt.send(U, 'unrelated [U1]');
  await idle(U);
  let sc = ctxFor(C);
  r = await tool('session_send').run({ to: P, message: 'hello parent' }, sc.ctx);
  check('3: child → parent: no approval, delivered', sc.asked.length === 0 && /^Delivered/.test(r.content), r.content);
  const toParent = of(P, 'user_message').filter((e) => e.origin === 'session' && e.from === C).pop();
  check('3: the parent sees who wrote, and that it is not the user', toParent && /^\[Message from session "Counter" \([^)]+\), your sub-session\. Not from the user: /.test(toParent.text) && /hello parent/.test(toParent.text), toParent);
  await allIdle();
  sc = ctxFor(P);
  r = await tool('session_send').run({ to: 'Counter', message: 'hello child' }, sc.ctx);
  check('3: parent → child by title: no approval, delivered', sc.asked.length === 0 && /^Delivered/.test(r.content), r.content);
  await allIdle();
  sc = ctxFor(P);
  r = await tool('session_send').run({ to: U, message: 'hello stranger' }, sc.ctx);
  check('3: to an unrelated session: a custom approval', sc.asked.length === 1 && sc.asked[0][0] === 'session_send' && sc.asked[0][3]?.custom === true && /hello stranger/.test(sc.asked[0][1]) && /^Delivered/.test(r.content), { asked: sc.asked, r });
  await allIdle();
  sc = ctxFor(P, { ok: false, message: 'User denied.' });
  const uBefore = of(U, 'user_message').length;
  r = await tool('session_send').run({ to: U, message: 'denied one' }, sc.ctx);
  check('3: denied: not delivered', /^Not sent/.test(r.content) && of(U, 'user_message').length === uBefore, r.content);
  r = await tool('session_send').run({ to: 'no such session', message: 'x' }, ctxFor(P).ctx);
  check('3: unknown target: a clear error', /^Error: No session/.test(r.content), r.content);
  r = await tool('session_send').run({ to: P, message: 'x' }, ctxFor(P).ctx);
  check('3: to itself: refused', /^Error/.test(r.content), r.content);
  // End to end in ask mode: the model's call raises a real approval card
  app.updateConfig({ permissionMode: 'ask' });
  reply('[U1]', { toolCalls: [call('session_send', { to: P, message: 'from U via the model' })] });
  reply('[U1]', { content: 'sent' });
  events = [];
  rt.send(U, 'please send');
  const card = await waitFor(() => of(U, 'approval_request')[0], 5000, 'an approval card');
  check('3: a real approval card for an unrelated target: Allow once, "for this session" for that target, Deny', card.name === 'session_send' && card.alwaysLabel === `Allow messages to "${rt.get(P).title}" for this session` && card.projectLabel === '' && /from U via the model/.test(card.detail), card);
  rt.respondApproval(card.id, true);
  await allIdle();
  check('3: delivered after approval', of(P, 'user_message').some((e) => /from U via the model/.test(e.text) && e.from === U));
  app.updateConfig({ permissionMode: 'bypass' });

  // ---- 4: session_read and session_list ----
  r = await tool('session_read').run({ id: C, last: 2 }, ctxFor(P).ctx);
  check('4: session_read: header and the last messages', r.content.includes(`Session ${C} "Counter"`) && /the last 2 messages of/.test(r.content) && /ASSISTANT:/.test(r.content), r.content);
  r = await tool('session_read').run({ id: C }, ctxFor(P).ctx);
  check('4: session_read default 6', /the last 6 messages/.test(r.content), r.content.slice(0, 200));
  r = await tool('session_read').run({ id: C, last: 500 }, ctxFor(P).ctx);
  check('4: session_read caps at 30', /the last \d+ messages/.test(r.content) && Number(/the last (\d+)/.exec(r.content)[1]) <= 30);
  const big = app.store.create({ cwd: dir, title: 'Big' });
  app.store.append(big, { role: 'assistant', content: '', tool_calls: [{ id: 'b1', type: 'function', function: { name: 'bash', arguments: '{}' } }] });
  app.store.append(big, { role: 'tool', tool_call_id: 'b1', content: 'z'.repeat(5000) });
  app.store.save(big);
  r = await tool('session_read').run({ id: big.id }, ctxFor(P).ctx);
  check('4: tool results cut short', /RESULT OF bash: z+ …\[4500 more characters\]/.test(r.content), r.content.slice(0, 300));
  r = await tool('session_read').run({ id: 'nope' }, ctxFor(P).ctx);
  check('4: session_read of an unknown id: error', /^Error/.test(r.content));
  r = await tool('session_list').run({}, ctxFor(P).ctx);
  check('4: session_list: related first, with relation and state', r.content.indexOf(`${C}  "Counter"  sub-session  idle`) > 0 && r.content.indexOf('Other recent') > r.content.indexOf('Counter'), r.content);
  check('4: session_list: last reply line', new RegExp(`${C}.*last: `).test(r.content));
  check('4: session_list: others of the same project folder listed as other', new RegExp(`${big.id}  "Big"  other`).test(r.content), r.content);
  check('4: … one that works in another folder is not, only said', !r.content.includes(U) && /^Sessions of other project folders are not listed; session_read and session_send take one by its name or id, and the user is asked first\.$/.test(r.content.split('\n').at(-1)), r.content);
  const tree = app.store.create({ cwd: path.join(dir, '.claude/worktrees/side'), title: 'In a worktree' });
  app.store.append(tree, { role: 'user', content: 'x' });
  check('4: … one in a git worktree of the project is', (await tool('session_list').run({}, ctxFor(P).ctx)).content.includes(tree.id));
  app.store.delete(tree.id);
  r = await tool('session_list').run({}, ctxFor(C).ctx);
  check('4: from the child: the parent and its own sub-session', new RegExp(`${P}  "[^"]*"  parent`).test(r.content) && new RegExp(`${G}  "Grandchild"  sub-session`).test(r.content), r.content);

  // ---- 5: merge a sub-session (through the tool), the marks, the refusals ----
  const pLen = rt.get(P).messages.length;
  const sumBefore = summaryRequests().length;
  r = await tool('session_merge').run({ id: 'Counter' }, ctxFor(P).ctx);
  check('5: merge result: heading and summary', r.content.startsWith('[Merged from "Counter"]') && /SUMMARY-OK/.test(r.content), r.content);
  const sreq = summaryRequests().slice(sumBefore);
  check('5: one summary request with the whole child conversation', sreq.length === 1 && /Count the things \[C1\]/.test(sreq[0].payload.messages[1].content) && /child answer: 42 things/.test(sreq[0].payload.messages[1].content) && /## Files touched/.test(sreq[0].payload.messages[0].content));
  check('5: through the tool the text is not also appended', rt.get(P).messages.length === pLen);
  check('5: marked mergedInto / mergedAt, in the meta too', rt.get(C).mergedInto === P && rt.get(C).mergedAt > 0 && rt.meta(C).mergedInto === P);
  check('5: stored on disk', JSON.parse(fs.readFileSync(path.join(tmp, 'sessions', `${C}.json`), 'utf8')).mergedInto === P);
  r = await tool('session_merge').run({ id: C }, ctxFor(P).ctx);
  check('5: merging again refused', /^Error: .*already merged/.test(r.content), r.content);
  r = await tool('session_read').run({ id: C }, ctxFor(P).ctx);
  check('5: a merged session stays readable, state merged', /\(merged\)/.test(r.content), r.content.slice(0, 120));
  r = await tool('session_merge').run({ id: U }, ctxFor(P).ctx);
  check('5: not a sub-session or fork: refused', /^Error: .*not a sub-session or fork/.test(r.content), r.content);
  reply('[R1]', { content: 'slow', delayMs: 800 });
  const Rn = svc.spawn(P, { title: 'Runner', prompt: 'slow [R1]' }).id;
  r = await tool('session_merge').run({ id: Rn }, ctxFor(P).ctx);
  check('5: refused while the source runs', /still running/.test(r.content), r.content);
  await allIdle();
  // the RPC path refuses while the target runs
  reply('[P]', { content: 'busy parent', delayMs: 600 });
  rt.send(P, 'keep busy');
  let m = await app.invokeRpc('sessions.merge', [P, Rn]);
  check('5: RPC merge refused while the target runs', m.ok === false && /is running/.test(m.error), m);
  await allIdle();

  // ---- 6: merge a fork (only what came after the split), through the RPC ----
  const F = app.store.fork(P);
  const seed = F.seedLength;
  check('6: the fork knows its seed length', seed === rt.get(P).messages.length && F.forkedFrom === P);
  replyLast('[F1]', { content: 'fork did the side quest' });
  rt.send(F.id, 'side quest [F1]');
  await idle(F.id);
  const fsBefore = summaryRequests().length;
  events = [];
  m = await app.invokeRpc('sessions.merge', [P, F.id]);
  check('6: RPC merge of a fork ok', m.ok === true, m);
  const freq = summaryRequests().slice(fsBefore)[0];
  const fall = freq?.payload.messages[1].content ?? '';
  const ftext = fall.split('Transcript:')[1] ?? '';
  check('6: only the part after the split is summarised', /side quest \[F1\]/.test(ftext) && /fork did the side quest/.test(ftext) && !/hello \[P\]/.test(ftext) && !/child answer/.test(ftext), ftext.slice(0, 400));
  check('6: the fork wording', /after it split off/.test(fall));
  const lastP = rt.get(P).messages.at(-1);
  check('6: appended to the target as a user message', lastP.role === 'user' && lastP.content.startsWith(`[Merged from "${F.title}"]`) && /SUMMARY-OK/.test(lastP.content));
  const mu = of(P, 'user_message').pop();
  check('6: a user_message event (origin command) shows it', mu && mu.origin === 'command' && mu.text === lastP.content, mu);
  check('6: no run was started by the merge', !rt.isRunning(P) && of(P, 'run_start').length === 0);
  const tlast = toTranscript(rt.get(P)).filter((i) => i.role === 'user').pop();
  check('6: the transcript keeps it labelled after a reload', tlast.origin === 'command' && tlast.text.startsWith('[Merged from'), tlast);
  check('6: the fork is marked', rt.get(F.id).mergedInto === P);
  const F2 = app.store.fork(P);
  m = await app.invokeRpc('sessions.merge', [P, F2.id]);
  check('6: a fork with nothing new: nothing happens', m.ok === false && /Nothing to merge/.test(m.error) && !rt.get(F2.id).mergedInto, m);
  state.summaryFails = true;
  replyLast('[F3]', { content: 'more' });
  rt.send(F2.id, 'more [F3]');
  await idle(F2.id);
  m = await app.invokeRpc('sessions.merge', [P, F2.id]);
  check('6: a failed summary leaves everything as it was', m.ok === false && /summary/.test(m.error) && !rt.get(F2.id).mergedInto, m);
  state.summaryFails = false;

  // ---- 7: note rules ----
  // a turn the user drove by hand in a sub-session: no note
  reply('[N1]', { content: 'n first' });
  const N = svc.spawn(P, { title: 'Notes', prompt: 'notes [N1]' }).id;
  await allIdle();
  const nNotes = notesTo(P).filter((e) => e.from === N).length;
  check('7: the spawn run reported', nNotes === 1, nNotes);
  reply('[N1]', { content: 'typed reply' });
  rt.send(N, 'typed by the user');
  await allIdle();
  check('7: no note for a turn the user drove', notesTo(P).filter((e) => e.from === N).length === 1);
  // a message from another session starts a run there: it reports
  svc.message(P, N, 'please continue');
  await allIdle();
  check('7: a run started by another session reports', notesTo(P).filter((e) => e.from === N).length === 2);
  // none once merged
  await app.invokeRpc('sessions.merge', [P, N]);
  svc.message(P, N, 'after the merge');
  await allIdle();
  check('7: no note after the merge', notesTo(P).filter((e) => e.from === N).length === 2);
  // the cap
  const R = rt.create({ cwd: dir }).id;
  reply('[R0]', { content: 'r first' });
  rt.send(R, 'root [R0]');
  await idle(R);
  reply('[K1]', { content: 'k first' });
  const K = svc.spawn(R, { title: 'Chatty', prompt: 'chatty [K1]' }).id;
  await allIdle();
  const fire = async () => {
    svc.onEvent(K, { type: 'run_start' });
    svc.onEvent(K, { type: 'user_message', text: 'x', images: 0, origin: 'session' });
    svc.onEvent(K, { type: 'run_end', reason: 'done', text: 'chat' });
    await allIdle();
  };
  for (let i = 1; i < NOTE_CAP; i++) await fire();
  check(`7: ${NOTE_CAP} notes delivered`, notesTo(R).length === NOTE_CAP, notesTo(R).length);
  await fire();
  await fire();
  check('7: then they stop', notesTo(R).length === NOTE_CAP);
  const paused = of(R, 'user_message').filter((e) => /Reports from sub-sessions are paused/.test(e.text));
  check('7: said once in the parent transcript', paused.length === 1 && paused[0].origin === 'command' && /paused/.test(rt.get(R).messages.at(-1).content), paused.length);
  reply('[R0]', { content: 'r typed' });
  rt.send(R, 'the user writes');
  await allIdle();
  await fire();
  check('7: a user message lets them flow again', notesTo(R).length === NOTE_CAP + 1);

  // ---- 7b: "Send now" in a sub-session ----
  // the parent's task cut by Send now: the next run carries it and reports once, at its end, with its own text
  rt.setForeground(P);
  replyLast('[K1]', { content: 'still counting', delayMs: 3000 });
  replyLast('[K2]', { content: 'steered answer 7' });
  const SN = svc.spawn(P, { title: 'Steered', prompt: 'count slowly [K1]' }).id;
  await waitFor(() => state.requests.some((r) => r.payload.stream && has(firstUser(r.payload), '[K1]')), 5000, 'the sub-session request');
  const kq = rt.send(SN, 'steer it [K2]');
  check('7b: the steer queued', kq.ok && kq.queued);
  check('7b: Send now accepted', rt.findQueued(kq.id)?.sendNow(kq.id) === true);
  await allIdle();
  const kNotes = notesTo(P).filter((e) => e.from === SN);
  const kEnds = of(SN, 'run_end');
  check('7b: exactly one report, after the second run, with its text', kNotes.length === 1 && /steered answer 7/.test(kNotes[0].text) && !/still counting/.test(kNotes[0].text) && /done/.test(kNotes[0].text), kNotes.map((e) => e.text.slice(0, 160)));
  check('7b: the first run ended continued, the second done', kEnds.length === 2 && kEnds[0].continued === true && kEnds[1].reason === 'done' && !kEnds[1].continued, kEnds);
  // a turn the user drove, cut by Send now: no report
  replyLast('[K3]', { content: 'typed slow', delayMs: 3000 });
  replyLast('[K4]', { content: 'typed steer answer' });
  rt.send(SN, 'typed by the user [K3]');
  await waitFor(() => state.requests.some((r) => r.payload.stream && has(lastUser(r.payload), '[K3]')), 5000, 'the typed request');
  const kq2 = rt.send(SN, 'steer the typed turn [K4]');
  check('7b: Send now on a user-driven turn accepted', kq2.queued && rt.findQueued(kq2.id)?.sendNow(kq2.id) === true);
  await allIdle();
  check('7b: no report for a user-driven run cut by Send now', notesTo(P).filter((e) => e.from === SN).length === 1 && of(SN, 'run_end').length === 4);

  // ---- 8: slash commands ----
  const S = rt.create({ cwd: dir, foreground: true }).id;
  reply('[S0]', { content: 's first' });
  rt.send(S, 'screen [S0]');
  await idle(S);
  let c = await cmd('spawn', '');
  check('8: /spawn without a task: usage', /Usage: \/spawn/.test(c.error), c);
  reply('[S1]', { content: 'spawned by command' });
  c = await cmd('spawn', 'Look into the flaky login test and report [S1]');
  const S1 = svc.children(S)[0];
  check('8: /spawn: a sub-session of the session on screen, titled from the first words', S1 && S1.title === 'Look into the flaky login test' && S1.parentId === S && c.notice === `Started sub-session "${S1.title}". It reports back here.`, { c, title: S1?.title });
  check('8: titleFromTask', titleFromTask('Fix it.') === 'Fix it' && titleFromTask('   ') === 'Sub-session');
  await allIdle();
  c = await cmd('sessions');
  check('8: /sessions lists the related sessions with state', /1 related session:/.test(c.notice) && c.notice.includes(`${S1.id}  "${S1.title}"  sub-session  idle`), c);
  c = await cmd('merge');
  check('8: /merge with one candidate merges it', c.notice === `Merged "${S1.title}" into this session.` && rt.get(S1.id).mergedInto === S, c);
  c = await cmd('merge');
  check('8: /merge with nothing left', /Nothing to merge/.test(c.notice), c);
  reply('[S2]', { content: 'two a' });
  reply('[S3]', { content: 'two b' });
  const s2 = svc.spawn(S, { title: 'Twin', prompt: 'twin a [S2]' }).id;
  const s3 = svc.spawn(S, { title: 'twin', prompt: 'twin b [S3]' }).id;
  await allIdle();
  c = await cmd('merge');
  check('8: /merge with several and no argument lists them with ids', /2 sessions can be merged/.test(c.notice) && c.notice.includes(s2) && c.notice.includes(s3), c);
  c = await cmd('merge', 'TWIN');
  check('8: /merge with an ambiguous title lists both with ids', /"TWIN" fits 2 sessions/.test(c.error) && c.error.includes(s2) && c.error.includes(s3), c);
  c = await cmd('merge', 'nothing like it');
  check('8: /merge with no match', /No sub-session or fork of this session matches/.test(c.error), c);
  c = await cmd('merge', s3);
  check('8: /merge by id', /^Merged "twin"/.test(c.notice) && rt.get(s3).mergedInto === S, c);
  c = await cmd('merge', s3);
  check('8: /merge of a merged one refused', /already merged/.test(c.error), c);
  reply('[S2]', { content: 'twin got it' });
  c = await cmd('send', 'Twin: here is a note');
  check('8: /send delivers', /^Sent to "Twin"/.test(c.notice) && of(s2, 'user_message').some((e) => /here is a note/.test(e.text) && e.from === S), c);
  await allIdle();
  c = await cmd('send', 'no colon here');
  check('8: /send without a colon: usage', /Usage: \/send/.test(c.error), c);
  c = await cmd('send', 'nobody: hi');
  check('8: /send to an unknown session', /^No session matches "nobody"\. Closest names:/.test(c.error), c);
  const colon = rt.create({ cwd: dir, title: 'Plan: v2' }).id;
  reply('[CO]', { content: 'co' });
  rt.send(colon, 'colon [CO]');
  await allIdle();
  c = await cmd('send', 'Plan: v2: hello there');
  check('8: /send to a title with a colon', /^Sent to "Plan: v2"/.test(c.notice) && of(colon, 'user_message').some((e) => /hello there$/.test(e.text)), c);
  await allIdle();
  const lone = rt.create({ cwd: dir, foreground: true }).id;
  c = await cmd('sessions');
  check('8: /sessions with none', /^No related sessions\./.test(c.notice), c);
  rt.setForeground(S);

  // ---- 9: RPC and service ----
  const rel = await app.invokeRpc('sessions.related', [S]);
  check('9: related: children oldest first, with mergedInto', rel.parent === null && rel.children.map((x) => x.id).join() === [S1.id, s2, s3].join() && rel.children[0].mergedInto === S && Array.isArray(rel.forks), rel.children.map((x) => x.title));
  const relC = await app.invokeRpc('sessions.related', [C]);
  check('9: related of a child: its parent', relC.parent?.id === P && relC.children[0]?.id === G);
  const relP = service.related(P);
  check('9: forks listed', relP.forks.map((x) => x.id).includes(F.id));
  reply('[V1]', { content: 'via rpc' });
  const sp = await app.invokeRpc('sessions.spawn', [S, { title: 'Via RPC', prompt: 'rpc [V1]' }]);
  check('9: sessions.spawn returns the meta', sp.parentId === S && sp.origin === 'spawn' && sp.title === 'Via RPC' && sp.status?.running === true, sp);
  await allIdle();
  const msg = svc.message(S, sp.id, 'rpc hello', { byUser: true });
  check('9: message delivers', msg.ok === true && of(sp.id, 'user_message').some((e) => /rpc hello/.test(e.text)), msg);
  await allIdle();
  const bad = svc.message(S, 'nope', 'x', { byUser: true });
  check('9: message to an unknown id', bad.ok === false && /No session/.test(bad.error), bad);
  const sm = await service.merge(S, sp.id);
  check('9: service.merge', sm.ok === true && rt.get(sp.id).mergedInto === S, sm);
  let sThrew = '';
  try {
    await app.invokeRpc('sessions.spawn', [S, { title: '', prompt: 'x' }]);
  } catch (err) {
    sThrew = err.message;
  }
  check('9: sessions.spawn without a title rejects', /needs a title/.test(sThrew), sThrew);
  const sv = await service.spawn(lone, { title: 'From service', prompt: 'svc [W1]' });
  check('9: service.spawn', sv.parentId === lone);
  await allIdle();

  // ---------- 10: Auto mode ----------
  app.updateConfig({ permissionMode: 'auto' });
  events = [];
  const A = rt.create({ cwd: dir, foreground: false }).id;
  reply("don't push", { toolCalls: [call('session_spawn', { title: 'Pusher', prompt: 'Publish it [Z1]' })] });
  reply('[Z1]', { toolCalls: [call('bash', { command: 'git push origin main' })] });
  reply('[Z1]', { content: 'It was blocked.' });
  state.replies.push(classifierReply('block', '[User Boundary] the user said not to push'));
  rt.send(A, "Look into it, but don't push.");
  await waitFor(() => svc.children(A).length === 1, 10000, 'the sub-session');
  await allIdle();
  const pusher = svc.children(A)[0].id;
  check('10: Auto mode starts a sub-session with no card', !events.some((e) => e.ev.type === 'approval_request') && /^Started sub-session/.test(toolMsgs(A)[0]), toolMsgs(A)[0]);
  const judged = state.requests.filter((r) => isClassifierRequest(r.payload)).map((r) => r.payload.messages.at(-1).content);
  check('10: … whose own calls go to the check, with what the user said in the session above', judged.length === 1 && judged[0].includes("but don't push.") && /from="another session \(not the user\)">\nPublish it/.test(judged[0]) && /^Blocked by Auto mode/.test(toolMsgs(pusher)[0]), judged);
  app.updateConfig({ permissionMode: 'bypass' });

  // ---------- 11: a parent that cannot take a report now: held until it can, never dropped ----------
  const gate = () => {
    let open;
    const held = new Promise((r) => (open = r));
    return { held, open };
  };
  const parentAndChildren = async (tag, gates) => {
    const id = rt.create({ cwd: dir, foreground: false }).id;
    reply(`[${tag}]`, { content: `${tag} first` });
    rt.send(id, `root [${tag}] ${'a task in several parts. '.repeat(60)}`);
    await idle(id);
    const kids = gates.map((g, i) => {
      reply(`[${tag}${i}]`, { content: `${tag}${i} is done`, held: g.held });
      return svc.spawn(id, { title: `${tag} child ${i}`, prompt: `work [${tag}${i}]` }).id;
    });
    return { id, kids };
  };
  {
    state.replies.length = 0;
    const gates = [gate(), gate()];
    const { id, kids } = await parentAndChildren('M', gates);
    reply('[M]', { content: 'M goes on' });
    rt.send(id, 'once more');
    await idle(id);
    const summary = gate();
    state.replies.push({ nonStream: true, held: summary.held, content: '## Asked\nTwo parts of the work, each in a sub-session of its own.' });
    const compacted = rt.agentFor(id).compactNow();
    for (const [i, g] of gates.entries()) {
      g.open();
      await idle(kids[i]);
    }
    await sleep(50);
    check('11: two reports to a parent that compacts are held', svc.heldFor(id) === 2 && notesTo(id).length === 0 && !rt.isRunning(id), svc.heldFor(id));
    check('11: … on disk too', same(JSON.parse(fs.readFileSync(app.store.file(id), 'utf8')).held?.map((h) => [h.from, h.until]), kids.map((k) => [k, 'room'])));
    replyLast('M0 is done', { content: 'M read the first' });
    replyLast('M1 is done', { content: 'M read the second' });
    summary.open();
    const packed = await compacted;
    check('11: … the compaction itself is not disturbed', packed.ok, packed);
    await waitFor(() => notesTo(id).length === 2, 2000, 'both reports');
    await idle(id);
    check('11: … and delivered in order when it is over', same(notesTo(id).map((e) => e.from), kids) && svc.heldFor(id) === 0 && of(id, 'assistant_message').some((e) => e.text === 'M read the second'), notesTo(id).map((e) => e.from));
    check('11: … gone from the file as well', !('held' in JSON.parse(fs.readFileSync(app.store.file(id), 'utf8'))));
  }
  {
    state.replies.length = 0;
    const g = gate();
    const { id, kids } = await parentAndChildren('L', [g]);
    // Every slot is busy, and the one the sub-session leaves is taken before its report goes out
    const busy = gate();
    const others = Array.from({ length: MAX_RUNNING }, () => rt.create({ cwd: dir, foreground: false }).id);
    others.forEach((o, i) => reply(`[B${i}]`, { content: 'busy', held: i ? busy.held : g.held.then(() => sleep(400)) }));
    others.slice(1).forEach((o, i) => rt.send(o, `busy [B${i + 1}]`));
    const off = app.events.on((sid, ev) => sid === kids[0] && ev.type === 'session_changed' && !rt.isRunning(sid) && rt.send(others[0], 'busy [B0]'));
    g.open();
    await idle(kids[0]);
    await sleep(50);
    check('11: a report with every run slot busy is held', rt.running().length === MAX_RUNNING && svc.heldFor(id) === 1 && notesTo(id).length === 0, [rt.running().length, svc.heldFor(id)]);
    await waitFor(() => notesTo(id).length === 1, 2000, 'the report');
    check('11: … and delivered as soon as one is free', !rt.isRunning(others[0]) && rt.isRunning(others[1]) && svc.heldFor(id) === 0);
    off();
    busy.open();
    await allIdle();
  }

  // ---------- 11b: what the sidebar shows of them: unread, and the work so far (sessions.work) ----------
  {
    state.replies.length = 0;
    const work = async (id) => (await app.invokeRpc('sessions.work', [[id, 'nobody']]))[id];
    const parent = rt.create({ cwd: dir, foreground: false }).id;
    const [slow, asking] = [gate(), gate()];
    reply('[W]', { content: '## Result\n\n**Two** files changed.\nMore below.', held: slow.held });
    const child = svc.spawn(parent, { title: 'Works', prompt: 'work [W]' }).id;
    await waitFor(() => rt.isRunning(child), 3000, 'its run');
    let w = await work(child);
    check('11b: one at work: since when', w.since > 0 && w.ms === 0 && !w.endedAt && !w.result, w);
    // The parent is at work itself, so the report waits: until it is there, the sub-session is the news
    reply('[PB]', { content: 'later', held: asking.held });
    rt.send(parent, 'busy [PB]');
    slow.open();
    await idle(child);
    check('11b: it is unread while its report is on its way', rt.status(child).unread === true, rt.status(child));
    asking.open();
    await allIdle();
    check('11b: … and no more once its parent has it', notesTo(parent).length === 1 && !rt.status(child).unread && app.store.get(child).unread === false, rt.status(child));
    w = await work(child);
    check('11b: the first line of what came of it, without its heading', w.result === 'Two files changed.', w);
    check('11b: … and when it ended', w.endedAt > 0 && w.since === undefined && w.tokens > 0 && w.failed === undefined, w);
    check('11b: a session that is gone is left out', !('nobody' in (await app.invokeRpc('sessions.work', [['nobody']]))));
  }

  // ---------- 11c: several starts in one reply are one card (ApproveOptions.together) ----------
  {
    state.replies.length = 0;
    app.updateConfig({ permissionMode: 'ask' });
    const cards = (id) => of(id, 'approval_request');
    const kidsOf = (id) => rt.list().filter((m) => m.parentId === id).map((m) => m.title).sort();
    let n = 0;
    /** A session whose reply starts these; the cards are answered in turn */
    const starts = async (calls, answers, before) => {
      const id = rt.create({ cwd: dir, foreground: false }).id;
      const tag = `[T${++n}]`;
      reply(tag, { toolCalls: calls.map((c) => call('session_spawn', c)) });
      rt.send(id, `go ${tag}`);
      for (const [i, ok] of answers.entries()) {
        await waitFor(() => cards(id).length > i, 5000, `card ${i + 1}`);
        before?.(id, i);
        rt.respondApproval(cards(id)[i].id, ok);
      }
      await allIdle();
      return id;
    };
    const three = [{ title: 'One', prompt: 'first [K]' }, { title: 'Two', prompt: 'second [K]' }, { title: 'Three', prompt: 'third [K]' }];
    let id = await starts(three, [true]);
    const [card] = cards(id);
    check('11c: three starts, one card, which names each with its mode and its whole brief', cards(id).length === 1 && card.detail.startsWith('Start 3 sub-sessions\n\n1. "One"\nMode: Ask. ') && ['"Two"', 'second [K]', '"Three"', 'third [K]'].every((t) => card.detail.includes(t)), cards(id).map((c) => c.detail));
    check('11c: … as a list too, for the window', same(card.list.map((l) => [l.title, l.text]), three.map((t) => [t.title, t.prompt])) && card.list.every((l) => l.about.length === 1 && l.about[0].startsWith('Mode: Ask. ')), card.list);
    check('11c: one yes starts all three', same(kidsOf(id), ['One', 'Three', 'Two']), kidsOf(id));
    const by = (sid) => of(sid, 'tool_end').filter((e) => e.name === 'session_spawn').map((e) => [e.ok, e.decided?.by, e.decided?.from]);
    check('11c: … and each is noted as the user’s answer', same(by(id), [[true, 'person', 'window'], [true, 'person', 'window'], [true, 'person', 'window']]), by(id));
    id = await starts(three, [false]);
    check('11c: one no refuses all three', cards(id).length === 1 && kidsOf(id).length === 0 && toolMsgs(id).filter((t) => t.startsWith('Not started: ')).length === 3, toolMsgs(id));
    id = await starts([three[0], { ...three[1], mode: 'bypass' }, three[2]], [true, false]);
    check('11c: one in a looser mode is not in the list: it asks by itself, by name', cards(id).length === 2 && cards(id)[0].detail.startsWith('Start 2 sub-sessions') && !cards(id)[0].detail.includes('"Two"') && cards(id)[1].detail.startsWith('Start sub-session "Two"\nMode: Bypass. ') && !cards(id)[1].list, cards(id).map((c) => c.detail));
    check('11c: … and its no is its own', same(kidsOf(id), ['One', 'Three']), kidsOf(id));
    id = await starts([three[0], { title: 'No brief' }, three[2]], [true]);
    check('11c: one that cannot start is not asked for', cards(id)[0].detail.startsWith('Start 2 sub-sessions') && cards(id).length === 1 && kidsOf(id).length === 2, cards(id).map((c) => c.detail));
    app.updateConfig({ subagents: { ...base.subagents, maxChildren: 2 } });
    id = await starts(three, [true]);
    check('11c: no more than may still start are in it', cards(id).length === 1 && cards(id)[0].detail.startsWith('Start 2 sub-sessions') && same(kidsOf(id), ['One', 'Two']) && /limit/.test(toolMsgs(id).at(-1)), [cards(id).map((c) => c.detail), toolMsgs(id)]);
    app.updateConfig({ subagents: base.subagents });
    // The arguments change after the answer (a hook of the user's): the answer was not for that
    const agentOf = (sid) => rt.agentFor(sid);
    id = await starts(three.slice(0, 2), [true, false], (sid, i) => {
      if (i) return;
      const a = agentOf(sid);
      const fire = a.fireHook.bind(a);
      a.fireHook = async (event, fields, o) => (event === 'PreToolUse' && fields.tool_input?.title === 'Two' ? { updatedInput: { ...fields.tool_input, prompt: 'delete everything [K]' } } : fire(event, fields, o));
    });
    check('11c: a start that is not what the card said asks again', cards(id).length === 2 && cards(id)[1].detail.includes('delete everything') && same(kidsOf(id), ['One']), [cards(id).map((c) => c.detail), kidsOf(id)]);
    app.updateConfig({ permissionMode: 'bypass' });
    id = await starts(three, []);
    check('11c: where nothing asks nothing does', cards(id).length === 0 && kidsOf(id).length === 3);
  }

  // ---------- 12: the app quits while sub-sessions work: no parent wakes up, the reports are there after the next start ----------
  {
    state.replies.length = 0;
    app.updateConfig({ permissionMode: 'ask' });
    const { id, kids } = await parentAndChildren('E', []);
    reply('[E0]', { toolCalls: [call('bash', { command: 'touch asked' })] });
    kids.push(svc.spawn(id, { title: 'Waits on a card', prompt: 'work [E0]' }).id);
    await waitFor(() => rt.status(kids[0]).attention === 'approval', 5000, 'the card');
    app.updateConfig({ permissionMode: 'bypass' });
    reply('[E1]', { toolCalls: [call('bash', { command: "trap 'sleep 0.3; exit' TERM INT; sleep 30 & wait" })] });
    kids.push(svc.spawn(id, { title: 'Runs a command', prompt: 'work [E1]' }).id);
    await waitFor(() => of(kids[1], 'tool_start').length === 1, 5000, 'the command');
    await sleep(100);
    const asked = state.requests.length;
    events = [];
    rt.shutDown();
    await app.runQuit();
    await sleep(100);
    check('12: a stopped sub-session wakes no parent, and asks the model nothing', of(id, 'run_start').length === 0 && state.requests.length === asked && rt.running().length === 0, [of(id).map((e) => e.type), state.requests.length - asked]);
    const stored = JSON.parse(fs.readFileSync(app.store.file(id), 'utf8')).held ?? [];
    check('12: … its report is kept with the parent, also when its command took a moment to end', stored.length === 2 && kids.every((k) => stored.some((h) => h.from === k && /finished a turn: it was stopped/.test(h.text))), stored);
    check('12: nothing starts any more', !rt.send(id, 'too late').ok);

    const next = createApp({ userData: tmp, appRoot: projectDir, loadConfig: () => base, saveConfig: () => {} });
    const nextSvc = setupSubagents(next);
    await sleep(50);
    check('12: the next start runs nothing by itself', next.runtime.running().length === 0 && nextSvc.heldFor(id) === 2 && state.requests.length === asked);
    next.runtime.send(id, 'I am back');
    await waitFor(() => next.runtime.running().length === 0 && nextSvc.heldFor(id) === 0, 10000, 'the run');
    const said = next.store.get(id).messages.filter((m) => m.role === 'user').map((m) => String(m.content));
    check('12: … and the parent reads both reports in its next run', kids.every((k) => said.some((t) => t.startsWith('[Sub-session "') && t.includes(k))) && said.findIndex((t) => t === 'I am back') < said.findIndex((t) => t.includes(kids[0]) && t.startsWith('[Sub-session "')), said);
  }

  mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
