// Live check of what a write or an edit shows (src/renderer/widgets/change-rows.ts): the card has the difference to the
// file on the disk and asks to overwrite one that is there; the row and the turn's card say the same afterwards, also when
// the conversation is opened again; a file that changes while the card waits is left as it is.
// Run: npm run build && node test/live/file-change.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-change-'));
  const { check, done } = checker();
  const project = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-change-')), 'webshop');
  fs.mkdirSync(project);
  const at = (name) => path.join(project, name);
  const server = [
    "const http = require('node:http');", "const { readFile } = require('node:fs/promises');", '', 'const port = 3000;', '',
    ...Array.from({ length: 20 }, (_, i) => `const route${i + 1} = '/part/${i + 1}';`), '',
    'const server = http.createServer(async (req, res) => {', '  const page = await readFile(`.${req.url}`);', '  res.end(page);', '});', '', 'server.listen(port);', '',
  ].join('\n');
  fs.writeFileSync(at('server.js'), server);
  fs.writeFileSync(at('cart.js'), 'function add(cart, item) {\n  cart.push(item);\n  return cart;\n}\n\nmodule.exports = { add };\n');
  const next = server.replace('port = 3000', 'port = Number(process.env.PORT ?? 3000)').replace('  res.end(page);', "  res.setHeader('cache-control', 'no-store');\n  res.end(page);");
  const app = await launch({ mock: true, project, mode: 'ask', size: { width: 1440, height: 900 }, scale: 1 });
  const ev = (js) => app.evaluate(js);
  const wait = (js, what) => app.waitFor(js, 15_000, what).then(() => true, () => false);
  const card = `document.querySelector('.approval.prompt-card:not(.done)')`;
  const title = () => ev(`${card}?.querySelector('.title').textContent ?? ''`);
  const stat = (within) => ev(`document.querySelector(${JSON.stringify(within)})?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`);
  /** The lines of the first diff there: what each is, its number, its sign and its text */
  const lines = (within) => ev(`[...(document.querySelector(${JSON.stringify(within)})?.querySelectorAll('.line') ?? [])].map((l) => [l.className.replace('line ', ''), ...[...l.children].map((x) => x.textContent)].join(' ').replace(/[\\s\\u200b]+/g, ' ').trim())`);
  const allow = () => ev(`${card}.querySelector('.allow').click()`);
  let n = 0;
  const call = (name, args) => ({ toolCalls: [{ id: `c${++n}`, name, args }] });

  try {
    app.mock.state.replies.push(call('read_file', { path: 'server.js' }), call('write_file', { path: 'server.js', content: next }), call('edit_file', { path: 'cart.js', old_string: 'cart.push(item);', new_string: 'if (!item) return cart;\n  cart.push(item);' }), call('write_file', { path: 'notes.md', content: '# Notes\n\nThe port comes from PORT.\n' }), { content: 'The server takes its port from `PORT` now.' });
    await app.send('Let the port come from the environment');
    check('a file that is there: the card asks to overwrite it', (await wait(`${card} && ${card}.querySelector('.diff')`, 'the card')) && (await title()) === 'Overwrite server.js?', await title());
    const shown = await lines('.approval .diff');
    check('… and shows the lines that change, three around them, with their numbers', shown.includes('del 4 − const port = 3000;') && shown.includes('add 4 + const port = Number(process.env.PORT ?? 3000);') && shown.some((l) => /^gap still ⋯ 1?\d unchanged lines$/.test(l)) && shown.filter((l) => /^(add|del) /.test(l)).length === 3, shown);
    check('… and how many', (await stat('.approval .diff-stat')) === '+2 −1', await stat('.approval .diff-stat'));
    await app.settle();
    await app.screenshotThemes(path.join(shots, '1-overwrite'));
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1, mobile: false });
    await app.settle();
    await app.screenshotThemes(path.join(shots, '2-narrow'));
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await allow();
    check('an edit: whole lines, with the numbers of the file', (await wait(`/Edit cart/.test(${card}?.querySelector('.title').textContent ?? '')`, 'the edit')) && (await stat('.approval .diff-stat')) === '+1' && (await lines('.approval .diff')).includes('add 2 + if (!item) return cart;'), await lines('.approval .diff'));
    await app.settle();
    await app.screenshotThemes(path.join(shots, '3-edit'));
    await allow();
    check('a new file is written, not overwritten', (await wait(`/Write notes/.test(${card}?.querySelector('.title').textContent ?? '')`, 'the new file')) && (await lines('.approval .diff')).length === 3, await title());
    await allow();
    await app.waitIdle(15_000, false);
    await app.settle();
    const rows = () => ev(`[...document.querySelectorAll('.tool[data-tool="write_file"], .tool[data-tool="edit_file"]')].map((r) => [r.dataset.added, r.dataset.removed].join(' '))`);
    check('the rows count the same', JSON.stringify(await rows()) === JSON.stringify(['2 1', '1 0', '3 0']), await rows());
    const turn = () => ev(`document.querySelector('.turn-changes')?.innerText.replace(/\\s+/g, ' ') ?? ''`);
    check("… and so does the turn's card", /\+6 −1/.test(await turn()), await turn());
    const open = () => ev(`(() => { document.querySelectorAll('.turn-head-btn[aria-expanded="false"]').forEach((b) => b.click()); const r = document.querySelector('.tool[data-tool="write_file"]'); for (let p = r; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true; r.scrollIntoView({ block: 'center' }); })()`);
    await open();
    await app.settle();
    check('the opened row shows what the card showed', JSON.stringify(await lines('.tool[data-tool="write_file"] .diff')) === JSON.stringify(shown), await lines('.tool[data-tool="write_file"] .diff'));
    await app.screenshotThemes(path.join(shots, '4-row'));

    // ---- Opened again ----
    const id = await ev(`document.querySelector('.session-item.active').dataset.id`);
    await app.key('n', { meta: true }).catch(() => undefined);
    await sleep(400);
    await ev(`document.querySelector('.session-item[data-id="${id}"]').click()`);
    await wait(`document.querySelector('.tool[data-tool="write_file"]')`, 'the conversation');
    await open();
    await app.settle();
    check('… and so does the conversation when it is opened again', JSON.stringify(await rows()) === JSON.stringify(['2 1', '1 0', '3 0']) && JSON.stringify(await lines('.tool[data-tool="write_file"] .diff')) === JSON.stringify(shown), await rows());

    // ---- The file changes while the card waits ----
    app.mock.state.replies.push(call('read_file', { path: 'cart.js' }), call('write_file', { path: 'cart.js', content: 'module.exports = {};\n' }), { content: 'It changed meanwhile.' });
    await app.send('Empty the cart');
    await wait(`/Overwrite cart/.test(${card}?.querySelector('.title').textContent ?? '')`, 'the card');
    fs.appendFileSync(at('cart.js'), '// by hand\n');
    await allow();
    await app.waitIdle(15_000, false);
    check('a file that changed while the card waited is left as it is, and the row says why', /by hand/.test(fs.readFileSync(at('cart.js'), 'utf8')) && /changed on disk/.test(await ev(`[...document.querySelectorAll('.tool[data-tool="write_file"]')].pop().innerText`)));

    // ---- The card of a sub-session, over the chat bar of the session it works for ----
    await ev(`document.querySelector('#new-session-btn').click()`);
    await wait(`oc.sessions.current().then((m) => m.messageCount === 0)`, 'a new session');
    const said = (words) => (p) => p.messages?.some((m) => m.role === 'user' && JSON.stringify(m.content).includes(words));
    const sub = (more) => (p) => said('Give the cart a total')(p) && !said('Start one')(p) && more(p);
    const after = (id) => (p) => p.messages.some((m) => m.role === 'tool' && m.tool_call_id === id);
    const text = fs.readFileSync(at('cart.js'), 'utf8');
    app.mock.state.replies.push(
      { when: said('Start one'), content: '', toolCalls: [{ id: 's1', name: 'session_spawn', args: { title: 'Cart total', prompt: 'Give the cart a total.' } }] },
      { when: (p) => said('Start one')(p) && after('s1')(p), content: 'It is at work.' },
      { when: sub((p) => !after('r9')(p)), content: '', toolCalls: [{ id: 'r9', name: 'read_file', args: { path: 'cart.js' } }] },
      { when: sub((p) => after('r9')(p) && !after('w9')(p)), content: '', toolCalls: [{ id: 'w9', name: 'write_file', args: { path: 'cart.js', content: `${text}const total = 0;\n` } }] },
      { when: sub(after('w9')), content: 'Done.' },
      { content: 'Thanks.' },
    );
    await app.send('Start one');
    await wait(`${card}`, 'the card of the start');
    await allow();
    check('the card of a sub-session shows the same', (await wait(`/Overwrite cart/.test(document.querySelector('#child-cards .title')?.textContent ?? '')`, "the sub-session's card")) && JSON.stringify((await lines('#child-cards .diff')).slice(-1)) === JSON.stringify([`add ${text.split('\n').length} + const total = 0;`]), await lines('#child-cards .diff'));
    await app.settle();
    await app.screenshotThemes(path.join(shots, '5-sub-session'));
    await ev(`document.querySelector('#child-cards .allow').click()`);
    await wait(`oc.sessions.list().then((l) => l.every((m) => !m.status?.running))`, 'the end');
    check('no error in the window', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the script ran through', false, String(err?.stack ?? err));
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  }
  await app.close();
  process.exit(done() ? 1 : 0);
})();
