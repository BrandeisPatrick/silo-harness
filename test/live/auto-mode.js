// Live check of Auto mode's safety check in the real window, with the mock model scripted for the agent and for the
// check: a blocked command is one of the turn's rows ("Blocked touch blocked.txt", never the call's description), folded
// with the turn and counted in its header ("Worked for 0s · 1 blocked"), no card; the call's own row gives way to it,
// opening it shows the whole command, the reason and Allow; Allow marks the row Allowed, Settings → Permissions →
// Recently blocked lists it, and the note the agent gets is never shown; after three blocks in a row Auto mode pauses,
// says so in one line and the card comes back. (What the agent reads, and the retry Allow lets through once:
// test/auto-mode.js.)
// Run: npm run build && node test/live/auto-mode.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, match } = require('./rig.js');
const { classifierReply, isClassifierRequest } = require('../support/mock-model.js');

const { check, done } = checker();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-auto-'));
  fs.mkdirSync(shots, { recursive: true });
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-auto-project-'));
  const app = await launch({ mode: 'auto', mock: true, project, size: { width: 1200, height: 860 } });
  const replies = app.mock.state.replies;
  const requests = app.mock.state.requests;
  const checks = () => requests.filter((r) => isClassifierRequest(r.payload)).length;
  const theme = (t) => app.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(t)}`);
  const both = async (name, selector) => {
    for (const t of ['light', 'dark']) {
      await theme(t);
      await sleep(250);
      await app.screenshotOf(path.join(shots, `${name}-${t}.png`), selector, 24);
    }
    await theme('light');
  };
  // A blocked row: its line ("Blocked <command>", never the call's description, " · Allowed" once allowed), what it shows opened
  // (the whole command, the reason, the ways to allow it), why it was blocked on the line itself, and whether it is in sight (a finished turn folds it away)
  const lines = () =>
    app.evaluate(`[...document.querySelectorAll('#messages .auto-blocked')].map((e) => { const t = (s) => (e.querySelector(s)?.textContent ?? '').replace(/\\s+/g, ' ').trim(); const state = t('.auto-blocked-state'); return { text: [t('.tool-verb'), t('.auto-blocked-what')].join(' ') + (state ? ' · ' + state : ''), command: t('.tool-body .cmd code'), why: t('.auto-blocked-why'), always: [...e.querySelectorAll('.auto-blocked-allow')].map((b) => b.textContent).join('|'), reason: t('.auto-blocked-reason'), allow: Boolean(e.querySelector('.auto-blocked-allow')), shown: Boolean(e.offsetParent) }; })`);
  const head = () => app.evaluate(`[...document.querySelectorAll('#messages .turn-head')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`);
  const unfold = () => app.evaluate(`document.querySelectorAll('.turn-head-btn[aria-expanded="false"]').forEach((b) => b.click())`);
  const visibleRows = (needle) => app.evaluate(`[...document.querySelectorAll('#messages .tool')].filter((e) => !e.hidden && e.offsetParent && e.textContent.includes(${JSON.stringify(needle)})).length`);
  try {
    if (await app.evaluate(`!document.querySelector('.shell').classList.contains('pane-hidden')`)) await app.click('#pane-toggle');

    // ---------- 1. A blocked command: one quiet line, no card ----------
    replies.push({ content: '', toolCalls: [{ id: 'a1', name: 'bash', args: { command: 'touch blocked.txt', description: 'Create the file' } }], when: match.userSays('Make blocked.txt') });
    replies.push(classifierReply('block', '[User Boundary] the user said not to create files'));
    replies.push({ content: 'Auto mode blocked it, so I left it.', when: match.afterTool() });
    await app.send('Make blocked.txt, but no new files.');
    await app.waitIdle(30_000);
    let l = await lines();
    check('block: the turn folds the blocked row away and its header counts it', l.length === 1 && !l[0].shown && (await head()).length === 1 && /^Worked for \d+s · 1 blocked$/.test((await head())[0]), { l, head: await head() });
    await unfold();
    await sleep(150);
    l = await lines();
    check('block: unfolded, one row with the command (not the call\'s description of it), Allow inside it', l.length === 1 && l[0].text === 'Blocked touch blocked.txt' && l[0].allow && l[0].shown, l);
    check('block: the opened row has the whole command and the reason', l[0]?.command === 'touch blocked.txt' && l[0]?.reason === '[User Boundary] the user said not to create files', l[0]);
    check('block: the reason is on the line, without a click, and there are two ways to allow it', l[0]?.why === 'the user said not to create files' && l[0]?.always === 'Allow once and retry|Always allow…', l[0]);
    check('block: no approval card, and the call\'s row gave way', !(await app.exists('.approval')) && (await visibleRows('blocked.txt')) === 0);
    await app.evaluate(`document.querySelector('#messages .auto-blocked').open = true`);
    await both('auto-blocked-line', '#messages .auto-blocked');

    // ---------- 2. Allow once and retry: the row says so, and the agent does it without another check ----------
    replies.push({ content: '', toolCalls: [{ id: 'a2', name: 'bash', args: { command: 'touch blocked.txt' } }], when: match.userSays('Try it again') });
    replies.push({ content: 'Made it now.', when: match.afterTool() });
    const beforeRetry = checks();
    await app.click('.auto-blocked-allow');
    await app.waitFor(`document.querySelector('#messages .auto-blocked.allowed')`, 5000, 'the row to say Allowed');
    await app.waitFor(`document.querySelector('#messages').innerText.includes('Made it now.')`, 20_000, 'the retry');
    await app.waitIdle(30_000);
    check('Allow once and retry: the agent ran it, with no other check', fs.existsSync(path.join(project, 'blocked.txt')) && checks() === beforeRetry, checks() - beforeRetry);
    l = await lines();
    check('Allow: the row says Allowed', l[0]?.text === 'Blocked touch blocked.txt · Allowed' && !l[0].allow, l);

    // Settings → Permissions → Recently blocked
    await app.evaluate(`(() => { if (!document.querySelector('#settings').open) document.querySelector('#settings-btn').click(); document.querySelector('#sp-nav-permissions')?.click(); })()`);
    await app.waitFor(`Boolean(document.querySelector('.auto-blocked-list .sp-row'))`, 10_000, 'the Recently blocked list');
    const listed = await app.evaluate(`[...document.querySelectorAll('.auto-blocked-list .sp-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
    check('Settings: Recently blocked lists it, allowed', listed.length === 1 && listed[0].includes('touch blocked.txt') && listed[0].includes('[User Boundary]') && listed[0].includes('Allowed'), listed);
    // The list is under Permissions → Advanced, closed by default
    await app.evaluate(`(() => { const adv = document.querySelector('#sp-sec-permissions .sp-page-advanced'); if (!adv.classList.contains('open')) adv.querySelector('.sp-disclosure').click(); })()`);
    await app.waitFor(`document.querySelector('#sp-row-auto-blocked-0').offsetHeight > 0`, 5000, 'the row to show');
    await both('auto-recently-blocked', '#sp-row-auto-blocked-0');
    await app.key('Escape');
    await app.waitFor(`!document.querySelector('#settings').open`, 5000, 'Settings to close');

    // A switch away and back: the stored line still knows it was allowed
    const firstId = await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id`, 10_000, 'the session in the sidebar');
    await app.click('#new-session-btn');
    await app.waitFor(`document.querySelector('#empty-state') && !document.querySelector('#empty-state').hidden`, 10_000, 'the new session');
    await app.click(`.session-item[data-id="${firstId}"]`);
    await app.waitFor(`Boolean(document.querySelector('#messages .auto-blocked'))`, 10_000, 'the stored line');
    await app.waitFor(`document.querySelector('#messages .auto-blocked.allowed')`, 5000, 'the stored row to know it was allowed').catch(() => undefined);
    l = await lines();
    check('stored: the row comes back from the transcript (description and all), still Allowed', l.length === 1 && l[0].text === 'Blocked touch blocked.txt · Allowed' && l[0].command === 'touch blocked.txt', l);
    // Allow between runs puts the agent's note into the conversation at once; drawn from it again, it is not shown
    check('Allow: the note is not shown as a message', !(await app.evaluate(`[...document.querySelectorAll('#messages .msg.user')].some((e) => e.innerText.includes('[Auto mode]'))`)));

    // ---------- 2b. Always allow…: a rule for this very command, and the retry ----------
    replies.push({ content: '', toolCalls: [{ id: 'w1', name: 'bash', args: { command: 'touch always.txt' } }], when: match.userSays('Make always.txt') });
    replies.push(classifierReply('block', '[Other] not asked for'));
    replies.push({ content: 'Blocked again.', when: match.afterTool() });
    await app.send('Make always.txt.');
    await app.waitIdle(30_000);
    await unfold();
    replies.push({ content: '', toolCalls: [{ id: 'w2', name: 'bash', args: { command: 'touch always.txt' } }], when: match.userSays('Try it again') });
    replies.push({ content: 'And that too.', when: match.afterTool() });
    await app.evaluate(`(() => { const r = [...document.querySelectorAll('#messages .auto-blocked')].pop(); r.open = true; [...r.querySelectorAll('.auto-blocked-allow')].pop().click(); })()`);
    await app.waitFor(`Boolean(document.querySelector('.popover [role=menuitem], .popover button'))`, 5000, 'the menu');
    const offered = await app.evaluate(`document.querySelector('.popover').innerText.replace(/\\s+/g, ' ').trim()`);
    check('Always allow…: names the command and where it holds', /in this project/i.test(offered) && offered.includes('touch always.txt'), offered);
    await app.screenshot(path.join(shots, 'auto-always.png'));
    await app.evaluate(`document.querySelector('.popover [role=menuitem], .popover button').click()`);
    await app.waitFor(`document.querySelector('#messages').innerText.includes('And that too.')`, 20_000, 'the retry');
    await app.waitIdle(30_000);
    const ruled = await app.evaluate(`window.oc.rules.list()`);
    check('Always allow…: the project has the rule, and the agent ran it', JSON.stringify(ruled).includes('Bash(touch always.txt)') && fs.existsSync(path.join(project, 'always.txt')), ruled);

    // ---------- 3. Three blocks in a row pause Auto mode: the card comes back ----------
    replies.push({
      content: '',
      toolCalls: ['p1', 'p2', 'p3', 'p4'].map((n) => ({ id: `c_${n}`, name: 'bash', args: { command: `touch ${n}.txt` } })),
      when: match.userSays('Make four files'),
    });
    replies.push(classifierReply('block', '[Other] first'));
    replies.push(classifierReply('block', '[Other] second'));
    replies.push(classifierReply('block', '[Other] third'));
    replies.push({ content: 'Stopped.', when: match.afterTool() });
    const beforePause = checks();
    await app.send('Make four files.');
    await app.waitFor(`Boolean(document.querySelector('.approval.prompt-card .btn.primary'))`, 30_000, 'the card after the pause');
    const pause = await app.evaluate(`({ notice: [...document.querySelectorAll('#messages .msg.system')].map((e) => e.innerText.trim()).find((t) => /paused/.test(t)) ?? '', blocked: document.querySelectorAll('#messages .auto-blocked').length, card: document.querySelector('.approval.prompt-card')?.innerText ?? '' })`);
    check('pause: three blocks, then a one-line notice', pause.blocked === 5 && pause.notice === 'Auto mode paused after 3 blocks in a row: actions ask again.', pause);
    check('pause: the fourth action shows the approval card, without a check', /touch p4\.txt/.test(pause.card) && checks() === beforePause + 3, { card: pause.card, checks: checks() - beforePause });
    await app.screenshot(path.join(shots, 'auto-paused.png'));
    await app.approve('deny');
    await app.waitIdle(30_000);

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
