// Live check of /goal in the real app: typed in the composer it becomes the message, the strip over the chat bar says
// what the session works toward, a check that says "not yet" is one quiet line in the chat and the run goes on, the
// strip ends in "Goal met"; a goal that needs the user is paused with Resume; × clears it; another session has none and
// coming back shows it again. With the mock model.
// Run: npm run build && node test/live/goal.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');
const { startMock } = require('../support/mock-model.js');

const js = (v) => JSON.stringify(v);

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-goal-'));
  const project = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-goal-project-'))), 'slugs');
  const write = (file, text) => (fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true }), fs.writeFileSync(path.join(project, file), text));
  write('package.json', js({ name: 'slugs', version: '1.0.0', scripts: { test: 'node test.js' } }));
  write('slug.js', "module.exports = (s) => s.toLowerCase().replace(/ /g, '-');\n");
  write('test.js', "const slug = require(process.cwd() + '/slug.js');\nconst cases = { 'Hello World': 'hello-world', 'Hello,  World': 'hello-world', 'Hello World!': 'hello-world' };\nlet failed = 0;\nfor (const [from, to] of Object.entries(cases)) {\n  const ok = slug(from) === to;\n  if (!ok) failed++;\n  console.log(`${ok ? 'ok  ' : 'FAIL'} ${from} -> ${slug(from)}`);\n}\nconsole.log(`${failed} failed`);\nprocess.exit(failed ? 1 : 0);\n");
  const mock = await startMock();
  const { state } = mock;
  const providers = { gateway: { type: 'openai-compatible', label: 'Gateway', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } };
  const app = await launch({ project, mock: true, mode: 'bypass', size: { width: 1440, height: 900 }, config: { provider: 'gateway', providers, autoTitles: false }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const list = () => ev('oc.sessions.list()');
  const idle = () => app.waitFor(`(async () => { const l = await oc.sessions.list(); return l.length > 0 && l.every((m) => !m.status?.running); })()`, 15_000, 'every run to end');
  const strip = `document.querySelector('#goal-strip')`;
  const says = () => ev(`${strip}.hidden ? '' : ${strip}.innerText.replace(/\\s+/g, ' ').trim()`);
  const isCheck = (p) => String(p.messages?.[0]?.content).startsWith('You are the goal check');
  const judge = (decision, reason, more = {}) => state.replies.push({ nonStream: true, when: isCheck, content: js({ decision, reason }), ...more });
  const say = (content, more = {}) => state.replies.push({ content, ...more });
  let n = 0;
  const tool = (name, args, content = '') => say(content, { toolCalls: [{ id: `c${++n}`, name, args: js(args) }] });
  const held = () => {
    let release;
    const promise = new Promise((r) => (release = r));
    return { held: promise, release };
  };
  try {
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('mock-model')`, 15_000, 'the pill');
    if ((await ev(`document.querySelector('#pane-toggle').getAttribute('aria-pressed')`)) === 'true') await app.click('#pane-toggle');
    check('no goal: no strip', (await says()) === '');

    // ---------- Set, checked, sent on ----------
    const goal = 'npm test passes, without changing test.js';
    const checking = held();
    const working = held();
    tool('read_file', { path: 'slug.js' }, 'I will look at the function and its tests first.');
    tool('write_file', { path: 'slug.js', content: "module.exports = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');\n" });
    tool('bash', { command: 'npm test', description: 'Run the tests' });
    say('Runs of spaces and commas now become one dash. That should cover it.');
    judge('not_yet', 'npm test still reports 1 failure: "Hello World!" gives "hello-world-".', { held: checking.held });
    tool('write_file', { path: 'slug.js', content: "module.exports = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');\n" });
    say('', { held: working.held, toolCalls: [{ id: 'cx', name: 'bash', args: js({ command: 'npm test', description: 'Run the tests' }) }] });
    say('All three cases pass now: a dash at either end is dropped.');
    judge('met', 'npm test ends with "0 failed", and test.js was not changed.');
    await app.send(`/goal ${goal}`);
    await app.waitFor(`/Checking the goal/.test(document.querySelector('#status-text').innerText)`, 15_000, 'the check');
    check('the goal is the message, and the command has no row of its own', same(await ev(`[...document.querySelectorAll('#messages > .msg.user')].map((m) => m.innerText.trim())`), [goal]), await ev(`[...document.querySelectorAll('#messages > .msg.user')].map((m) => m.innerText)`));
    check('the strip shows it at once', (await says()) === `Goal ${goal}`, await says());
    checking.release();
    await app.waitFor(`document.querySelector('.session-msg.goal')`, 10_000, "the check's line");
    const line = `document.querySelector('.session-msg.goal')`;
    check('"not yet" is one quiet line in the chat', /^Goal check 1 · Not met yet: npm test still reports 1 failure/.test(await ev(`${line}.innerText`)), await ev(`${line}.innerText`));
    check('… the strip has it too, with the count', /Not met yet: npm test still reports 1 failure.* 1 check$/.test(await says()), await says());
    check('… and the run goes on', (await ev(`document.querySelector('#stop-btn').offsetParent !== null`)) === true);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'goal-working'));
    working.release();
    await idle();
    await app.waitFor(`${strip}.dataset.state === 'met'`, 5000, 'met');
    check('met: said in the strip, with how many checks and why', /^Goal met .* npm test ends with "0 failed", and test\.js was not changed\. 2 checks$/.test(await says()), await says());
    check('… and there is nothing to resume', (await ev(`document.querySelector('.goal-resume').offsetParent`)) === null);
    check('the tests do pass', require('node:child_process').spawnSync('npm', ['test'], { cwd: project }).status === 0);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'goal-met'));
    await app.click('.goal-clear');
    await app.waitFor(`${strip}.hidden`, 5000, 'the strip to go');

    // ---------- It needs the user ----------
    say('Should slugs keep accents ("café") or drop them ("cafe")? Both are common, and links that exist already would change.');
    judge('user', 'It asks whether slugs keep accents, which changes existing links.');
    await app.send('/goal slugs of accented titles are right and tested');
    await idle();
    await app.waitFor(`${strip}.dataset.state === 'paused'`, 5000, 'paused');
    check('a question for the user pauses it', /^Goal paused slugs of accented titles .* It needs you\. It asks whether slugs keep accents/.test(await says()) && (await ev(`document.querySelector('.goal-resume').offsetParent !== null`)), await says());
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'goal-paused'));
    const first = await ev(`oc.sessions.list().then((l) => l[0].id)`);

    // ---------- Another session, and back ----------
    await app.click('#new-session-btn');
    await app.waitFor(`${strip}.hidden`, 5000, 'no goal in a new session');
    await ev(`document.querySelector('.session-item[data-id="${first}"]').click()`);
    await app.waitFor(`!${strip}.hidden && ${strip}.dataset.state === 'paused'`, 5000, 'the goal again');
    check('another session has none; coming back shows it', /^Goal paused/.test(await says()));
    say('Dropping them, then: "café" becomes "cafe".');
    judge('met', 'The agent settled it and the tests cover it.');
    await app.click('.goal-resume');
    await app.waitFor(`${strip}.dataset.state === 'met'`, 10_000, 'met');
    await idle();
    check('Resume goes on without a message of the user, as a line in the chat', /Goal resumed/.test(await ev(`document.querySelector('#messages').innerText`)));

    // ---------- A command that checks it ----------
    write('test.js', "const slug = require(process.cwd() + '/slug.js');\nif (slug('Straße') !== 'strasse') {\n  console.log('FAIL Straße -> ' + slug('Straße'));\n  process.exit(1);\n}\nconsole.log('ok');\n");
    const fixing = held();
    say('It should work already.');
    say('', { held: fixing.held, toolCalls: [{ id: 'cy', name: 'write_file', args: js({ path: 'slug.js', content: "module.exports = (s) => s.toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');\n" }) }] });
    say('An ß is two letters now.');
    await app.send('/goal --check "node test.js" slugs of German titles are right, without changing test.js');
    await app.waitFor(`/exit code 1/.test(${strip}.innerText)`, 15_000, "the command's answer");
    check('the strip shows the command and what it said', /^Goal slugs of German titles are right, without changing test\.js node test\.js Not met yet: node test\.js ended with exit code 1\. It printed last: FAIL Straße -> stra-e 1 check$/.test(await says()), await says());
    const told = `[...document.querySelectorAll('.session-msg.goal')].at(-1)`;
    check('… the chat has it on one line', (await ev(`${told}.querySelector('.session-msg-words').textContent`)) === 'Goal check 1 · Not met yet: node test.js ended with exit code 1.', await ev(`${told}.innerText`));
    await ev(`${told}.querySelector('details').open = true`);
    check('… which opens to the end of the output', /FAIL Straße -> stra-e/.test(await ev(`${told}.querySelector('pre').innerText`)));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'goal-command'));
    fixing.release();
    await idle();
    await app.waitFor(`${strip}.dataset.state === 'met'`, 5000, 'met');
    check('met at exit code 0, and no model was asked', /^Goal met .* node test\.js ended without an error\. 2 checks$/.test(await says()), await says());

    // ---------- /goal by itself, and the next message ----------
    await app.send('/goal');
    await app.waitFor(`/Goal: slugs of German titles/.test(document.querySelector('#messages').innerText)`, 5000, 'the status');
    check('/goal says where it stands', /Met\. Checked 2 times/.test(await ev(`document.querySelector('#messages').innerText`)));
    say('You are welcome.');
    await app.send('Thanks');
    await idle();
    await app.waitFor(`${strip}.hidden`, 5000, 'the strip to go');
    check('the next message puts it away', !(await list())[0].goal);
    check('nothing went wrong in the window', !app.errors().length, app.errors());
  } finally {
    await app.close();
    mock.close?.();
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('FAIL', err);
  process.exit(1);
});

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
