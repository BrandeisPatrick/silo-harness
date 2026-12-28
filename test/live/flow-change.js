// Live check of what a changed flow says of itself, in the real window (mock model): on the card of the agent's change,
// on the flow's page in the Flow tab and under /flow. What decides stands first, then the changed lines, and all that it
// runs is behind a click. Screenshots in light and dark, at 1440 and at 960 wide.
// Run: npm run build && node test/live/flow-change.js [shots-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-change-shots-'));
fs.mkdirSync(SHOTS, { recursive: true });
const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const FLOW = ({ decide = 'Say sign when no rule is broken, else renegotiate.', sign = true, limits = '$2, 20 min' } = {}) => `---
name: contracts
description: Holds each new supplier contract against the rule book, and has it signed by the one who may.
limits: ${limits}
---

## List
- gives: list of number, supplier
List the contracts that came in this week.

## Rules
- each: contract in List, at most 60
Hold the contract against every rule of the rule book.

## Decide
- gives: one of sign, renegotiate
${decide}
${sign ? '\n## Finance signs\n- person: finance director\nMay these go out?\n' : ''}
## Register
- run: node register.js
`;

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-change-'));
  const file = path.join(project, '.silo-harness', 'flows', 'contracts.md');
  const app = await launch({ project, mock: true, mode: 'ask', config: { theme: 'light' }, scale: 1, size: { width: 1440, height: 900 } });
  const ev = (x) => app.evaluate(x);
  const shoot = async (name, see = '') => {
    for (const width of [1440, 960]) {
      await app.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(250);
      if (see) await ev(`document.querySelector(${js(see)})?.scrollIntoView({ block: 'end' })`);
      await app.screenshotThemes(path.join(SHOTS, `${name}-${width}`));
    }
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  };
  let n = 0;
  /** The agent writes this text; the card comes up */
  const write = async (text) => {
    app.mock.state.replies.push({ content: '', toolCalls: [{ id: `w${++n}`, name: 'flow_write', args: { text } }] }, { content: 'It is written.' });
    await app.send('Please tidy the wording a little.');
    await app.waitFor(`!!document.querySelector('.approval.prompt-card')`, 10_000, 'the card');
  };
  const answer = async (yes) => {
    await ev(`document.querySelector('.approval.prompt-card .${yes ? 'allow' : 'deny'}').click()`);
    await app.waitIdle();
  };
  /** The card's parts from top to bottom, and what is folded */
  const card = () => ev(`(() => { const b = document.querySelector('.approval.prompt-card .prompt-body'); return { decides: [...b.querySelectorAll('.flow-change-decides li')].map((l) => l.innerText), lines: [...b.querySelectorAll('.diff .line:is(.add, .del) .tx')].map((l) => l.innerText), open: b.querySelector('.flow-change-all')?.open, order: [...b.children].map((e) => e.className.split(' ')[0] || e.tagName), high: b.scrollHeight }; })()`);
  try {
    await ev(`oc.getConfig().then((c) => oc.setConfig({ ...c, toolSet: 'all' }))`);
    await write(FLOW());
    check('a new flow: the card it had', (await card()).decides.length === 0 && /1\. List/.test(await app.text('.approval.prompt-card')), await card());
    await answer(true);
    await write(FLOW({ decide: 'Say sign for every one of them.' }));
    let c = await card();
    check('a rule that changed: the line that says nothing else did, the two lines, and the steps folded', js(c.decides) === js(['No signature, limit, command or right changed. Words changed, in: Decide']) && js(c.lines) === js(['Say sign when no rule is broken, else renegotiate.', 'Say sign for every one of them.']) && c.open === false && js(c.order) === js(['prompt-text', 'flow-change-decides', 'diff', 'flow-change-all', 'prompt-text']), c);
    await shoot('1-words', '.approval.prompt-card .prompt-foot');
    await answer(true);
    await write(FLOW({ decide: 'Say sign for every one of them.', sign: false, limits: '$20, 20 min' }));
    c = await card();
    check('a signature taken out is the first line', /^A signature is gone: "Finance signs" \(finance director\)$/.test(c.decides[0]) && c.decides.some((l) => l.startsWith('Its limits: $20')), c);
    await ev(`document.querySelector('.approval.prompt-card .flow-change-all summary').click()`);
    check('… and a click shows all that it runs', /1\. List: an agent/.test(await app.text('.approval.prompt-card .flow-change-all')), await app.text('.approval.prompt-card .flow-change-all'));
    await ev(`document.querySelector('.approval.prompt-card .flow-change-all summary').click()`);
    await shoot('2-signature', '.approval.prompt-card .prompt-foot');
    await answer(false);

    // ---------- /flow, and the Flow tab ----------
    fs.writeFileSync(file, FLOW({ sign: false }));
    await app.send('/flow contracts');
    await app.waitFor(`!!document.querySelector('.notice.card .flow-change-all')`, 8000, 'the card of /flow');
    check('/flow says what is different, with the steps folded', /A signature is gone/.test(await app.text('.notice.card')) && !(await ev(`document.querySelector('.notice.card .flow-change-all').open`)), await app.text('.notice.card'));
    await shoot('3-slash', '.notice.card');
    await ev(`(() => { const i = document.querySelector('#input'); if (i) { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
    await app.key('f', { meta: true, shift: true });
    await app.waitFor(`!!document.querySelector('#flow-pane .flow-row') && document.querySelector('#flow-pane').offsetParent !== null`, 8000, 'the Flow tab');
    await ev(`document.querySelector('#flow-pane .flow-row').click()`);
    await app.waitFor(`!!document.querySelector('#flow-pane .flow-head .flow-approve')`, 5000, 'its page');
    await ev(`[...document.querySelectorAll('#flow-pane .flow-head .flow-approve')].find((b) => b.offsetParent).click()`);
    await app.waitFor(`!!document.querySelector('#flow-pane .flow-part-consent .flow-change-decides')`, 5000, 'what is different');
    check('the Flow tab too, before Start', /changed since you agreed to it/.test(await app.text('#flow-consent-why')) && /A signature is gone/.test(await app.text('#flow-pane .flow-part-consent')) && !(await ev(`document.querySelector('#flow-pane .flow-change-all').open`)), await app.text('#flow-pane .flow-part-consent'));
    await shoot('4-tab');
  } catch (err) {
    check(`no error: ${err.message}`, false, err.stack);
    await app.screenshot(path.join(SHOTS, 'error.png')).catch(() => {});
  } finally {
    await app.close();
  }
  process.exit(done() ? 1 : 0);
})();
