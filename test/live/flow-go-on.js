// Live checks of going on with a flow that was changed, in the real window with the real engine (mock model): the line
// under the run, the start page that says what is kept, what is done anew and why, and who is asked again, and what
// stands above that signature. The words alone are in test/flow-panel.js, what is kept in test/flows-go-on.js.
// Run: npm run build && node test/live/flow-go-on.js [shots-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');
const { Replies, gives } = require('../support/flow-app.js');

const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-go-on-shots-'));
fs.mkdirSync(SHOTS, { recursive: true });
const { check, done } = checker();
const js = (v) => JSON.stringify(v);

const HEAD = '---\nname: contracts\ndescription: Reads the contracts and says which can be ended.\nlimits: $5, 60 min\nasks:\n  client: Which client?\n---\n';
const STEPS = [
  '## List\n- gives: list of id\nName the contracts.\n\n',
  '## Read\n- each: contract in List, at most 9\nRead {contract}.\n\n',
  '## Sort\n- gets: Read\nSort them by their end.\n\n',
  '## Sign\n- person: you\n- gets: Sort\nIs this right for {client}?\n\n',
];
const LEGAL = '## Legal\n- person: Legal\n- gets: Sort\nMay it go to {client}?\n\n';
const LETTER = '## Letter\n- gets: Sort\nWrite the letter to {client}.\n';

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-go-on-project-'));
  const app = await launch({ project, mock: true, mode: 'bypass', config: { theme: 'light' }, size: { width: 1440, height: 900 }, scale: 1 });
  const file = path.join(app.profile, 'home-config', 'flows', 'contracts.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const flow = (...steps) => fs.writeFileSync(file, HEAD + steps.join(''));
  const ev = (x) => app.evaluate(x);
  const rpc = (m, ...a) => ev(`oc.rpc(${js(m)}, ...${js(a)})`);
  const text = (sel) => ev(`(() => { const e = document.querySelector(${js(sel)}); return e && e.offsetParent ? e.innerText.trim() : null; })()`);
  const press = (label) => ev(`(() => { const b = [...document.querySelectorAll('#flow-pane button')].find((e) => e.offsetParent && !e.disabled && e.innerText.trim() === ${js(label)}); b?.focus(); b?.click(); return !!b; })()`);
  const news = () => ev(`[...document.querySelectorAll('#flow-pane .flow-notice')].filter((n) => n.offsetParent).map((n) => n.innerText.trim().replace(/\\s+/g, ' ')).join('|')`);
  const size = async (width) => {
    await app.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
  };
  const shoot = async (name) => {
    for (const width of [1440, 960]) {
      await size(width);
      for (const theme of ['light', 'dark']) {
        await ev(`document.documentElement.dataset.theme = ${js(theme)}`);
        await sleep(250);
        await app.screenshot(path.join(SHOTS, `${name}-${width}-${theme}.png`));
      }
    }
    await ev(`document.documentElement.dataset.theme = 'light'`);
    await size(1440);
  };
  const waits = (id, step) => app.waitFor(`oc.rpc('flows.run', ${js(id)}).then((r) => r?.signoff?.step === ${js(step)})`, 30_000, `${step} waits`);
  const newest = async () => (await rpc('flows.runs'))[0].id;
  try {
    flow(...STEPS, LETTER);
    await app.send('hello');
    await app.waitIdle();
    app.mock.state.replies = new Replies({
      List: gives(['C-1', 'C-2', 'C-3', 'C-4'].map((id) => ({ id }))),
      Read: ({ entry }) => gives(`C-${entry} ends on 30 June, with three months of notice.`),
      Sort: gives('| Contract | Ends |\n| --- | --- |\n| C-2 | 31 March |\n| C-1 | 30 June |\n| C-4 | 30 June |\n| C-3 | 31 December |'),
      Letter: gives('The letter is written.'),
      Post: gives('By registered mail.'),
    });
    await app.key('f', { meta: true, shift: true });
    await app.waitFor(`[...document.querySelectorAll('#flow-pane .flow-row')].some((r) => /^contracts/.test(r.innerText))`, 10_000, 'the flow in the list');
    await ev(`[...document.querySelectorAll('#flow-pane .flow-row')].find((r) => /^contracts/.test(r.innerText)).click()`);
    await sleep(150);
    await app.fill('#flow-pane [data-ask="client"]', 'Okafor');
    await press('Start');
    await app.waitFor(`oc.rpc('flows.runs').then((r) => r.length === 1)`, 10_000, 'the run');
    const first = await newest();
    await waits(first, 'Sign');
    await app.waitFor(`document.querySelector('#flow-pane .flow-sign')?.offsetParent`, 10_000, 'the signature');
    await sleep(400);
    check('with its file as it was, a run that waits says nothing of it', (await news()) === '', await news());

    // ---------- The file changes while the run waits ----------
    flow(...STEPS, LEGAL, LETTER);
    await app.waitFor(`/The flow has changed/.test(document.querySelector('#flow-pane').innerText)`, 15_000, 'the line that says it changed');
    check('the flow is another by now: one line says so, with the way on', (await news()) === 'The flow has changed since this run began. Go on with the changed flow', await news());
    check('and it can still be signed as it is', (await text('#flow-pane .flow-sign'))?.includes('Approve'));
    await shoot('1-changed');
    await press('Go on with the changed flow');
    await sleep(400);
    const page = (await text('#flow-pane .flow-start')) ?? '';
    check('the page says what is kept, what is done anew and why, and that the run before ends', /Goes on from the run of .*, which ends with that\./.test(page) && /Kept\s+List, Read, Sort/.test(page) && /Done anew\s+Letter\s+Legal: it is new\./.test(page) && /Start from the beginning instead/.test(page), page);
    check('with the answer that run was started with', (await ev(`document.querySelector('#flow-pane [data-ask="client"]').value`)) === 'Okafor' && !/Start several/.test(page));
    check('nothing has happened yet', (await rpc('flows.runs')).length === 1 && (await rpc('flows.run', first)).state === 'waiting');
    await shoot('2-what-is-kept');
    await press('Go on');
    await app.waitFor(`oc.rpc('flows.runs').then((r) => r.length === 2)`, 10_000, 'the run that goes on');
    const second = await newest();
    await waits(second, 'Sign');
    await sleep(400);
    check('it stands where that one stood, and says what it kept', /Kept\s+List, Read, Sort, of the run of /.test(await text('#flow-pane .flow-meters')) && /31 March/.test(await text('#flow-pane .flow-sign')), [await text('#flow-pane .flow-meters'), await text('#flow-pane .flow-sign')]);
    await shoot('3-goes-on');
    await sleep(800);
    await press('Approve');
    await waits(second, 'Legal');
    await sleep(900);
    await press('Approve');
    await app.waitFor(`oc.rpc('flows.run', ${js(second)}).then((r) => r.state === 'done')`, 20_000, 'it is done');

    // ---------- It is done, and signed; the text of its last step changes, then an answer ----------
    flow(...STEPS, LEGAL, LETTER, '\n## Post\nSay how to post it.\n');
    await app.waitFor(`/The flow has changed/.test(document.querySelector('#flow-pane').innerText)`, 15_000, 'the line, under a run that is done');
    await press('Go on with the changed flow');
    await sleep(400);
    const signed = (await text('#flow-pane .flow-start')) ?? '';
    check('both who signed are asked again, and it says when they did', /Asked again\s+Sign, Legal\s+Sign was signed by \S+, .*\. Legal was signed by .*\. No signature is kept\./.test(signed) && /Goes on from the run of [^,]*\.\n/.test(signed), signed);
    await shoot('4-signed-before');
    await app.fill('#flow-pane [data-ask="client"]', 'Lindqvist');
    await sleep(1200);
    const other = (await text('#flow-pane .flow-start')) ?? '';
    check('another answer: what has it in its text is done anew', /Kept\s+List, Read, Sort/.test(other) && /Done anew\s+Letter, Post\s+Sign: its text changed|Done anew\s+Letter, Post\s+Sign: an answer in its text is another/.test(other), other);
    await app.fill('#flow-pane [data-ask="client"]', 'Okafor');
    await sleep(1200);
    await press('Go on');
    await app.waitFor(`oc.rpc('flows.runs').then((r) => r.length === 3)`, 10_000, 'the third run');
    const third = await newest();
    await waits(third, 'Sign');
    await sleep(400);
    const sign = (await text('#flow-pane .flow-sign')) ?? '';
    check('above the signature: that they signed it before, and what is not done again', /signed this in the run before, .*\. It is asked again, since the flow has changed\. Done after that, and not done again: Letter\./.test(sign), sign);
    await shoot('5-asked-again');
    await sleep(800);
    await press('Approve');
    await waits(third, 'Legal');

    // ---------- The run before, and starting from the beginning ----------
    await ev(`document.querySelector('#flow-pane .flow-home').click()`);
    await sleep(300);
    await ev(`(() => { const rows = [...document.querySelectorAll('#flow-pane .flow-row')].filter((r) => /Okafor/.test(r.innerText)); rows[1].click(); })()`);
    await sleep(500);
    check('the run before names the one that went on', /It went on with the changed flow\. Open that run/.test(await news()), await news());
    await shoot('6-the-one-before');
    await press('Open that run');
    await sleep(400);
    check('and leads there', /Legal/.test((await text('#flow-pane .flow-sign')) ?? '') || /May it go to Okafor/.test((await text('#flow-pane')) ?? ''), await text('#flow-pane'));
    flow(...STEPS, LEGAL, LETTER);
    await app.waitFor(`/The flow has changed/.test(document.querySelector('#flow-pane').innerText)`, 15_000, 'the line once more');
    await press('Go on with the changed flow');
    await sleep(400);
    await press('Start from the beginning instead');
    await sleep(200);
    const plain = (await text('#flow-pane .flow-start')) ?? '';
    check('from the beginning instead: the page is that of any start, with its answers', !/Kept/.test(plain) && /Start several at once/.test(plain) && (await ev(`document.querySelector('#flow-pane [data-ask="client"]').value`)) === 'Okafor' && (await text('#flow-pane .flow-head .flow-approve')) === 'Start', plain);
  } catch (err) {
    check('the script ran through', false, String(err?.stack ?? err));
  }
  await app.close();
  fs.rmSync(project, { recursive: true, force: true });
  done();
})();
