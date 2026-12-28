// Live check of a pull request card's failing checks, with the mock model and a fake GitHub CLI (SILO_HARNESS_GH): Fix
// reads the failed job's log into a file and sends the agent a message of the user's own that names it, with nothing of
// GitHub's in it; the agent can read the file; the card itself still opens the pull request. "Keep fixing until green"
// sends the first try at once, labelled, looks again by itself after the push, and stops when the checks are green; a
// stopped run switches it off; a card that is behind catches up. Screenshots light and dark.
// Run: npm run build && node test/live/pr-fixes.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();
const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
const PR = (n) => `https://github.com/acme/api/pull/${n}`;
const js = (v) => JSON.stringify(v);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-gh-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-fixes-')));
  /** The pull request as gh tells it: `failed` of six checks failed, on commit `head` */
  const pr = (n, failed, head, title) => {
    const names = ['build', 'test (22)', 'lint', 'types', 'e2e', 'docs'];
    const statusCheckRollup = names.map((name, i) => ({ __typename: 'CheckRun', name, workflowName: 'CI', status: 'COMPLETED', conclusion: i >= 1 && i <= failed ? 'FAILURE' : 'SUCCESS', startedAt: '2026-12-22T10:00:00Z', completedAt: '2026-12-22T10:02:00Z', detailsUrl: `https://github.com/acme/api/actions/runs/7/job/${70 + i}` }));
    fs.writeFileSync(path.join(dir, `pr-${n}.json`), js({ number: n, title, state: 'OPEN', isDraft: false, author: { login: 'ada' }, createdAt: new Date(Date.now() - 20 * 60_000).toISOString(), additions: 84, deletions: 12, changedFiles: 5, statusCheckRollup, reviewDecision: '', mergeable: 'MERGEABLE', headRefOid: head.repeat(40), headRefName: 'feat/rate-limit', isCrossRepository: false }));
  };
  const log = ['##[group]Run npm test', 'npm test', '##[endgroup]', '✗ a second client is limited by the first', '  expected 200, got 429', '##[error]Process completed with exit code 1.', 'Post job cleanup.'];
  fs.writeFileSync(path.join(dir, 'job.log'), `\uFEFF${log.map((l) => `2026-12-22T10:01:00.0000000Z ${l}`).join('\n')}\n`);
  const gh = path.join(dir, 'gh');
  fs.writeFileSync(gh, `#!/bin/sh
echo "$*" >> "${dir}/calls.log"
case "$1 $2" in
  "pr view") n=$(echo "$3" | sed -n 's#.*/pull/\\([0-9]*\\).*#\\1#p'); cat "${dir}/pr-$n.json";;
  "api repos/acme/api/actions/jobs/"*"/logs") cat "${dir}/job.log";;
  *) echo "unknown command" >&2; exit 1;;
esac
`);
  fs.chmodSync(gh, 0o755);
  pr(128, 1, 'a', 'Add rate limiting');
  pr(129, 2, 'b', 'Count clients by key');
  const app = await launch({ mode: 'bypass', mock: true, project, env: { SILO_HARNESS_GH: gh, SILO_HARNESS_CHECKS_MS: '3000' }, size: { width: 1200, height: 900 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const { state } = app.mock;
  const card = (n) => `document.querySelector('.pr-card[data-url="${PR(n)}"]')`;
  const text = (n, sel) => ev(`(() => { const e = ${card(n)}.querySelector(${js(sel)}); return e && !e.closest('[hidden]') ? e.innerText.replace(/\\s+/g, ' ').trim() : null; })()`);
  const lastUser = () => ev(`(() => { const m = [...document.querySelectorAll('#messages .msg.user')].at(-1); return m ? m.innerText : ''; })()`);
  const asked = () => state.requests.at(-1).payload.messages.filter((m) => m.role === 'user').at(-1).content;
  try {
    // ---------- Fix ----------
    state.replies.push({ content: `Opened ${PR(128)}.` });
    await app.send('Open a pull request');
    await app.waitIdle();
    await app.waitFor(`${card(128)} && !${card(128)}.querySelector('.pr-fix').hidden`, 10_000, 'the Fix button');
    check('a failed check: the count, Fix, and the switch, off', (await text(128, '.pr-foot-text')) === '1 of 6 checks failed' && (await text(128, '.pr-fix')) === 'Fix' && (await ev(`${card(128)}.querySelector('.pr-keep input').checked`)) === false, await text(128, '.pr-foot-text'));
    const hit = await ev(`(() => { const c = ${card(128)}; c.scrollIntoView({ block: 'center' }); const over = (sel, dx = 0.5) => { const r = c.querySelector(sel).getBoundingClientRect(); return document.elementFromPoint(r.left + r.width * dx, r.top + r.height / 2); }; return { title: over('.pr-card-title').closest('a')?.href ?? '', foot: over('.pr-foot-text').closest('a')?.href ?? '', fix: over('.pr-fix').className, keep: Boolean(over('.pr-keep-note').closest('.pr-keep')) }; })()`);
    check('… the card is still a link; the button and the switch are not part of it', hit.title === PR(128) && hit.foot === PR(128) && /pr-fix/.test(hit.fix) && hit.keep, hit);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'pr-fixes-card'));
    state.replies.push({ content: 'Reading the log first.' });
    const requests = state.requests.length;
    await app.realClick(`${card(128)}.querySelector('.pr-fix')`);
    await app.waitFor(`[...document.querySelectorAll('#messages .msg.user')].length === 2`, 10_000, 'the message');
    await app.waitIdle();
    const sent = asked();
    const file = /What they printed: (\S+)/.exec(sent)?.[1] ?? '';
    check("Fix sends the user's message: the pull request, the count, the file", state.requests.length === requests + 1 && sent.startsWith(`Fix the failing checks on ${PR(128)} (1 of 6 failed).`) && /check-logs\/.+\.txt$/.test(file), sent);
    const printed = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    check('… what the check printed is in the file, readable by this user only', printed.includes('✗ a second client is limited by the first') && printed.includes('Branch: feat/rate-limit') && !/T10:01:00/.test(printed) && (fs.statSync(file).mode & 0o777) === 0o600, printed);
    check('… and not in the message', !/second client|test \(22\)|feat\/rate-limit|Add rate/.test(sent) && !/second client/.test(await lastUser()));
    check('… no label: it is their own', (await ev(`[...document.querySelectorAll('#messages .msg.user')].at(-1).querySelector('.msg-origin, .origin')?.innerText ?? ''`)) === '');

    // ---------- Keep fixing until green ----------
    state.replies.push({ content: `And ${PR(129)}.` });
    await app.send('And the other one?');
    await app.waitIdle();
    await app.waitFor(`${card(129)} && !${card(129)}.querySelector('.pr-keep').hidden`, 10_000, 'the switch');
    state.replies.push({ toolCalls: [{ id: 'c1', name: 'bash', args: js({ command: 'sleep 1; echo pushed' }) }] }, { content: 'Pushed a fix.' });
    await ev(`${card(129)}.scrollIntoView({ block: 'center' })`);
    await app.realClick(`${card(129)}.querySelector('.pr-keep input')`);
    await app.waitFor(`/try 1 of 3/i.test(${card(129)}.querySelector('.pr-keep-note').textContent)`, 10_000, 'the first try');
    pr(129, 0, 'c', 'Count clients by key');
    const looks = () => fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('pr view') && l.includes('/129')).length;
    const before = looks();
    check('switched on: the first try starts at once, and Fix makes way', (await ev(`${card(129)}.querySelector('.pr-fix').hidden`)) === true && /Fix the failing checks on .*129 \(2 of 6 failed\)/.test(await lastUser()), await lastUser());
    check('… labelled, without the frame', /keep fixing until green · try 1 of 3/i.test(await ev(`document.querySelector('#messages').innerText`)) && !/sent automatically/.test(await ev(`document.querySelector('#messages').innerText`)));
    check('… the agent is told that it was sent automatically', /^\[Keep fixing until green, try 1 of 3\. This message was sent automatically/.test(asked()), asked());
    await app.waitIdle();
    await ev(`${card(129)}.scrollIntoView({ block: 'center' })`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'pr-fixes-keep'));
    await app.waitFor(`/All checks passed on acme\\/api #129\\./.test(document.querySelector('#messages').innerText)`, 20_000, 'the checks to be green');
    check('it looks again by itself, stops when they are green, and says so', looks() - before >= 2 && (await ev(`${card(129)}.querySelector('.pr-keep').hidden`)) === true && (await text(129, '.pr-foot-text')) === 'All 6 checks passed', [before, looks(), await text(129, '.pr-foot-text')]);

    // ---------- Stopping the run ends it ----------
    state.replies.push({ toolCalls: [{ id: 'c2', name: 'bash', args: js({ command: 'sleep 20' }) }] });
    await ev(`${card(128)}.scrollIntoView({ block: 'center' })`);
    await app.realClick(`${card(128)}.querySelector('.pr-keep input')`);
    await app.waitFor(`/try 1 of 3/i.test(${card(128)}.querySelector('.pr-keep-note').textContent)`, 10_000, 'the try on the first one');
    await sleep(400);
    await ev(`oc.sessions.current().then((s) => oc.abort(s.id))`);
    await app.waitFor(`/Stopped: you stopped the run/.test(${card(128)}.querySelector('.pr-keep-note').textContent)`, 10_000, 'the note');
    check('a stopped run switches it off, says why, and Fix is back', (await ev(`${card(128)}.querySelector('.pr-keep input').checked`)) === false && (await ev(`${card(128)}.querySelector('.pr-fix').hidden`)) === false);

    // ---------- The checks passed since the card was drawn ----------
    pr(128, 0, 'd', 'Add rate limiting');
    const count = await ev(`document.querySelectorAll('#messages .msg.user').length`);
    await app.realClick(`${card(128)}.querySelector('.pr-fix')`);
    await app.waitFor(`/All 6 checks passed/.test(${card(128)}.querySelector('.pr-foot-text').textContent)`, 10_000, 'the card to catch up');
    check('Fix on a card that is behind: nothing is sent, and the card catches up', (await ev(`document.querySelectorAll('#messages .msg.user').length`)) === count && (await ev(`${card(128)}.querySelector('.pr-fix').hidden`)) === true);
    check('no errors in the window', app.errors().length === 0, app.errors());
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
