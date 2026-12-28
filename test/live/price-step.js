// Live check of a long session on a model that costs more past a length, with the mock model: the context meter says
// where the session is shortened and why, the Context panel names the part that costs more, and the session is shortened
// there although the window has room for far more. Settings turns it off.
// Run: npm run build && node test/live/price-step.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-price-')));
  for (let i = 1; i <= 8; i++) fs.writeFileSync(path.join(project, `part${i}.txt`), `Part ${i}\n${'A line of the report that is read. '.repeat(500)}\n`);
  fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Keep the figures as they are.\n');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-profile-'));
  fs.mkdirSync(path.join(profile, 'home-config'));
  fs.writeFileSync(path.join(profile, 'home-config', 'settings.json'), JSON.stringify({ prices: { 'mock-model': { input: 1, output: 5, long: { over: 100_000, input: 2, output: 7.5 } } }, portkey: { contextWindow: 1_000_000 } }));
  const app = await launch({
    profile,
    ownsProfile: true,
    mode: 'bypass',
    mock: true,
    project,
    size: { width: 1440, height: 900 },
    args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean),
  });
  const ev = (x) => app.evaluate(x);
  const usage = (n) => ({ prompt_tokens: n, completion_tokens: 40 });
  const read = (i, n) => ({ content: '', usage: usage(n), toolCalls: [{ id: `p${i}-${n}`, name: 'read_file', args: { path: `part${i}.txt` } }] });
  const popover = async () => {
    await app.realClick(`document.querySelector('#context-meter')`);
    await app.waitFor(`Boolean(document.querySelector('.ctx-head .ctx-meta'))`, 5000, 'the meter\'s popover');
    await app.waitFor(`Boolean(document.querySelector('.ctx-slices'))`, 5000, 'its list').catch(() => {});
    await app.settle();
    return ev(`document.querySelector('.ctx-head').closest('[role]')?.innerText ?? document.querySelector('.ctx-head').parentElement.innerText`);
  };
  try {
    app.mock.state.summary = '## 1. Request and intent\nRead the report, part by part, and keep the figures.\n\n## 8. Next step\nRead part 8.';
    app.mock.state.replies.push(read(1, 20_000), read(2, 30_000), read(3, 40_000), { content: 'Three parts read.', usage: usage(50_000) });
    await app.send('Read the first three parts of the report');
    await app.waitIdle();
    app.mock.state.replies.push(read(4, 60_000), read(5, 70_000), { content: 'Five parts read.', usage: usage(84_000) });
    await app.send('And the next two');
    await app.waitIdle();
    const text = await popover();
    check('the meter says where the session is shortened, and why', /auto-compacts at 90k, before requests cost more \(over 100k\)/.test(text), text);
    check('… and names what lies past it', /Costs more \(over 100k\)/.test(text));
    await app.screenshotThemes(path.join(shots, 'price-step-meter'));
    await app.key('Escape');
    const panel = await app.frameEval('mod://context', 'document.body.innerText');
    check('the Context panel too', /Costs more \(over 100k\)/.test(panel) && /until auto-compact/.test(panel), panel);

    // What is behind a number opens under its own row, and nothing is listed twice
    const rows = () => app.frameEval('mod://context', `[...document.querySelectorAll('.list > li')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())`);
    const names = (await rows()).map((r) => r.replace(/ [\d<].*$/, ''));
    check('the Context panel names each part once', names.length > 3 && names.includes('Instructions files') && new Set(names).size === names.length, names);
    await app.frameEval('mod://context', `document.querySelector('.fold[data-key="instructions"]').click()`);
    const files = (await rows()).find((r) => r.startsWith('Instructions files'));
    check('… and opens a part under its own row', /^Instructions files \S+ \S+ .*AGENTS\.md/.test(files) && (await app.frameEval('mod://context', `document.querySelector('.fold[data-key="instructions"]').getAttribute('aria-expanded')`)) === 'true', files);
    check('… one with nothing more to tell does not open', await app.frameEval('mod://context', `!document.querySelector('.fold[data-key="skills"]') && Boolean(document.querySelector('.row[data-key="skills"]'))`));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'context-panel'));

    app.mock.state.replies.push(read(6, 88_000), read(7, 95_000), { content: 'Seven parts read.', usage: usage(41_000) });
    await app.send('Go on with six and seven');
    await app.waitIdle();
    const divider = await app.waitFor(`document.querySelector('#messages .compaction')?.innerText`, 5000, 'the divider');
    check('the session was shortened there, with room for ten times more', /^Compacted · /.test(divider), divider);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'price-step-after'));

    await app.openSettings('models');
    await ev(`(() => { const adv = document.querySelector('#sp-sec-models .sp-page-advanced'); if (adv && !adv.classList.contains('open')) adv.querySelector('.sp-disclosure').click(); })()`);
    check('Settings has the switch, on', await ev(`document.querySelector('#sp-row-compactBeforePriceStep input')?.checked`));
    await ev(`document.querySelector('#sp-row-compactBeforePriceStep input').click()`);
    await app.waitFor(`document.querySelector('#context-meter').getAttribute('data-tip')?.includes('80%') || document.querySelector('#context-meter').title?.includes('80%')`, 5000, 'the meter to follow').catch(() => {});
    const tip = await ev(`(document.querySelector('#context-meter').dataset.tip || document.querySelector('#context-meter').getAttribute('aria-label') || '')`);
    check('off: the meter goes by the window again', /auto-compacts at 80%/.test(tip), tip);
    check('no errors in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the run', false, String((err && err.stack) || err));
  } finally {
    await app.close();
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
