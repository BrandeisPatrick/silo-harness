// Live checks of the side pane's Flow tab in the real window. Flows and runs come from the stand-in in memory
// (__oc_debug.flow.mock; the states are test/support/flow-runs.js), the sub-sessions are real ones: with no flow the
// tab says what one is; the list of flows, a flow's page with its fields, limits and mistakes, and Start; a run at
// every moment, drawn wide and narrow; events change only what is new, so focus, scrolling, an open step and a note
// being written stay; a click opens a session, or a list of them, or the step's own text; a signature with the hash
// that was shown, one refused because something changed, one sent back; a pause and what it goes on with; the tab
// comes by itself, in the back, with a dot while something waits; the arrow keys and what a screen reader hears;
// no turning arcs with reduced motion; and the sub-sessions of a session drawn the same way.
// Run: npm run build && node test/live/flow-panel.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');
const { audit, letters, broken, auditRun, lettersRun, signoff } = require('../support/flow-runs.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-panel-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-panel-'));
  const app = await launch({ project, mode: 'bypass', mock: true, config: { theme: 'light' }, size: { width: 1720, height: 940 }, scale: 1 });
  const ev = (x) => app.evaluate(x);
  const state = () => ev('window.__oc_debug.flow.state()');
  const calls = () => ev('window.__oc_debug.flow.calls()');
  const mock = async (flows, runs = []) => {
    await ev(`window.__oc_debug.flow.mock(${js(flows)}, ${js(runs)})`);
    await sleep(120);
  };
  const push = async (run, quiet = false) => {
    await ev(`window.__oc_debug.flow.push(${js(run)}, ${quiet})`);
    await sleep(60);
  };
  const shown = (sel) => ev(`(() => { const e = document.querySelector('#flow-pane ${sel}'); return !!e && e.offsetParent !== null; })()`);
  const text = (sel) => ev(`document.querySelector('#flow-pane ${sel}')?.innerText ?? null`);
  const press = (label) => ev(`(() => { const b = [...document.querySelectorAll('#flow-pane button')].find((e) => e.offsetParent && e.innerText.trim() === ${js(label)}); if (!b) return 'no button ' + ${js(label)}; const off = b.disabled; b.click(); return off ? 'disabled' : 'ok'; })()`);
  const step = (name) => `#flow-pane .flow-main[data-step=${js(name)}]`;
  const clickStep = (name) => app.click(step(name)).then(() => sleep(60));
  /** A hidden window draws (and runs its resize observers) only when asked; one capture may wait until the next one asks too */
  const paint = async () => {
    for (let i = 0; i < 3; i++) await Promise.race([app.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }), sleep(400)]);
  };
  const width = async (px) => {
    await ev(`(() => { document.getElementById('side-pane').style.setProperty('--browser-w', '${px}px'); window.dispatchEvent(new Event('resize')); })()`);
    await paint();
  };
  /** `to`: what is to be seen, down to its lower edge */
  const shoot = async (name, to = '') => {
    for (const [tag, px] of [['wide', 640], ['narrow', 390]]) {
      await width(px);
      const base = path.join(shots, `${name}-${tag}`);
      if (to) await ev(`document.querySelector('#flow-pane ${to}').scrollIntoView({ block: 'end' })`);
      // A hidden window sometimes gives an empty frame, which is a very small file: then once more
      for (let i = 0; i < 5; i++) {
        await app.screenshotThemes(base, '#side-pane');
        if (['light', 'dark'].every((t) => fs.statSync(`${base}-${t}.png`).size > 6000)) break;
      }
    }
    await width(640);
  };
  /** Cards do not lie over each other, and each has room for its words */
  const drawnWell = () =>
    ev(`(() => {
      const cards = [...document.querySelectorAll('#flow-pane .flow-card')].map((e) => ({ id: e.querySelector('.flow-main').dataset.step, r: e.getBoundingClientRect(), needs: e.scrollHeight - e.clientHeight }));
      const bad = [];
      for (const [i, a] of cards.entries()) {
        if (a.needs > 1) bad.push(a.id + ' is ' + a.needs + ' px too low');
        for (const b of cards.slice(i + 1)) if (a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1) bad.push(a.id + ' lies over ' + b.id);
      }
      for (const g of document.querySelectorAll('#flow-pane .flow-group')) {
        const m = g.querySelector(':scope > .flow-more').getBoundingClientRect();
        const last = Math.max(...[...g.querySelectorAll('.flow-card')].map((e) => e.getBoundingClientRect().bottom));
        if (m.height && (m.top < last || m.bottom > g.getBoundingClientRect().bottom)) bad.push('the question of a group lies over it');
      }
      for (const li of document.querySelectorAll('#flow-pane .flow-files li')) for (const e of li.children) if (e.getBoundingClientRect().right > li.closest('.flow-sign').getBoundingClientRect().right + 1) bad.push(li.textContent + ' runs out of the card');
      const s = document.querySelector('#flow-pane .flow-scroll');
      if (s.scrollWidth > s.clientWidth) bad.push('scrolls sideways');
      return bad;
    })()`);

  try {
    await app.waitFor(`window.__oc_debug.mods.browser().strip.length > 0`, 10_000, 'the strip');
    if (await ev(`document.querySelector('.shell').classList.contains('pane-hidden')`)) await app.click('#pane-toggle');
    // Two moving pixels: a capture waits for a frame, and a still window that is hidden may take seconds to draw one
    await ev(`(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;background:#888;pointer-events:none'; document.body.append(d); d.animate([{ opacity: 0.01 }, { opacity: 0.02 }], { duration: 2000, iterations: Infinity }); })()`);
    const me = await ev('oc.sessions.current().then((m) => m.id)');
    const now = Date.now();
    const at = (moment, more = {}) => ({ ...auditRun(moment, { now, session: me }), ...more });

    // ---------- Without the engine, and without a flow ----------
    const row = await ev(`(() => { const r = document.querySelector('#new-tab-page .ntp-row[data-tool="flow"]'); return r && r.innerText.replace(/\\s+/g, ' ').trim(); })()`);
    check('the New tab page has a Flow row with its shortcut', /^Flow ⌘ ?⇧ ?F$/.test(row ?? ''), row);
    await app.key('f', { meta: true, shift: true });
    await sleep(150);
    check('⌘⇧F shows the tab', await shown('.changes-empty'));
    await mock([]);
    check('no flow at all: two sentences on what one is, and New flow', (await text('.changes-empty p'))?.split('. ').length === 2 && (await ev(`!!document.querySelector('#flow-pane .changes-empty button')`)), await text('.changes-empty'));
    await shoot('1-empty');
    check('… which opens the new one at once and says where it is', (await press('New flow')) === 'ok' && js(await calls()) === '[["open",null]]' && (await sleep(60), (await text('.flow-title')) === 'first-flow') && (await text('.flow-notice')).trim() === 'Made .silo-harness/flows/first-flow.md.', [await calls(), await text('.flow-title'), await text('.flow-notice')]);
    await shoot('1-made');
    await ev(`document.querySelector('#flow-pane .flow-home').click()`);
    await sleep(60);
    check('… until another page shows', !(await shown('.flow-notice')), await text('.flow-notice'));
    await app.key('f', { meta: true, shift: true });
    check('⌘⇧F again hides the pane', await ev(`document.querySelector('.shell').classList.contains('pane-hidden')`));
    await app.key('f', { meta: true, shift: true });

    // ---------- The list, and a flow's page ----------
    await mock([audit, letters, broken]);
    const rows = await ev(`[...document.querySelectorAll('#flow-pane .flow-row')].map((r) => r.innerText.split('\\n').map((x) => x.trim()).filter(Boolean))`);
    check('the list: each flow with its line, where it is from, and its mistakes', rows.length === 3 && rows[0][0] === 'audit-and-fix' && /^Three reviewers/.test(rows[0][1]) && rows[1].includes('yours') && rows[2].includes('2 mistakes'), rows);
    await shoot('2-list');
    await ev(`document.querySelectorAll('#flow-pane .flow-row')[0].click()`);
    await sleep(60);
    const cards = await app.count('#flow-pane .flow-card');
    const page = await text('.flow-start');
    check('a click draws the file as a graph with nothing run, its limits, and what may act outside', cards === 8 && !(await shown('.flow-meters')) && /Stops and asks you at \$8 or 90 minutes\./.test(page) && /Pull request may act outside this folder/.test(page) && /on a branch of its own/.test(page), { cards, page });
    await ev(`window.__oc_debug.flow.held(${js({ limits: { minutes: 90 }, unheld: 'The price of acme-large is not known, so the limit of $8 cannot hold: the run stops only at 90 min. Set its price under "prices" in settings.json, or a limit in tokens.' })})`);
    await sleep(400);
    check('… and a limit in dollars that cannot hold is said, not promised', /Stops and asks you at 90 minutes\./.test(await text('.flow-start')) && /the limit of \$8 cannot hold/.test(await text('.flow-start')), await text('.flow-start'));
    await shoot('3-unheld');
    await ev(`window.__oc_debug.flow.held(null)`);
    await sleep(400);
    check('… what it asks for are fields with their defaults', js(await ev(`[...document.querySelectorAll('#flow-pane .flow-start input')].map((i) => [i.labels[0].innerText, i.value])`)) === js([['Which part of the shop?', 'cart, tax and checkout'], ['Which ticket is this for?', '']]));
    await shoot('3-flow');
    await clickStep('Tests');
    check('… and a click on a step shows its command, or its brief', (await text('.flow-text pre')) === '$ npm test', await text('.flow-text'));
    await clickStep('Tests');
    check('Start without an answer: it does not start, the field has the cursor and says so', (await press('Start')) === 'ok' && (await ev(`document.activeElement.dataset.ask`)) === 'ticket' && (await shown('input[aria-invalid] + .flow-ask-hint')) && !(await calls()).some((c) => c[0] === 'start'), await calls());
    await app.fill('#flow-pane input[data-ask="ticket"]', 'SHOP-12');
    await ev(`window.__oc_debug.flow.files(${js([{ ...audit, description: 'Another line.', limits: { usd: 3 } }, letters, broken])})`);
    await sleep(400);
    check('the file changes on disk: the page follows, what was typed stays', /Another line\./.test(await text('.flow-start')) && /at \$3\./.test(await text('.flow-start')) && (await ev(`document.querySelector('#flow-pane input[data-ask="ticket"]').value`)) === 'SHOP-12' && (await ev(`document.activeElement.dataset.ask`)) === 'ticket', await text('.flow-start'));
    await ev(`window.__oc_debug.flow.refuse('This folder is not a git repository, so there is no copy to work in.')`);
    await press('Start');
    await sleep(80);
    check('a start that is refused says why, and the answers stay', /Couldn't start it: This folder is not a git repository/.test(await text('.flow-error')) && (await ev(`document.querySelector('#flow-pane input[data-ask="ticket"]').value`)) === 'SHOP-12', await text('.flow-error'));
    await app.key('Enter');
    await sleep(100);
    let s = await state();
    check('↵ in a field starts it with the answers, and the run is on screen', js((await calls()).at(-1)) === js(['start', 'audit-and-fix', { area: 'cart, tax and checkout', ticket: 'SHOP-12' }]) && s.view.at === 'run' && s.run === 'running' && (await text('.flow-words')) === 'Running', { calls: await calls(), view: s.view });
    // Pause holds it, End run asks once, and Start again has the answers of that run
    check('a running flow has Pause, and nothing that ends it', (await press('End run')) !== 'ok' && (await press('Pause')) === 'ok');
    await sleep(80);
    check('Pause: it is paused, says how it goes on, and the keyboard is at Go on', (await calls()).at(-1)[0] === 'pause' && (await text('.flow-words')) === 'Paused' && /^You paused it\. Go on, and "/.test(await text('.flow-notice')) && (await ev('document.activeElement.innerText.trim()')) === 'Go on', [await text('.flow-notice'), await ev('document.activeElement.innerText')]);
    await shoot('5-you-paused');
    await press('End run');
    await sleep(120);
    check('End run asks once, by the run\'s name', (await ev(`document.querySelector('#confirm-dialog').open`)) && /^End "audit-and-fix/.test(await app.text('#confirm-title')) && !(await calls()).some((c) => c[0] === 'stop'), await app.text('#confirm-title'));
    await app.key('Escape');
    await sleep(120);
    check('… Escape: nothing ended', (await text('.flow-words')) === 'Paused' && !(await calls()).some((c) => c[0] === 'stop'));
    await press('End run');
    await sleep(120);
    await app.click('#confirm-ok');
    await sleep(150);
    check('… and then it ends', (await calls()).at(-1)[0] === 'stop' && (await text('.flow-words')) === 'Stopped', [await calls(), await text('.flow-words')]);
    check('Start again: the flow\'s page, with what this run was started with', (await press('Start again')) === 'ok' && (await sleep(80), (await state()).view.at === 'flow') && js(await ev(`[...document.querySelectorAll('#flow-pane .flow-start input')].map((i) => i.value)`)) === js(['cart, tax and checkout', 'SHOP-12']), await ev(`[...document.querySelectorAll('#flow-pane .flow-start input')].map((i) => i.value)`));

    // ---------- A flow that came with the project ----------
    const runs = (hash, last) => ({ hash, runs: ['1. Look: side by side', '   - Audit cart totals: agent code-reviewer', '   - Audit tax rates: agent code-reviewer', '2. Fix: an agent; changes files', '3. Tests: runs `npm test`; if not approved back to Fix, at most 4 times', '4. Pull request: an agent; acts outside', 'Stops and asks at: $8, 90 min', 'Works in a copy of the project (a git worktree)', last] });
    await mock([audit]);
    await ev(`document.querySelectorAll('#flow-pane .flow-row')[0].click()`);
    await sleep(60);
    await app.fill('#flow-pane input[data-ask="ticket"]', 'SHOP-12');
    await ev(`window.__oc_debug.flow.consent(${js(runs('c1', 'Acts outside (sends, pushes, uses the browser): Pull request'))})`);
    await press('Start');
    await sleep(80);
    const starts = () => ev(`[...document.querySelectorAll('#flow-pane button')].filter((b) => b.offsetParent && b.innerText.trim() === 'Start').length`);
    check('a flow that came with the project: it does not start, what it runs is there line by line, with one Start', (await state()).view.at === 'flow' && (await app.count('#flow-pane .flow-part-consent li')) === 9 && /runs `npm test`/.test(await text('.flow-part-consent')) && (await starts()) === 1 && !(await shown('.flow-error')), await text('.flow-part-consent'));
    check('… the keyboard is at it, not on its button', await ev(`document.activeElement === document.querySelector('#flow-pane .flow-part-consent')`));
    await press('Start');
    await sleep(80);
    check('… a click meant for the first Start does not agree to it', (await calls()).filter((c) => c[0] === 'start').length === 1);
    await shoot('3-consent');
    await press('Cancel');
    await sleep(60);
    check('Cancel puts the page back, with what was typed', !(await shown('.flow-part-consent')) && (await starts()) === 1 && (await ev(`document.querySelector('#flow-pane input[data-ask="ticket"]').value`)) === 'SHOP-12');
    await press('Start');
    await sleep(800);
    await ev(`window.__oc_debug.flow.consent(${js(runs('c2', 'Acts outside (sends, pushes, uses the browser): Pull request, Mail'))})`);
    await press('Start');
    await sleep(80);
    check('it changed in between: the hash that was shown went along, and the new lines are there and say so', (await calls()).at(-1)[3] === 'c1' && /changed since you looked/.test(await text('.flow-part-consent')) && /Pull request, Mail/.test(await text('.flow-part-consent')), await calls());
    await sleep(750);
    await press('Start');
    await sleep(100);
    check('agreed: it starts with the hash that was shown', (await calls()).at(-1)[3] === 'c2' && (await state()).view.at === 'run' && (await text('.flow-words')) === 'Running', (await calls()).at(-1));

    await mock([audit, letters, broken]);
    await ev(`document.querySelectorAll('#flow-pane .flow-row')[2].click()`);
    await sleep(60);
    const lines = await ev(`[...document.querySelectorAll('#flow-pane .flow-part-problems li')].map((l) => [l.innerText.replace(/\\n/g, ' '), l.className])`);
    check('mistakes by line number, the blocking ones first, and they block Start', lines.length === 3 && lines[0][0].startsWith('Line 12') && lines[2][1] === 'warning' && (await ev(`[...document.querySelectorAll('#flow-pane .flow-head .btn')].find((b) => b.innerText === 'Start').disabled`)), lines);
    await shoot('4-mistakes');
    await ev(`window.__oc_debug.flow.files(${js([{ ...broken, problems: broken.problems.filter((p) => p.warning) }])})`);
    await sleep(300);
    check('a warning alone does not', !(await ev(`[...document.querySelectorAll('#flow-pane .flow-head .btn')].find((b) => b.innerText === 'Start').disabled`)) && /It can start/.test(await text('.flow-part-problems')));

    // ---------- A run ----------
    await mock([audit], [at('looking')]);
    check('a run: three side by side at work, their arcs turning', (await app.count('#flow-pane .flow-mark.running')) === 2 && (await state()).turning && (await state()).ticking, await state());
    check('nothing lies over anything', (await drawnWell()).length === 0, await drawnWell());
    check('… and no Export while it runs', (await press('Export')).startsWith('no button'));
    await shoot('5-looking');
    await push(at('refixing'));
    s = await state();
    check('a loop in use has its count and the accent, the others are light', js(s.graph.loops.map((l) => [l.label, l.used])) === js([['1/4', true], ['0/3', false], ['', false]]) && (await ev(`(() => { const c = (sel) => getComputedStyle(document.querySelector('#flow-pane ' + sel + ' path')).stroke; return c('.flow-loop.used') !== c('.flow-loop:not(.used)'); })()`)), s.graph.loops);
    check('time and cost stand against their limits', /^Time\s+9 of 90 min\s+Cost\s+\$2\.10 of \$8\s+Branch\s+flow\/audit-and-fix-1$/.test((await text('.flow-meters')).trim()), await text('.flow-meters'));
    await shoot('6-running');
    for (const px of [640, 390]) {
      await width(px);
      const g = (await state()).graph;
      const look = g.boxes.filter((b) => audit.steps[0].steps.some((x) => x.name === b.id));
      check(`at ${px} px the group is ${px > 500 ? 'side by side' : 'under each other'}, and nothing lies over anything`, new Set(look.map((b) => (px > 500 ? b.y : b.x))).size === 1 && !(await drawnWell()).length, { look, bad: await drawnWell() });
    }
    await width(640);

    // Events change only what is new
    await clickStep('Your turn');
    check('a step that did not run has no session: a click shows its own text', /Is this what the shop should do\?/.test(await text('.flow-text')) && (await ev(`document.querySelector('${step('Your turn')}').getAttribute('aria-expanded')`)) === 'true', await text('.flow-text'));
    await clickStep('Pull request');
    await shoot('7-open');
    await width(390);
    await ev(`(() => { window.__was = [...document.querySelectorAll('#flow-pane .flow-main, #flow-pane .flow-text, #flow-pane .flow-lines g')]; document.querySelector('#flow-pane [data-step="Review"]').focus(); document.querySelector('#flow-pane .flow-scroll').scrollTop = 40; window.__writes = 0; new MutationObserver((m) => { window.__writes += m.length; }).observe(document.querySelector('#flow-pane .flow-graph'), { subtree: true, childList: true, characterData: true, attributes: true }); })()`);
    for (let i = 0; i < 5; i++) await push(at('refixing', { spent: { usd: 2.1 + i / 10, tokens: 1, minutes: 9 } }));
    const kept = await ev(`(() => { const is = [...document.querySelectorAll('#flow-pane .flow-main, #flow-pane .flow-text, #flow-pane .flow-lines g')]; return { same: is.length === window.__was.length && is.every((e, i) => e === window.__was[i]), focus: document.activeElement.dataset.step === 'Review', scroll: document.querySelector('#flow-pane .flow-scroll').scrollTop, writes: window.__writes }; })()`);
    check('five events in a row: every element is the same, with the focus and the scroll position, and only the times were written', kept.same && kept.focus && kept.scroll === 40 && kept.writes <= 6, kept);
    check('… while the cost went on', /\$2\.50 of \$8/.test(await text('.flow-meters')), await text('.flow-meters'));
    await width(640);

    // The keyboard, and in words
    await ev(`document.querySelector('${step('Audit cart totals')}').focus()`);
    const walk = [];
    for (const k of ['ArrowRight', 'ArrowDown', 'ArrowDown', 'End', 'ArrowUp', 'Home']) {
      await app.key(k);
      walk.push(await ev('document.activeElement.dataset.step'));
    }
    check('the arrows go from step to step', js(walk) === js(['Audit tax rates', 'Fix', 'Tests', 'Pull request', 'Your turn', 'Audit cart totals']), walk);
    await app.key('Tab');
    check('… and Tab reaches each', (await ev('document.activeElement.dataset.step')) === 'Audit tax rates');
    check('a focused step has a ring', await ev(`getComputedStyle(document.activeElement).outlineStyle !== 'none'`));
    const ax = (await app.cdp('Accessibility.getFullAXTree')).nodes.filter((n) => !n.ignored).map((n) => `${n.role?.value}: ${n.name?.value ?? ''}`);
    check('a screen reader finds a list with each step and its state in words', ax.includes('list: Steps of audit-and-fix') && ax.includes('list: Look, side by side') && ax.some((x) => /^button: Tests, not approved, 1 of 48 failed, Command, npm test, 30s, goes back to Fix/.test(x)), ax.filter((x) => /Steps of|side by side|Tests/.test(x)));

    // A step with several sessions
    await clickStep('Fix');
    const cmd = await ev(`(() => { const w = document.querySelector('${step('Tests')} .flow-who'); const c = w.querySelector('code'); return { text: w.textContent, mono: /mono/i.test(getComputedStyle(c).fontFamily), title: w.title, high: w.offsetHeight }; })()`);
    check("a command's step: what it is, then its line in code type", cmd.text === 'Command npm test' && cmd.mono && cmd.title === 'npm test' && cmd.high <= 20, cmd);
    check('several sessions: a small list first, the newest on top', js(await ev(`[...document.querySelectorAll('#flow-pane .flow-entries button')].map((b) => b.innerText.split('\\n').map((x) => x.trim()).filter(Boolean))`)) === js([['Round 2', 'running'], ['Round 1', 'done']]));
    await mock([letters], [lettersRun({ now, session: me })]);
    await clickStep('Read each letter');
    check('one agent for each: "7 of 30", the entries behind it, a skipped step light', /7 of 30/.test(await ev(`document.querySelector('${step('Read each letter')}').innerText`)) && (await app.count('#flow-pane .flow-entries button')) === 11 && Number(await ev(`getComputedStyle(document.querySelector('#flow-pane .flow-card[data-state="skipped"]')).opacity`)) < 0.8 && /222k of 2M/.test(await text('.flow-meters')));
    await shoot('8-each');
    // Their provider does not answer: until when, and a way not to wait for it
    await mock([letters], [lettersRun({ moment: 'later', now: Date.now(), session: me })]);
    check('a provider that does not answer: why, until when, and Try now', /^Tries again at \d\d:\d\d$/.test(await text('.flow-words')) && /^Waits for the provider, tries again at \d\d:\d\d\. Acme is overloaded/.test(await text('.flow-notice p')) && !(await shown('.flow-notice.bad')) && !(await shown('.flow-mark.running')) && !(await drawnWell()).length, [await text('.flow-words'), await text('.flow-notice')]);
    await shoot('8b-later');
    check('… which goes on at once', (await press('Try now')) === 'ok' && js((await calls()).at(-1).slice(0, 2)) === js(['resume', 'run-letters']), (await calls()).at(-1));
    // All are read but three
    await mock([letters], [lettersRun({ moment: 'undone', now: Date.now(), session: me })]);
    check('what could not be done: each by its name and why, and three answers', /3 of 30 in "Read each letter" could not be done/.test(await text('.flow-sign')) && (await ev(`document.querySelectorAll('#flow-pane .flow-result').length`)) === 3 && (await text('.flow-sign > .flow-actions')).replace(/\s+/g, ' ').trim() === 'Try these again… Go on without them End run' && !(await drawnWell()).length, [await text('.flow-sign'), await drawnWell()]);
    await shoot('8c-undone');
    await press('Try these again…');
    await press('Try again');
    await sleep(80);
    check('… tried again without a note', js((await calls()).at(-1)) === js(['sign', 'run-letters', { step: 'Read each letter', hash: 'u1', approve: false, note: '' }]), (await calls()).at(-1));

    await mock([letters], [lettersRun({ moment: 'through', now: Date.now(), session: me })]);
    check('let through is not done: the count leaves it out, and its head says which and by whom', (await text('.flow-words')) === 'Done' && /^Let through without a result: Read each letter: Stadtwerke, meter reading, by Ada\.$/.test(await text('.flow-notice p')) && !(await shown('.flow-notice .flow-actions')) && /29 of 30, 1 let through/.test(await text('.flow-graph')) && !(await drawnWell()).length, [await text('.flow-words'), await text('.flow-notice')]);
    await shoot('8d-through');

    // ---------- A signature ----------
    await mock([audit], [at('signing', { signoff: signoff('t1', { through: ['Let through without a result: Audit tax rates, by Ada'], uncovered: 'Not covered: changes in data/ (too many files to look at).' }) })]);
    check('what was let through stands above the buttons', (await text('.flow-through')) === 'Let through without a result: Audit tax rates, by Ada' && !(await drawnWell()).length, await text('.flow-sign'));
    await shoot('8e-sign-through', '.flow-sign > .flow-actions');
    await mock([audit], [at('signing')]);
    check('… and nothing does where nothing was', !(await shown('.flow-through')));
    check('the step that waits holds the results, the changed files and both answers', (await shown('.flow-sign')) && /Three problems, all fixed/.test(await text('.flow-sign')) && /5 changed files/.test(await text('.flow-sign')) && (await text('.flow-words')) === 'Waiting for you', await text('.flow-sign'));
    check('… a long result is folded, a short one is not', js(await ev(`[...document.querySelectorAll('#flow-pane .flow-result')].map((r) => r.classList.contains('folded'))`)) === '[true,false]');
    check('… it is in view', await ev(`(() => { const b = document.querySelector('#flow-pane .flow-sign .flow-approve').getBoundingClientRect(); return b.bottom <= innerHeight; })()`));
    check('a dot on the tab, and in its name', await ev(`(() => { const t = document.getElementById('pane-tab-flow'); return !t.querySelector('.busy-dot').hidden && t.getAttribute('aria-label') === 'Flow, waiting for you'; })()`));
    await shoot('9-signature');
    await press('Show all');
    await paint();
    check('Show all opens it', !(await ev(`document.querySelector('#flow-pane .flow-result').classList.contains('folded')`)) && !(await drawnWell()).length, await drawnWell());
    // Refused, because the state behind it is another one now
    await push(at('signing', { signoff: signoff('h2', { files: ['src/cart.ts', 'src/late-change.ts'], since: 'src/late-change.ts changed', uncovered: 'Not covered: changes in data/ and models/ (too many files to look at), and in private/ (it cannot be read).' }) }), true);
    await press('Approve');
    await sleep(120);
    check('something changed since: refused, the new state is there and says so', (await calls()).at(-1)[2].hash === 'h1' && /^src\/late-change\.ts changed since you looked/.test(await text('.flow-changed')) && /late-change\.ts/.test(await text('.flow-sign')) && (await shown('.flow-sign')), [await calls(), await text('.flow-sign')]);
    check('… and what it does not cover stands right above the buttons', /^Not covered: changes in data\//.test(await text('.flow-uncovered')) && (await ev(`document.querySelector('#flow-pane .flow-uncovered').getBoundingClientRect().bottom <= document.querySelector('#flow-pane .flow-sign > .flow-actions').getBoundingClientRect().top`)) && !(await drawnWell()).length, await drawnWell());
    await press('Approve');
    check('… a click right after, meant for what stood there before, is not taken', (await calls()).length === 1, await calls());
    await shoot('10-changed');
    // A log that a program keeps writing: it may be left out, and that is said above the buttons
    const logged = { files: ['src/cart.ts', 'dev.log', 'tmp/a-long-name-for-one-of-the-logs-of-the-server.log'], since: 'dev.log and tmp/a-long-name-for-one-of-the-logs-of-the-server.log changed', mayLeave: ['dev.log', 'tmp/a-long-name-for-one-of-the-logs-of-the-server.log'] };
    await push(at('signing', { signoff: signoff('h3', logged) }));
    check('files that git ignores and that changed meanwhile: a button for each to sign without it', /^dev\.log and tmp.* changed since you looked/.test(await text('.flow-changed')) && /Git ignores these files[\s\S]*Leave out dev\.log\s+Leave out tmp/.test(await text('.flow-may-leave')) && !(await drawnWell()).length, await text('.flow-sign'));
    await shoot('10d-may-leave', '.flow-sign > .flow-actions');
    await sleep(750);
    await press('Leave out dev.log');
    await sleep(120);
    check('left out: it is said above the buttons, and nothing says that something changed', JSON.stringify([(await calls()).at(-1)[0], (await calls()).at(-1)[2]]) === JSON.stringify(['leaveOut', { step: 'Your turn', hash: 'h3', files: ['dev.log'] }]) && /^Left out: dev\.log\. You don't sign for what is in it, and the record says so\. Sign with it after all$/.test(await text('.flow-left-out')) && !(await shown('.flow-changed')) && !(await shown('.flow-may-leave')), [(await calls()).at(-1), await text('.flow-sign')]);
    check('… the keyboard is at the way back, not at Approve', (await ev('document.activeElement.textContent')) === 'Sign with it after all', await ev('document.activeElement.textContent'));
    await shoot('10e-left-out', '.flow-sign > .flow-actions');
    await sleep(750);
    await press('Sign with it after all');
    await sleep(120);
    check('… which takes it in again', (await calls()).at(-1)[2].files.length === 0 && !(await shown('.flow-left-out')) && (await ev('document.activeElement.textContent')) === 'Approve', (await calls()).at(-1));
    // A long list: what matters first, folders with their number, and all of it on request
    const names = [...['src/cart.ts', 'src/rates.json'].map((name) => ({ name, how: 'changed' })), { name: 'src/a-very-long-folder-name-for-one/checkout/of/a/shop/price-in-every-currency-of-the-world.ts', how: 'new' }, { name: 'src/old-rates.json', how: 'deleted' }, { name: 'dev.log', how: 'changed', ignored: true }, ...Array.from({ length: 1240 }, (_, i) => ({ name: `dist/assets/chunk-${i}.js`, how: 'new', ignored: true })), ...Array.from({ length: 312 }, (_, i) => ({ name: `coverage/${i}.html`, how: 'new', ignored: true }))];
    await ev(`window.__oc_debug.flow.changed(${js(names)})`);
    await push(at('signing', { signoff: signoff('h2b', { files: names.slice(0, 5).map((f) => f.name), how: { [names[2].name]: 'new', [names[3].name]: 'deleted' }, folders: [{ folder: 'dist/', files: 1240 }, { folder: 'coverage/', files: 312 }], uncovered: 'Not covered: changes that git does not tell of, in data/ and models/ (too many files to look at).' }) }));
    const listed = await text('.flow-files');
    check('a long list: the files that matter by name, a folder git ignores with its number', /^1,557 changed files/.test(listed) && /price-in-every-currency.*[\s\S]*new/.test(listed) && /old-rates\.json[\s\S]*deleted/.test(listed) && /dist\/\s*1,240 files git ignores, changed/.test(listed) && !(await drawnWell()).length, [listed, await drawnWell()]);
    await shoot('10b-long-list', '.flow-sign > .flow-actions');
    await width(390);
    check('… in a narrow panel too', !(await drawnWell()).length, await drawnWell());
    await width(640);
    const pressed = await press('Show all 1,557 files');
    await paint();
    check('Show all has every one', pressed === 'ok' && (await shown('.flow-all')) && (await app.count('#flow-pane .flow-all li')) === 400 && !(await drawnWell()).length, [pressed, await app.count('#flow-pane .flow-all li'), await drawnWell()]);
    for (let i = 0; i < 4; i++) {
      await ev(`(() => { const l = document.querySelector('#flow-pane .flow-all'); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event('scroll')); })()`);
      await sleep(30);
    }
    check('… the rest of them as one scrolls', (await app.count('#flow-pane .flow-all li')) === 1557 && /311\.html/.test(await ev(`document.querySelector('#flow-pane .flow-all').lastElementChild.innerText`)));
    await ev(`document.querySelector('#flow-pane .flow-all').scrollTop = 0`);
    await shoot('10c-whole-list', '.flow-sign > .flow-actions');
    check('Show fewer closes it', (await press('Show fewer')) === 'ok' && !(await shown('.flow-all')));
    await sleep(700);
    // Sent back, with a note that outlives events
    await press('Send back…');
    check('Send back asks for a note first', (await ev(`document.activeElement.tagName`)) === 'TEXTAREA' && (await press('Send back')) === 'disabled');
    await app.fill('#flow-pane .flow-back textarea', 'Keep the old rounding');
    // What others changed meanwhile: named apart, also when it comes while the same is on screen
    const mine = { files: ['letters/letter-1042.txt'], how: { 'letters/letter-1042.txt': 'new' } };
    await push(at('signing', { signoff: signoff('h2c', mine) }));
    const box = await text('.flow-sign');
    await push(at('signing', { signoff: signoff('h2c', { ...mine, others: [{ by: 'claim · 1043', files: ['letters/letter-1043.txt'] }, { by: 'claim · 1044 and claim · 1045', files: ['results.xlsx', 'letters/letter-1044.txt', 'a.txt', 'b.txt', 'c.txt'], more: 12 }] }) }));
    check('what others changed stands apart, by whose it is, and nothing says that what is signed changed', !/Changed meanwhile/.test(box) && /1 changed file\b/.test(await text('.flow-files')) && !/1043/.test(await text('.flow-files')) && /^Changed meanwhile by claim · 1043: letters\/letter-1043\.txt\s+Changed meanwhile by claim · 1044 and claim · 1045: results\.xlsx, letters\/letter-1044\.txt, a\.txt, b\.txt and 13 more\s+You don't sign for these\.$/.test(await text('.flow-others')) && !(await drawnWell()).length, [await text('.flow-others'), await drawnWell()]);
    await shoot('10f-others', '.flow-sign > .flow-actions');
    await push(at('signing', { signoff: signoff('h2', { files: ['src/cart.ts', 'src/late-change.ts'] }), spent: { usd: 4.95, tokens: 1, minutes: 23 } }));
    check('an event leaves the note and the cursor alone', (await ev(`document.activeElement.value`)) === 'Keep the old rounding');
    await shoot('11-send-back');
    await push(at('signing', { signoff: signoff('h3') }));
    check('… also one with a new state, which says that it is new', (await ev(`document.activeElement.value`)) === 'Keep the old rounding' && /Something changed/.test(await text('.flow-changed')));
    await sleep(800);
    await app.key('Enter', { meta: true });
    await sleep(120);
    check('⌘↵ sends it back, with the hash that was shown and the note', js((await calls()).at(-1)) === js(['sign', 'run-audit', { step: 'Your turn', hash: 'h3', approve: false, note: 'Keep the old rounding' }]) && !(await shown('.flow-sign')), (await calls()).at(-1));
    await push(at('signing', { signoff: signoff('h4') }));
    check('the next round of the same step starts clean', (await shown('.flow-sign')) && !(await shown('.flow-changed')) && !(await shown('.flow-back')) && (await ev(`document.querySelector('#flow-pane .flow-back textarea').value`)) === '');
    await ev(`window.__oc_debug.flow.refuse('The disk is full.')`);
    await press('Approve');
    await sleep(120);
    check('another reason to refuse is shown as it is', /Couldn't send your answer: The disk is full\./.test(await text('.flow-sign')) && !(await shown('.flow-changed')));
    await press('See the changes');
    check('the changed files lead to the Diff tab', (await ev('window.__oc_debug.mods.browser().tab')) === 'diff');
    await app.key('f', { meta: true, shift: true });
    await press('Approve');
    await sleep(120);
    check('Approve signs it', js((await calls()).at(-1)) === js(['sign', 'run-audit', { step: 'Your turn', hash: 'h4', approve: true }]) && !(await shown('.flow-sign')), (await calls()).at(-1));

    // ---------- A pause, and the ends ----------
    await push(at('paused'));
    check('paused at a limit: why, and what it goes on with; nothing turns', (await text('.flow-notice p')) === 'It has used the $8 it may cost.' && !(await state()).turning && !(await state()).ticking && !(await app.count('#flow-pane .flow-mark.running')), [await text('.flow-notice'), await state()]);
    await shoot('12-paused');
    // What tells a run from the others is at the end of its name: it is not what a narrow tab cuts off
    await push(at('paused', { about: 'claim 1042, checkout' }));
    await width(390);
    const head = await ev(`(() => { const t = document.querySelector('#flow-pane .flow-title'); const h = t.closest('.flow-head'); return { name: t.innerText, cut: t.scrollHeight > t.clientHeight + 1, inside: t.offsetHeight <= h.clientHeight && h.scrollWidth <= h.clientWidth }; })()`);
    check('… a long name stands whole in a narrow tab, in two lines', head.name === 'audit-and-fix · claim 1042, checkout' && !head.cut && head.inside, head);
    await width(640);
    await push(at('paused'));
    check('"Go on up to $14" raises that limit', (await press('Go on up to $14')) === 'ok' && js((await calls()).at(-1)) === js(['resume', 'run-audit', { usd: 14 }]), (await calls()).at(-1));
    await sleep(80);
    check('… and it runs on', (await text('.flow-words')) === 'Running' && !(await shown('.flow-notice')) && /of \$14/.test(await text('.flow-meters')));
    await push(at('stuck'));
    check('stuck: why, and what there is to decide, stand once, at its step; it is not over', (await text('.flow-words')) === 'Stuck' && !(await shown('.flow-notice')) && /only an owner of the repository/.test(await text('.flow-sign')) && (await press('Start again')).startsWith('no button') && (await ev(`[...document.querySelectorAll('#flow-pane .flow-head .btn')].filter((b) => b.offsetParent).map((b) => b.innerText).join()`)) === '' && (await text('.flow-sign > .flow-actions')).replace(/\s+/g, ' ').trim() === 'Try again… Go on without it End run' && (await ev(`!document.querySelector('#pane-tab-flow .busy-dot').hidden`)) && !(await drawnWell()).length, [await text('.flow-sign'), await drawnWell()]);
    await shoot('13-stuck');
    await press('Try again…');
    await app.fill('#flow-pane .flow-back textarea', 'Push to a branch of your own.');
    await press('Try again');
    await sleep(80);
    check('… it is sent back with what it needs to know', js((await calls()).at(-1)) === js(['sign', 'run-audit', { step: 'Pull request', hash: 'x1', approve: false, note: 'Push to a branch of your own.' }]), (await calls()).at(-1));
    // One of those side by side is stuck: the question is about the group, and stands in its box
    const looked = at('stuck');
    const why = '"Audit tax rates" could not be done. Try again, with a note if there is something it needs to know. Or go on without it.';
    await push({ ...looked, reason: why, steps: looked.steps.map((s) => (s.step === 'Look' ? { ...s, state: 'waiting' } : s.step === 'Audit tax rates' ? { ...s, state: 'stuck', note: 'The table of rates is not in the project.' } : ['Look', 'Audit cart totals', 'Security review of checkout'].includes(s.step) ? s : { step: s.step, state: 'todo', round: 0, sessions: [] })), signoff: { step: 'Look', person: 'you', text: why, shows: [{ title: 'Audit tax rates', markdown: 'The table of rates is not in the project.' }], why: 'stuck', hash: 'g1' } });
    await sleep(200);
    check('a stuck group: the question stands in its box, below its steps, and in none of them', (await ev(`!!document.querySelector('#flow-pane .flow-group > .flow-more .flow-sign') && !document.querySelector('#flow-pane .flow-card .flow-sign')`)) && /The table of rates/.test(await text('.flow-group > .flow-more')) && !(await drawnWell()).length, [await text('.flow-sign'), await drawnWell()]);
    await shoot('13b-stuck-group');
    await press('Try again…');
    await app.fill('#flow-pane .flow-back textarea', 'It is in rates.csv.');
    for (let i = 0; i < 5 && (await drawnWell()).length; i++) await paint();
    check('… it makes room for the note', !(await drawnWell()).length, await drawnWell());
    await press('Try again');
    await sleep(80);
    check('… and what is sent back is the group', js((await calls()).at(-1)) === js(['sign', 'run-audit', { step: 'Look', hash: 'g1', approve: false, note: 'It is in rates.csv.' }]), (await calls()).at(-1));
    await push(at('stuck', { state: 'failed', signoff: undefined, reason: '"Pull request" ended in an error: the model did not answer.' }));
    check('failed: the reason in red, and it can be tried again or stopped', /did not answer/.test(await text('.flow-notice.bad p')) && (await text('.flow-notice .flow-actions')).trim() === 'Try again' && (await shown('.flow-end')) && (await press('Try again')) === 'ok', await text('.flow-notice'));
    await sleep(80);
    check('… it goes on without a new limit', js((await calls()).at(-1)) === js(['resume', 'run-audit', null]) || js((await calls()).at(-1)) === js(['resume', 'run-audit']), (await calls()).at(-1));
    await push(at('done'));
    check('done: every step has its tick, nothing is in the accent', (await text('.flow-words')) === 'Done' && (await app.count('#flow-pane .flow-mark.done')) === 8 && !(await app.count('#flow-pane .flow-graph.live')));
    await shoot('14-done');
    check('… and the dot is gone', await ev(`document.querySelector('#pane-tab-flow .busy-dot').hidden`));

    // ---------- Its record as a file ----------
    const menu = () => ev(`[...document.querySelectorAll('.popover .pop-title')].map((e) => e.innerText)`);
    check('a run that is over has Export', (await press('Export')) === 'ok' && js(await menu()) === js(['Markdown', 'JSON']), await menu());
    await app.screenshotThemes(path.join(shots, '14-export'), '#side-pane');
    await app.key('Escape');
    check('… Escape closes the menu, and the focus is on the button again', !(await menu()).length && (await ev('document.activeElement.innerText.trim()')) === 'Export');
    await app.key('Enter');
    await app.key('ArrowDown');
    await app.key('ArrowDown');
    await app.key('Enter');
    await sleep(120);
    check('… with the keyboard: the second is JSON, it says that it is saved, and the focus stays', js((await calls()).at(-1)) === js(['record', 'run-audit', 'json']) && (await text('.flow-words')) === 'Exported' && (await ev('document.activeElement.innerText.trim()')) === 'Export', [(await calls()).at(-1), await text('.flow-words')]);
    await ev(`window.__oc_debug.flow.refuse('The disk is full.')`);
    await press('Export');
    await ev(`document.querySelector('.popover .pop-item').click()`);
    await sleep(120);
    check('… and why, when it was not', js((await calls()).at(-1)) === js(['record', 'run-audit', 'markdown']) && (await text('.flow-error')) === "Couldn't export it: The disk is full.", await text('.flow-error'));

    // ---------- Reduced motion ----------
    await app.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await push(at('refixing'));
    check('with reduced motion no arc turns, and the times go on', !(await state()).turning && (await state()).ticking, await state());
    await app.cdp('Emulation.setEmulatedMedia', { features: [] });

    // ---------- The tab comes by itself ----------
    await mock([audit]);
    await ev(`document.querySelector('#pane-tab-flow .tab-close').click()`);
    await push({ ...at('looking'), id: 'elsewhere', sessionId: 'another' });
    check('a run of another session changes nothing here', !(await ev('window.__oc_debug.mods.browser().tools')).includes('flow'));
    await push(at('looking'));
    let d = await ev('window.__oc_debug.mods.browser()');
    check('a run starts: the tab joins the strip, in the back', d.tools.at(-1) === 'flow' && d.tab !== 'flow' && !(await state()).ticking, d.strip);
    await ev(`document.querySelector('#pane-tab-flow .tab-close').click()`);
    await push(at('refixing'));
    check('closed, it stays closed while the run goes on', !(await ev('window.__oc_debug.mods.browser().tools')).includes('flow'));
    await push(at('signing'));
    check('… and is back with its dot when the run needs the user', (await ev('window.__oc_debug.mods.browser().tools')).includes('flow') && !(await ev(`document.querySelector('#pane-tab-flow .busy-dot').hidden`)));
    await app.key('f', { meta: true, shift: true });
    await sleep(80);
    check('opened, it has the run as it is now', (await state()).run === 'waiting' && (await shown('.flow-sign')));
    await ev(`document.querySelector('#flow-pane .flow-home').click()`);
    await sleep(80);
    check('back to all flows: this session\'s runs, then what it can start', /In this session[\s\S]*audit-and-fix[\s\S]*Waiting for you at Your turn[\s\S]*Start a flow/.test(await text('.flow-list')), await text('.flow-list'));
    await shoot('15-list-with-run');

    // One of another session of the project waits: this session's tab says so, and the run is opened and signed from here
    await mock([audit]);
    const tabSays = () => ev(`(() => { const t = document.getElementById('pane-tab-flow'); return [!t.querySelector('.busy-dot').hidden, t.getAttribute('aria-label')].join(); })()`);
    const other = (moment) => ({ ...at(moment), id: 'elsewhere', sessionId: 'another' });
    await push(other('looking'));
    check('a run of another session that works: no word of it', (await tabSays()) === 'false,Flow' && !/another session/.test(await text('.flow-list')), [await tabSays(), await text('.flow-list')]);
    await push(other('signing'));
    await sleep(80);
    check('… it waits: the dot, the name of the tab, and a row on top of the list', (await tabSays()) === 'true,Flow, one of another session waits for you' && /^Waiting for you in another session\s+audit-and-fix\s+Waiting for you at Your turn[\s\S]*Start a flow/.test(await text('.flow-list')), [await tabSays(), await text('.flow-list')]);
    await shoot('15b-waits-in-another-session');
    await ev(`document.querySelector('#flow-pane .flow-part-beside .flow-row').click()`);
    await sleep(80);
    check('… opened from here, it can be signed', (await state()).run === 'waiting' && (await shown('.flow-sign')), await text('.flow-sign'));
    // (a click that was meant for the run before is none)
    await sleep(750);
    await press('Approve');
    await sleep(150);
    check('… which goes on in front of the user, and the dot is gone', (await state()).run === 'running' && (await tabSays()) === 'false,Flow', [await state(), await tabSays()]);

    await mock([audit], [{ ...at('done'), id: 'older', startedAt: now - 9e6 }, at('refixing')]);
    check('of two runs the newest is on screen', (await state()).view.id === 'run-audit', (await state()).view);

    // ---------- Sub-sessions, without a flow ----------
    await ev('window.__oc_debug.flow.mock(null)');
    await ev(`document.querySelector('#pane-tab-flow .tab-close').click()`);
    await app.send('Audit the shop: cart, tax and checkout');
    await app.waitIdle();
    for (const [i, t] of ['Audit cart totals', 'Audit tax rates', 'Security review of checkout'].entries()) {
      await app.send(`/spawn ${t}`);
      await app.waitFor(`oc.rpc('sessions.related', ${js(me)}).then((r) => r.children.length === ${i + 1})`, 20_000, `sub-session ${i + 1}`);
      if (i === 0) {
        await app.waitFor(`window.__oc_debug.mods.browser().tools.includes('flow')`, 5000, 'the tab').catch(() => {});
        d = await ev('window.__oc_debug.mods.browser()');
        check('the first sub-session brings the tab, in the back', d.tools.includes('flow') && d.tab !== 'flow', d.strip);
      }
    }
    await app.waitFor(`oc.sessions.list().then((l) => l.every((m) => !m.status?.running))`, 60_000, 'every session to finish');
    await app.key('f', { meta: true, shift: true });
    await app.waitFor(`document.querySelectorAll('#flow-pane .flow-card').length === 4`, 5000, 'four cards').catch(() => {});
    await app.waitFor(`[...document.querySelectorAll('#flow-pane .flow-time')].every((e) => !e.parentElement.classList.contains('flow-main') || /tokens$/.test(e.innerText))`, 5000, 'the tokens').catch(() => {});
    const tree = await ev(`[...document.querySelectorAll('#flow-pane .flow-main')].map((b) => b.getAttribute('aria-label'))`);
    check('the session on top, its three below it side by side, each with its state and tokens', tree.length === 4 && /^Audit the shop.*, finished, main session, [\d.]+k? tokens$/.test(tree[0]) && tree.slice(1).every((l) => /, (finished|new reply), agent, [\d.]+k? tokens$/.test(l)) && (await text('.flow-group-name')) === '3 sub-sessions' && (await text('.flow-title')) === 'Sub-sessions', tree);
    await shoot('16-sub-sessions');
    const second = await ev(`document.querySelectorAll('#flow-pane .flow-main')[2].dataset.step`);
    await ev(`(() => { window.__was = [...document.querySelectorAll('#flow-pane .flow-main')]; window.__was[2].click(); })()`);
    await app.waitFor(`oc.sessions.current().then((m) => m.id === ${js(second)})`, 10_000, 'the sub-session on screen').catch(() => {});
    await sleep(200);
    check('a click opens it, and the drawing stays, with that one marked', (await ev('oc.sessions.current().then((m) => m.id)')) === second && (await ev(`(() => { const is = [...document.querySelectorAll('#flow-pane .flow-main')]; return is.length === 4 && is.every((e, i) => e === window.__was[i]) && is[2].getAttribute('aria-current') === 'true'; })()`)), await state());
    // A real session behind a step of a run
    await ev(`window.__oc_debug.flow.mock(${js([audit])}, ${js([auditRun('signing', { now, session: me, ids: [second] })])})`);
    await sleep(150);
    check('in the session of a step the tab shows the run it works in', (await state()).view.at === 'run' && (await ev(`document.querySelector('${step('Audit cart totals')}').getAttribute('aria-current')`)) === 'true', await state());
    const mainRow = await ev(`(() => { const e = [...document.querySelectorAll('.session-item')].find((x) => x.dataset.id === ${js(me)} || x.dataset.sessionId === ${js(me)}); return e ? (e.click(), true) : false; })()`);
    if (mainRow) await app.waitFor(`oc.sessions.current().then((m) => m.id === ${js(me)})`, 10_000, 'the main session').catch(() => {});
    await sleep(150);
    await clickStep('Audit tax rates');
    await app.waitFor(`oc.sessions.current().then((m) => m.id === ${js(second)})`, 10_000, 'the step\'s session').catch(() => {});
    check('a click on a step opens its session', mainRow && (await ev('oc.sessions.current().then((m) => m.id)')) === second && (await state()).view.at === 'run', { mainRow, state: (await state()).view });
    await app.screenshotThemes(path.join(shots, '17-window'));

    const errors = app.errors();
    check('no renderer errors', errors.length === 0, errors.slice(0, 3));
    console.log(`screenshots: ${shots}`);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
