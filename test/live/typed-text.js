// Live check that nothing typed is lost or sent to the wrong session: a message whose image is still being made smaller
// goes to the session it was written in, a message queued when a run ends off screen, one the app refuses, a draft
// with its images over a switch, a reload, a crash and a relaunch, the answers typed into a question card, and a
// title being edited; and ↑ brings back what was sent. Also that /compact in one session leaves the others free. With the mock model.
// Run: npm run build && node test/live/typed-text.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');
const { gate, askUserReply } = require('../support/mock-model.js');

const q = JSON.stringify;
/** A small picture made in the page, as a data: URL */
const PICTURE = `(() => { const c = document.createElement('canvas'); c.width = 40; c.height = 30; const x = c.getContext('2d'); x.fillStyle = '#446'; x.fillRect(0, 0, 40, 30); return c.toDataURL('image/png'); })()`;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-typed-'));
  let app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1100, height: 760 } });
  const ev = (js) => app.evaluate(js);
  const state = app.mock.state;
  /** The replies of the mock model there is now (a relaunch brings its own) */
  const mocks = () => app.mock.state.replies;
  const asks = (word) => (payload) => JSON.stringify(payload.messages).includes(word);
  const see = () =>
    ev(`({ id: document.querySelector('.session-item.active')?.dataset.id ?? null, input: document.querySelector('#input').value,
      images: document.querySelectorAll('#attachments .attachment').length, queue: document.querySelectorAll('#queue .queue-item').length,
      users: [...document.querySelectorAll('#messages > .msg.user')].map((e) => e.querySelector('.bubble').innerText.trim()),
      said: [...document.querySelectorAll('#messages > .msg.system')].map((e) => e.innerText.trim()) })`);
  const active = () => ev(`document.querySelector('.session-item.active')?.dataset.id ?? null`);
  const fresh = async () => {
    const before = await active();
    await app.click('#new-session-btn');
    await app.waitFor(`(() => { const a = document.querySelector('.session-item.active')?.dataset.id; return a && a !== ${q(before)}; })()`, 5000, 'the new session');
    await app.settle();
    return active();
  };
  const open = async (id) => {
    await app.waitFor(`Boolean(document.querySelector('.session-item[data-id="${id}"]'))`, 5000, 'the session in the sidebar');
    await app.click(`.session-item[data-id="${id}"]`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${q(id)}`, 5000, 'the session on screen');
    await app.settle();
  };
  const enter = async (text) => {
    if (text !== undefined) await app.fill('#input', text);
    await ev(`document.querySelector('#input').focus()`);
    await app.key('Enter');
  };
  const finished = () => app.waitFor(`oc.sessions.list().then((l) => l.every((m) => !m.status?.running))`, 30_000, 'every run to end');

  try {
    // ---- 1: Enter while an image is still being made smaller, then another session ----
    await app.send('Session B');
    await app.waitIdle(15_000);
    const B = await active();
    const A = await fresh();
    await app.send('Session A');
    await app.waitIdle(15_000);
    await ev(`(() => { const real = window.createImageBitmap; window.__slow = {}; window.__slow.held = new Promise((r) => (window.__slow.open = r)); window.createImageBitmap = async (b) => { await window.__slow.held; return real(b); }; })()`);
    await ev(`void window.__oc_debug.attach(${PICTURE}, 'shot.png'); undefined`);
    await enter('For A only: what is wrong here?');
    await app.settle();
    let s = await see();
    check('1: Enter takes the text and the image out of the chat bar at once', s.input === '' && s.images === 0, s);
    check('1: … and the message is in the conversation, waiting', s.users.at(-1) === 'For A only: what is wrong here?' && (await app.exists('.msg.user.waits')), s.users);
    await app.screenshot(path.join(shots, '1-waits.png'));
    await open(B);
    const had = state.requests.length;
    await ev(`window.__slow.open()`);
    for (const until = Date.now() + 10_000; !state.requests.slice(had).some((r) => asks('For A only')(r.payload ?? {})) && Date.now() < until; ) await sleep(50);
    await finished();
    s = await see();
    check('1: B has nothing of it', s.id === B && s.users.join() === 'Session B' && s.input === '', s);
    await open(A);
    s = await see();
    check('1: A has it, with its image', s.users.join('|') === 'Session A|For A only: what is wrong here?' && (await app.count('#messages .bubble-image')) === 1, s);

    // ---- 2: queued, then the run fails while another session is on screen ----
    for (let i = 0; i < 4; i++) state.replies.push({ nonStream: true, status: 401, error: 'made-up failure', when: asks('Start slow job') });
    state.replies.push({ delayMs: 1500, status: 401, error: 'made-up failure', when: asks('Start slow job') });
    await app.send('Start slow job');
    await app.waitFor(`!document.querySelector('#status-line').hidden`, 5000, 'the run');
    await enter('The long follow-up');
    await app.waitFor(`document.querySelectorAll('#queue .queue-item').length === 1`, 5000, 'the queued row');
    await open(B);
    await finished();
    s = await see();
    check('2: nothing of it shows in the other session', s.input === '' && s.queue === 0, s);
    await open(A);
    s = await see();
    check('2: back in A the message is in the chat bar', s.input === 'The long follow-up' && s.queue === 0, s);

    // ---- 3: drafts, with an image, over switches ----
    await app.fill('#input', 'Half a thought');
    await ev(`window.__oc_debug.attach(${PICTURE}, 'one.png').then(() => null)`);
    await open(B);
    s = await see();
    check('3: another session has its own chat bar', s.input === '' && s.images === 0, s);
    await app.fill('#input', 'A different thought');
    await open(A);
    s = await see();
    check('3: and the draft comes back with its image', s.input === 'Half a thought' && s.images === 1, s);
    check('3: the sidebar marks a session with a draft', await app.exists(`.session-item[data-id="${B}"] .trail-meta.draft`));
    await app.screenshot(path.join(shots, '3-draft.png'));

    // ---- 4: the first message of a new session is refused ----
    const held = gate();
    const jobs = [];
    for (let i = 0; i < 6; i++) {
      state.replies.push({ held, content: 'ok', when: asks(`Long job ${i}`) });
      jobs.push(await fresh());
      await enter(`Long job ${i}`);
      await app.waitFor(`Boolean(document.querySelector('.session-item.active.running'))`, 5000, `job ${i}`);
    }
    const C = await fresh();
    await ev(`window.__oc_debug.attach(${PICTURE}, 'brief.png').then(() => null)`);
    await enter('A long brief for the seventh session');
    await app.waitFor(`/already running/.test(document.querySelector('#messages').innerText)`, 5000, 'the refusal');
    s = await see();
    check('4: a refused message is back in the chat bar with its image, no bubble left', s.input === 'A long brief for the seventh session' && s.images === 1 && s.users.length === 0, s);
    await open(jobs[0]);
    const label = await ev(`document.querySelector('.session-item[data-id="${C}"]')?.innerText ?? null`);
    check('4: its session is still in the sidebar, under its first words', /A long brief/.test(label ?? ''), label);
    await app.screenshot(path.join(shots, '4-sidebar.png'));
    await open(C);
    s = await see();
    check('4: … and has the brief', s.input === 'A long brief for the seventh session' && s.images === 1, s);
    held.open();
    await finished();

    // ---- 5: the window reloads, the app is killed ----
    await app.fill('#input', 'A long brief, a little longer');
    await ev(`window.__before = true; setTimeout(() => location.reload(), 50); null`);
    await app.waitFor(`!window.__before && Boolean(window.oc) && document.querySelector('#input')?.value === 'A long brief, a little longer'`, 15_000, 'the draft after a reload').catch(() => undefined);
    s = await see();
    check('5: a reload keeps the draft', s.input === 'A long brief, a little longer' && s.images === 1, s);
    await app.kill();
    app = await app.relaunch();
    await open(C);
    s = await see();
    check('5: … and so does a crash', s.input === 'A long brief, a little longer' && s.images === 1, s);
    await app.fill('#input', '');
    await app.click('#attachments .attach-remove');
    await open(A);
    s = await see();
    check('5: the other drafts as well', s.input === 'Half a thought' && s.images === 1, s);
    await app.waitFor(`!document.querySelector('.session-item[data-id="${C}"]')`, 5000, 'the emptied session to leave the list').catch(() => undefined);
    check('5: a session left without a message or a draft leaves the list', !(await app.exists(`.session-item[data-id="${C}"]`)));

    // ---- 6: a title being edited when another session comes on screen ----
    await app.key('F2');
    await ev(`document.querySelector('#session-title').textContent = 'ACME invoices'`);
    await app.key('n', { meta: true });
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id !== ${q(A)}`, 5000, 'the new session');
    await app.waitFor(`oc.sessions.list().then((l) => l.find((m) => m.id === ${q(A)}).title === 'ACME invoices')`, 5000, 'the new title').catch(() => undefined);
    const titles = await ev(`oc.sessions.list().then((l) => ({ a: l.find((m) => m.id === ${q(A)}).title, shown: document.querySelector('#session-title').innerText, now: document.querySelector('.session-item.active .label')?.innerText }))`);
    check('6: ⌘N while a title is edited renames that session, not the new one', titles.a === 'ACME invoices' && titles.shown === 'New session', titles);

    // ---- 7: answers typed into a question card ----
    const one = { question: 'Who is it for?', header: 'Audience', options: [{ label: 'Everyone', description: '' }, { label: 'Admins', description: '' }], multiSelect: false };
    const two = { question: 'When does it ship?', header: 'Date', options: [{ label: 'This week', description: '' }, { label: 'Next week', description: '' }], multiSelect: false };
    mocks().push({ ...askUserReply([one, two]), when: asks('Plan the launch') });
    const Q = await active();
    await app.send('Plan the launch');
    await app.waitFor(`Boolean(document.querySelector('.question-card'))`, 15_000, 'the question card');
    await ev(`[...document.querySelectorAll('.question-card .q-option')][1].click()`);
    await ev(`document.querySelector('.question-card .submit').click()`);
    await ev(`(() => { const i = document.querySelector('.question-card .q-other'); i.focus(); i.value = 'After the audit, in three sentences'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const card = () => ev(`(() => { const c = document.querySelector('.question-card'); return c && { title: c.querySelector('.title').textContent, typed: c.querySelector('.q-other').value, on: c.querySelector('.q-option.on')?.innerText.trim() ?? null }; })()`);
    await open(B);
    await open(Q);
    let c = await card();
    check('7: a question card comes back as it was left', c?.title === two.question && c.typed === 'After the audit, in three sentences' && /Other/.test(c.on), c);
    await ev(`document.querySelector('.question-card .back').click()`);
    c = await card();
    check('7: … with the answer to the question before', c.on?.startsWith('Admins'), c);
    await ev(`document.querySelector('.question-card .submit').click()`);
    await ev(`document.querySelector('.question-card .submit').click()`);
    await finished();
    const told = app.mock.state.requests.flatMap((r) => r.payload?.messages ?? []).filter((m) => m.role === 'tool').pop()?.content ?? '';
    check('7: both answers reach the agent', /Admins/.test(told) && /After the audit, in three sentences/.test(told), told);

    // ---- 8: /compact holds its own session only ----
    for (const text of ['More one', 'More two']) {
      await app.send(text);
      await app.waitIdle(15_000);
    }
    const summary = gate();
    const summarizes = (p) => /summar/i.test(JSON.stringify((p.messages ?? []).at(-1) ?? ''));
    mocks().push({ content: 'What happened so far: a launch was planned, and two questions were answered.', held: summary, when: summarizes }, { nonStream: true, content: 'What happened so far: a launch was planned, and two questions were answered.', held: summary });
    const status = () => ev(`document.querySelector('#status-line').hidden ? '' : document.querySelector('#status-text').innerText`);
    await app.send('/compact');
    await app.waitFor(`/Compacting/.test(document.querySelector('#status-line').hidden ? '' : document.querySelector('#status-text').innerText)`, 5000, 'the compaction');
    await open(B);
    check('8: another session does not show the compaction', (await status()) === '' && !(await app.exists('.rewind-off')), await status());
    await app.fill('#input', '');
    await enter('A message for B');
    await app.waitFor(`[...document.querySelectorAll('#messages .msg.user')].some((e) => /A message for B/.test(e.innerText))`, 5000, 'the bubble').catch(() => undefined);
    await app.waitIdle(15_000, false);
    s = await see();
    check('8: … and takes a message meanwhile', s.users.at(-1) === 'A message for B' && s.input === '', s);
    await open(Q);
    check('8: back in the session that compacts, it still says so', /Compacting/.test(await status()), await status());
    summary.open();
    await app.waitFor(`document.querySelector('#status-line').hidden`, 10_000, 'the compaction to end').catch(() => undefined);
    check('8: … until it is over', (await status()) === '', await status());

    // 9. What was sent comes back with ↑
    await open(B);
    await app.fill('#input', '');
    await ev(`document.querySelector('#input').focus()`);
    const sent = [...(await see()).users].reverse();
    await app.key('ArrowUp');
    const last = (await see()).input;
    await app.key('ArrowUp');
    check('9: ↑ in the empty chat bar brings back the last message, again the one before', last === 'A message for B' && (await see()).input === sent[1], { last, then: (await see()).input, sent });
    await app.key('ArrowDown');
    await app.key('ArrowDown');
    check('9: ↓ goes back to the empty bar', (await see()).input === '', await see());
    check('no page errors', app.errors().length === 0, app.errors());
  } catch (err) {
    check(`crashed: ${err.stack ?? err}`, false);
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  console.log(`\nScreenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
