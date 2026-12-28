// Live check of a command the agent left running in the Terminal pane, with the mock model: the agent ends its turn, the
// command ends, a quiet line says so and the agent goes on by itself; the same after a reload.
// Run: npm run build && node test/live/command-ends.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const app = await launch({ mode: 'bypass', mock: true, size: { width: 1300, height: 800 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const chat = `document.querySelector('#messages').innerText`;
  try {
    app.mock.state.replies.push(
      { content: '', toolCalls: [{ id: 'l1', name: 'load_tools', args: { groups: ['terminal'] } }] },
      { content: '', toolCalls: [{ id: 't1', name: 'terminal_run', args: { command: "echo 'Compiling 214 files'; sleep 4; echo '2 errors in src/login.ts'; (exit 2)", timeout_ms: 1000 } }] },
      { content: 'The build is running in the Terminal pane. I will look at the result when it ends.' },
      { content: 'The build failed with 2 errors in src/login.ts. I will fix those now.' },
    );
    await app.send('Build it and fix what fails');
    await app.waitFor(`${chat}.includes('when it ends.')`, 30_000, 'the first answer');
    check('the turn ends while the command runs', !(await app.evaluate(chat)).includes('ended with exit code'));
    await app.waitFor(`${chat}.includes('I will fix those now')`, 20_000, 'the agent going on');
    await app.settle();
    const said = await app.evaluate(chat);
    check('a quiet line says which command ended, and how', /Terminal tab-\d+: "echo 'Compiling 214 files'; .*" ended with exit code 2 after \d s/.test(said), said);
    check('what it printed is not in the chat', !/^2 errors in src\/login\.ts$/m.test(said), said);
    const last = app.mock.state.requests.at(-1);
    check('the agent has it', JSON.stringify(last.payload ?? last.body ?? last).includes('Compiling 214 files\\n2 errors in src/login.ts'));
    await app.screenshotThemes(path.join(shots, 'command-ends'));
    await app.evaluate('location.reload()').catch(() => undefined);
    await app.waitFor(`document.querySelector('#messages')?.innerText.includes('I will fix those now')`, 20_000, 'the chat after a reload');
    const again = await app.evaluate(chat);
    check('the same line after a reload', /ended with exit code 2 after \d s/.test(again) && !/^2 errors in src\/login\.ts$/m.test(again), again);
    check('no errors in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the test ran to its end', false, String(err && err.stack));
    await app.screenshot(path.join(shots, 'command-ends-failed.png')).catch(() => {});
  }
  await app.close();
  console.log(`Screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
