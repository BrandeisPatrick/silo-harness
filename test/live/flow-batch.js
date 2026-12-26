// Live checks of several runs of a flow at once, in the real window with the real engine (mock model): the start page
// with a line for each run, sixty runs in the sidebar as one row and in the Flow tab as one page, signing one after the
// other with Next, runs of `silo run --flow` that wait and are signed here, and the whole window wide and narrow.
// Run: npm run build && node test/live/flow-batch.js [shots-dir]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-batch-shots-'));
fs.mkdirSync(SHOTS, { recursive: true });
const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-batch-project-'));
  // (its first step is a person's, so the runs wait without a model)
  const pay = '---\nname: pay\ndescription: Pays a claim once somebody has signed.\nlimits: $2, 30 min\nasks:\n  claim: Which claim?\n  from: From which account? (claims)\n---\n## Sign\n- person: you\nPay claim {claim} from {from}?\n\n## Book\n- run: echo booked\n';
  const app = await launch({ project, mock: true, mode: 'bypass', config: { theme: 'light' }, size: { width: 1440, height: 900 }, scale: 1 });
  fs.mkdirSync(path.join(app.profile, 'home-config', 'flows'), { recursive: true });
  fs.writeFileSync(path.join(app.profile, 'home-config', 'flows', 'pay.md'), pay);
  const ev = (x) => app.evaluate(x);
  const rpc = (m, ...a) => ev(`oc.rpc(${js(m)}, ...${js(a)})`);
  const text = (sel) => ev(`document.querySelector(${js(sel)})?.innerText.trim() ?? null`);
  const press = (label) => ev(`(() => { const b = [...document.querySelectorAll('#flow-pane button')].find((e) => e.offsetParent && e.innerText.trim() === ${js(label)}); b?.focus(); b?.click(); return !!b; })()`);
  const lines = () => ev(`[...document.querySelectorAll('#flow-pane .flow-many li')].map((l) => [l.querySelector('.flow-entry-name').innerText, l.querySelector('.flow-entry-state').innerText])`);
  const side = () => ev(`window.__oc_debug.sidebar.state().rows.filter((r) => r.lead === 'flow')`);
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
  try {
    await app.send('hello');
    await app.waitIdle();
    await app.key('f', { meta: true, shift: true });
    await app.waitFor(`[...document.querySelectorAll('#flow-pane .flow-row')].some((r) => /^pay/.test(r.innerText))`, 10_000, 'the flow in the list');

    // ---------- The start page ----------
    await ev(`[...document.querySelectorAll('#flow-pane .flow-row')].find((r) => /^pay/.test(r.innerText)).click()`);
    await sleep(150);
    check('a flow is started once, and can be started for several', (await press('Start several at once')) && (await sleep(80), (await ev(`[...document.querySelectorAll('#flow-pane .flow-start textarea')].map((t) => t.value)`)).join('|') === '|claims'));
    const claims = Array.from({ length: 60 }, (_, i) => String(1042 + i));
    await app.fill('#flow-pane [data-ask="claim"]', `${claims.slice(0, 3).join('\n')}\n\n1050\n`);
    check('Start says how many, and what they may cost together', (await ev(`[...document.querySelectorAll('#flow-pane .flow-head .btn')].find((b) => b.offsetParent && /^Start/.test(b.innerText)).innerText`)) === 'Start 5 runs' && /\$10 at most for all 5\./.test(await text('#flow-pane .flow-start')), await text('#flow-pane .flow-start'));
    await shoot('1-start');
    await press('Start 5 runs');
    await sleep(80);
    check('a line that is empty is named, and nothing starts', /Line 4 is empty\./.test(await text('#flow-pane .flow-start')) && !(await rpc('flows.runs')).length, await text('#flow-pane .flow-start'));
    await app.fill('#flow-pane [data-ask="from"]', 'claims\nlosses');
    await app.fill('#flow-pane [data-ask="claim"]', claims.slice(0, 3).join('\n'));
    await press('Start 3 runs');
    await sleep(80);
    check('so is a field with too few', /It has 2 lines, and another field has 3\./.test(await text('#flow-pane .flow-start')) && !(await rpc('flows.runs')).length, await text('#flow-pane .flow-start'));
    await app.fill('#flow-pane [data-ask="from"]', 'claims');
    await app.fill('#flow-pane [data-ask="claim"]', '1042\n1043\n1042');
    await press('Start 3 runs');
    await sleep(300);
    check('one that is there twice starts none', /Number 1 and number 3 are the same/.test(await text('#flow-pane .flow-error')) && !(await rpc('flows.runs')).length, await text('#flow-pane .flow-error'));
    await app.fill('#flow-pane [data-ask="claim"]', claims.join('\n'));
    await press('Start 60 runs');

    // ---------- Sixty of them ----------
    await app.waitFor(`document.querySelectorAll('#flow-pane .flow-many li').length === 60`, 15_000, 'the page of all');
    await app.waitFor(`[...document.querySelectorAll('#flow-pane .flow-many .flow-entry-state')].every((x) => /^Waiting for you/.test(x.innerText))`, 30_000, 'all sixty to wait');
    const all = await lines();
    check('a page with a line for each, in the order of the list', (await text('#flow-pane .flow-title')) === 'pay, 60 runs' && all[0].join() === '1042, claims,Waiting for you: Sign' && all[59][0] === '1101, claims', all.slice(0, 2));
    check('and above them how many wait, once', (await text('#flow-pane .flow-notice p')) === '60 wait for you.' && (await text('#flow-pane .flow-words')) === '', await text('#flow-pane .flow-notice'));
    await sleep(400);
    let rows = await side();
    check('in the sidebar they are one row, folded, with how they stand', rows.length === 1 && rows[0].title === 'pay, 60 runs' && rows[0].line === '60 wait for you' && rows[0].collapsed && rows[0].indicator === 'attention', rows.slice(0, 3));
    await shoot('2-sixty');

    // ---------- One after the other ----------
    await press('Next');
    await app.waitFor(`document.querySelector('#flow-pane .flow-title').innerText === 'pay · 1042, claims'`, 5000, 'the first');
    check('Next opens the first that waits', /Pay claim 1042 from claims\?/.test(await text('#flow-pane .flow-sign')), await text('#flow-pane .flow-sign'));
    check('while it waits itself, nothing sends the user on', !(await ev(`[...document.querySelectorAll('#flow-pane button')].some((b) => b.offsetParent && b.innerText.trim() === 'Next')`)));
    await sleep(800);
    await press('Approve');
    await app.waitFor(`document.querySelector('#flow-pane .flow-words').innerText === 'Done'`, 15_000, 'it to be done');
    check('signed: it says how many more wait, with the way there', (await text('#flow-pane .flow-notice p')) === '59 more wait for you.' && (await ev(`document.activeElement?.innerText`)) === 'Next', [await text('#flow-pane .flow-notice'), await ev(`document.activeElement?.outerHTML.slice(0, 200)`)]);
    await shoot('3-next');
    await press('Next');
    await app.waitFor(`document.querySelector('#flow-pane .flow-title').innerText === 'pay · 1043, claims'`, 5000, 'the second');
    check('with its own question', /Pay claim 1043 from claims\?/.test(await text('#flow-pane .flow-sign')) && !/Something changed/.test(await text('#flow-pane .flow-sign')), await text('#flow-pane .flow-sign'));
    await press('Approve');
    await sleep(300);
    check('a second click on the same spot signs nothing', (await text('#flow-pane .flow-words')) === 'Waiting for you', await text('#flow-pane .flow-words'));
    await shoot('4-sign');
    check('the arrow goes back to all of them', (await ev(`document.querySelector('#flow-pane .flow-home').getAttribute('aria-label')`)) === 'All 60 runs' && (await ev(`document.querySelector('#flow-pane .flow-home').click(), true`)) && (await sleep(200), (await lines())[0][1] === 'Done') && (await text('#flow-pane .flow-notice p')) === '59 wait for you, 1 done.', await text('#flow-pane .flow-notice'));
    await ev(`document.querySelector('#flow-pane .flow-home').click()`);
    await sleep(200);
    const list = await ev(`[...document.querySelectorAll('#flow-pane .flow-row')].map((r) => r.innerText.split('\\n').map((x) => x.trim()).filter(Boolean).slice(0, 2))`);
    check('in the list of the session they are one row too', list.length === 2 && js(list[0]) === js(['pay, 60 runs', '59 wait for you, 1 done']), list);
    await shoot('5-list');

    // ---------- Of the command line ----------
    const list2 = path.join(project, 'more.txt');
    fs.writeFileSync(list2, '2001\n2002\n2003\n');
    let err = '';
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'bin', 'silo.js'), 'run', '--flow', 'pay', '--each', 'claim=@more.txt', '--mode', 'bypass'], { cwd: project, env: { ...process.env, SILO_HARNESS_CONFIG_DIR: path.join(app.profile, 'home-config'), SILO_HARNESS_USER_DATA: app.profile, PORTKEY_API_KEY: 'mock-key' }, stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr.on('data', (d) => (err += d));
      child.on('close', resolve);
    });
    check('a command starts three, which wait', code === 4, err);
    await app.waitFor(`[...document.querySelectorAll('#flow-pane h3')].some((h) => /command line/.test(h.innerText))`, 10_000, 'the runs of the command');
    const typed = await ev(`[...document.querySelectorAll('#flow-pane .flow-part-typed .flow-row')].map((r) => r.innerText.split('\\n').map((x) => x.trim()).filter(Boolean).slice(0, 2))`);
    check('three that a command started and that wait stand here by themselves', js(typed) === js([['pay, 3 runs', '3 wait for you']]), typed);
    rows = await side();
    check('and in the sidebar', rows.length === 2 && rows.some((r) => r.title === 'pay, 3 runs' && r.line === '3 wait for you'), rows);
    await shoot('6-command');
    await ev(`document.querySelector('#flow-pane .flow-part-typed .flow-row').click()`);
    await app.waitFor(`document.querySelectorAll('#flow-pane .flow-many li').length === 3`, 5000, 'its page');
    await ev(`document.querySelector('#flow-pane .flow-many button').click()`);
    await app.waitFor(`document.querySelector('#flow-pane .flow-title').innerText === 'pay · 2001, claims'`, 5000, 'its first');
    check('its question is its own', /Pay claim 2001 from claims\?/.test(await text('#flow-pane .flow-sign')), await text('#flow-pane .flow-sign'));
    check('it says where it was started, before it is answered', /^Started on the command line\. Once you answer it, it goes on here/.test(await text('#flow-pane .flow-notice p')), await text('#flow-pane .flow-notice p'));
    await shoot('7-command-sign');
    await sleep(800);
    await press('Approve');
    await app.waitFor(`document.querySelector('#flow-pane .flow-words').innerText === 'Done'`, 15_000, 'it to be done');
    check('answered, it is done here, and the next one is a click away', (await text('#flow-pane .flow-notice p')) === '2 more wait for you.', await text('#flow-pane .flow-notice'));

    // ---------- The sidebar's row ----------
    await ev(`document.querySelector('.session-item.flow-run .tree-toggle').click()`);
    await sleep(300);
    await shoot('8-unfolded');
    const open = await side();
    check('unfolded, each has its line, without the name the row above says', js(open.slice(1, 4).map((r) => [r.title, r.word ?? r.line, r.indicator])) === js([['2001, claims', 'Done', null], ['2002, claims', 'Waits for you: Sign', 'attention'], ['2003, claims', 'Waits for you: Sign', 'attention']]), open.slice(0, 4));
    await ev(`document.querySelector('.session-item.flow-run .tree-toggle').click()`);
  } catch (err) {
    check('the script ran to its end', false, err.stack);
    await app.screenshot(path.join(SHOTS, 'failed.png')).catch(() => {});
  }
  await app.close();
  fs.rmSync(project, { recursive: true, force: true });
  done();
})();
