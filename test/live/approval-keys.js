// Live check of which keys may answer a waiting card in the real window, with the mock model scripted to call bash and
// ask_user. A message typed while a card waits answers nothing, whatever its first letter (a, p, s, a digit); ⌘↵ and Esc
// answer from the chat bar, and with words in it the line above says that Esc denies with them: they go to the agent; ↓ and Tab move the focus onto the card, where A, P, the arrows and ⌄ choose the wider
// scopes. A card behind a page (Scheduled tasks) or a dialog (New task) takes no key at all, and one scrolled out of
// view is shown first. The same for the question card. A card that just came takes no yes by key, nor does a held key:
// one ⌘↵ too many answers no card the user has not seen, and sends no half-written message.
// Run: npm run build && node test/live/approval-keys.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, match, cardSeen } = require('./rig.js');
const { askUserReply } = require('../support/mock-model.js');

const { check, done } = checker();
const LIB = { question: 'Which chart library?', header: 'Library', options: [{ label: 'Chart.js', description: 'Small' }, { label: 'D3', description: 'Anything' }], multiSelect: false };

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-approval-keys-'));
  fs.mkdirSync(shots, { recursive: true });
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-approval-keys-project-')));
  const app = await launch({ mode: 'ask', mock: true, project, size: { width: 1100, height: 760 } });
  const { replies, requests } = app.mock.state;
  const made = (f) => fs.existsSync(path.join(project, f));
  const CARD = '.approval.prompt-card';
  const seen = () => app.exists(CARD);
  const input = () => app.evaluate(`document.querySelector('#input').value`);
  const focused = (sel) => app.evaluate(`Boolean(document.activeElement?.closest(${JSON.stringify(sel)}))`);
  const lastTool = () => requests.flatMap((r) => r.payload.messages ?? []).filter((m) => m.role === 'tool').pop()?.content;
  let n = 0;
  /** Has the model ask to run `touch <file>`, and waits for its card with the focus in the chat bar */
  async function card(file, program = 'touch') {
    replies.push({ content: '', toolCalls: [{ id: `k${++n}`, name: 'bash', args: { command: `${program} ${file}` } }] });
    replies.push({ content: `Over ${n}.`, when: match.afterTool() });
    await app.send(`Make ${file}.`);
    await app.waitFor(`Boolean(document.querySelector('${CARD} .btn.allow'))`, 20_000, 'the card');
    await app.evaluate(`document.querySelector('#input').focus()`);
    await cardSeen();
  }
  const type = async (text) => {
    for (const c of text) await app.key(c);
  };
  const settle = async () => {
    await app.waitIdle(30_000);
    await app.fill('#input', '');
  };
  try {
    if (await app.evaluate(`!document.querySelector('.shell').classList.contains('pane-hidden')`)) await app.click('#pane-toggle');

    // ---------- 1. A message typed while the card waits answers nothing ----------
    for (const [i, text] of ['also add a test', 'please use yarn', 'so do not publish it', '1 more thing'].entries()) {
      await card(`t${i}.txt`);
      await type(text);
      await sleep(150);
      check(`typing "${text}" writes it whole in the chat bar and answers nothing`, (await input()) === text && (await seen()) && !made(`t${i}.txt`), { input: await input(), card: await seen(), ran: made(`t${i}.txt`) });
      const keys = await app.evaluate(`[...document.querySelector('#status-hint').children].map((e) => e.textContent).join(' ')`);
      check('… the line above says what Esc does with it', keys === '⌘↵ allow esc deny with these words', keys);
      if (!i) await app.screenshotThemes(path.join(shots, 'card-with-words'));
      await app.key('Escape');
      await app.waitIdle(30_000);
      const after = requests.at(-1).payload.messages;
      const no = after.findLastIndex((m) => m.role === 'tool');
      check('… Esc denies it from there, and the agent reads the words right after the refusal', !made(`t${i}.txt`) && /denied/i.test(after[no].content) && after.slice(no + 1).some((m) => m.role === 'user' && JSON.stringify(m.content).includes(text)), after.slice(no).map((m) => JSON.stringify(m.content).slice(0, 120)));
      check('… and the keys of that card are gone from the line', !(await app.evaluate(`document.querySelector('#status-hint').classList.contains('words')`)));
      check('… which are in the conversation, and no longer in the chat bar', (await input()) === '' && (await app.evaluate(`[...document.querySelectorAll('.msg.user')].some((e) => e.innerText.includes(${JSON.stringify(text)}))`)), await input());
      await settle();
    }
    await card('empty.txt');
    const plain = await app.evaluate(`[...document.querySelector('#status-hint').children].map((e) => e.textContent).join(' ')`);
    check('with nothing typed the line is what it was', plain === '⌘↵ allow esc deny', plain);
    await type('keep me');
    await app.evaluate(`document.querySelector('${CARD} .deny').click()`);
    await app.waitIdle(30_000);
    check('the Deny button only denies: what is typed stays', !made('empty.txt') && (await input()) === 'keep me', await input());
    await settle();
    const rules = await app.evaluate(`oc.rules.list()`);
    check('no rule was saved', JSON.stringify(rules).includes('touch') === false, rules);

    // ---------- 2. ↓ moves the focus onto the card, where the keys and arrows choose ----------
    await card('once.txt');
    await app.key('ArrowDown');
    check('↓ in the empty chat bar moves the focus onto Allow once', await focused(`${CARD} .btn.allow`));
    await app.screenshot(path.join(shots, 'card-focused.png'));
    await app.key('ArrowRight');
    check('→ goes to the ⌄', await focused(`${CARD} .btn.more`));
    await app.key('ArrowDown');
    await app.waitFor(`document.querySelectorAll('.scope-menu .pop-item').length === 2`, 3000, 'the scopes');
    check('↓ opens the wider answers', true);
    await app.key('ArrowDown');
    await app.key('Enter');
    await app.waitIdle(30_000);
    const decision = await app.evaluate(`[...document.querySelectorAll('.tool .tool-decision')].pop()?.textContent`);
    check('↓ and ↵ choose the first: allowed for the session', made('once.txt') && /for this session/.test(decision ?? ''), decision);
    check('the chat bar has the focus again', await focused('#input'));

    await card('dir-a', 'mkdir');
    await app.key('Tab');
    check('Tab moves onto the card too', await focused(`${CARD} .btn.allow`));
    await app.key('p');
    await settle();
    const saved = JSON.stringify(await app.evaluate(`oc.rules.list()`));
    check('P on the card allows it in this project and saves the rule', made('dir-a') && saved.includes('mkdir'), saved);
    const ruleLine = () => app.evaluate(`(() => { const l = document.querySelector('#messages > .rule-saved'); return l && { text: l.innerText.replace(/\\s+/g, ' ').trim(), seen: l.checkVisibility(), under: l.previousElementSibling.className }; })()`);
    const said = await ruleLine();
    check('a line under the call says what was saved, also when the turn is over', said?.text === 'Always allowed mkdir in this project. Undo' && said.seen && /tool/.test(said.under), said);
    await app.screenshotThemes(path.join(shots, 'rule-saved'));
    await app.evaluate(`document.documentElement.dataset.theme = 'light'`);
    await app.click('.rule-saved .btn');
    await app.waitFor(`document.querySelector('.rule-saved').innerText.trim() === 'Undone. The next one asks again.'`, 3000, 'the rule to be taken back').catch(() => {});
    const gone = JSON.stringify(await app.evaluate(`oc.rules.list()`));
    check('Undo takes the rule back, and says so', !gone.includes('mkdir') && !(await app.exists('.rule-saved .btn')), { gone, line: await ruleLine() });
    await card('dir-b', 'mkdir');
    check('…and the next one asks again', true);
    await app.approve('deny');
    await settle();

    // ---------- 3. ⌘↵ from the chat bar, with text in it ----------
    await card('meta.txt', 'cp /dev/null');
    await type('half a thou');
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    check('⌘↵ allows once from the chat bar, and the text stays', made('meta.txt') && (await input()) === 'half a thou', await input());
    await app.fill('#input', '');

    // ---------- One signal while it waits: a still mark with the card's keys, and the turn's clock stands still ----------
    await card('clock.txt', 'cp /dev/null');
    const line = () => app.evaluate(`({
      text: document.querySelector('#status-text').textContent,
      hint: [...document.querySelector('#status-hint').children].map((e) => e.textContent).join(' '),
      shown: ['.spinner', '.status-time', '#stop-btn', '.status-dot'].filter((s) => document.querySelector('#status-line ' + s).checkVisibility()),
      head: [...document.querySelectorAll('.turn-head.live')].map((h) => h.innerText.trim()).join(),
    })`);
    const first = await line();
    check('the status line: a still mark, "Waiting for you" and the card\'s keys', first.text === 'Waiting for you' && first.hint === '⌘↵ allow esc deny' && first.shown.join() === '.status-dot', first);
    for (const theme of ['light', 'dark']) {
      await app.setTheme(theme);
      await app.settle();
      await app.screenshot(path.join(shots, `waiting-${theme}.png`));
    }
    await app.setTheme('light');
    await sleep(2200);
    const later = await line();
    check('the turn\'s clock stands still meanwhile', /^Working for \d+s$/.test(first.head) && later.head === first.head, { first: first.head, later: later.head });
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    const worked = await app.evaluate(`[...document.querySelectorAll('.turn-head')].pop().querySelector('.turn-head-time').textContent`);
    check('and the time it worked leaves the wait out', parseInt(worked, 10) <= parseInt(first.head.replace(/\D+/, ''), 10) + 1, { worked, before: first.head });

    // ---------- A card in a session out of sight: the sidebar's own group for it ----------
    await card('aside.txt', 'cp /dev/null');
    const waits = await app.evaluate(`document.querySelector('.session-item.active').dataset.id`);
    await app.click('#new-session-btn');
    const groups = () => app.evaluate(`[...document.querySelectorAll('#session-list .session-group')].map((g) => g.innerText.trim())`);
    await app.waitFor(`document.querySelector('#session-list .session-group')?.innerText.trim() === 'Waiting for you'`, 5000, 'the group').catch(() => undefined);
    const mark = await app.evaluate(`Boolean(document.querySelector('#session-list > .session-group + .session-item[data-id="${waits}"] .status-dot.attention'))`);
    check('out of sight the session is on top under "Waiting for you", with the amber dot', mark && (await groups())[0] === 'Waiting for you', await groups());
    await app.screenshot(path.join(shots, 'waiting-group.png'));
    await app.click(`.session-item[data-id="${waits}"]`);
    await app.waitFor(`Boolean(document.querySelector('.approval:not(.done)'))`, 5000, 'its card');
    await cardSeen();
    check('… and back in its place once it is on screen', !(await groups()).includes('Waiting for you'), await groups());
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);

    // ---------- 4. Behind a page or a dialog the card takes no key ----------
    await card('hidden.txt', 'cp /dev/null');
    await app.evaluate(`document.querySelector('#scheduled-row').click()`);
    await app.waitFor(`document.querySelector('.shell').classList.contains('page-open')`, 5000, 'the page');
    await app.evaluate(`document.activeElement?.blur()`);
    for (const [k, mods] of [['p'], ['a'], ['ArrowDown'], ['Escape'], ['Enter', { meta: true }]]) await app.key(k, mods);
    await sleep(300);
    check('on Scheduled tasks no key answers the card behind it', !made('hidden.txt') && (await seen()), { ran: made('hidden.txt'), card: await seen() });
    await app.evaluate(`[...document.querySelectorAll('button')].find((b) => /New task/.test(b.innerText) && b.offsetParent).click()`);
    await sleep(300);
    if (!(await app.exists('#task-dialog[open]'))) await app.evaluate(`[...document.querySelectorAll('[role^="menuitem"]')].find((e) => /New task/.test(e.innerText))?.click()`);
    await app.waitFor(`Boolean(document.querySelector('#task-dialog[open]'))`, 5000, 'the New task dialog');
    await app.evaluate(`document.querySelector('#task-prompt').focus()`);
    await app.key('Enter', { meta: true });
    await sleep(300);
    check('⌘↵ in the New task dialog does not answer it either', !made('hidden.txt') && (await seen()));
    await app.evaluate(`document.querySelector('#task-dialog').close()`);
    await app.click('.session-item');
    await app.waitFor(`!document.querySelector('.shell').classList.contains('page-open')`, 5000, 'the session');
    await app.evaluate(`document.querySelector('#input').focus()`);
    await cardSeen();
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    check('back in the session ⌘↵ allows it', made('hidden.txt'));

    // ---------- 5. Scrolled out of view: the first press shows it ----------
    replies.push({ content: Array.from({ length: 80 }, (_, i) => `Line ${i}`).join('\n\n') });
    await app.send('Say a lot.');
    await app.waitIdle(30_000);
    await card('far.txt', 'cp /dev/null');
    await app.evaluate(`document.querySelector('#messages').scrollTop = 0`);
    await sleep(200);
    const inView = () => app.evaluate(`(() => { const r = document.querySelector('${CARD}').getBoundingClientRect(), b = document.querySelector('#messages').getBoundingClientRect(); return r.bottom <= b.bottom + 1 && r.top < b.bottom; })()`);
    const before = await inView();
    await app.key('Enter', { meta: true });
    await sleep(300);
    check('⌘↵ with the card scrolled out of view only shows it', !before && (await inView()) && !made('far.txt'), { before, after: await inView(), ran: made('far.txt') });
    await cardSeen();
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    check('… and the next one allows it', made('far.txt'));

    // ---------- 6. The question card ----------
    replies.push(askUserReply([LIB]));
    replies.push({ content: 'Fine.', when: match.afterTool() });
    await app.send('Ask me.');
    await app.waitFor(`Boolean(document.querySelector('.question-card'))`, 20_000, 'the question');
    await sleep(100);
    check('a question leaves the focus in the chat bar', await focused('#input'));
    await type('2 things first');
    const picked = () => app.evaluate(`document.querySelectorAll('.question-card .q-option[aria-checked="true"]').length`);
    check('a digit typed there is text, not an answer', (await input()) === '2 things first' && (await picked()) === 0, await input());
    await app.evaluate(`document.querySelector('#scheduled-row').click()`);
    await app.waitFor(`document.querySelector('.shell').classList.contains('page-open')`, 5000, 'the page');
    await app.evaluate(`document.activeElement?.blur()`);
    await app.key('1');
    await app.key('Escape');
    await sleep(200);
    check('behind a page neither a digit nor Esc answers it', (await app.exists('.question-card')) && (await picked()) === 0);
    await app.click('.session-item');
    await app.waitFor(`!document.querySelector('.shell').classList.contains('page-open')`, 5000, 'the session');
    await app.evaluate(`document.querySelector('#input').focus()`);
    await app.key('Tab');
    check('Tab moves onto the first answer', await focused('.question-card .q-option'));
    await cardSeen();
    await app.key('2');
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    check('there 2 picks and ⌘↵ sends it', /D3/.test(lastTool() ?? ''), lastTool());
    // ---------- 7. One press too many ----------
    await app.fill('#input', '');
    const keep = (f) => fs.writeFileSync(path.join(project, f), 'precious\n');
    /** Two calls in one reply, the second one removing `file`: once the first card can be answered */
    async function two(file) {
      keep(file);
      replies.push({ content: '', toolCalls: [{ id: `w${++n}`, name: 'bash', args: { command: `cp /dev/null first-${file}` } }, { id: `w${++n}`, name: 'bash', args: { command: `rm ${file}` } }] });
      replies.push({ content: `Over ${n}.`, when: match.afterTool() });
      await app.send(`Tidy up ${file}.`);
      await app.waitFor(`/first-${file}/.test(document.querySelector('${CARD}')?.innerText ?? '')`, 20_000, 'the first card');
      await app.evaluate(`document.querySelector('#input').focus()`);
      await cardSeen();
    }
    const cardText = () => app.evaluate(`document.querySelector('${CARD}')?.innerText ?? ''`);
    const down = (autoRepeat) => app.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 4, autoRepeat });
    const up = () => app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 4 });

    await two('keep-1.txt');
    await type('half a mess');
    await app.key('Enter', { meta: true });
    await sleep(150);
    await app.key('Enter', { meta: true });
    await sleep(500);
    check('two quick presses answer the first card only', made('first-keep-1.txt') && made('keep-1.txt') && /rm keep-1/.test(await cardText()), { kept: made('keep-1.txt'), card: await cardText() });
    check('… and leave the message in the chat bar unsent', (await input()) === 'half a mess', await input());
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    check('… once it was in view the second one can be allowed', !made('keep-1.txt'));
    await app.fill('#input', '');

    await two('keep-2.txt');
    await type('half a mess');
    await down(false);
    await sleep(500);
    for (let i = 0; i < 20; i++) {
      await down(true);
      await sleep(80);
    }
    await up();
    await sleep(300);
    check('a held key answers the first card only', made('first-keep-2.txt') && made('keep-2.txt') && /rm keep-2/.test(await cardText()), { kept: made('keep-2.txt'), card: await cardText() });
    check('… and sends nothing', (await input()) === 'half a mess', await input());
    await app.key('Escape');
    await app.waitIdle(30_000);
    await app.fill('#input', '');

    // The press that was to send a message, as a card comes up
    replies.push({ content: '', delayMs: 1500, toolCalls: [{ id: `k${++n}`, name: 'bash', args: { command: 'cp /dev/null just-then.txt' } }] });
    replies.push({ content: `Over ${n}.`, when: match.afterTool() });
    await app.send('Take your time.');
    await type('use yarn');
    await app.waitFor(`Boolean(document.querySelector('${CARD}'))`, 20_000, 'the card');
    await app.key('Enter', { meta: true });
    await sleep(700);
    check('⌘↵ to send a message as a card comes up sends it, and answers nothing', !made('just-then.txt') && (await seen()) && (await input()) === '' && (await app.evaluate(`document.body.innerText.includes('use yarn')`)), { ran: made('just-then.txt'), input: await input() });
    replies.push({ content: 'Yarn it is.' });
    await app.key('Escape');
    await app.waitIdle(30_000);

    // The question card takes the focus from nowhere, and still no key that was meant for something else (it comes a
    // moment later, so that nothing has the focus by then)
    replies.push({ ...askUserReply([LIB]), delayMs: 600 });
    replies.push({ content: 'Fine.', when: match.afterTool() });
    await app.send('Ask me again.');
    await app.evaluate(`document.activeElement?.blur()`);
    await app.waitFor(`Boolean(document.querySelector('.question-card'))`, 20_000, 'the question');
    await app.key('1');
    await app.key('Enter', { meta: true });
    await sleep(200);
    check('a question that just came takes no answer by key', (await app.exists('.question-card')) && (await picked()) === 0, await picked());
    await cardSeen();
    await app.key('1');
    await app.key('Enter', { meta: true });
    await app.waitIdle(30_000);
    check('… and a moment later it does', /Chart\.js/.test(lastTool() ?? ''), lastTool());
    // ---------- 8. A plan: ⌘↵ as on every card, and Enter in an empty chat bar does nothing ----------
    await app.evaluate(`oc.rpc('sessions.setMode', document.querySelector('.session-item.active').dataset.id, 'plan')`);
    replies.push({ content: '', toolCalls: [{ id: 'plan-1', name: 'submit_plan', args: { title: 'Cache it', markdown: '1. Use a Map.' } }] });
    await app.send('Plan it.');
    await app.waitFor(`Boolean(document.querySelector('#plan-build'))`, 20_000, 'the plan');
    await app.evaluate(`document.querySelector('#input').focus()`);
    await app.key('Enter', { meta: true });
    await cardSeen();
    const plan = () => app.evaluate(`document.querySelector('.plan-card').dataset.status`);
    check('a plan that just came takes no yes by key', (await plan()) === 'proposed', await plan());
    await app.key('Enter');
    await sleep(300);
    check('Enter in the empty chat bar does not build a plan', (await plan()) === 'proposed', await plan());
    const says = await app.evaluate(`[document.querySelector('#plan-build').innerText.replace(/\\s+/g, ''), document.querySelector('#input').placeholder]`);
    check('the button and the chat bar name ⌘↵', says[0] === 'Buildit⌘↵' && says[1] === 'Say what to change, or press ⌘↵ to build', says);
    await app.waitFor(`document.querySelector('#status-hint').checkVisibility()`, 5000, 'the keys').catch(() => undefined);
    const hint = await app.evaluate(`[...document.querySelector('#status-hint').children].map((e) => e.textContent).join(' ')`);
    check('… and so does the status line', hint === '⌘↵ build esc keep planning', hint);
    await app.screenshotThemes(path.join(shots, 'plan'));
    replies.push({ content: 'Built with a Map.' });
    await app.click('#plan-edit');
    await app.fill('.plan-card textarea', '1. Use a WeakMap.');
    await app.key('Enter');
    check('in the field of a plan that is changed Enter is a line', (await plan()) === 'proposed');
    await app.key('Enter', { meta: true });
    await app.waitFor(`document.querySelector('#messages').innerText.includes('Built with a Map.')`, 20_000, 'the build').catch(() => undefined);
    check('⌘↵ builds it, from that field too', (await plan()) === 'approved' && /WeakMap/.test(await app.evaluate(`document.querySelector('.plan-card').innerText`)), await plan());
    check('… and the chat bar has the focus after it', (await app.evaluate(`document.activeElement.id`)) === 'input', await app.evaluate(`document.activeElement.id || document.activeElement.tagName`));
    const errors = app.errors();
    check('no renderer errors', errors.length === 0, errors.slice(0, 3));
    console.log(`screenshots: ${shots}`);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('LIVE TEST CRASHED', err);
  process.exit(1);
});
