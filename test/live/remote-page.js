// The remote page, for real: a scripted fake App plays a believable session (history, a streamed reply, a tool
// call, an approval that waits, a plan in another session, the cards of a pull request, a document and an artifact),
// the real remote server serves the page from it, and a hidden Electron window at phone size loads it. Takes screenshots in light and dark, then drives the page (types
// and sends a message, taps Allow) and checks the fixture received both. Never starts the app itself.
//
// Run (after npm run build):
//   node_modules/electron/dist/Electron.app/Contents/MacOS/Electron test/live/remote-page.js <shots-dir>
const path = require('node:path');
const fs = require('node:fs');
const { app: electron, BrowserWindow, nativeTheme } = require('electron');

const projectDir = path.join(__dirname, '..', '..');
const shots = path.resolve(process.argv[2] || path.join(require('node:os').tmpdir(), 'oa-remote-shots'));
fs.mkdirSync(shots, { recursive: true });
const { setupRemote } = require(path.join(projectDir, 'dist/main/remote/setup.js'));
const { Subagents, messageHead, mergedText } = require(path.join(projectDir, 'dist/main/subagents/service.js'));
const { frameMessage } = require(path.join(projectDir, 'dist/main/schedules/service.js'));
const { fakeApp } = require(path.join(projectDir, 'test/support/fake-app.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label, cond, detail) => {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? ` | ${JSON.stringify(detail)}` : ''}`.slice(0, 400));
};

// ---------------------------------------------------------------------------------------------------------------
// The fixture
// ---------------------------------------------------------------------------------------------------------------

const tc = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const live = { running: false, text: '', thinking: '', tools: [], approvals: [], queue: [] };
let f;

function seed(store) {
  const a = store.create();
  a.title = 'Fix the flaky login test';
  a.titleLocked = true;
  a.messages.push(
    { role: 'user', content: 'The login test fails about one run in five on CI. Find out why and fix it.' },
    { role: 'assistant', content: "I'll look at the test and the code it covers.", tool_calls: [tc('c1', 'read_file', { path: 'test/auth/login.test.ts' }), tc('c2', 'grep', { pattern: 'retryLogin', path: 'src' })] },
    { role: 'tool', tool_call_id: 'c1', content: "import { login } from '../../src/auth/login';\n\ndescribe('login', () => {\n  it('retries once on 503', async () => {\n    server.failNext(503);\n    await expect(login(user)).resolves.toBeTruthy();\n  });\n});" },
    { role: 'tool', tool_call_id: 'c2', content: 'src/auth/login.ts:42:export async function retryLogin(fn, attempts = 2) {' },
    { role: 'assistant', content: '', tool_calls: [tc('c3', 'bash', { command: 'npm test -- test/auth/login.test.ts --runInBand' })] },
    { role: 'tool', tool_call_id: 'c3', content: 'Error: 1 failing\n\n  login\n    ✗ retries once on 503 (timeout after 5000 ms)' },
    {
      role: 'assistant',
      content:
        'Found it. `retryLogin` waits a **fixed 3 s** before retrying, and the test server answers in up to 2.5 s, so the retry can cross the 5 s test timeout.\n\nThe fix:\n\n1. Make the backoff come from the options, with `250 ms` as the default\n2. Pass `{ backoffMs: 0 }` in the test\n\n```ts\nexport async function retryLogin(fn: () => Promise<Session>, { attempts = 2, backoffMs = 250 } = {}) {\n  for (let i = 0; i < attempts; i++) {\n    try { return await fn(); } catch (err) { if (i === attempts - 1) throw err; }\n    await sleep(backoffMs * 2 ** i);\n  }\n}\n```',
    },
  );
  store.save(a);

  const b = store.create();
  b.title = 'Add dark mode to the settings page';
  b.titleLocked = true;
  const planArgs = {
    title: 'Dark mode for Settings',
    markdown:
      '## Goal\nSettings follows the system theme, with a manual override.\n\n## Steps\n1. Add a `theme` field to `UserPrefs` (`system` | `light` | `dark`)\n2. Move the colours in `settings.css` to custom properties\n3. Add a **Theme** row with a segmented control\n4. Persist the choice and apply it before first paint\n\n## Verification\n- Screenshots of both themes\n- `npm test` stays green',
  };
  b.plans = { 'plan-7': { id: 'plan-7', title: planArgs.title, markdown: planArgs.markdown, status: 'proposed', createdAt: Date.now() - 60_000 } };
  b.messages.push(
    { role: 'user', content: 'Plan dark mode for the settings page. Do not change anything yet.' },
    { role: 'assistant', content: 'I read the settings page and its styles. Here is the plan.', tool_calls: [tc('p1', 'submit_plan', planArgs)] },
    { role: 'tool', tool_call_id: 'p1', content: 'Plan submitted.' },
  );
  store.save(b);

  const c = store.create();
  c.model = { provider: 'gateway', model: '@anthropic/claude-opus-5-5' };
  c.title = 'Refactor the API client';
  c.titleLocked = true;
  // The session, schedule and mod tools, and a command that exited non-zero: each gets a readable row on the phone.
  const tools = [
    [tc('s1', 'session_spawn', { title: 'Split the users module', prompt: 'Move the user routes into src/api/users.ts.' }), 'Started sub-session "Split the users module" (id x1).'],
    [tc('s2', 'session_send', { to: b.id, message: 'The API client is split; rebase on it.' }), `Delivered to "${b.title}" (${b.id}): it started a run on it. It answers in its own reply, which does not come back here: read it with session_read ${b.id} when you need it. It messages you back only if you asked it to; such a message needs no answer unless it asks something.`],
    [tc('s3', 'session_list', {}), '3 sessions'],
    [tc('s4', 'session_read', { id: a.id }), 'user: The login test fails…'],
    [tc('s5', 'session_merge', { id: a.title }), 'Merged.'],
    [tc('s6', 'schedule_create', { name: 'Nightly API smoke test', prompt: 'Run the smoke tests.', when: { kind: 'cron', expr: '0 3 * * *' } }), 'Scheduled "Nightly API smoke test" (id s_42): every day at 03:00.'],
    [tc('s7', 'schedule_list', {}), '1 schedule:\ns_42  "Nightly API smoke test"  every day at 03:00'],
    [tc('s8', 'schedule_update', { id: 's_42', enabled: false }), 'Updated: s_42  "Nightly API smoke test"  every day at 03:00  next: disabled  last: not run yet'],
    [tc('s9', 'schedule_delete', { id: 's_7' }), 'Deleted schedule "Weekly changelog" (s_7).'],
    [tc('s10', 'mod_check', { id: 'word-count' }), 'word-count: ok'],
    [tc('s11', 'show_image', { path: '/Users/someone/shots/before.png' }), 'Error: no such file: /Users/someone/shots/before.png'],
    [tc('s12', 'bash', { command: 'npm run lint' }), 'src/api/users.ts\n  12:5  error  no-unused-vars\n\n1 problem\n[exit code: 1]'],
    [tc('s13', 'bash', { command: 'npm test' }), 'Tests: 24 passed\n[exit code: 0]'],
    // A pull request opened with gh and a note written: cards under the reply that follows
    [tc('s14', 'bash', { command: 'gh pr create --fill' }), 'Creating pull request for api-split into main in BrandeisPatrick/api\n\nhttps://github.com/BrandeisPatrick/api/pull/12\n[exit code: 0]'],
    [tc('s15', 'write_file', { path: 'notes/release-notes.md', content: '# Release notes\n' }), 'Created notes/release-notes.md (1 line)'],
  ];
  c.messages.push(
    { role: 'user', content: 'Split api.ts into one module per resource.' },
    { role: 'assistant', content: '', tool_calls: tools.map(([call]) => call) },
    ...tools.map(([call, result]) => ({ role: 'tool', tool_call_id: call.id, content: result })),
    { role: 'assistant', content: 'Done: 6 modules under `src/api/`, all imports updated, tests pass. The pull request: https://github.com/BrandeisPatrick/api/pull/12' },
  );
  // Messages that were not typed, in the frames the app really writes around them (the sender's id, which tools to
  // use next): a sub-session's report, a message from another session, a merged summary, a scheduled prompt.
  const framed = [
    ['session', Subagents.prototype.noteText.call(null, b, { type: 'run_end', reason: 'done', text: 'The plan is ready: **tokens first**, then the settings page.' }), b.id],
    ['session', `${messageHead(a, 'peer session')}\nThe login fix is merged; rebase before you go on.`, a.id],
    ['command', mergedText(b.title, 'Dark mode needs two new tokens and one stylesheet.'), b.id],
    ['schedule', frameMessage({ name: 'Nightly API smoke test', describe: 'every day at 03:00', prompt: 'Run the API smoke test and report failures.' }), undefined],
  ];
  c.turns = c.turns ?? [];
  for (const [origin, text, from] of framed) {
    c.turns.push({ at: c.messages.length, createdAt: Date.now(), text, files: {}, origin, from });
    c.messages.push({ role: 'user', content: text }, { role: 'assistant', content: 'Noted.' });
  }
  store.save(c);
  // Oldest first in updatedAt so the list order is: login (running), dark mode, refactor.
  c.updatedAt = Date.now() - 3 * 3600_000;
  b.updatedAt = Date.now() - 20 * 60_000;
  a.updatedAt = Date.now();
  return { a, b, c };
}

// ---------------------------------------------------------------------------------------------------------------
// Driving the window
// ---------------------------------------------------------------------------------------------------------------

async function shot(win, name) {
  // A hidden window only advances CSS animations while frames are produced: draw a couple before the real capture.
  for (let i = 0; i < 3; i++) {
    win.webContents.invalidate();
    await win.webContents.capturePage();
    await sleep(120);
  }
  for (const scheme of ['light', 'dark']) {
    nativeTheme.themeSource = scheme;
    await sleep(350);
    // It can also hand back its previous frame, or one with a colour on its way from the other theme
    for (let i = 0; i < 3; i++) {
      win.webContents.invalidate();
      await win.webContents.capturePage();
      await sleep(120);
    }
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(shots, `${name}-${scheme}.png`), img.toPNG());
  }
  nativeTheme.themeSource = 'light';
  console.log(`shot ${name}`);
}

const js = (win, code) => win.webContents.executeJavaScript(code);

async function tap(win, selector) {
  const r = await js(win, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  if (!r) throw new Error(`nothing matches ${selector}`);
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  await sleep(150);
}

async function waitFor(win, code, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await js(win, code)) return true;
    await sleep(50);
  }
  return false;
}

/** 6e. Flows that wait for a person: a line over the message box, the text to sign in a sheet, Approve, Send back */
async function waitingFlows(win, flows, hear) {
  const waitsFor = (id, name, step, signoff) => ({ id, flow: { name }, state: signoff.why ? 'stuck' : 'waiting', signoff: { step, person: 'you', text: '', shows: [], ...signoff } });
  const report = '# Week 52\n\nSales were **4,210**, up 6% on the week before. Two orders are late:\n\n- 1187, waiting for the carrier\n- 1192, address to be checked\n\n## What to decide\nWhether the late ones get a discount. Last time it was 10%, and [the policy](https://example.com/policy) allows 15%.\n\n| Shop | Orders |\n| --- | --- |\n| North | 312 |\n| South | 288 |';
  const letters = waitsFor('r1', 'weekly-report', 'Sign-off', { hash: 'h1', person: 'Ada', text: 'May this go to the whole team?', shows: [{ title: 'Write', markdown: report }, { title: 'Look up <b>', markdown: 'Every figure was found in `sales.csv`.' }], files: ['reports/2026-52.md', 'reports/figures.csv'], how: { 'reports/2026-52.md': 'new' }, folders: [{ folder: 'dist/', files: 1240 }], uncovered: 'Not covered: changes in data/ (too many files to look at).' });
  const shown = () => js(win, `(() => { const s = document.getElementById('sign'); const v = (id) => { const e = document.getElementById(id); return e.hidden ? null : e.disabled ? '(' + e.textContent.trim() + ')' : e.textContent.trim(); }; return { open: !s.hidden, title: v('sign-title'), step: v('sign-step'), body: document.getElementById('sign-body').innerText, news: v('sign-news'), buttons: ['sign-back', 'sign-approve', 'sign-cancel', 'sign-send'].map(v).filter(Boolean) }; })()`);
  const line = () => js(win, `(() => { const w = document.getElementById('waits'); return w.hidden ? null : w.innerText.replace(/\\s+/g, ' ').trim(); })()`);
  check('flows: no line while nothing waits', (await line()) === null, await line());
  flows.runs = [letters];
  flows.tell(letters);
  check('flows: the line says which one waits', await waitFor(win, `!document.getElementById('waits').hidden`) && (await line()) === 'weekly-report waits for your signature', await line());
  await shot(win, '6e-flow-line');
  // What the agent that started it hears of the run: a line in the chat, whose name opens what is to be signed
  hear('[Flow "weekly-report", run r1] "weekly-report · week 52" waits for a signature on "Sign-off" (Ada).\n\nOnly the user can answer it, in the Flow tab.');
  hear('[Flow "release", run r0] "release" is done ($0.41, 1,200 tokens, 3 min).\n\nTell the user what came out of it.');
  await waitFor(win, `document.querySelectorAll('#transcript .session-msg [data-run]').length === 2`);
  const news = await js(win, `[...document.querySelectorAll('#transcript .session-msg [data-run]')].map((n) => ({ line: n.closest('summary').innerText.trim(), link: n.className === 'sm-link' && !n.disabled, text: n.closest('details').querySelector('.sm-body').textContent.trim().slice(0, 20) }))`);
  check('flows: what the agent heard is a line; the name is a link while the run waits', JSON.stringify(news) === JSON.stringify([{ line: 'Flow weekly-report · week 52 waits for you: Sign-off', link: true, text: '"weekly-report · wee' }, { line: 'Flow release is done', link: false, text: '"release" is done ($' }]), news);
  await shot(win, '6e-flow-news');
  await tap(win, '#transcript .session-msg [data-run="r1"]');
  check('flows: … which opens the text to sign', await waitFor(win, `!document.getElementById('sign').hidden && document.querySelectorAll('#sign-body .sign-result').length === 3`));
  await tap(win, '#sign .sheet-head [data-close]');
  await waitFor(win, `document.getElementById('sign').hidden`);
  await tap(win, '#waits button');
  check('flows: a tap opens the text to sign', await waitFor(win, `document.querySelectorAll('#sign-body .sign-result').length === 3`));
  let sheet = await shown();
  check('flows: whose it is, the question, every result and the files', sheet.title === 'weekly-report' && sheet.step === 'Sign-off · for Ada to sign' && ['May this go to the whole team?', 'Sales were 4,210', 'Look up <b>', 'Every figure was found', '1,242 changed files', 'reports/2026-52.md new', 'dist/ 1,240 files git ignores, changed'].every((w) => sheet.body.includes(w)) && JSON.stringify(sheet.buttons) === JSON.stringify(['Send back…', 'Approve']), sheet);
  check('flows: the buttons are on the screen, and nothing is wider than it', await waitFor(win, `(() => { const b = document.getElementById('sign-approve').getBoundingClientRect(); const e = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return b.bottom <= innerHeight && e && e.id === 'sign-approve' && document.getElementById('sign-body').scrollWidth <= document.getElementById('sign-body').clientWidth; })()`));
  check('flows: what the signature does not cover stands above the buttons', await js(win, `(() => { const u = document.getElementById('sign-uncovered'); return !u.hidden && u.textContent === 'Not covered: changes in data/ (too many files to look at).' && u.getBoundingClientRect().bottom <= document.getElementById('sign-approve').getBoundingClientRect().top; })()`));
  await shot(win, '6e-flow-sign');
  await tap(win, '#sign-body .sign-all');
  check('flows: Show all has every file by its name', await waitFor(win, `document.querySelectorAll('#sign-body .sign-files li').length === 1242 && /dist\\/1239\\.js new, git ignores it/.test(document.querySelector('#sign-body .sign-files').lastElementChild.innerText) && !document.querySelector('#sign-body .sign-all')`));
  await js(win, `document.querySelector('#sign-body .sign-files').scrollIntoView()`);
  await shot(win, '6e-flow-sign-all');

  // A log that a program keeps writing: signed without it
  const { signoff: first } = letters;
  letters.signoff = { ...first, hash: 'h1b', since: 'dev.log changed', mayLeave: ['dev.log'] };
  flows.tell(letters);
  check('flows: a log that keeps changing may be left out', await waitFor(win, `/Git ignores this file[\\s\\S]*Leave out dev\\.log/.test(document.getElementById('sign-leave').innerText) && document.getElementById('sign-news').textContent.startsWith('dev.log changed since you looked')`));
  await shot(win, '6e-flow-may-leave');
  await sleep(750);
  await tap(win, '#sign-leave .sign-all');
  check('flows: left out, that stands above the buttons and nothing says it changed', await waitFor(win, `/^Left out: dev\\.log\\. You don't sign for what is in it/.test(document.getElementById('sign-leave').innerText) && document.getElementById('sign-news').hidden && !document.getElementById('sign-approve').disabled`) && JSON.stringify(flows.left) === JSON.stringify([['r1', { step: 'Sign-off', hash: 'h1b', files: ['dev.log'], via: 'phone' }]]), flows.left);
  await shot(win, '6e-flow-left-out');
  letters.signoff = first;
  flows.tell(letters);
  await waitFor(win, `document.getElementById('sign-leave').hidden`);

  await tap(win, '#sign-back');
  sheet = await shown();
  check('flows: to send it back takes a note', JSON.stringify(sheet.buttons) === JSON.stringify(['Cancel', '(Send back)']) && (await js(win, `document.activeElement.id`)) === 'sign-note', sheet.buttons);
  win.webContents.insertText('Name the carrier.');
  check('flows: with one it can go', await waitFor(win, `!document.getElementById('sign-send').disabled`));
  await shot(win, '6e-flow-back');
  // The text changes on the Mac while the note is written
  letters.signoff = { ...letters.signoff, hash: 'h2', since: 'reports/figures.csv changed', shows: [{ title: 'Write', markdown: report.replace('Two orders are', 'One order is') }] };
  flows.tell(letters);
  check('flows: what changed meanwhile is shown, and said', await waitFor(win, `document.getElementById('sign-body').innerText.includes('One order is') && document.getElementById('sign-news').textContent.startsWith('reports/figures.csv changed since you looked')`));
  check('flows: the note that was begun is still there', (await js(win, `document.getElementById('sign-note').value`)) === 'Name the carrier.');
  await js(win, `document.getElementById('sign-send').click()`);
  await sleep(200);
  check('flows: a tap right after the change is not taken', flows.signed.length === 0);
  await sleep(800);
  await tap(win, '#sign-send');
  check('flows: sent back with the note and the hash of what is shown', await waitFor(win, `document.getElementById('sign').hidden && document.getElementById('waits').hidden`) && JSON.stringify(flows.signed) === JSON.stringify([['r1', { step: 'Sign-off', hash: 'h2', approve: false, note: 'Name the carrier.', via: 'phone' }]]), flows.signed);

  // Two of them: the line opens the list. One is a decision, and it changes before the page hears of it
  const loop = waitsFor('r2', 'release', 'Check', { why: 'loop', hash: 'k1', text: '"Check" still does not approve after 3 tries.', shows: [{ title: 'Still open', markdown: '1. No test for the empty list.' }] });
  const long = waitsFor('r3', 'contracts', 'Look', { hash: 'l1', text: 'Good?', shows: [{ title: 'Write', markdown: 'Long. '.repeat(40_000) }] });
  flows.runs = [loop, long];
  flows.tell(loop);
  check('flows: several are counted', await waitFor(win, `document.getElementById('waits').innerText.includes('2 flows')`), await line());
  await tap(win, '#waits button');
  const rows = await js(win, `[...document.querySelectorAll('#session-list li')].slice(0, 2).map((l) => l.innerText.replace(/\\s+/g, ' ').trim())`);
  check('flows: and come first in the list', JSON.stringify(rows) === JSON.stringify(['release Needs a decision Check Flow', 'contracts Waits for your signature Look Flow']), rows);
  await shot(win, '6e-flow-list');
  await tap(win, '#session-list li:nth-child(2) button');
  check('flows: one that is too long is approved on the Mac', await waitFor(win, `document.getElementById('sign-news').textContent.includes('Approve it on your Mac')`) && JSON.stringify((await shown()).buttons) === JSON.stringify(['Send back…']), (await shown()).buttons);
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await tap(win, '#open-sessions');
  await tap(win, '#session-list li:nth-child(1) button');
  await waitFor(win, `document.querySelectorAll('#sign-body .sign-result').length === 1`);
  loop.signoff = { ...loop.signoff, hash: 'k2', shows: [{ title: 'Still open', markdown: '1. No test for a full list.' }] };
  await tap(win, '#sign-approve');
  check('flows: an answer to what is no longer shown signs nothing and shows the new text', await waitFor(win, `document.getElementById('sign-body').innerText.includes('a full list') && document.getElementById('sign-news').textContent.startsWith('Something changed')`) && flows.runs.length === 2, await shown());
  // Ended: asked once, and what stood there before comes back when they think better of it
  await tap(win, '#sign-end');
  sheet = await shown();
  check('flows: End run asks once', /^End this run\?/.test(sheet.news) && JSON.stringify(sheet.buttons) === JSON.stringify(['Cancel', 'End run']) && flows.ended.length === 0, sheet);
  await shot(win, '6e-flow-end');
  await tap(win, '#sign-cancel');
  sheet = await shown();
  check('flows: … and Cancel puts all back', sheet.news.startsWith('Something changed') && JSON.stringify(sheet.buttons) === JSON.stringify(['Send back…', 'Approve']) && flows.ended.length === 0, sheet);
  await tap(win, '#sign-end');
  await tap(win, '#sign-send');
  check('flows: … or it ends, and the sheet closes', await waitFor(win, `document.getElementById('sign').hidden`) && JSON.stringify(flows.ended) === '["r2"]' && flows.runs.length === 1, flows.ended);
  // Answered on the Mac while it is open here
  flows.runs = [loop, long];
  flows.tell(loop);
  await waitFor(win, `/2 flows/.test(document.getElementById('waits').innerText)`);
  await tap(win, '#waits button');
  await waitFor(win, `document.querySelectorAll('.sheet:not([hidden]) button').length > 0`);
  await js(win, `[...document.querySelectorAll('.sheet:not([hidden]) button')].find((b) => /release/.test(b.innerText)).click()`);
  await waitFor(win, `document.getElementById('sign-body').innerText.includes('a full list')`);
  flows.runs = [long];
  flows.tell(loop);
  check('flows: answered on the Mac: it says so, and has no buttons', await waitFor(win, `document.getElementById('sign-news').textContent === 'This was answered on your Mac.'`) && (await shown()).buttons.length === 0, await shown());
  await tap(win, '#sign .sheet-head .icon-btn');
  flows.runs = [];
  flows.tell(long);
  check('flows: closed, and the line is gone', (await waitFor(win, `document.getElementById('waits').hidden`)) && !(await shown()).open);
}

async function main() {
  // The desktop's words for the cards (tool-labels.ts, pinned in test/browser-approvals.js and test/tool-labels.js): the
  // page must word a card as the desktop does. The module imports types only, so its source loads as a data: module.
  const desktop = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer/tool-calls/tool-labels.js'), 'utf8')));
  const userData = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'oa-remote-page-'));
  let seq = 0;
  f = fakeApp(projectDir, {
    userData,
    onSend: (id, text) => {
      if (live.running) {
        const q = { id: `q-${++seq}`, text, attachments: [], createdAt: Date.now() };
        live.queue.push(q);
        return { ok: true, queued: true, id: q.id };
      }
      return { ok: true };
    },
    onApproval: (id, ok, always, scope) => {
      const card = live.approvals.find((x) => x.id === id);
      if (!card) return false;
      live.approvals = live.approvals.filter((x) => x.id !== id);
      f.status.set(sessions.a.id, { running: true });
      setTimeout(() => f.emit(sessions.a.id, { type: 'approval_resolved', id, ok, scope: always ? scope : 'once' }), 0);
      return true;
    },
  });
  const sessions = seed(f.app.store);
  f.setForeground(sessions.a.id);
  f.status.set(sessions.b.id, { running: false, attention: 'plan' });
  f.live.set(sessions.a.id, live);
  // Flows that wait for a person: what the service of the flows would say (test/flows-phone.js has the real one)
  const flows = { runs: [], signed: [], left: [], ended: [], tell: () => {} };
  f.app.provide('flows', {
    waiting: () => flows.runs,
    opened: async () => {},
    changed: () => [...['reports/2026-52.md', 'reports/figures.csv'].map((name) => ({ name, how: 'changed' })), ...Array.from({ length: 1240 }, (_, i) => ({ name: `dist/${i}.js`, how: 'new', ignored: true }))],
    onState: (cb) => ((flows.tell = cb), () => {}),
    onCommandRuns: () => () => {},
    stop: (id) => {
      flows.ended.push(id);
      const run = flows.runs.find((r) => r.id === id);
      flows.runs = flows.runs.filter((r) => r !== run);
      setTimeout(() => flows.tell(run), 0);
      return { ok: true };
    },
    leaveOut: async (id, answer) => {
      flows.left.push([id, answer]);
      const { since: _s, mayLeave: _m, ...rest } = flows.runs[0].signoff;
      flows.runs[0].signoff = { ...rest, hash: `${answer.hash}+`, out: answer.files.map((name) => ({ name, at: 1 })) };
      return { ok: true };
    },
    sign: async (id, answer) => {
      flows.signed.push([id, answer]);
      const run = flows.runs.find((r) => r.id === id);
      if (run.signoff.hash !== answer.hash) return { ok: false, error: 'This is not what waits for a signature now. Look at it again.' };
      flows.runs = flows.runs.filter((r) => r !== run);
      setTimeout(() => flows.tell(run), 0);
      return { ok: true };
    },
  });
  setupRemote(f.app);
  const st = await f.handlers['remote.start']();
  const url = st.urls[0];
  console.log('serving', url.replace(/[0-9a-f]{64}/, '<token>'));

  const win = new BrowserWindow({ width: 390, height: 844, show: false, paintWhenInitiallyHidden: true, webPreferences: { sandbox: true, contextIsolation: true } });
  const consoleErrors = [];
  win.webContents.on('console-message', (e) => {
    const level = e.level ?? e.params?.level;
    const message = e.message ?? e.params?.message;
    if (level === 'error' || level === 3) consoleErrors.push(message);
  });
  await win.loadURL(url);
  check('page loaded', await waitFor(win, `document.querySelectorAll('.msg.assistant').length >= 2`), await js(win, 'document.body.innerText.slice(0, 200)'));
  check('a session without a model of its own shows the app\'s', (await js(win, `document.getElementById('model').textContent`)) === 'claude-sonnet-5', await js(win, `document.getElementById('model').title`));

  // 1. A run starts and streams a reply, with thinking, while a tool runs. Like the real agent, the stored
  // conversation grows as messages complete, so a reload mid-run sees what a real one would.
  const A = sessions.a.id;
  const store = (...msgs) => {
    sessions.a.messages.push(...msgs);
    f.app.store.save(sessions.a);
  };
  live.running = true;
  live.startedAt = Date.now();
  f.status.set(A, { running: true });
  f.emit(A, { type: 'run_start' });
  store({ role: 'user', content: 'Good. Make the backoff configurable and fix the test.' });
  f.emit(A, { type: 'user_message', text: 'Good. Make the backoff configurable and fix the test.', images: 0, origin: 'remote' });
  for (const t of ['The user wants ', 'the backoff ', 'configurable…']) f.emit(A, { type: 'thinking_delta', text: t });
  f.emit(A, { type: 'thinking_done' });
  f.emit(A, { type: 'tool_start', id: 't1', name: 'edit_file', args: { path: 'src/auth/login.ts', old_string: 'await sleep(3000);', new_string: 'await sleep(backoffMs * 2 ** i);' } });
  f.emit(A, { type: 'tool_end', id: 't1', name: 'edit_file', result: 'Edited src/auth/login.ts (+3 −2)', ok: true });
  store({ role: 'assistant', content: '', tool_calls: [tc('t1', 'edit_file', { path: 'src/auth/login.ts', old_string: 'await sleep(3000);', new_string: 'await sleep(backoffMs * 2 ** i);' })] }, { role: 'tool', tool_call_id: 't1', content: 'Edited src/auth/login.ts (+3 −2)' });
  const reply = "I changed `retryLogin` to take `{ attempts, backoffMs }`. Now the test:\n\n- passes `{ backoffMs: 0 }` so the retry is immediate\n- keeps the 5 s timeout as a guard\n\nRunning the suite to confirm";
  for (const chunk of reply.match(/.{1,9}/gs)) {
    f.emit(A, { type: 'text_delta', text: chunk });
    await sleep(12);
  }
  await sleep(200);
  check('streamed text shows', await waitFor(win, `document.querySelector('.msg.assistant.streaming')?.innerText.includes('Running the suite')`));
  await shot(win, '1-midstream');

  // 2. The reply finishes, a command asks for approval and waits.
  f.emit(A, { type: 'text_done' });
  f.emit(A, { type: 'assistant_message', text: reply + '.', toolCalls: 1 });
  // The assistant message with its pending tool call is stored before the tool has a result.
  // Two calls in it, as a model often sends: the first runs (and waits for approval), the second has not started.
  store({ role: 'assistant', content: reply + '.', tool_calls: [tc('t2', 'bash', { command: 'npm test -- test/auth/login.test.ts --runInBand' }), tc('t3', 'list_directory', { path: 'test/auth' })] });
  f.emit(A, { type: 'tool_start', id: 't2', name: 'bash', args: { command: 'npm test -- test/auth/login.test.ts --runInBand' } });
  const ap = { type: 'approval_request', id: 'ap-1', name: 'bash', detail: 'npm test -- test/auth/login.test.ts --runInBand', mode: 'ask', alwaysLabel: 'Allow npm for this session', projectLabel: 'Always allow npm in this project' };
  live.approvals = [ap];
  live.tools = [{ id: 't2', name: 'bash', args: { command: 'npm test -- test/auth/login.test.ts --runInBand' } }];
  f.status.set(A, { running: true, attention: 'approval' });
  f.emit(A, ap);
  check('approval card shows', await waitFor(win, `!!document.querySelector('.card.approval:not(.decided)')`));
  check('approval card offers Deny, the session allow and Allow, nothing for the project', (await js(win, `[...document.querySelectorAll('.card.approval button')].map(b => b.textContent).join('|')`)) === 'Deny|Allow npm for this session|Allow');
  await shot(win, '2-approval');

  // A reload mid-run shows exactly the same, nothing twice.
  const before = await js(win, `document.getElementById('transcript').innerText`);
  live.text = '';
  await win.webContents.reload();
  await waitFor(win, `!!document.querySelector('.card.approval')`);
  await sleep(300);
  const after = await js(win, `document.getElementById('transcript').innerText`);
  check('a reload during the run shows one approval card and one running tool', (await js(win, `document.querySelectorAll('.card.approval').length`)) === 1 && (await js(win, `document.querySelectorAll('.tool .spinner').length`)) === 1);
  // The calls of the run's last message have no result yet: the one running shows once, the one not started not at all.
  const rows = await js(win, `[...document.querySelectorAll('#transcript .tool summary')].map((s) => s.innerText.replace(/\\s+/g, ' ').trim())`);
  check('…the command waiting for approval shows once, the call not started yet not at all', rows.filter((r) => r === 'Bash npm test -- test/auth/login.test.ts --runInBand').length === 1 && !rows.some((r) => r.startsWith('List')), rows);
  check('…and the earlier history once', (after.match(/Found it\./g) || []).length === 1, after.length);
  // Thinking and a message's origin are not stored with the conversation, so only those may differ.
  const norm = (t) => t.replace(/Thought|Thinking…|Sent from this device/g, '').replace(/\s+/g, ' ').trim();
  check('…and the same text as before the reload (thinking and origin labels aside)', norm(after) === norm(before), [norm(before), norm(after)]);

  // 3. The session list.
  await tap(win, '#open-sessions');
  check('sheet opens with three sessions', await waitFor(win, `!document.getElementById('sheet').hidden && document.querySelectorAll('#session-list li').length === 3`));
  await shot(win, '3-sessions');

  // 4. The plan in the other session.
  await tap(win, '#session-list li:nth-child(2) button');
  check('switching shows the plan card', await waitFor(win, `!!document.querySelector('.card.plan .card-actions:not([hidden])')`));
  await js(win, `document.querySelector('.card.plan').scrollIntoView({ block: 'start' })`);
  await shot(win, '4-plan');

  // 4b. The third session's tool rows: readable names for the session, schedule and mod tools, and a failed command
  // judged by its exit code as the desktop does.
  await tap(win, '#open-sessions');
  await tap(win, '#session-list li:nth-child(3) button');
  check('switching shows the third session', await waitFor(win, `document.getElementById('transcript').innerText.includes('Done: 6 modules')`));
  check('the model shown is the session\'s own, without the gateway prefix', (await js(win, `document.getElementById('model').textContent`)) === 'claude-opus-5-5', await js(win, `document.getElementById('model').title`));
  const toolRows = await js(win, `[...document.querySelectorAll('#transcript .tool')].map((d) => ({ row: (d.querySelector('.tool-verb').textContent + ' ' + d.querySelector('.tool-arg').textContent).trim(), meta: d.querySelector('.tool-meta').textContent, err: d.querySelector('.tool-status').classList.contains('err') }))`);
  const wanted = [
    'Sub-session Split the users module',
    'Sessions',
    'Read session Fix the flaky login test',
    'Merge Fix the flaky login test',
    'Schedule Nightly API smoke test',
    'Schedules',
    'Update schedule Nightly API smoke test',
    'Delete schedule Weekly changelog',
    'Check mod word-count',
    'Show image before.png',
    'Bash npm run lint',
    'Bash npm test',
    'Bash gh pr create --fill',
    'Write notes/release-notes.md',
  ];
  check('session, schedule and mod tools have readable rows (no raw names or JSON)', JSON.stringify(toolRows.map((r) => r.row)) === JSON.stringify(wanted), toolRows.map((r) => r.row));
  const lint = toolRows.find((r) => r.row === 'Bash npm run lint');
  const passed = toolRows.find((r) => r.row === 'Bash npm test');
  check('a stored command that exited 1 shows as failed with "exit 1"; one that exited 0 as done', lint && lint.err && lint.meta === 'exit 1' && passed && !passed.err && passed.meta === '', { lint, passed });
  check('a failed show_image says failed', toolRows.find((r) => r.row === 'Show image before.png')?.meta === 'failed');
  // The pull request and the note: one block of cards right under the reply that names the pull request
  const cardsC = await js(win, `[...document.querySelectorAll('#transcript > .chat-cards')].map((b) => ({ after: b.previousElementSibling?.innerText.slice(0, 20), cards: [...b.querySelectorAll('.chat-card')].map((c) => ({ cls: c.className, title: c.querySelector('.chat-card-title').textContent, meta: c.querySelector('.chat-card-meta').textContent, href: c.getAttribute('href') })) }))`);
  check('cards: the pull request and the note, in one block under the reply that names it', cardsC.length === 1 && cardsC[0].after === 'Done: 6 modules unde' && JSON.stringify(cardsC[0].cards) === JSON.stringify([
    { cls: 'chat-card pr', title: 'BrandeisPatrick/api #12', meta: 'Pull request · opens on GitHub', href: 'https://github.com/BrandeisPatrick/api/pull/12' },
    { cls: 'chat-card file', title: 'Release notes', meta: 'Document · MD · on your Mac', href: null },
  ]), cardsC);
  await js(win, `document.querySelector('#transcript > .chat-cards').scrollIntoView({ block: 'center' })`);
  await shot(win, '4c-cards');
  // A message sent to another session: its own line, as on the desktop, opening to the message and how it went
  const sentLines = await js(win, `[...document.querySelectorAll('#transcript .session-msg.sent')].map((d) => { d.open = true; return { words: d.querySelector('summary').innerText.trim(), link: d.querySelector('.sm-link')?.dataset.session ?? null, md: d.querySelector('.sm-body .md')?.innerText.trim(), note: d.querySelector('.sm-note')?.innerText.trim() }; })`);
  check('a message to another session is one line "Messaged …", the name a link, opening to the message', sentLines.length === 1 && sentLines[0].words === 'Messaged Add dark mode to the settings page' && sentLines[0].link === sessions.b.id && sentLines[0].md === 'The API client is split; rebase on it.' && sentLines[0].note === 'Delivered: it started a run on it.', sentLines);
  // Messages from another session: one line each, "Received message from …", opening to what was said
  const received = await js(win, `[...document.querySelectorAll('#transcript .session-msg.received')].map((d) => ({ words: d.querySelector('summary').innerText.trim(), link: d.querySelector('.sm-link')?.dataset.session ?? null, text: d.querySelector('.sm-body .md').textContent.trim(), bold: d.querySelector('.sm-body .md strong')?.textContent ?? '' }))`);
  const heard = (text) => received.find((x) => x.text === text);
  const report = heard('The plan is ready: tokens first, then the settings page.');
  check('a sub-session report is a line naming its session (linked), opening to what it said as Markdown', report && report.bold === 'tokens first' && report.words === 'Received message from Add dark mode to the settings page' && report.link === sessions.b.id, received);
  check('a message from another session is a line naming its sender', heard('The login fix is merged; rebase before you go on.')?.words === 'Received message from Fix the flaky login test', received);
  const bubbles = await js(win, `[...document.querySelectorAll('#transcript .msg.user')].map((m) => ({ text: m.querySelector('.bubble').innerText.trim(), from: m.querySelector('.from')?.innerText ?? '', bold: m.querySelector('.bubble strong')?.innerText ?? '' }))`);
  const said = (text) => bubbles.find((x) => x.text === text);
  check('a merged summary shows the summary and where it came from', said('Dark mode needs two new tokens and one stylesheet.')?.from === 'Merged from Add dark mode to the settings page', bubbles.slice(-2));
  check('a scheduled run shows the prompt the schedule holds', said('Run the API smoke test and report failures.')?.from === 'From a schedule', bubbles.slice(-1));
  check('no frame, id or tool hint is left on the page', !/\[Sub-session "|\[Message from|\[Merged from|\[Scheduled task|session_read|Carry out the task below/.test(await js(win, `document.getElementById('transcript').innerText`)));
  await js(win, `document.querySelector('#scroll').scrollTop = 0`);
  await shot(win, '4b-tools');

  // 5. Drive it: back to the running session, tap Allow, type and send a message (queued: the run is still going).
  await tap(win, '#open-sessions');
  await tap(win, '#session-list li:nth-child(1) button');
  await waitFor(win, `!!document.querySelector('.card.approval:not(.decided)')`);
  f.calls.length = 0;
  await tap(win, '.card.approval:not(.decided) button.primary');
  check('tapping Allow reached the runtime: allow once, session scope', await waitFor(win, `document.querySelector('.card.approval')?.classList.contains('decided')`) && JSON.stringify(f.calls.find((c) => c[0] === 'respondApproval')) === JSON.stringify(['respondApproval', 'ap-1', true, false, 'session', 'phone']), f.calls);
  f.status.set(A, { running: true });
  live.approvals = [];
  live.tools = [];
  f.emit(A, { type: 'tool_end', id: 't2', name: 'bash', result: 'PASS test/auth/login.test.ts\n  login\n    ✓ retries once on 503 (12 ms)\n\nTests: 1 passed', ok: true });
  store({ role: 'tool', tool_call_id: 't2', content: 'PASS test/auth/login.test.ts\n  login\n    ✓ retries once on 503 (12 ms)\n\nTests: 1 passed' });
  f.emit(A, { type: 'tool_start', id: 't3', name: 'list_directory', args: { path: 'test/auth' } });
  f.emit(A, { type: 'tool_end', id: 't3', name: 'list_directory', result: 'test/auth\n  login.test.ts', ok: true });
  store({ role: 'tool', tool_call_id: 't3', content: 'test/auth\n  login.test.ts' });
  // A command that exits non-zero, live: a red mark and its exit code, not a check mark.
  f.emit(A, { type: 'tool_start', id: 't4', name: 'bash', args: { command: 'npm run lint' } });
  f.emit(A, { type: 'tool_end', id: 't4', name: 'bash', result: 'src/auth/login.ts\n  3:1  error  no-unused-vars\n[exit code: 1]', ok: true });
  store({ role: 'assistant', content: '', tool_calls: [tc('t4', 'bash', { command: 'npm run lint' })] }, { role: 'tool', tool_call_id: 't4', content: 'src/auth/login.ts\n  3:1  error  no-unused-vars\n[exit code: 1]' });
  check('a live command that exited 1 shows as failed with "exit 1"', await waitFor(win, `(() => { const r = [...document.querySelectorAll('#transcript .tool')].pop(); return r && r.querySelector('.tool-arg').textContent === 'npm run lint' && r.querySelector('.tool-status').classList.contains('err') && r.querySelector('.tool-meta').textContent === 'exit 1'; })()`));
  await tap(win, '#input');
  win.webContents.insertText('Also add a test for three attempts');
  await sleep(100);
  await tap(win, '#send');
  check('the typed message reached runtime.send with origin remote', await waitFor(win, `document.querySelectorAll('.queued').length === 1`) && JSON.stringify(f.calls.find((c) => c[0] === 'send')) === JSON.stringify(['send', A, 'Also add a test for three attempts', [], { origin: 'remote' }]), f.calls.find((c) => c[0] === 'send'));
  check('the composer emptied and shows the message as queued, with Stop', (await js(win, `document.getElementById('input').value === '' && !document.getElementById('stop').hidden && document.querySelector('.queued .text').textContent`)) === 'Also add a test for three attempts');
  await shot(win, '5-driven');

  // 5b. The agent asks a question (ask_user): one answer is a tap; more than one is for the app.
  const LIB = { question: 'Which chart library should the dashboard use?', header: 'Library', options: [{ label: 'Chart.js', description: 'Small, canvas' }, { label: 'D3', description: 'Anything, more code' }], multiSelect: false };
  f.emit(A, { type: 'tool_start', id: 't5', name: 'ask_user', args: { questions: [LIB] } });
  f.emit(A, { type: 'question_request', id: 'qq-1', questions: [LIB] });
  check('a question shows as a card with its options as buttons', await waitFor(win, `document.querySelectorAll('.card.question:not(.decided) button.q-opt').length === 2`) && (await js(win, `document.querySelector('.card.question .card-title').textContent`)) === LIB.question);
  await shot(win, '5b-question');
  f.calls.length = 0;
  await tap(win, '.card.question:not(.decided) button.q-opt:nth-child(2)');
  check('tapping an option answers it: the label reaches the runtime', await waitFor(win, `document.querySelector('.card.question')?.classList.contains('decided')`) && JSON.stringify(f.calls.find((c) => c[0] === 'respondQuestion')) === JSON.stringify(['respondQuestion', 'qq-1', [{ selected: ['D3'] }]]), f.calls);
  f.emit(A, { type: 'question_resolved', id: 'qq-1', answers: [{ selected: ['D3'] }] });
  f.emit(A, { type: 'tool_end', id: 't5', name: 'ask_user', result: 'The user answered your question:\n- Library: D3', ok: true });
  const FEAT = { question: 'Which features first?', header: 'Features', options: [{ label: 'Export', description: '' }, { label: 'Filters', description: '' }], multiSelect: true };
  f.emit(A, { type: 'question_request', id: 'qq-2', questions: [FEAT] });
  check('a question with several answers says to answer in the app, with no buttons', await waitFor(win, `[...document.querySelectorAll('.card.question')].pop()?.querySelector('.q-elsewhere')?.textContent.startsWith('Answer this one on your Mac')`) && (await js(win, `[...document.querySelectorAll('.card.question')].pop().querySelectorAll('button').length`)) === 0);
  f.emit(A, { type: 'question_resolved', id: 'qq-2', answers: [{ selected: ['Export', 'Filters'] }] });
  check('answered on the Mac, the card says what was picked', await waitFor(win, `[...document.querySelectorAll('.card.question')].pop()?.querySelector('.decision')?.textContent === 'Export, Filters'`));

  // 5c. Browser cards, worded as the desktop words them: a site's first approval with its answer for the session, and
  // a purchase with Allow and Deny only; the action, the model's reason in grey under it, the amber note.
  const lastCard = `[...document.querySelectorAll('.card.approval')].pop()`;
  const cardInfo = () =>
    js(win, `(() => { const c = ${lastCard}; const probe = (v) => { const s = document.createElement('span'); s.style.color = 'var(' + v + ')'; document.body.append(s); const col = getComputedStyle(s).color; s.remove(); return col; };
      return { title: c.querySelector('.card-title').textContent, action: c.querySelector('.card-action')?.textContent ?? null, why: c.querySelector('.card-why')?.textContent ?? null, whyColor: c.querySelector('.card-why') ? getComputedStyle(c.querySelector('.card-why')).color : null, grey: probe('--text-400'),
        note: c.querySelector('.card-note')?.textContent ?? null, noteColor: c.querySelector('.card-note') ? getComputedStyle(c.querySelector('.card-note')).color : null, amber: probe('--warn'), reason: c.querySelector('.card-reason')?.textContent ?? null,
        buttons: [...c.querySelectorAll('.card-actions button')].map((b) => b.textContent).join('|'), decided: c.classList.contains('decided'), decision: c.querySelector('.decision')?.textContent ?? null }; })()`);
  const siteCard = { type: 'approval_request', id: 'ap-b1', name: 'browser_navigate', detail: 'Open docs.example.com\nTo read the retry guide the user linked', mode: 'ask', alwaysLabel: 'Allow docs.example.com for this session', projectLabel: 'Always allow docs.example.com', browser: { card: 'site', site: 'docs.example.com' } };
  live.approvals = [siteCard];
  f.status.set(A, { running: true, attention: 'approval' });
  f.emit(A, siteCard);
  await waitFor(win, `${lastCard}?.classList.contains('browser')`);
  let bc = await cardInfo();
  check("a browser site card reads as the desktop's: its title, the action, the reason in grey", bc.title === desktop.browserApproval(siteCard.browser).title && bc.action === 'Open docs.example.com' && bc.why === 'To read the retry guide the user linked' && bc.whyColor === bc.grey && bc.note === null, bc);
  check('… with Deny, Allow docs.example.com for this session and Allow (no Always: that is for the Mac)', bc.buttons === 'Deny|Allow docs.example.com for this session|Allow', bc.buttons);
  await shot(win, '5c-browser-site');
  f.calls.length = 0;
  await tap(win, `.card.approval:not(.decided) button[data-a="session"]`);
  await waitFor(win, `${lastCard}.classList.contains('decided')`);
  bc = await cardInfo();
  check('… "for this session" reaches the runtime and the card says so, as the desktop does', JSON.stringify(f.calls.find((c) => c[0] === 'respondApproval')) === JSON.stringify(['respondApproval', 'ap-b1', true, true, 'session', 'phone']) && bc.decision === desktop.browserDecision(siteCard.browser, true, 'session'), { calls: f.calls, bc });
  const buyCard = { type: 'approval_request', id: 'ap-b2', name: 'browser_click', detail: 'Click "Pay now" on shop.example\nTo finish the order the user asked for', mode: 'bypass', reason: '"Pay now" looks like a purchase', alwaysLabel: '', projectLabel: '', note: 'This looks like a payment page', browser: { card: 'purchase', site: 'shop.example' } };
  live.approvals = [buyCard];
  f.status.set(A, { running: true, attention: 'approval' });
  f.emit(A, buyCard);
  await waitFor(win, `${lastCard}?.dataset.site === 'shop.example'`);
  bc = await cardInfo();
  check('a purchase card: the desktop\'s title, what was seen, the action and reason, the amber note', bc.title === desktop.browserApproval(buyCard.browser).title && /looks like a purchase/.test(bc.reason ?? '') && bc.action === 'Click "Pay now" on shop.example' && bc.why === 'To finish the order the user asked for' && bc.note === 'This looks like a payment page' && bc.noteColor === bc.amber, bc);
  check('… with Allow and Deny only', bc.buttons === 'Deny|Allow', bc.buttons);
  await shot(win, '5c-browser-purchase');
  f.calls.length = 0;
  await tap(win, `.card.approval:not(.decided) button[data-a="deny"]`);
  await waitFor(win, `${lastCard}.classList.contains('decided')`);
  bc = await cardInfo();
  check('… Deny reaches the runtime and the card says it was denied there, as the desktop does', JSON.stringify(f.calls.find((c) => c[0] === 'respondApproval')) === JSON.stringify(['respondApproval', 'ap-b2', false, false, 'session', 'phone']) && bc.decision === desktop.browserDecision(buyCard.browser, false, 'once'), { calls: f.calls, bc });
  // A message to an unrelated session: Deny, "Allow messages to … for this session" and Allow, as on the Mac
  const sendCard = { type: 'approval_request', id: 'ap-s1', name: 'session_send', detail: `Send to session "${sessions.b.title}" (${sessions.b.id}):\n\nThe API client is split; rebase on it.`, mode: 'ask', alwaysLabel: `Allow messages to "${sessions.b.title}" for this session`, projectLabel: '' };
  live.approvals = [sendCard];
  f.status.set(A, { running: true, attention: 'approval' });
  f.emit(A, sendCard);
  await waitFor(win, `${lastCard}?.querySelector('.card-title')?.textContent.startsWith('Send a message')`);
  bc = await cardInfo();
  check('a message card names the session as the desktop does and offers Deny, "Allow messages to … for this session" and Allow', bc.title === desktop.agentApproval('session_send', sendCard.detail).title && bc.buttons === `Deny|Allow messages to "${sessions.b.title}" for this session|Allow`, bc);
  f.calls.length = 0;
  await tap(win, `.card.approval:not(.decided) button[data-a="session"]`);
  await waitFor(win, `${lastCard}.classList.contains('decided')`);
  bc = await cardInfo();
  check('… "for this session" reaches the runtime', JSON.stringify(f.calls.find((c) => c[0] === 'respondApproval')) === JSON.stringify(['respondApproval', 'ap-s1', true, true, 'session', 'phone']) && bc.decision === 'Allowed for this session', { calls: f.calls, bc });
  f.status.set(A, { running: true });
  live.approvals = [];

  // What a write does to its file: the difference, in the card and in the call's row
  const change = { kind: 'overwrite', added: 2, removed: 1, hunks: [{ old: 3, new: 3, lines: [' ', '-const port = 3000;', '+const port = Number(process.env.PORT);', ' '] }, { old: 40, new: 40, lines: [' }', '+// <the> end'] }] };
  f.emit(A, { type: 'tool_start', id: 'w1', name: 'write_file', args: { path: 'src/server.ts', content: 'x' } });
  f.emit(A, { type: 'approval_request', id: 'ap-w', name: 'write_file', detail: '/Users/dev/web/src/server.ts\n(1204 characters)', mode: 'ask', alwaysLabel: 'Allow edits for this session', projectLabel: '', callId: 'w1', change });
  await waitFor(win, `${lastCard}?.querySelector('.card-title')?.textContent.startsWith('Overwrite')`);
  const write = await js(win, `(() => { const c = ${lastCard}; const of = (s) => [...c.querySelectorAll(s)].map((x) => x.textContent); return { title: of('.card-title')[0], path: of('.card-path')[0], add: of('.cl.add .cl-no'), text: of('.cl.add .cl-text')[1], del: of('.cl.del .cl-no'), gap: of('.cl.gap').join() }; })()`);
  check('a write over a file: the card asks to overwrite it and shows what changes', JSON.stringify(write) === JSON.stringify({ title: 'Overwrite server.ts?', path: '/Users/dev/web/src/server.ts +2 −1', add: ['4', '41'], text: '// <the> end', del: ['4'], gap: '34 unchanged lines' }), write);
  await js(win, `${lastCard}.scrollIntoView({ block: 'end' })`);
  await shot(win, '5d-overwrite');
  f.emit(A, { type: 'approval_resolved', id: 'ap-w', ok: true, scope: 'once' });
  f.emit(A, { type: 'tool_end', id: 'w1', name: 'write_file', result: 'Wrote 1204 bytes to /Users/dev/web/src/server.ts', ok: true, change });
  const row = `[...document.querySelectorAll('#transcript .tool')].find((t) => t.querySelector('.tool-arg').textContent === 'src/server.ts')`;
  check('… and its row counts the same', await waitFor(win, `${row}?.querySelector('.tool-meta').textContent.trim() === '+2 −1'`));
  await js(win, `${row}.open = true`);
  check('… and opens to the same lines', await waitFor(win, `${row}.querySelectorAll('.cl.add').length === 2`));

  // 6. The queued message is delivered and the run ends.
  f.emit(A, { type: 'queue_delivered', id: 'q-1' });
  f.emit(A, { type: 'user_message', text: 'Also add a test for three attempts', images: 0, origin: 'queue' });
  f.emit(A, { type: 'tasks_updated', tasks: [{ id: '1', title: 'Make backoff configurable', status: 'completed' }, { id: '2', title: 'Fix the login test', status: 'completed' }, { id: '3', title: 'Add a three-attempt test', status: 'in_progress' }] });
  // A pull request opened and an artifact made during the run: the artifact's card at once, the pull request's under the reply
  f.emit(A, { type: 'tool_start', id: 'pr-1', name: 'bash', args: { command: 'git push -u origin fix-login && gh pr create --fill' } });
  f.emit(A, { type: 'tool_end', id: 'pr-1', name: 'bash', result: 'https://github.com/BrandeisPatrick/web/pull/41\n[exit code: 0]', ok: true });
  f.emit(A, { type: 'artifact', action: 'created', artifact: { id: 'notes', sessionId: A, title: 'Login fix notes', kind: 'html', version: 1, createdAt: 0, updatedAt: 0, bytes: 10, url: 'artifact://view/x/notes', path: '/secret/path' } });
  for (const chunk of ['Added ', '`retries three times`', ' to the suite; ', 'all **4** tests pass.']) f.emit(A, { type: 'text_delta', text: chunk });
  f.emit(A, { type: 'text_done' });
  f.emit(A, { type: 'assistant_message', text: 'Added `retries three times` to the suite; all **4** tests pass.', toolCalls: 0 });
  live.running = false;
  f.status.set(A, { running: false });
  f.emit(A, { type: 'run_end', reason: 'done' });
  check('run end: queue cleared, Stop hidden, idle mark', await waitFor(win, `document.getElementById('queue').hidden && document.getElementById('stop').hidden && document.getElementById('mark').classList.contains('idle')`));
  const cardsA = await js(win, `(() => { const r = [...document.querySelectorAll('#transcript > .msg.assistant')].pop(); const b = r.nextElementSibling; const art = [...document.querySelectorAll('#transcript .chat-card.file')].pop(); return { under: b?.classList.contains('chat-cards') ? [...b.querySelectorAll('.chat-card')].map((c) => c.querySelector('.chat-card-title').textContent) : null, artifact: art && art.querySelector('.chat-card-title').textContent + ' | ' + art.querySelector('.chat-card-meta').textContent, leaked: document.body.innerHTML.includes('/secret/path') }; })()`);
  check('cards, live: the pull request under the reply, the artifact as a card that says it is on the Mac', JSON.stringify(cardsA.under) === JSON.stringify(['BrandeisPatrick/web #41']) && cardsA.artifact === 'Login fix notes | Artifact · HTML · on your Mac' && !cardsA.leaked, cardsA);
  check('the delivered message appears once', (await js(win, `[...document.querySelectorAll('.msg.user .bubble')].filter(b => b.textContent === 'Also add a test for three attempts').length`)) === 1);
  await shot(win, '6-done');

  // 6a. A session with a goal (/goal in the window): its line over the message box, opened to why it is paused, and gone with it
  f.app.store.get(A).goal = { condition: 'npm test passes five times in a row', state: 'paused', setAt: 1, checks: 3, reason: 'The last run still had 1 failure.', paused: 'It needs you.' };
  f.emit(A, { type: 'user_message', text: '[Goal check 3. Sent by the app, not typed by the user.]\nNot met yet: 1 test still fails.\n\nKeep working until the goal holds. In the user\'s words it is:\nnpm test passes five times in a row', images: 0, origin: 'goal' });
  f.emit(A, { type: 'session_changed', session: f.toMeta(f.app.store.get(A)) });
  check('goal: its line, with the state and the count', await waitFor(win, `document.getElementById('goal').innerText.replace(/\\s+/g, ' ').trim() === 'Goal paused npm test passes five times in a row 3 checks'`), await js(win, `document.getElementById('goal').innerText`));
  check("goal: the check's message shows without its frame", await js(win, `[...document.querySelectorAll('.msg.user')].pop().innerText.includes('Not met yet: 1 test still fails.') && !document.getElementById('transcript').innerText.includes('Sent by the app')`));
  await js(win, `document.querySelector('#goal summary').click()`);
  check('goal: opened, why it is paused and what the last check said', await js(win, `/It needs you\\.[\\s\\S]*Last check: The last run still had 1 failure\\./.test(document.getElementById('goal').innerText)`));
  await shot(win, '6a-goal');
  delete f.app.store.get(A).goal;
  f.emit(A, { type: 'session_changed', session: f.toMeta(f.app.store.get(A)) });
  check('goal: cleared, the line goes', await waitFor(win, `document.getElementById('goal').hidden`));

  // 6b. Calls Auto mode blocked: one of the turn's tool rows each ("Blocked <command>", never its description), the
  // count on the turn's line under its message, Allow inside the opened row.
  f.emit(A, { type: 'auto_blocked', block: { id: 'bk1', sessionId: A, name: 'bash', what: 'git push --force origin main', desc: 'Push the rewritten history', full: 'git push --force origin main', reason: '[Destructive Git] force-pushes over remote history', at: Date.now() } });
  f.emit(A, { type: 'auto_blocked', block: { id: 'bk2', sessionId: A, name: 'bash', what: 'npm publish --access public', reason: '[Publishing] publishes the package', at: Date.now() } });
  check('blocked: two rows', await waitFor(win, `document.querySelectorAll('#transcript .tool.blocked').length === 2`));
  const blocked = await js(win, `({ rows: [...document.querySelectorAll('#transcript .tool.blocked')].map((d) => (d.querySelector('.tool-verb').textContent + ' ' + d.querySelector('.tool-arg').textContent).trim()), lines: [...document.querySelectorAll('#transcript .turn-line:not([hidden])')].map((n) => n.innerText.trim()), allow: [...document.querySelectorAll('#transcript .tool.blocked .blocked-end button')].length, reason: document.querySelector('#transcript .tool.blocked .blocked-reason')?.textContent ?? '' })`);
  check('blocked: "Blocked <command>", never the call\'s description; Allow in each; the reason inside', JSON.stringify(blocked.rows) === JSON.stringify(['Blocked git push --force origin main', 'Blocked npm publish --access public']) && blocked.allow === 2 && blocked.reason === '[Destructive Git] force-pushes over remote history', blocked);
  check('blocked: the turn\'s line counts them', JSON.stringify(blocked.lines) === JSON.stringify(['2 blocked']), blocked.lines);
  await js(win, `document.querySelector('#transcript .tool.blocked').open = true; document.querySelector('#transcript .tool.blocked').scrollIntoView({ block: 'center' })`);
  await sleep(200);
  await shot(win, '6b-blocked');

  // 6c. The next-step card (next_step): recap and question as text, the replies as buttons; a tap sends the label as
  // a typed message would; the user's message quiets the card, the chosen reply kept. The call has no row.
  f.emit(A, { type: 'tool_start', id: 'ns1', name: 'next_step', args: { recap: 'The login test passes; nothing is pushed.', question: 'Open a <b>pull request</b>?', replies: ['Yes, open it', 'Not yet'] } });
  f.emit(A, { type: 'tool_end', id: 'ns1', name: 'next_step', result: 'The card is shown under your reply. End your turn now; the user answers with their next message.', ok: true });
  check('next step: the card shows', await waitFor(win, `Boolean(document.querySelector('#transcript .next-step'))`));
  const step = await js(win, `(() => { const c = document.querySelector('#transcript .next-step'); return { recap: c.querySelector('.next-step-recap').textContent, question: c.querySelector('.next-step-question').textContent, markup: c.querySelectorAll('b').length, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent + (b.classList.contains('primary') ? '*' : '')), row: [...document.querySelectorAll('#transcript .tool')].some((t) => /next_step|Next step/.test(t.textContent)) }; })()`);
  check('next step: recap, question as text, two replies (the first primary), no tool row', step.recap === 'The login test passes; nothing is pushed.' && step.question === 'Open a <b>pull request</b>?' && step.markup === 0 && JSON.stringify(step.buttons) === JSON.stringify(['Yes, open it*', 'Not yet']) && !step.row, step);
  // The reply comes after the call (as the tool asks): the card moves under it
  for (const chunk of ['The suite ', 'passes; ', 'opening a pull request is up to you.']) f.emit(A, { type: 'text_delta', text: chunk });
  f.emit(A, { type: 'text_done' });
  f.emit(A, { type: 'assistant_message', text: 'The suite passes; opening a pull request is up to you.', toolCalls: 0 });
  check('next step: the reply written after the call sits above the card', await waitFor(win, `(() => { const c = document.querySelector('#transcript .next-step'); const p = c.previousElementSibling; return p && p.classList.contains('assistant') && p.innerText.includes('opening a pull request is up to you'); })()`));
  await js(win, `document.querySelector('#transcript .next-step').scrollIntoView({ block: 'center' })`);
  await sleep(200);
  await shot(win, '6c-next-step');
  const sendsBefore = f.calls.filter((c) => c[0] === 'send').length;
  await js(win, `(() => { const i = document.getElementById('input'); i.value = 'my draft'; i.dispatchEvent(new Event('input')); })()`);
  await js(win, `[...document.querySelectorAll('#transcript .next-step button')].find((b) => b.textContent === 'Not yet').click()`);
  check('next step: a tap sends the label', await waitFor(win, `true`) && (await (async () => { for (let i = 0; i < 40 && f.calls.filter((c) => c[0] === 'send').length === sendsBefore; i++) await sleep(50); const last = f.calls.filter((c) => c[0] === 'send').pop(); return last && last[2] === 'Not yet'; })()), f.calls.filter((c) => c[0] === 'send').pop());
  f.emit(A, { type: 'user_message', text: 'Not yet', images: 0, origin: 'remote' });
  check('next step: the tap left the draft in the chat bar', (await js(win, `document.getElementById('input').value`)) === 'my draft');
  await js(win, `(() => { const i = document.getElementById('input'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
  check('next step: the message quiets the card, "Not yet" kept', await waitFor(win, `(() => { const c = document.querySelector('#transcript .next-step'); const b = [...c.querySelectorAll('button')]; return !c.classList.contains('live') && b.length === 1 && b[0].textContent === 'Not yet' && b[0].disabled && b[0].classList.contains('chosen'); })()`));

  // 6d. A card while the run goes on: a tap sends nothing; a reply that would run a command is not offered; hidden
  // direction and zero-width characters are gone from its words
  live.running = true;
  f.status.set(A, { running: true });
  f.emit(A, { type: 'run_start' });
  f.emit(A, { type: 'tool_start', id: 'ns2', name: 'next_step', args: { recap: 'Ready\u200b to \u202eship\u202c.', question: 'Ship it?', replies: ['Ship it', '/compact'] } });
  f.emit(A, { type: 'tool_end', id: 'ns2', name: 'next_step', result: 'ok', ok: true });
  await waitFor(win, `document.querySelectorAll('#transcript .next-step').length === 2`);
  const sends2 = f.calls.filter((c) => c[0] === 'send').length;
  const card2 = await js(win, `(() => { const c = [...document.querySelectorAll('#transcript .next-step')].pop(); c.querySelector('button').click(); return { recap: c.querySelector('.next-step-recap').textContent, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent) }; })()`);
  await sleep(300);
  check('next step, running: a tap sends nothing', f.calls.filter((c) => c[0] === 'send').length === sends2, f.calls.filter((c) => c[0] === 'send').slice(sends2));
  check('next step: no reply that starts with "/", and the words without hidden characters', JSON.stringify(card2.buttons) === JSON.stringify(['Ship it']) && card2.recap === 'Ready to ship .', card2);
  live.running = false;
  f.status.set(A, { running: false });
  f.emit(A, { type: 'run_end', reason: 'done' });
  await waitFor(win, `document.getElementById('stop').hidden`);

  await waitingFlows(win, flows, (text) => f.emit(A, { type: 'user_message', text, images: 0, origin: 'flow', from: 'flow weekly-report' }));

  // 7. Desktop width.
  win.setSize(1100, 800);
  await sleep(300);
  await shot(win, '7-desktop');

  // 8. The link dies after newLink.
  win.setSize(390, 844);
  await f.handlers['remote.newLink']();
  check('the page says the link no longer works', await waitFor(win, `document.body.innerText.includes('no longer works')`, 8000));
  await shot(win, '8-dead');

  check('no console errors (CSP violations included)', consoleErrors.length === 0, consoleErrors);
  await f.quit();
  console.log(failures ? `\n${failures} FAILED` : '\nALL OK');
  electron.exit(failures ? 1 : 0);
}

electron.whenReady().then(() =>
  main().catch((err) => {
    console.log('CRASH', err && err.stack);
    electron.exit(1);
  }),
);
