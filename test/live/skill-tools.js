// Live check of a skill's allowed-tools and paths with the mock model: /name asks once, on a card that lists what the
// skill asks for; S agrees, and the skill's next calls run without a card; Settings → Skills shows it and takes it back;
// another message gets the ordinary card. A skill with paths reaches the model with its file, not on screen.
// Run: npm run build && node test/live/skill-tools.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, cardSeen } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-skill-tools-')));
  const write = (file, text) => (fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true }), fs.writeFileSync(path.join(project, file), text));
  write('.claude/skills/release-notes/SKILL.md', '---\nname: release-notes\ndescription: Writes the release notes. Use when the user asks for release notes.\nallowed-tools: Bash(make changelog *) Bash(git tag *) Edit(CHANGELOG.md)\n---\nRun `make changelog`, then edit CHANGELOG.md.\n');
  write('.claude/skills/rate-limits/SKILL.md', '---\nname: rate-limits\ndescription: How request limits work here. Use when changing them.\npaths: src/api/**\n---\nLimits live in config.\n');
  write('CHANGELOG.md', '# Changelog\n');
  write('Makefile', 'changelog:\n\t@echo written\n');
  write('src/api/limit.ts', 'export const MAX = 100;\n');
  const app = await launch({ mode: 'ask', mock: true, project, size: { width: 1200, height: 800 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const { replies } = app.mock.state;
  const call = (id, name, args) => ({ toolCalls: [{ id, name, args: js(args) }] });
  const type = async (text) => {
    await ev(`(() => { const i = document.querySelector('#input'); i.focus(); i.value = ${js(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await app.key('Escape'); // the / menu
    await app.realClick(`document.querySelector('#send-btn')`);
  };
  const idle = () => app.waitFor(`(async () => { const l = await oc.sessions.list(); return l.length > 0 && l.every((m) => !m.status?.running); })()`, 15_000, 'the run to end');
  const card = `document.querySelector('.approval.prompt-card:not(.done)')`;
  const row = `document.querySelector('#sp-row-skill-project-release-notes')`;
  const agreed = () => ev(`oc.getConfig().then((c) => c.skillTools ?? {})`);
  try {
    replies.push(call('c1', 'bash', { command: 'make changelog V=0.23' }), call('c2', 'edit_file', { path: 'CHANGELOG.md', old_string: '# Changelog', new_string: '# Changelog\n\n## 0.23' }), { content: 'The notes are in.' });
    await type('/release-notes 0.23');
    await app.waitFor(card, 10_000, 'the card');
    const said = await ev(`${card}.querySelector('.prompt-skill')?.textContent`);
    check('the card names the skill and everything it asks for', said === 'The skill release-notes asks for Bash(make changelog *) Bash(git tag *) Edit(CHANGELOG.md)', said);
    await app.realClick(`${card}.querySelector('.more')`);
    await app.waitFor(`document.querySelector('.scope-menu')`, 3000, 'the menu');
    const items = await ev(`[...document.querySelectorAll('.scope-menu [role^="menuitem"]')].map((m) => m.textContent.trim())`);
    check('… and has its answer after the usual two', items.length === 3 && /^Always allow what release-notes asks for/.test(items[2]) && /^Allow exactly this command for this session/.test(items[0]), items);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'skill-tools-card'));
    await cardSeen();
    await app.key('s');
    await idle();
    check('S agrees: the command ran, and the edit after it without a card', /## 0\.23/.test(fs.readFileSync(path.join(project, 'CHANGELOG.md'), 'utf8')) && (await ev(`!${card}`)));
    check('… saved by the skill', js(Object.values(await agreed())) === js([['Bash(make changelog *)', 'Bash(git tag *)', 'Edit(CHANGELOG.md)']]), await agreed());
    check('… the row says what was agreed to', /Always allowed what release-notes asks for/.test(await ev(`document.querySelector('#messages').textContent`)));

    replies.push(call('c3', 'bash', { command: 'make changelog V=1' }), { content: 'Fine.' });
    await type('once more');
    await app.waitFor(card, 10_000, 'the ordinary card');
    check('the next message, without the skill: the ordinary card', await ev(`!${card}.querySelector('.prompt-skill')`));
    await ev(`${card}.querySelector('.deny').click()`);
    await idle();

    await app.openSettings('skills');
    await app.waitFor(row, 5000, 'the skill row');
    await ev(`${row}.querySelector('.sp-row-text').click()`);
    await app.waitFor(`document.querySelector('#skill-form .sp-skill-facts')`, 5000, 'its editor');
    const text = () => ev(`document.querySelector('#skill-form .sp-skill-facts').innerText.replace(/\\s+/g, ' ').trim()`);
    check('Settings: the row opens to what it asks for, agreed to', /Asks for Bash\(make changelog \*\) Bash\(git tag \*\) Edit\(CHANGELOG\.md\) You allow these while the skill is in use\. Ask me again$/.test(await text()), await text());
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'skill-tools-settings'));
    await app.realClick(`document.querySelector('.sp-skill-agreed .btn')`);
    await app.waitFor(`/You are asked the first time/.test(document.querySelector('#skill-form')?.textContent ?? '')`, 5000, 'the answer to go');
    check('Ask me again takes it back', js(await agreed()) === '{}', await agreed());
    await ev(`document.querySelector('#sp-row-skill-project-rate-limits .sp-row-text').click()`);
    await app.waitFor(`/Only for\\s*src\\/api/.test(document.querySelector('#skill-form')?.innerText ?? '')`, 5000, 'the other skill');
    check('… a skill for files names them', /Only for\s*src\/api\/\*\*/.test(await ev(`document.querySelector('#skill-form').innerText`)));
    await ev(`oc.getConfig().then((c) => oc.setConfig({ ...c, skillTools: { x: ['Bash'] } }))`);
    check('the window cannot save an agreement of its own', js(await agreed()) === '{}', await agreed());
    await ev(`document.querySelector('#settings-close').click()`);

    replies.push(call('c4', 'read_file', { path: 'src/api/limit.ts' }), { content: 'Read it.' });
    await type('read the limit');
    await app.waitFor(`/Read it\\./.test(document.querySelector('#messages').innerText)`, 10_000, 'the read');
    await idle();
    const sent = app.mock.state.requests.at(-1).payload.messages;
    check('a file with a skill of its own: the model gets the skill with it, and not in its list', /\nrate-limits: How request limits work here/.test(sent.at(-1).content) && !/rate-limits/.test(sent[0].content), sent.at(-1).content);
    check('… nothing of it on screen', !/skills_for_file|rate-limits/.test(await ev(`document.querySelector('#messages').textContent`)));
    check('no errors in the window', app.errors().length === 0, app.errors());
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
