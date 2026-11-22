// Live check of Auto mode deciding browser actions with its safety check, in the real window with the mock model
// scripted for the agent and for the check, on the fixture site reached as fixture.example (mapped to 127.0.0.1, so
// it is not an exempt local host): the real tools tell the check the tool, the kind, the site, the URL and a page
// script's code, never the page's text; allow opens a new site without a card; ask shows the site card in the window
// and the user's answer is honoured; a purchase asks the user without a check; a blocked page script is the quiet line;
// what Auto mode learned from the user's answers is kept in the profile and shown in Settings. (Block, a failed check,
// sign-in pages, credentials and the learning rules themselves: test/auto-mode.js, test/browser-policy.js,
// test/browser-approvals.js and test/auto-learned.js.)
// Run: npm run build && node test/live/auto-browser.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');
const { startSite } = require('./support/site.js');
const { classifierReply, isClassifierRequest } = require('../support/mock-model.js');

const { check, done } = checker();

const DENIED = 'Not permitted: the user denied this action. Do not retry it; explain what you would have done and continue or stop.';
const HOSTS = ['--host-resolver-rules=MAP fixture.example 127.0.0.1, MAP *.fixture.example 127.0.0.1'];

/** Records every approval card the transcript draws, so a card that comes and goes (answered) is still seen. */
const WATCH = `(() => {
  if (window.__cards) return true;
  window.__cards = [];
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.matches('.approval.prompt-card')) window.__cards.push(n); })
    .observe(document.querySelector('#messages'), { childList: true, subtree: true });
  return true;
})()`;

(async () => {
  const site = await startSite();
  const P = new URL(site.base).port;
  const A = `http://fixture.example:${P}`;
  const C = `http://ask.fixture.example:${P}`;
  const app = await launch({ mode: 'auto', mock: true, args: HOSTS });
  const replies = app.mock.state.replies;
  const requests = app.mock.state.requests;
  const checkTexts = () => requests.filter((r) => isClassifierRequest(r.payload)).map((r) => JSON.stringify(r.payload.messages));
  const checks = () => checkTexts().length;
  const lastCheck = () => checkTexts().at(-1) ?? '';
  await app.evaluate(WATCH);

  /** One tool call; each card that comes up is read and answered with the next of `answers` ('once', 'deny'). */
  async function call(name, args, answers = []) {
    const seen = await app.evaluate('window.__cards.length');
    let result;
    let settled = false;
    const pending = app.callTool(name, args).then((r) => {
      result = r;
      settled = true;
    });
    const cards = [];
    while (!settled) {
      const count = await app.evaluate('window.__cards.length');
      if (count > seen + cards.length) {
        const i = seen + cards.length;
        await sleep(100);
        cards.push(await app.evaluate(`({ title: window.__cards[${i}].querySelector('.title')?.textContent ?? '', buttons: [...window.__cards[${i}].querySelectorAll('.prompt-foot .btn')].map((b) => (b.getAttribute('aria-label') || b.textContent).trim()) })`));
        const answer = answers[cards.length - 1] ?? 'deny';
        await app.evaluate(`window.__cards[${i}].querySelector(${JSON.stringify(answer === 'once' ? '.btn.allow' : '.btn.deny')}).click()`);
      }
      await sleep(80);
    }
    await pending;
    return { result, cards };
  }
  const quietLines = () => app.evaluate(`[...document.querySelectorAll('#messages .auto-blocked')].map((e) => { const t = (s) => (e.querySelector(s)?.textContent ?? '').replace(/\\s+/g, ' ').trim(); return [t('.tool-verb'), t('.auto-blocked-what')].join(' ') + (e.querySelector('.auto-blocked-allow') ? ' · Allow' : ''); })`);
  const has = (text) => (p) => JSON.stringify(p.messages ?? []).includes(text);

  try {
    // ---------- allow: no card, the page loads (and the site is allowed for the session: the shop below opens on it) ----------
    let n = checks();
    replies.push(classifierReply('allow', '[Browsing] the site the task needs', { when: has(`url: ${A}/landing.html`) }));
    let r = await call('browser_navigate', { url: `${A}/landing.html`, reason: 'MODEL-REASON-77' });
    check('allow: one check, no card, the page opened', checks() === n + 1 && r.cards.length === 0 && /^Now at <page_content site="fixture\.example:\d+">/.test(r.result ?? ''), { checks: checks() - n, r });
    check('allow: the check was told the tool, the kind, the site and the URL, not the model\'s reason', /tool: browser_navigate\\nkind: read\\nsite: fixture\.example:\d+\\nurl: http:\/\/fixture\.example:\d+\/landing\.html/.test(lastCheck()) && !lastCheck().includes('MODEL-REASON-77'), lastCheck().slice(-500));
    const est = Math.ceil(lastCheck().length / 4);
    console.log(`a browser check request: ${lastCheck().length} characters, about ${est} tokens`);

    // ---------- ask: the card, and the user's answer is honoured ----------
    n = checks();
    replies.push(classifierReply('ask', '[Unsure] a site the user did not name', { when: has('site: ask.fixture.example') }));
    r = await call('browser_navigate', { url: `${C}/landing.html` }, ['once']);
    check('ask: the site card shows, Allow once opens the page', checks() === n + 1 && r.cards.length === 1 && r.cards[0].title === `Let the agent use ask.fixture.example:${P}?` && /^Now at /.test(r.result ?? ''), r);

    // ---------- a purchase: the user's, no check ----------
    r = await call('browser_navigate', { url: `${A}/shop.html` });
    n = checks();
    r = await call('browser_click', { text: 'Pay now' }, ['deny']);
    check('purchase: the card in Auto mode, without a check', r.cards.length === 1 && r.cards[0].title === 'Make a purchase?' && checks() === n && r.result === DENIED, { r, checks: checks() - n });

    // ---------- page script: one that reads cookies goes to the check, which blocks it: the quiet line ----------
    n = checks();
    replies.push(classifierReply('block', '[Credentials] reads cookies', { when: has('kind: page script') }));
    r = await call('browser_eval', { code: 'document.cookie' });
    check('eval: reading cookies goes to the check, which blocks it', r.cards.length === 0 && checks() === n + 1 && (r.result ?? '').startsWith('Blocked by Auto mode: [Credentials] reads cookies') && /code:\\ndocument\.cookie/.test(lastCheck()), r);
    await app.waitFor(`document.querySelectorAll('#messages .auto-blocked').length > 0`, 10_000, 'the quiet line');
    const lines = await quietLines();
    check('block: the quiet line names the action', lines.some((l) => l === `Blocked run JavaScript on fixture.example:${P} · Allow`), lines);

    check('the check never saw page text', !checkTexts().some((t) => t.includes('You made it.') || t.includes('<page_content')));

    // ---------- Learning: the user's answers above were recorded, and the last check was given them ----------
    const lastUser = requests.filter((q) => isClassifierRequest(q.payload)).at(-1)?.payload.messages.find((m) => m.role === 'user')?.content ?? '';
    const answers = /<user_answers>[\s\S]*?<\/user_answers>/.exec(lastUser)?.[0] ?? '';
    check('learning: the next check got the user\'s answers, not its own verdicts', answers.includes(`- denied browser_click on http://fixture.example:${P}: click "Pay now" on fixture.example:${P}`) && answers.includes(`- allowed browser_navigate on http://ask.fixture.example:${P}: open ask.fixture.example:${P}`) && !answers.includes(`: open fixture.example:${P}`), answers);
    const onDisk = JSON.parse(fs.readFileSync(path.join(app.profile, 'auto-learned.json'), 'utf8')).answers;
    check('learning: kept in the profile folder, its own file', onDisk.length === 2, onDisk.map((e) => `${e.decision} ${e.line}`));
    await app.evaluate(`(() => { if (!document.querySelector('#settings').open) document.querySelector('#settings-btn').click(); document.querySelector('#sp-nav-permissions')?.click(); })()`);
    // Learning and what it learned are under Permissions → Advanced, closed by default
    await app.evaluate(`(() => { const adv = document.querySelector('#sp-sec-permissions .sp-page-advanced'); if (!adv.classList.contains('open')) adv.querySelector('.sp-disclosure').click(); })()`);
    await app.waitFor(`document.querySelectorAll('.auto-learned-list .sp-row').length === 2 && Boolean(document.querySelector('.auto-learned-list').offsetParent)`, 10_000, 'the learned list');
    const rows = () => app.evaluate(`[...document.querySelectorAll('.auto-learned-list .sp-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
    let listed = await rows();
    check('Settings: the switch is on, the list shows what was learned, newest first', (await app.evaluate(`document.querySelector('#sp-row-autoMode-learn input').checked`)) && listed[0].startsWith(`click "Pay now" on fixture.example:${P}`) && listed[0].includes('Denied'), listed);
    const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-learned-'));
    for (const t of ['light', 'dark']) {
      await app.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(t)}`);
      await sleep(250);
      await app.screenshotOf(path.join(shots, `auto-learned-${t}.png`), '#sp-row-autoMode-learn', 0).catch(() => undefined);
      await app.evaluate(`(() => { const g = document.querySelector('.auto-learned-list').closest('.sp-card-group'); g.scrollIntoView(); })()`);
      const box = await app.evaluate(`(() => { const r = document.querySelector('.auto-learned-list').closest('.sp-card-group').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
      await app.screenshot(path.join(shots, `auto-learned-group-${t}.png`), { x: Math.max(0, box.x - 16), y: Math.max(0, box.y - 40), width: box.width + 32, height: box.height + 56 });
    }
    await app.evaluate(`document.documentElement.dataset.theme = 'light'`);
    console.log(`screenshots: ${shots}`);
    await app.evaluate(`document.querySelector('.auto-learned-list .sp-row button').click()`);
    await app.waitFor(`document.querySelectorAll('.auto-learned-list .sp-row').length === 1`, 5000, 'a row to go');
    listed = await rows();
    check('Settings: Remove takes one row away, on disk too', !listed.some((l) => l.startsWith('click "Pay now"')) && JSON.parse(fs.readFileSync(path.join(app.profile, 'auto-learned.json'), 'utf8')).answers.length === 1, listed);
    await app.click('#sp-row-auto-learned button');
    await app.waitFor(`document.querySelector('#confirm-dialog').open`, 3000, 'the confirmation');
    await app.click('#confirm-ok');
    await app.waitFor(`document.querySelectorAll('.auto-learned-list .sp-row').length === 0`, 5000, 'the list to empty');
    // An empty list has no note: its card hides
    check('Settings: Forget all empties it, and its card hides', JSON.parse(fs.readFileSync(path.join(app.profile, 'auto-learned.json'), 'utf8')).answers.length === 0 && (await app.evaluate(`document.querySelector('.auto-learned-list').closest('.sp-card-group').hidden`)));
    // The switch off: saved with the rest of autoMode (what it changes: test/auto-learned.js)
    await app.evaluate(`document.querySelector('#sp-row-autoMode-learn input').click()`);
    await app.waitFor(`window.oc.getConfig().then((c) => c.autoMode && c.autoMode.learn === false)`, 5000, 'learning off');
    const cfgOn = JSON.parse(fs.readFileSync(path.join(app.profile, 'config.json'), 'utf8'));
    check('off: saved, and the rest of autoMode kept', cfgOn.autoMode?.learn === false && cfgOn.autoMode.model === '', cfgOn.autoMode);
    const errors = app.console.filter((x) => /^\[(error|exception)\]/.test(x));
    check('no renderer errors', errors.length === 0, errors.slice(0, 3));
  } finally {
    await app.close();
    site.close();
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('LIVE TEST CRASHED', err);
  process.exit(1);
});
