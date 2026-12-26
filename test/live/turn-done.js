// Live check of what a finished turn leaves: its line names the edits and the failures first, a changed file never shares
// a line with another kind of call, the card under the answer lists the files with Review and Undo, and the answers to a
// question stay in sight. After a reload too. With the mock model.
// Run: npm run build && node test/live/turn-done.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, cardSeen, until } = require('./rig.js');
const { askUserReply } = require('../support/mock-model.js');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-turn-'));
  const file = (n) => path.join(project, n);
  fs.mkdirSync(file('src'));
  fs.writeFileSync(file('src/cart.js'), 'export const tax = 0.19;\nexport const total = (n) => n;\n');
  fs.writeFileSync(file('README.md'), '# Shop\n');
  const app = await launch({ mode: 'ask', mock: true, project, size: { width: 1100, height: 760 } });
  const ev = (js) => app.evaluate(js);
  const both = async (name) => {
    for (const theme of ['light', 'dark']) {
      await app.setTheme(theme);
      await app.settle();
      await app.screenshot(path.join(shots, `${name}-${theme}.png`));
    }
    await app.setTheme('light');
  };
  const head = () => ev(`[...document.querySelectorAll('#messages > .turn-head .turn-head-label')].at(-1)?.textContent ?? null`);
  const rows = () => ev(`[...document.querySelectorAll('#messages > :is(.tool, .tool-group):not(.turn-hidden)')].map((n) => n.querySelector('summary').innerText.replace(/\\s+/g, ' ').trim())`);
  const cards = () => ev(`[...document.querySelectorAll('#messages > .turn-changes')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim())`);
  try {
    const { state } = app.mock;
    // ---- 1: a task update, a write, then a command that asks ----
    state.replies.push(
      { toolCalls: [{ id: 'a1', name: 'update_tasks', args: { tasks: [{ title: 'Add the rates', status: 'in_progress' }] } }] },
      { toolCalls: [{ id: 'a2', name: 'write_file', args: { path: 'src/rates.json', content: '{\n  "de": 0.19,\n  "fr": 0.2\n}\n' } }] },
      { toolCalls: [{ id: 'a3', name: 'bash', args: { command: 'touch made-by-command' } }] },
      { content: 'The rates are in.' },
    );
    await app.send('Add the rates');
    await app.waitFor(`Boolean(document.querySelector('.approval:not(.done)'))`, 15_000, 'a card');
    if (await ev(`/rates\\.json/.test(document.querySelector('.approval:not(.done)').innerText)`)) {
      await app.click('.approval:not(.done) .btn.primary');
      await app.waitFor(`/touch made/.test(document.querySelector('.approval:not(.done)')?.innerText ?? '')`, 15_000, 'the command');
    }
    await app.settle();
    let r = await rows();
    check('1: +4 stands by the file it belongs to, not by the command that waits', r.some((t) => /rates\.json.*\+4/.test(t)) && r.every((t) => !/\+4/.test(t) || /rates\.json/.test(t)), r);
    check('1: the command has a line of its own', r.some((t) => /made-by-command/.test(t) && !/\+/.test(t)), r);
    check('1: no card while the turn runs', (await cards()).length === 0);
    await app.screenshot(path.join(shots, 'live-rows.png'));
    await app.click('.approval:not(.done) .btn.primary');
    await app.waitIdle();
    await app.settle();
    check('1: the line names the file first', /^Created rates\.json \+4, ran a command/.test(await head()), await head());
    check('1: the card names it, with Undo and Review', /^1 file changed Undo Review rates\.json src new \+4$/.test((await cards())[0] ?? ''), await cards());

    // ---- 2: reads, a failed command, two edits ----
    state.replies.push(
      { toolCalls: [{ id: 'b1', name: 'read_file', args: { path: 'src/cart.js' } }, { id: 'b2', name: 'read_file', args: { path: 'README.md' } }] },
      { toolCalls: [{ id: 'b3', name: 'bash', args: { command: 'ls no-such-folder' } }] },
      { toolCalls: [{ id: 'b4', name: 'edit_file', args: { path: 'src/cart.js', old_string: '0.19', new_string: '0.2' } }] },
      { toolCalls: [{ id: 'b5', name: 'edit_file', args: { path: file('README.md'), old_string: '# Shop\n', new_string: '# Shop\n\nTax: 20 %\n' } }] },
      { content: 'Done: the tax is 20 % now.' },
    );
    await app.send('Change the tax');
    for (let i = 0; i < 4; i++) {
      await app.waitFor(`Boolean(document.querySelector('.approval:not(.done)')) || !document.querySelector('.session-item.active.running')`, 15_000, 'a card or the end');
      if (!(await app.count('.approval:not(.done)'))) break;
      const id = await ev(`document.querySelector('.approval:not(.done)').innerText`);
      await app.click('.approval:not(.done) .btn.primary');
      await app.waitFor(`document.querySelector('.approval:not(.done)')?.innerText !== ${JSON.stringify(id)}`, 5000, 'the next step');
    }
    await app.waitIdle();
    await app.settle();
    check('2: the edits come first, then the failure, then the reads', /^Edited 2 files \+3 −1, 1 command failed, read 2 files · /.test(await head()), await head());
    let c = await cards();
    check('2: the card lists both files with their lines', c.length === 2 && /^2 files changed( \+3 −1)? Undo Review cart\.js src \+1 −1 README\.md \+2$/.test(c[1]), c);
    check('2: only the newest card can be undone', !/Undo/.test(c[0]), c);
    check('2: beside the open pane the card\'s title is whole', await ev(`[...document.querySelectorAll('.turn-changes-title')].every((t) => t.scrollWidth <= t.clientWidth)`));
    await both('card');
    await app.click('#messages > .turn-changes:last-of-type .review');
    await app.waitFor(`document.querySelectorAll('#change-list .change-item').length > 0 && Boolean(document.querySelector('#change-detail .diff-body .add, #change-detail .diff-line'))`, 8000, 'the diff').catch(() => undefined);
    await app.settle();
    const pane = await ev(`({ total: document.querySelector('.change-total')?.innerText, files: [...document.querySelectorAll('#change-list .change-base')].map((e) => e.textContent), on: document.querySelector('.change-item.active .change-base')?.textContent })`);
    check('2: Review opens the Diff pane on the files of the turn, the first one selected', pane.files.length === 2 && pane.on === 'cart.js' && /2 files of this turn · Show all/.test(pane.total), pane);
    await both('review');
    await app.click('.change-all');
    check('2: Show all lists the rest', (await app.count('#change-list .change-item')) > 2);
    await app.click('#pane-toggle');

    // ---- 3: Undo ----
    await app.realClick(`document.querySelector('#messages > .turn-changes:last-of-type .undo')`);
    await app.waitFor(`document.querySelector('#confirm-dialog')?.open === true`, 5000, 'the question');
    await app.settle();
    await app.screenshot(path.join(shots, 'undo-ask.png'));
    await app.realClick(`document.querySelector('#confirm-ok')`);
    await until(() => fs.readFileSync(file('README.md'), 'utf8') === '# Shop\n', 5000);
    check('3: the files are back, the turn before keeps its own', /0\.19/.test(fs.readFileSync(file('src/cart.js'), 'utf8')) && fs.readFileSync(file('README.md'), 'utf8') === '# Shop\n' && fs.existsSync(file('src/rates.json')));
    await app.settle();
    check('3: the button is gone, so the chat bar has the focus', (await ev(`document.activeElement.id`)) === 'input', await ev(`document.activeElement.id || document.activeElement.tagName`));
    c = await cards();
    check('3: the card says so, and the conversation stays', /Undone Review/.test(c[1]) && !/Undo /.test(c[1]) && (await ev(`/the tax is 20/.test(document.querySelector('#messages').innerText)`)), c);
    await app.screenshot(path.join(shots, 'undone.png'));

    // ---- 4: a question's answers stay ----
    state.replies.push(askUserReply([{ question: 'Which countries need rates?', header: 'Countries', options: [{ label: 'Germany', description: 'Now' }, { label: 'France', description: 'Later' }], multiSelect: false }]), { content: 'Germany it is.' });
    await app.send('Ask me');
    await app.waitFor(`Boolean(document.querySelector('.question-card'))`, 15_000, 'the question');
    await ev(`document.querySelector('.question-card [role="radio"], .question-card .q-option')?.click()`);
    await cardSeen();
    await app.key('Enter', { meta: true }).catch(() => undefined);
    await app.waitIdle();
    await app.settle();
    const said = () => ev(`document.querySelector('#messages > .answers:not([hidden])')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);
    check('4: the question and its answer stand in the conversation', (await said()) === 'Which countries need rates? Germany', await said());
    check('4: no tool row repeats them', !(await rows()).some((t) => /question/i.test(t)), await rows());
    await both('answers');

    const asked = state.requests.filter((r) => JSON.stringify(r.payload?.messages ?? []).includes('Ask me')).at(-1);
    check('3: the agent reads that its changes are gone, and the chat does not show that note', /\[Files undone\].*cart\.js.*README\.md|\[Files undone\].*README\.md.*cart\.js/.test(JSON.stringify(asked?.payload.messages)) && !(await ev(`document.querySelector('#messages').innerText.includes('Files undone')`)));

    // ---- 5: a reload ----
    const before = await cards();
    await ev(`window.__before = true; setTimeout(() => location.reload(), 50); null`);
    await app.waitFor(`!window.__before && Boolean(document.querySelector('#messages .msg.user'))`, 15_000, 'the reload');
    await app.settle();
    await app.waitFor(`document.querySelectorAll('#messages > .turn-changes').length === 2`, 5000, 'the cards').catch(() => undefined);
    const after = await cards();
    check('5: the cards are the same after a reload', JSON.stringify(after.map((t) => t.replace(/ Undo\b/, ''))) === JSON.stringify(before.map((t) => t.replace(/ Undo\b/, ''))) && /Undone/.test(after[1]), { before, after });
    check('5: so are the answers', (await said()) === 'Which countries need rates? Germany', await said());

    // ---- 6: documents and flows are files of a turn like any other ----
    const ask = () => ev(`document.querySelector('#confirm-dialog').open ? document.querySelector('#confirm-dialog .confirm-text').innerText.replace(/\\s+/g, ' ').trim() : ''`);
    const allow = async (n) => {
      for (let i = 0; i < n; i++) {
        await app.waitFor(`Boolean(document.querySelector('.approval:not(.done):not(.decided) .btn.primary'))`, 15_000, 'a card');
        await app.click('.approval:not(.done):not(.decided) .btn.primary');
        await app.settle();
      }
      await app.waitIdle();
      await app.settle();
    };
    const undo = async () => {
      await ev(`[...document.querySelectorAll('#messages > .turn-changes .undo')].at(-1).click()`);
      await app.waitFor(`document.querySelector('#confirm-dialog')?.open === true`, 5000, 'the question');
      await app.settle();
    };
    const docx = fs.readFileSync(path.join(__dirname, '../fixtures/office/pandoc.docx'));
    fs.writeFileSync(file('offer.docx'), docx);
    const flow = '---\nname: weekly\ndescription: A weekly note.\nlimits: $1, 5 min\n---\n\n## Write\nWrite the note.\n';
    state.replies.push(
      { toolCalls: [{ id: 'd1', name: 'read_file', args: { path: 'offer.docx' } }, { id: 'd2', name: 'load_tools', args: { groups: ['documents', 'flows'] } }] },
      { toolCalls: [{ id: 'd3', name: 'edit_document', args: { path: 'offer.docx', edits: [{ old_text: 'within 30 days', new_text: 'within 45 days' }] } }] },
      { content: 'The offer has the new term.' },
    );
    await app.send('Give them 45 days');
    await allow(1);
    check('6: a turn that changed a document alone names it in its line and on its card, with Undo', /^Edited offer\.docx/.test(await head()) && /^1 file changed Undo Review offer\.docx/.test((await cards()).at(-1)), [await head(), (await cards()).at(-1)]);
    await both('document');
    await undo();
    check('6: the question names the document', /offer\.docx/.test(await ask()), await ask());
    await app.click('#confirm-ok');
    await until(() => fs.readFileSync(file('offer.docx')).equals(docx), 5000);
    check('6: the document is back, byte for byte', fs.readFileSync(file('offer.docx')).equals(docx));

    state.replies.push(
      { toolCalls: [{ id: 'e1', name: 'read_file', args: { path: 'offer.docx' } }, { id: 'e2', name: 'flow_write', args: { text: flow } }] },
      { toolCalls: [{ id: 'e3', name: 'edit_document', args: { path: 'offer.docx', edits: [{ old_text: 'within 30 days', new_text: 'within 60 days' }] } }] },
      { toolCalls: [{ id: 'e4', name: 'read_file', args: { path: 'README.md' } }] },
      { toolCalls: [{ id: 'e5', name: 'edit_file', args: { path: 'README.md', old_string: 'Shop', new_string: 'Store' } }] },
      { content: 'The offer, the flow and the readme are changed.' },
    );
    await app.send('And a flow, and the readme');
    await allow(3);
    check('6: the card has all three', /^3 files changed/.test((await cards()).at(-1)) && /weekly\.md/.test((await cards()).at(-1)), (await cards()).at(-1));
    fs.writeFileSync(file('README.md'), '# Mine\n');
    await undo();
    const said6 = await ask();
    check('6: what goes back is what the undo will do, what I changed since stays, each under its own words', /go back.*offer\.docx.*weekly\.md \(new, so it is removed\).*later changes.*README\.md.*Put them back too/.test(said6), said6);
    await both('undo-documents');
    await app.click('#confirm-ok');
    await until(() => fs.readFileSync(file('offer.docx')).equals(docx), 5000);
    check('6: … and that is what happened', fs.readFileSync(file('offer.docx')).equals(docx) && !fs.existsSync(file('.silo-harness/flows/weekly.md')) && fs.readFileSync(file('README.md'), 'utf8') === '# Mine\n');
    check('no page errors', app.errors().length === 0, app.errors());
  } catch (err) {
    check(`crashed: ${err.stack}`, false);
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
