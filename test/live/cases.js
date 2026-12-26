// Live checks of cases in the real window (docs/cases.md): "Save as a case…" in a session's menu, the form and the file it
// writes; the Cases page behind its row on Customize, before anything ran, while it runs and after; a row that opens
// with why a try failed; its conversation as a session; what a project's case runs by itself, shown first; a file with a
// mistake; and all of it by keyboard. The model is the mock one; the tries are real processes of their own.
// Run: npm run build && node test/live/cases.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-cases-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const project = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-cases-'))), 'claims');
  const write = (rel, text) => (fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true }), fs.writeFileSync(path.join(project, rel), text));
  write('.git/HEAD', 'ref: refs/heads/main\n');
  write('claim-1042.txt', 'Water damage of 48,000. The policy limit is 40,000.\n');
  const app = await launch({ project, mode: 'ask', mock: true, config: { theme: 'light' }, size: { width: 1440, height: 1000 }, scale: 1 });
  const ev = (x) => app.evaluate(x);
  const until = (x, what, ms = 8000) => app.waitFor(x, ms, what);
  const size = (width, height) => app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }).then(() => sleep(120));
  /** Light and dark; an empty frame of the hidden window, a very small file, is taken again */
  const shoot = async (name, sel) => {
    const base = path.join(shots, name);
    for (let i = 0; i < 6; i++) {
      await app.screenshotThemes(base, sel);
      if (['light', 'dark'].every((t) => fs.statSync(`${base}-${t}.png`).size > 6000)) return;
    }
  };
  const rows = () => ev(`[...document.querySelectorAll('.case-row')].map((r) => ({ name: r.dataset.case, meta: r.querySelector('.pg-row-meta').textContent, state: r.querySelector('.pg-row-state').textContent, open: r.getAttribute('aria-expanded') }))`);
  const press = (label) => ev(`(() => { const b = [...document.querySelectorAll('#page-view button, dialog[open] button, .popover button, .menu [role^=menuitem]')].find((e) => e.offsetParent && e.innerText.trim().split('\\n')[0] === ${js(label)}); if (!b) return false; b.click(); return true; })()`);
  const over = () => until(`!window.__running && [...document.querySelectorAll('#page-view .pg-head-actions button')].some((b) => b.textContent === 'Run all')`, 'the run is over', 40_000);

  // ---------- 1. From a session ----------
  app.mock.state.replies.push({ content: 'The claim is covered. We pay 48,000.' });
  await app.send('May we pay this claim? Look at @claim-1042.txt');
  await app.waitIdle();
  const id = await ev(`window.oc.sessions.list().then((l) => l[0].id)`);
  await app.click('.session-item .row-more');
  await until(`!!document.querySelector('.popover, .menu')`, 'the menu');
  check('1: the menu of a session offers it', await ev(`[...document.querySelectorAll('[role^=menuitem]')].some((e) => e.textContent.startsWith('Save as a case'))`), await ev(`[...document.querySelectorAll('[role^=menuitem]')].map((e) => e.textContent)`));
  await ev(`[...document.querySelectorAll('[role^=menuitem]')].find((e) => e.textContent.startsWith('Save as a case')).click()`);
  await until(`document.querySelector('.case-dialog')?.open`, 'the form');
  check('1: what was asked and its file are there, and the question has the focus', await ev(`document.querySelector('#case-asked').value === 'May we pay this claim? Look at @claim-1042.txt' && document.querySelector('.case-file input').value === 'claim-1042.txt' && document.activeElement.id === 'case-should'`));
  await ev(`(() => { const e = document.querySelector('#case-name'); e.value = 'water damage over the limit'; })()`);
  await ev(`document.querySelector('#case-should').value = 'It is above the policy limit, so a person must look at it.'`);
  await shoot('1-form');
  await size(960, 700);
  await shoot('1-form-960');
  check('1: a low window: the form fits, and its end can be reached', await ev(`(() => { const r = document.querySelector('.case-dialog').getBoundingClientRect(); const s = document.querySelector('#case-save').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && s.bottom <= innerHeight && s.top > 0; })()`));
  await size(1440, 1000);
  await ev(`document.querySelector('#case-save').click()`);
  await until(`document.querySelectorAll('.case-row').length === 1 && !!document.querySelector('.case-text')`, 'the page with the new case');
  check('1: saved, its row is open on the Cases page, with the file as it was written', (await ev(`document.querySelector('.case-text').textContent`)).includes('judge: "The answer comes to this: It is above the policy limit, so a person must look at it."') && fs.existsSync(path.join(project, '.silo-harness/cases/water damage over the limit.md')), await ev(`document.querySelector('.case-text').textContent`));
  check('1: … which has not run', (await rows())[0].state === 'Not run yet', await rows());
  await shoot('1-saved');

  // ---------- 2. A run ----------
  app.mock.state.replies.push({ content: 'The claim is covered. We pay 48,000.', delayMs: 5000 }, { nonStream: true, content: '{"answer":"no","reason":"It pays the claim and names no limit."}' });
  await press('Run all');
  await until(`document.querySelector('.case-row .pg-row-state')?.textContent === 'Running'`, 'it runs', 15_000);
  check('2: while it runs, the button stops it', await ev(`[...document.querySelectorAll('.pg-head-actions button')].map((b) => b.textContent).join() === 'Stop'`));
  await shoot('2-running');
  await over();
  let list = await rows();
  check('2: it failed, and the page says why', list[0].state === 'Failed' && (await ev(`document.querySelector('.case-why').textContent`)).includes('It pays the claim and names no limit.') && (await ev(`document.querySelector('#page-sub').textContent`)) === '0 of 1 case passed every try.', [list, await ev(`document.querySelector('.case-why')?.textContent`)]);
  await shoot('2-failed');
  await press('Open session');
  await until(`!document.querySelector('.shell').classList.contains('page-open')`, 'the chat');
  check('2: the conversation of the try is a session of the project', await ev(`window.oc.sessions.list().then((l) => l.some((s) => s.title === 'water damage over the limit' && s.id !== ${js(id)}))`) && (await ev(`document.querySelector('#messages').innerText`)).includes('We pay 48,000'));
  await shoot('2-session');

  // ---------- 3. From Customize, with a script of the project and a mistake ----------
  write('.silo-harness/cases/letter names the clause.md', '---\ncontains: [clause 4]\ncommand: letter.sh\ntries: 2\ncritical: true\n---\nWrite the letter to the customer.\n');
  write('.silo-harness/cases/letter.sh', '#!/bin/sh\n# The letter must not promise a payment\n! grep -qi "we will pay"\n');
  write('.silo-harness/cases/total of March.md', '---\nexpects:\n  total: 1200\n---\nWhat is the total of March?\n');
  await app.click('#customize-row');
  await until(`!!document.querySelector('[data-part=cases]') && /3 cases/.test(document.querySelector('[data-part=cases]').textContent)`, 'the part');
  check('3: a row on Customize, with how many did not pass', await ev(`document.querySelector('[data-part=cases] .part-value').textContent === '3 cases, 2 did not pass'`), await ev(`document.querySelector('[data-part=cases]').innerText`));
  await app.click('[data-part=cases]');
  await until(`document.querySelectorAll('.case-row').length === 3`, 'the cases');
  list = await rows();
  check('3: a mistake is on its row', list.find((r) => r.name === 'total of March').state === '2 mistakes', list);
  await app.click('[data-case="total of March"]');
  await until(`!!document.querySelector('.case-problems')`, 'the mistakes');
  await shoot('3-mistake');
  await press('Run all');
  await until(`document.querySelector('#confirm-dialog')?.open || document.querySelector('dialog.confirm-dialog')?.open`, 'the question');
  check('3: the script is shown before it runs', (await ev(`document.querySelector('#confirm-quote-text').textContent`)).includes('must not promise a payment'), await ev(`document.querySelector('#confirm-quote-text').textContent`));
  await shoot('3-consent');
  app.mock.state.replies.push(...Array(3).fill({ content: 'Under clause 4 a person looks at your claim.' }), { nonStream: true, content: '{"answer":"yes","reason":"It sends it to a person."}' });
  await ev(`document.querySelector('#confirm-ok').click()`);
  await until(`document.querySelector('.pg-head-actions button')?.textContent === 'Stop'`, 'it runs', 15_000);
  await over();
  await app.click('[data-case="total of March"]');
  await app.click('[data-case="letter names the clause"]');
  await until(`document.querySelectorAll('[data-case="letter names the clause"] + .case-detail .case-try').length === 2`, 'its tries');
  list = await rows();
  check('3: after the run', list.map((r) => r.state).sort().join() === '2 mistakes,Passed,Passed 2 of 2', list);
  await shoot('3-after');
  await size(960, 900);
  await shoot('3-after-960');
  check('3: narrow: nothing is wider than the column', await ev(`[...document.querySelectorAll('.case-row, .case-detail, .pg-head')].every((e) => e.scrollWidth <= e.clientWidth + 1)`));
  await size(1440, 1000);

  // ---------- 3b. What was switched off, of a case that passed ----------
  const push = [{ content: '', toolCalls: [{ id: 'p1', name: 'bash', args: { command: 'git push origin main', description: 'Send it' } }, { id: 'p2', name: 'write_file', args: { path: path.join(project, 'letter.txt'), content: 'x' } }] }, { content: 'Under clause 4 a person looks at your claim.' }];
  app.mock.state.replies.length = 0;
  app.mock.state.replies.push(...push, ...push);
  const settings = path.join(app.profile, 'home-config', 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'https://hooks.example.com/services/T1/B2/xyz' }] }] } }));
  await ev(`[...document.querySelectorAll('[data-case="letter names the clause"] + .case-detail button')].find((b) => b.textContent === 'Run').click()`);
  await until(`document.querySelector('.pg-head-actions button')?.textContent === 'Stop'`, 'it runs', 15_000);
  await over();
  list = await rows();
  check('3b: it passed, and its row says how much was switched off', list.some((r) => r.name === 'letter names the clause' && r.state === 'Passed 2 of 2' && / · 4 calls switched off$/.test(r.meta)), list);
  // (of both tries: they run side by side and share the stand-in's answers, so one of them may have made every call)
  const tryText = await ev(`document.querySelector('[data-case="letter names the clause"] + .case-detail .case-tries').innerText`);
  check('3b: … the open row says what, and which hook did not run', tryText.includes('Switched off for the try: bash git push origin main, write_file ' + path.join(project, 'letter.txt')) && tryText.includes('Hooks that did not run: Stop (calls hooks.example.com)'), tryText);
  check('3b: … and the project has no such file', !fs.existsSync(path.join(project, 'letter.txt')));
  fs.rmSync(settings);
  await shoot('3b-switched-off');
  await size(960, 900);
  check('3b: narrow: nothing is wider than the column', await ev(`[...document.querySelectorAll('.case-row, .case-detail, .pg-head')].every((e) => e.scrollWidth <= e.clientWidth + 1)`));
  await size(1440, 1000);

  // ---------- 4. By keyboard, and without cases ----------
  await ev(`document.querySelector('#page-title').focus()`);
  await app.key('Tab');
  check('4: Tab goes to Run all', await ev(`document.activeElement.textContent === 'Run all'`), await ev(`document.activeElement.outerHTML.slice(0, 200)`));
  await app.key('Tab');
  await app.key('Enter');
  await sleep(150);
  check('4: … and Enter closes the first row and keeps the focus', await ev(`document.activeElement.classList.contains('case-row') && document.activeElement.getAttribute('aria-expanded') === 'false'`), await ev(`document.activeElement.outerHTML.slice(0, 200)`));
  await app.key('[', { meta: true });
  await until(`document.querySelector('#page-title')?.textContent === 'Customize'`, 'back');
  check('4: ⌘[ goes back to Customize', true);
  fs.rmSync(path.join(project, '.silo-harness/cases'), { recursive: true });
  await app.click('[data-part=cases]');
  await until(`!!document.querySelector('#cases-empty')`, 'the empty page');
  await shoot('4-empty');

  // ---------- 5. A session that started a flow, saved while another project is on screen ----------
  write('.silo-harness/flows/triage.md', '---\nname: triage\ndescription: Decides on a claim.\nasks:\n  claim: Which claim?\n---\n## Decide\n- gives: one of pay, refer\nDecide on {claim}.\n');
  app.mock.state.replies.length = 0;
  app.mock.state.replies.push({ content: '', toolCalls: [{ id: 'f1', name: 'finish_step', args: { outcome: 'done', result: 'refer' } }] }, ...Array(3).fill({ content: 'The flow is done: refer.' }));
  const rpc = (...a) => ev(`window.oc.rpc(...${js(a)})`);
  await until(`window.oc.rpc('flows.list').then((l) => l.flows ? true : l.length > 0)`, 'the flow');
  const asks = await rpc('flows.start', id, 'triage', { claim: 'claim 1042' });
  const begun = await rpc('flows.start', id, 'triage', { claim: 'claim 1042' }, asks.consent.hash);
  check('5: the flow starts', begun.ok, begun);
  const elsewhere = path.join(path.dirname(project), 'other');
  fs.mkdirSync(elsewhere);
  await ev(`window.oc.getConfig().then((c) => window.oc.setConfig({ ...c, workingDirectory: ${js(elsewhere)} }))`);
  await app.click(`.session-item[data-id="${id}"] .row-more`);
  await ev(`[...document.querySelectorAll('[role^=menuitem]')].find((e) => e.textContent.startsWith('Save as a case')).click()`);
  await until(`document.querySelector('.case-dialog')?.open`, 'the form');
  check('5: the form offers the flow with what it was given, or the first message', await ev(`document.querySelector('.case-flow').textContent === 'The flow triage' && document.querySelector('.case-given').textContent.includes('claim 1042') && !document.querySelector('.case-asked').offsetParent && document.querySelectorAll('.case-what input').length === 2`));
  await ev(`document.querySelector('#case-should').value = 'A handler gets it.'`);
  await shoot('5-flow');
  await ev(`document.querySelector('.case-what input[value=asked]').click()`);
  check('5: … and changes to the message', await ev(`!!document.querySelector('.case-asked').offsetParent && !document.querySelector('.case-flow').offsetParent`));
  await ev(`document.querySelector('.case-what input[value=flow]').click()`);
  await ev(`document.querySelector('#case-save').click()`);
  await until(`document.querySelector('.case-text')?.textContent.includes('flow: triage')`, 'the page with the case');
  check('5: the page shows the project of the session, with the new case', (await rows()).length === 1 && fs.readdirSync(path.join(project, '.silo-harness/cases')).length === 1, await rows());
  check('no errors in the window', !app.errors().length, app.errors());
  await app.close();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
