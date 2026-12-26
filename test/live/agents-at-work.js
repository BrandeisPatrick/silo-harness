// Live check of agents at work in the sidebar, in the real window with the stand-in model: a flow whose steps are one
// row, with its state, under the session that started it, or by itself when that one has no message; three sub-sessions
// started in one reply on one card, each row with what it does, its time and its tokens, then the first line of its
// report, and a line above them that counts them; a card one of them waits for, in the parent, with its name; and what
// marks unread and what does not. Everything also by keyboard. Screenshots in light and dark, 1280 and 960 wide.
// Run: npm run build && node test/live/agents-at-work.js [shots-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, match } = require('./rig.js');

const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agents-at-work-shots-'));
fs.mkdirSync(SHOTS, { recursive: true });
const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const text = (m) => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''));
const last = (p) => p.messages?.[p.messages.length - 1];
let calls = 0;
/** How a step hands its result over */
const finish = (result) => ({ content: '', toolCalls: [{ id: `call_finish_${++calls}`, name: 'finish_step', args: { outcome: 'done', result } }] });
/** A reply that waits until it is let go */
const gate = () => {
  let open;
  const held = new Promise((r) => (open = r));
  return { held, open };
};

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agents-at-work-project-'));
  fs.writeFileSync(path.join(project, 'README.md'), '# Shop\n');
  const app = await launch({ project, mock: true, mode: 'ask', scale: 1, size: { width: 1280, height: 860 }, config: { theme: 'light' } });
  const st = app.mock.state;
  const flows = path.join(app.profile, 'home-config', 'flows');
  fs.mkdirSync(flows, { recursive: true });
  fs.writeFileSync(path.join(flows, 'report.md'), '---\nname: report\ndescription: Writes a report, checks it, and you sign.\n---\n## Write\nWrite the report.\n\n## Check\nCheck the report.\n\n## Send\n- person: you\nMay it go out?\n');
  fs.writeFileSync(path.join(flows, 'release.md'), '---\nname: release\ndescription: You sign, then it is out.\n---\n## Sign off\n- person: you\nMay 1.2 go out?\n');
  const rpc = (m, ...a) => app.evaluate(`oc.rpc(${js(m)}, ...${js(a)})`);
  const state = () => app.evaluate('window.__oc_debug.sidebar.state()');
  const rows = async () => (await state()).rows.filter((r) => r.kind === 'session');
  const rowOf = async (title) => (await rows()).find((r) => r.title === title);
  const until = (what, expression, ms = 15_000) => app.waitFor(expression, ms, what).then(() => true, () => false);
  /** Waits for a row (as __oc_debug.sidebar.state gives it) of which `test`, a page expression on `r`, holds */
  const untilRow = (what, test, ms) => until(what, `window.__oc_debug.sidebar.state().rows.some((r) => r.kind === 'session' && (${test}))`, ms);
  const current = () => app.evaluate(`oc.sessions.current().then((m) => m.id)`);
  const shoot = async (name) => {
    for (const width of [1280, 960]) {
      await app.cdp('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
      await app.settle();
      await app.screenshotThemes(path.join(SHOTS, `${name}-${width}`));
    }
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await app.settle();
  };
  try {
    // ---------- A flow from a session without a message ----------
    await app.waitFor(`oc.rpc('flows.list', '').then((l) => true)`, 10_000, 'the app');
    const empty = await current();
    const [write, checks] = [gate(), gate()];
    st.replies.push({ ...finish('The report.'), held: write.held, when: (p) => text(last(p)).includes('Write the report.') });
    st.replies.push({ ...finish('It is right.'), held: checks.held, when: (p) => text(last(p)).includes('Check the report.') });
    const started = await rpc('flows.start', empty, 'report', {});
    check('the flow starts', started.ok, started);
    check('its steps are one row, with its name and that it works', await untilRow('the run', `r.lead === 'flow' && r.title === 'report' && r.line === 'Working: Write' && r.indicator === 'running'`), await rows());
    let all = await rows();
    check('… under the session on screen that started it, folded', js(all.map((r) => [r.title, r.depth])) === js([['New session', 0], ['report', 1]]), all);
    await shoot('1-flow-working');
    write.open();
    await until('the second step', `oc.sessions.list().then((l) => l.filter((m) => m.flow).length === 2)`);
    await sleep(400);
    all = await rows();
    check('a step that is over is no news', all.every((r) => r.indicator !== 'unread'), all);
    await app.evaluate(`document.querySelector('.flow-run').focus()`);
    await app.key('ArrowRight');
    await sleep(100);
    all = await rows();
    check('→ unfolds it: the steps, without its name, under it', js(all.filter((r) => /^run:/.test(r.parent ?? '')).map((r) => r.title)) === js(['Write', 'Check']) && (await app.evaluate(`document.activeElement.matches('.flow-run')`)), all);
    await shoot('2-flow-open');
    await app.key('ArrowLeft');
    checks.open();
    check('it waits for the signature: said in its line, with the amber dot', await untilRow('the signature', `r.lead === 'flow' && r.line === 'Waits for you: Send' && r.indicator === 'attention'`), await rows());
    await shoot('3-flow-waits');
    // Enter on the row: the session of its last step (the one that started it is not in the list), and the run in the Flow tab
    await app.evaluate(`document.querySelector('.flow-run').focus()`);
    await app.key('Enter');
    check('Enter brings up the run in the Flow tab', await until('the Flow tab', `window.__oc_debug.flow.state().view.at === 'run' && !document.querySelector('#flow-pane').hidden`), await app.evaluate('window.__oc_debug.flow.state()'));
    await shoot('4-flow-in-tab');
    // Signed out of sight: the run is over, and is the one thing marked unread
    const runId = started.runId;
    await rpc('sessions.list').catch(() => null);
    await app.evaluate(`document.querySelector('#new-session-btn').click()`);
    await until('another session', `oc.sessions.current().then((m) => m.id !== ${js(empty)})`);
    check('away from it, its family is on top, under Waiting for you', await until('the group', `window.__oc_debug.sidebar.state().rows[0].label === 'Waiting for you'`), await state());
    const run = (await rpc('flows.runs')).find((r) => r.id === runId);
    const { signoff } = await rpc('flows.run', runId);
    await rpc('flows.sign', runId, { step: signoff.step, hash: signoff.hash, approve: true });
    check('signed: Done, unread once, and none of its steps is', !!run && (await untilRow('the end', `r.lead === 'flow' && r.word === 'Done' && r.line === null && r.indicator === 'unread'`)) && (await rows()).filter((r) => r.indicator === 'unread').length === 1, await rows());
    await shoot('5-flow-done');
    await app.evaluate(`document.querySelector('.flow-run').click()`);
    check('… and read once it was opened', await untilRow('read', `r.lead === 'flow' && r.word === 'Done' && r.indicator === null`), await rows());

    // ---------- Three sub-sessions started in one reply ----------
    await app.evaluate(`document.querySelector('#new-session-btn').click()`);
    await until('another session', `oc.sessions.current().then((m) => m.messageCount === 0 && m.id !== ${js(empty)})`);
    const parent = await current();
    const spawn = (id, title, prompt) => ({ id, name: 'session_spawn', args: { title, prompt } });
    const by = (words) => (p) => p.messages?.some((m) => m.role === 'user' && text(m).includes(words)) && !p.messages.some((m) => m.role === 'user' && text(m).includes('Release 1.2'));
    // (a sub-session starts with a result already: the tools the app loaded for it)
    const did = (p) => p.messages.some((m) => m.role === 'tool' && !text(m).startsWith('Loaded '));
    const first = (words) => (p) => by(words)(p) && !did(p);
    const then = (words) => (p) => by(words)(p) && did(p);
    const [docs, tests, readme, told] = [gate(), gate(), gate(), gate()];
    st.replies.push({
      when: match.userSays('Release 1.2'),
      content: 'Three pieces that can go side by side.',
      toolCalls: [
        spawn('s1', 'Write the release notes', 'Read the commits since 1.1 and write docs/release-1.2.md.\nOne line for each change a user sees, the largest first. Say what to do for those that need a change of the settings.\nReport the file and what you left out.'),
        spawn('s2', 'Publish to npm', 'Publish the package as 1.2.0 with npm publish.\nReport the version npm shows afterwards.'),
        spawn('s3', 'Check the README', 'Check that README.md names the new flags.\nReport what is missing.'),
      ],
    });
    st.replies.push({ when: (p) => match.afterTool('s3')(p), content: 'They are at work: the notes, the package and the README.' });
    st.replies.push({ when: first('Read the commits'), content: '', toolCalls: [{ id: 'n1', name: 'read_file', args: { path: 'README.md' } }] });
    st.replies.push({ when: then('Read the commits'), content: '## The notes\n\nWrote **docs/release-1.2.md**, 14 changes.', held: docs.held });
    st.replies.push({ when: first('Publish the package'), content: '', toolCalls: [{ id: 'p1', name: 'bash', args: { command: 'npm publish --tag latest', description: 'Publish 1.2.0 to npm' } }], held: tests.held });
    st.replies.push({ when: then('Publish the package'), content: 'Not published: you said no.' });
    st.replies.push({ when: first('Check that README.md'), content: 'Two flags are missing: `--space` and `--csv`.\nBoth are new in 1.2.', held: readme.held });
    // What the parent makes of the first report waits, so that the report is seen on its way
    st.replies.push({ when: match.userSays('[Sub-session "Check the README"'), content: 'The README lacks two flags; the rest goes on.', held: told.held });
    await app.send('Release 1.2');
    await until('the card', `!!document.querySelector('.approval.prompt-card')`);
    const card = await app.evaluate(`(() => { const c = document.querySelectorAll('.approval.prompt-card'); return { n: c.length, title: c[0].querySelector('.title').textContent, items: [...c[0].querySelectorAll('.approval-item')].map((e) => e.textContent), text: c[0].querySelector('.prompt-text')?.textContent }; })()`);
    check('three starts in one reply are one card with a list, and what holds for all is said once', card.n === 1 && card.title === 'Start 3 sub-sessions?' && js(card.items) === js(['Write the release notes', 'Publish to npm', 'Check the README']) && card.text === 'Mode: Ask. Commands and edits ask first', card);
    await shoot('6-one-card');
    await app.evaluate(`document.querySelector('#input').focus()`);
    await app.key('ArrowDown');
    const focused = () => app.evaluate(`(() => { const a = document.activeElement; return { tag: a.tagName, text: a.textContent.trim().slice(0, 60), card: !!a.closest('.prompt-card'), aside: !!a.closest('#child-cards') }; })()`);
    check('↓ goes onto the card', (await focused()).card, await focused());
    for (let i = 0; i < 4; i++) await app.key('Tab', { shift: true });
    check('… ⇧Tab to the first of the list', (await focused()).text.startsWith('Write the release notes'), await focused());
    await app.key(' ');
    check('Space opens it: its whole brief', await app.evaluate(`document.activeElement.closest('details').open && document.activeElement.closest('details').querySelector('pre').textContent.includes('Report the file and what you left out.')`));
    await shoot('7-one-card-open');
    await app.key('Enter', { meta: true });
    check('⌘↵ starts all three', await until('three sub-sessions', `oc.sessions.list().then((l) => l.filter((m) => m.parentId === ${js(parent)}).length === 3)`));
    check('… with no other card', await app.evaluate(`!document.querySelector('.prompt-card .allow')`));

    // ---------- Their rows ----------
    check('above them: how many there are, and how many work', await untilRow('the family', `r.id === ${js(parent)} && r.line === '3 sub-sessions, 3 working'`), await rows());
    check('a row says what its session does, and its time', await untilRow('the work', `r.title === 'Write the release notes' && /^(Working|Thinking|Read)/.test(r.line) && /^\\d+s/.test(r.facts)`), await rows());
    // (a row that is drawn anew would lose this)
    await app.evaluate(`document.querySelectorAll('.session-item').forEach((r) => (r.__same = true))`);
    const factsOf = async () => (await rowOf('Write the release notes')).facts;
    const was = await factsOf();
    await sleep(2300);
    check('its time goes on, with nothing drawn anew', was !== (await factsOf()) && (await app.evaluate(`[...document.querySelectorAll('.session-item')].every((r) => r.__same)`)), [was, await factsOf()]);
    tests.open();
    readme.open();
    check('one that waits for an answer says what it asks', await untilRow('its card', `r.title === 'Publish to npm' && r.line === 'Asks: npm publish --tag latest' && r.indicator === 'attention'`), await rows());
    check('one that is done says the first line of what came of it, with its time and tokens', await untilRow('its report', `r.title === 'Check the README' && r.line === 'Two flags are missing: --space and --csv.' && /^\\d+s · .* tok$/.test(r.facts)`), await rows());
    check('… and is not unread once its report is in the parent', await until('the report', `(() => { const r = window.__oc_debug.sidebar.state().rows.find((x) => x.title === 'Check the README'); return r && r.indicator !== 'unread' && document.querySelector('#messages').textContent.includes('Check the README'); })()`), await rowOf('Check the README'));
    check('above them: 3 sub-sessions, 1 waits for you, 1 working', await untilRow('the family', `r.id === ${js(parent)} && r.line === '3 sub-sessions, 1 waits for you, 1 working'`), await rows());

    // ---------- The card of one of them, in the parent ----------
    const aside = () => app.evaluate(`(() => { const h = document.querySelector('#child-cards'); return { shown: !h.hidden, head: h.querySelector('.child-card-head')?.textContent, title: h.querySelector('.title')?.textContent, label: h.getAttribute('aria-label'), waits: window.__oc_debug.childCards() }; })()`);
    check('the card it waits for is here too, under its name', await until('the card', `window.__oc_debug.childCards().length === 1`) && js(await aside()).includes('Publish to npm waits for you') && (await aside()).title === 'Run this command?', await aside());
    await shoot('8-at-work');
    await app.evaluate(`document.querySelector('#input').focus()`);
    await app.key('Enter', { meta: true });
    await sleep(200);
    check('⌘↵ in the chat bar does not answer it', (await aside()).shown, await aside());
    await app.key('ArrowDown');
    check('↓ goes onto it', (await focused()).aside, await focused());
    await shoot('9-child-card-focus');
    await app.key('Escape');
    check('Esc on it says no there: the card goes, and the focus is in the chat bar', (await until('the answer', `document.querySelector('#child-cards').hidden`)) && (await app.evaluate(`document.activeElement.id === 'input'`)), [await aside(), await focused()]);
    check('… and its session goes on with that', await untilRow('its report', `r.title === 'Publish to npm' && r.line === 'Not published: you said no.'`), await rows());
    told.open();
    docs.open();
    check('the last one: the first line of its report, without the heading', await untilRow('its report', `r.title === 'Write the release notes' && r.line === 'Wrote docs/release-1.2.md, 14 changes.'`), await rows());
    check('all of them done, and nothing of them unread', (await untilRow('the family', `r.id === ${js(parent)} && r.line === '3 sub-sessions, all done'`)) && (await until('nothing at work', `oc.sessions.list().then((l) => l.every((m) => !m.status?.running))`)) && (await rows()).every((r) => r.indicator !== 'unread'), await rows());
    await shoot('10-all-done');

    // ---------- A flow of this session waits, and another session is on screen ----------
    await app.evaluate(`document.querySelector('#new-session-btn').click()`);
    await until('another session', `oc.sessions.current().then((m) => m.messageCount === 0 && m.id !== ${js(parent)})`);
    const signs = await rpc('flows.start', parent, 'release', {});
    check('it waits: the session that started it has the dot and is on top, under "Waiting for you"', (await untilRow('the run', `r.lead === 'flow' && r.title === 'release' && r.line === 'Waits for you: Sign off' && r.indicator === 'attention' && r.parent === ${js(parent)}`)) && (await rowOf('Release 1.2'))?.indicator === 'attention' && (await state()).rows[0].label === 'Waiting for you', [signs, (await state()).rows]);
    // (the pane may be open on it from before)
    if (!(await app.evaluate(`document.querySelector('#flow-pane').offsetParent !== null`))) await app.key('f', { meta: true, shift: true });
    check('… and the Flow tab of the session on screen says so', await until('its row', `/^Waiting for you in another session\\s+release/.test(document.querySelector('#flow-pane .flow-list').innerText) && !document.querySelector('#pane-tab-flow .busy-dot').hidden`), await app.evaluate(`document.querySelector('#flow-pane').innerText`));
    await shoot('11-waits-elsewhere');
  } catch (err) {
    check(`crashed: ${err.message}`, false);
    console.log(app.console.slice(-15).join('\n'));
  } finally {
    const errors = app.errors();
    check('no errors in the console', errors.length === 0, errors.slice(0, 5));
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
