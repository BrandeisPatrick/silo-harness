// Live check of going back by keyboard: Esc Esc (and /rewind) opens the messages, the newest first; ↑ ↓ and Enter pick
// one; the question then offers the conversation and the files, only the conversation, or only the files, says what each
// does to which files, and takes Enter for the answer. What the agent reads of it, and that the way further back still
// holds after each. With the mock model.
// Run: npm run build && node test/live/rewind-list.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();
const q = JSON.stringify;

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-rl-')));
  const read = (name) => (fs.existsSync(path.join(project, name)) ? fs.readFileSync(path.join(project, name), 'utf8') : null);
  fs.writeFileSync(path.join(project, 'cart.js'), 'const total = 0;\n');
  const app = await launch({ mode: 'bypass', mock: true, project, scale: 1, size: { width: 1440, height: 900 } });
  const ev = (x) => app.evaluate(x);
  const last = (p) => p.messages?.at(-1);
  const says = (m, words) => m?.role === 'user' && q(m.content).includes(words);
  /** A message, for which the agent writes these files and answers */
  const turn = async (words, files) => {
    const calls = Object.entries(files).map(([name, content], i) => ({ id: `${words.length}_${i}_${Date.now()}`, name: 'write_file', args: { path: name, content } }));
    // (a file that is there is read first)
    const reads = calls.filter((c) => fs.existsSync(path.join(project, c.args.path))).map((c) => ({ id: `r${c.id}`, name: 'read_file', args: { path: c.args.path } }));
    if (reads.length) app.mock.state.replies.push({ content: '', toolCalls: reads, when: (p) => says(last(p), words) });
    if (calls.length) app.mock.state.replies.push({ content: '', toolCalls: calls, when: (p) => (reads.length ? last(p)?.tool_call_id === reads.at(-1).id : says(last(p), words)) });
    app.mock.state.replies.push({ content: `Done: ${words}`, when: (p) => (calls.length ? last(p)?.tool_call_id === calls.at(-1).id : says(last(p), words)) });
    await app.send(words);
    await app.waitFor(`[...document.querySelectorAll('.msg.assistant')].some((e) => e.innerText.includes(${q(`Done: ${words}`)}))`, 20_000, `the answer to "${words}"`);
    await app.waitIdle(15_000);
    await app.waitFor(`document.querySelectorAll('.msg.user[data-turn]').length === document.querySelectorAll('.msg.user').length`, 5000, 'the checkpoints');
  };
  const messages = () => ev(`[...document.querySelectorAll('.msg.user .bubble')].map((e) => e.innerText.trim())`);
  const list = () => ev(`(() => { const m = document.querySelector('.rewind-menu'); return m && { label: m.querySelector('.pop-label').textContent, rows: [...m.querySelectorAll('.pop-title')].map((e) => e.textContent), hints: [...m.querySelectorAll('.pop-item')].map((e) => e.querySelector('.pop-hint')?.textContent ?? ''), active: [...m.querySelectorAll('.pop-item')].findIndex((e) => e.classList.contains('active')) }; })()`);
  const question = () => ev(`(() => { const d = document.querySelector('#confirm-dialog'); if (!d.open) return null; const seen = (e) => e.offsetParent ? e.innerText.trim() : ''; return {
    title: seen(d.querySelector('#confirm-title')), quote: seen(d.querySelector('#confirm-quote')), says: seen(d.querySelector('#confirm-desc')), files: [...d.querySelectorAll('.confirm-list li')].map(seen).filter(Boolean), more: seen(d.querySelector('#confirm-more')),
    ways: [...d.querySelectorAll('#confirm-ways label')].map((e) => e.innerText.trim()), chosen: d.querySelector('#confirm-ways input:checked')?.value ?? '', focus: document.activeElement?.value || document.activeElement?.id, tick: seen(d.querySelector('#confirm-check')) }; })()`);
  const focus = () => ev(`document.activeElement?.id ?? ''`);
  const escEsc = async () => {
    await app.key('Escape');
    await app.key('Escape');
  };
  const asked = () => app.waitFor(`document.querySelector('#confirm-dialog').open`, 5000, 'the question');
  const notice = (words) => app.waitFor(`[...document.querySelectorAll('.msg.system')].some((e) => ${words}.test(e.innerText))`, 10_000, `the notice ${words}`);
  const narrow = async (on) => {
    if (on) await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1, mobile: false });
    else await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
  };

  try {
    await turn('Add up the cart', { 'cart.js': 'const total = sum(items);\n' });
    await ev(`document.querySelector('#input').focus()`);
    await escEsc();
    await asked();
    check('one message: nothing to choose, it is asked about at once', !(await list()) && (await question()).quote === 'Add up the cart', await question());
    await app.key('Escape');
    await app.settle();
    check('no leaves everything as it is, with the focus in the chat bar', (await focus()) === 'input' && (await messages()).length === 1 && read('cart.js') === 'const total = sum(items);\n', await focus());

    await turn('Add the shipping', { 'cart.js': 'const total = sum(items) + ship;\n', 'ship.js': 'const ship = 4;\n' });
    await turn('What does it cost to Norway?', {});

    // ---- the list ----
    await ev(`document.querySelector('#input').focus()`);
    await escEsc();
    await app.waitFor(`Boolean(document.querySelector('.rewind-menu'))`, 5000, 'the list');
    let l = await list();
    check('Esc Esc: the messages, the newest first and chosen, with how many files each changed', q(l.rows) === q(['What does it cost to Norway?', 'Add the shipping', 'Add up the cart']) && q(l.hints) === q(['', '2 files', '1 file']) && l.active === 0, l);
    await app.key('Escape');
    check('Esc closes it, back to the chat bar', !(await list()) && (await focus()) === 'input', await focus());
    await escEsc();
    await app.waitFor(`Boolean(document.querySelector('.rewind-menu'))`, 5000, 'the list again');
    await app.screenshotThemes(path.join(shots, '1-list'));
    await narrow(true);
    // (the page hears of its new size with a frame, which a hidden window draws late)
    await app.waitFor(`!document.querySelector('.rewind-menu')`, 10_000, 'the list to go').catch(() => undefined);
    check('a window that changes its size closes it, with the focus back in the chat bar', !(await list()) && (await focus()) === 'input', [await list(), await focus()]);
    await escEsc();
    await app.waitFor(`Boolean(document.querySelector('.rewind-menu'))`, 5000, 'the list in the narrow window');
    await app.screenshotThemes(path.join(shots, '2-list-narrow'));
    if (await list()) await app.key('Escape');
    await narrow(false);

    // ---- /rewind, and only the conversation ----
    await app.fill('#input', '/rewind');
    await app.key('Enter');
    await app.waitFor(`Boolean(document.querySelector('.rewind-menu'))`, 5000, 'the list by /rewind');
    await app.key('ArrowDown');
    check('↓ goes to the one before', (await list()).active === 1, await list());
    // (a second Enter as soon as the question is there)
    await ev(`new MutationObserver((_, o) => { const d = document.querySelector('#confirm-dialog'); if (!d.open) return; o.disconnect(); window.pressed = 0; setTimeout(() => { window.pressed++; document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); }, 0); }).observe(document.querySelector('#confirm-dialog'), { attributes: true }), true`);
    await app.key('Enter');
    await asked();
    await app.waitFor('window.pressed === 1', 5000, 'the second Enter');
    check('an Enter pressed right after the first does not answer it', (await ev(`document.querySelector('#confirm-dialog').open`)) && (await messages()).length === 3, await messages());
    let a = await question();
    check('the question quotes it and offers three ways, the first with the focus', a.quote === 'Add the shipping' && q(a.ways) === q(['Conversation and files', 'Only the conversation', 'Only the files']) && a.chosen === 'both' && a.focus === 'both', a);
    check('… and names the files that go back', q(a.files) === q(['cart.js', 'ship.js (new, so it is removed)']), a);
    await app.screenshotThemes(path.join(shots, '3-question'));
    const at = () => ev(`document.querySelector('#confirm-ok').getBoundingClientRect().top`);
    const ok = await at();
    await app.key('ArrowDown');
    a = await question();
    check('only the conversation: every file stays, so none is named', a.chosen === 'talk' && /Every file stays as it is/.test(a.says) && !a.files.length, a);
    check('… and the buttons stay where they are', (await at()) === ok, [ok, await at()]);
    await app.screenshotThemes(path.join(shots, '4-only-conversation'));
    await app.key('Enter');
    await notice('/Rewound · the files stay as they are/');
    check('Enter does it: the later messages are gone, the files are not', q(await messages()) === q(['Add up the cart']) && read('ship.js') === 'const ship = 4;\n' && read('cart.js') === 'const total = sum(items) + ship;\n', await messages());
    check('… and the message is in the chat bar again', (await ev(`document.querySelector('#input').value`)) === 'Add the shipping' && (await focus()) === 'input');
    await app.fill('#input', '');
    await turn('Name the shipping', { 'ship.js': 'export const shipping = 4;\n' });
    const sent = app.mock.state.requests.find((r) => says((r.payload?.messages ?? []).at(-1), 'Name the shipping')).payload.messages;
    check('the agent reads that the files hold its later work', sent.some((m) => m.role === 'user' && /\[Files kept\].*cart\.js, ship\.js/.test(q(m.content))), sent.map((m) => q(m.content).slice(0, 160)));
    check('… which stands in no bubble', q(await messages()) === q(['Add up the cart', 'Name the shipping']), await messages());

    // ---- only the files ----
    await escEsc();
    await app.waitFor(`Boolean(document.querySelector('.rewind-menu'))`, 5000, 'the list');
    await app.key('ArrowDown');
    await app.key('Enter');
    await asked();
    await app.key('ArrowUp');
    a = await question();
    check('the files of the messages that went are among those that go back further on', a.chosen === 'files' && q(a.files) === q(['cart.js', 'ship.js (new, so it is removed)']) && /The conversation stays/.test(a.says), a);
    await narrow(true);
    await app.screenshotThemes(path.join(shots, '5-only-files-narrow'));
    await narrow(false);
    await app.key('Enter');
    await notice('/Undone · 1 file restored · 1 removed/');
    check('only the files: they are as they were before that message, the conversation stays', read('cart.js') === 'const total = 0;\n' && read('ship.js') === null && (await messages()).length === 2, [read('cart.js'), read('ship.js')]);
    await app.waitFor(`[...document.querySelectorAll('.turn-changes')].every((c) => c.querySelector('.undo').hidden && !c.querySelector('.undone').hidden)`, 5000, 'the cards to say Undone').catch(() => undefined);
    check('both cards say Undone', await ev(`(() => { const c = [...document.querySelectorAll('.turn-changes')]; return c.length === 2 && c.every((e) => !e.querySelector('.undone').hidden && e.querySelector('.undo').hidden); })()`));
    await app.screenshotThemes(path.join(shots, '6-files-back'));

    // ---- both, as the button of a message does it ----
    await turn('Write it again', { 'cart.js': 'const total = 1;\n' });
    await ev(`[...document.querySelectorAll('.msg.user .msg-rewind')][1].click()`);
    await asked();
    a = await question();
    check('the button of a message asks the same', a.quote === 'Name the shipping' && a.chosen === 'both' && q(a.files) === q(['cart.js']), a);
    await new Promise((r) => setTimeout(r, 600)); // (as long as it takes to read it: an Enter before that is no answer)
    await app.key('Enter');
    await notice('/Rewound · 1 file restored/');
    check('both: the files and the conversation', read('cart.js') === 'const total = 0;\n' && q(await messages()) === q(['Add up the cart']) && (await ev(`document.querySelector('#input').value`)) === 'Name the shipping', await messages());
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
