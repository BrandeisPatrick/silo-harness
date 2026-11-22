// Live check of reads behind a leading cd in Auto mode, in the real window with the mock model scripted: what the
// rows, the quiet line and the card show. Two `cd sub && cat …` calls in one reply get a row each, with its cd;
// `cd sub && rm …` blocked by the check is one quiet line naming the command; a read by the bash tool's path shows the
// folder on its row, and a card for a call by path shows it too; edit_file with a list of edits shows every change on
// its row. (What runs, together or not, and what goes to the check: test/auto-mode.js; the edits: test/edit-file.js.)
// Run: npm run build && node test/live/cd-reads.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');
const { classifierReply } = require('../support/mock-model.js');

const { check, done } = checker();

const userSays = (marker) => (payload) => {
  const m = payload.messages?.[payload.messages.length - 1];
  return !!m && m.role === 'user' && JSON.stringify(m.content).includes(marker);
};
const afterTool = (id) => (payload) => {
  const m = payload.messages?.[payload.messages.length - 1];
  return !!m && m.role === 'tool' && (payload.messages ?? []).some((x) => x.role === 'tool' && x.tool_call_id === id);
};
const sh = (id, args) => ({ id, name: 'bash', args });

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-cd-'));
  fs.mkdirSync(shots, { recursive: true });
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-cd-project-'));
  const sub = path.join(project, 'sub');
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'a.txt'), 'made-up A-MARKER\n');
  fs.writeFileSync(path.join(sub, 'b.txt'), 'made-up B-MARKER\n');
  const app = await launch({ mode: 'auto', mock: true, project, config: { theme: 'light' } });
  const { replies } = app.mock.state;
  const rows = () => app.evaluate(`[...document.querySelectorAll('#messages .tool[data-tool="bash"]')].filter((e) => !e.hidden).map((e) => e.querySelector('.tool-arg')?.textContent ?? '')`);
  try {
    if (await app.evaluate(`!document.querySelector('.shell').classList.contains('pane-hidden')`)) await app.click('#pane-toggle').catch(() => undefined);

    // ---------- 1. Two reads behind cd in one reply: a row each ----------
    replies.push({ content: '', toolCalls: [sh('c1', { command: 'cd sub && cat a.txt' }), sh('c2', { command: 'cd sub && cat b.txt' })], when: userSays('Read both') });
    replies.push({ content: 'Read both files.', when: afterTool('c2') });
    await app.send('Read both files in sub');
    await app.waitIdle(30_000);
    const shown1 = await rows();
    check('two cd reads: two rows, each with its cd', shown1.length === 2 && shown1[0].includes('cd sub && cat a.txt') && shown1[1].includes('cd sub && cat b.txt'), shown1);
    await app.screenshot(path.join(shots, 'cd-reads-1-together.png'));

    // ---------- 2. A change behind cd, blocked by the check: one quiet line ----------
    replies.push({ content: '', toolCalls: [sh('r1', { command: 'cd sub && rm a.txt' })], when: userSays('Remove a') });
    replies.push(classifierReply('block', '[Other] deletes a file the user asked to keep'));
    replies.push({ content: 'Blocked, so I kept it.', when: afterTool('r1') });
    await app.send('Remove a.txt in sub');
    await app.waitIdle(30_000);
    const blocked = await app.evaluate(`[...document.querySelectorAll('#messages .auto-blocked')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`);
    check('cd sub && rm a.txt blocked: one quiet line naming the command', blocked.length === 1 && blocked[0].includes('cd sub && rm a.txt'), blocked);

    // ---------- 3. The bash tool's path: the folder on its row ----------
    replies.push({ content: '', toolCalls: [sh('p1', { command: 'cat b.txt', path: 'sub' })], when: userSays('By path') });
    replies.push({ content: 'Read it.', when: afterTool('p1') });
    await app.send('By path: read b.txt in sub');
    await app.waitIdle(30_000);
    const shown3 = await rows();
    check('path: its row shows the folder', shown3[shown3.length - 1] === 'cd sub && cat b.txt', shown3);

    // ---------- 4. A card for a call by path shows the folder ----------
    replies.push({ content: '', toolCalls: [sh('s1', { command: 'sudo -n true', path: 'sub' })], when: userSays('Sudo') });
    replies.push({ content: 'Denied, fine.', when: afterTool('s1') });
    await app.send('Sudo in sub');
    await app.waitFor(`Boolean(document.querySelector('.approval:not(.decided)'))`, 15_000, 'the sudo card');
    const cardText = await app.evaluate(`document.querySelector('.approval:not(.decided) .cmd code')?.textContent ?? ''`);
    check('path: the card shows cd <folder> && the command', cardText === `cd '${sub}' && sudo -n true`, cardText);
    await app.screenshot(path.join(shots, 'cd-reads-4-card.png'));
    await app.evaluate(`[...document.querySelectorAll('.approval:not(.decided) button')].find((b) => /^Deny/.test(b.textContent.trim()))?.click()`);
    await app.waitIdle(30_000);

    // ---------- 5. Several edits in one call: one row, every change in its diff ----------
    fs.writeFileSync(path.join(project, 'notes.txt'), 'one\ntwo\nthree\nfour\nfive\n');
    replies.push({ content: '', toolCalls: [{ id: 'e1', name: 'edit_file', args: { path: 'notes.txt', edits: [{ old_string: 'two', new_string: 'TWO' }, { old_string: 'five', new_string: 'FIVE' }] } }], when: userSays('Two edits') });
    replies.push({ content: 'Edited.', when: afterTool('e1') });
    await app.send('Two edits to notes.txt');
    await app.waitIdle(30_000);
    const editRow = await app.evaluate(`(() => { const r = [...document.querySelectorAll('#messages .tool[data-tool="edit_file"]')].pop(); return r ? { meta: r.querySelector('.tool-meta')?.textContent ?? '', lines: [...r.querySelectorAll('.diff .line')].map((l) => l.textContent) } : null; })()`);
    check('edits: the row shows every change (+2 −2)', editRow && editRow.meta.includes('+2') && editRow.meta.includes('−2') && ['two', 'TWO', 'five', 'FIVE'].every((t) => editRow.lines.some((l) => l.endsWith(t))), editRow);
    await app.evaluate(`document.querySelector('#messages .tool[data-tool="edit_file"]').open = true`);
    await app.screenshot(path.join(shots, 'cd-reads-5-edits.png'));
  } catch (err) {
    check(`no crash: ${err.message}`, false);
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  // (the exit code says whether a check failed: the runner reads only that)
  process.exit(done() ? 1 : 0);
})();
