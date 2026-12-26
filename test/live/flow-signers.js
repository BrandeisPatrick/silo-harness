// Live check of who may sign, in the real window over real runs (commands only, no model): a page without Approve for
// the account that may not, with who has to, and the line where one account signs as two people. Screenshots in light
// and dark, at 1440 and at 960 wide.
// Run: npm run build && node test/live/flow-signers.js [shots-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-signers-shots-'));
fs.mkdirSync(SHOTS, { recursive: true });
const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const me = os.userInfo().username;
const FLOW = (name, second) => `---
name: ${name}
description: Holds the orders of the week against the budget, and has them signed by two people.
---

## Count
- run: echo "12 orders, 48,200 euros in all. Two are above the limit of their department." > orders.md; cat orders.md

## Finance signs
- person: finance director
- gets: Count
Do these orders fit the budget of the quarter?

## Purchasing signs
- person: ${second}
- gets: Count
May these orders go out?

## Register
- run: echo registered
`;

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-signers-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-signers-profile-'));
  const flows = path.join(profile, 'home-config', 'flows');
  fs.mkdirSync(flows, { recursive: true });
  fs.writeFileSync(path.join(flows, 'one-hand.md'), FLOW('one-hand', 'head of purchasing'));
  fs.writeFileSync(path.join(flows, 'two-hands.md'), FLOW('two-hands', 'head of purchasing (mriedel, jdoe)\n- other than: Finance signs'));
  const app = await launch({ project, profile, ownsProfile: true, mock: true, mode: 'bypass', config: { theme: 'light' }, scale: 1, size: { width: 1440, height: 900 } });
  const ev = (x) => app.evaluate(x);
  const shoot = async (name) => {
    for (const width of [1440, 960]) {
      await app.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(250);
      await ev(`document.querySelector('#flow-pane .flow-sign')?.scrollIntoView({ block: 'end' })`);
      await app.screenshotThemes(path.join(SHOTS, `${name}-${width}`));
    }
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  };
  const seen = `(e) => !!e && e.offsetParent !== null`;
  const buttons = () => ev(`[...document.querySelectorAll('#flow-pane .flow-sign .flow-actions button')].filter(${seen}).map((b) => b.innerText.trim())`);
  const line = () => ev(`(() => { const e = document.querySelector('#flow-pane .flow-uncovered'); return (${seen})(e) ? e.innerText : ''; })()`);
  const waits = (step) => app.waitFor(`document.querySelector('#flow-pane .flow-sign')?.offsetParent && document.querySelector('#flow-pane')?.innerText.includes(${js(step)})`, 15_000, `${step} on the page`);
  const press = (label) => ev(`[...document.querySelectorAll('#flow-pane button')].find((b) => b.offsetParent && !b.disabled && b.innerText.trim() === ${js(label)})?.click()`);
  /** Starts it from the Flow tab, and signs the first step */
  const begin = async (name) => {
    await app.waitFor(`[...document.querySelectorAll('#flow-pane .flow-row')].some((r) => r.offsetParent && r.innerText.includes(${js(name)}))`, 8000, `${name} in the list`);
    await ev(`[...document.querySelectorAll('#flow-pane .flow-row')].find((r) => r.innerText.includes(${js(name)})).click()`);
    await app.waitFor(`[...document.querySelectorAll('#flow-pane button')].some((b) => b.offsetParent && b.innerText.trim() === 'Start')`, 8000, 'Start');
    await press('Start');
    await waits('budget of the quarter');
    await sleep(800);
  };
  try {
    await app.key('f', { meta: true, shift: true });
    await begin('one-hand');
    check('nobody said who may sign: the page is as it was', js(await buttons()) === js(['Approve', 'Send back…']) && (await line()) === '', [await buttons(), await line()]);
    await press('Approve');
    await waits('May these orders go out?');
    check('the second signature of the same account: a line above the buttons', (await line()) === 'The same account signed "Finance signs".' && js(await buttons()) === js(['Approve', 'Send back…']), [await buttons(), await line()]);
    await shoot('1-same');
    await ev(`document.querySelector('#flow-pane .flow-home').click()`);

    await begin('two-hands');
    await press('Approve');
    await waits('May these orders go out?');
    check('somebody else has to sign: no Approve, and who it is', (await line()) === `mriedel or jdoe has to sign this, as the flow says. You are ${me}.` && js(await buttons()) === js(['Send back…']), [await buttons(), await line()]);
    await shoot('2-another');
  } catch (err) {
    check(`no error: ${err.message}`, false, err.stack);
    await app.screenshot(path.join(SHOTS, 'error.png')).catch(() => {});
  } finally {
    await app.close();
  }
  process.exit(done() ? 1 : 0);
})();
