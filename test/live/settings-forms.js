// Live checks of the forms in Settings (agents, skills, flows, hooks, instructions) in the real window: what was typed in one is asked
// about before it goes, and is there again after a reload; a selection dragged past the page's edge leaves the page open;
// a form for a project names it, and writes there and nowhere else when another project is on screen by then; one that can
// only be written for the project on screen (a mod, an MCP server) is refused.
// Run: npm run build && node test/live/settings-forms.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-forms-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-forms-')));
  const [A, B] = ['customer-a', 'customer-b'].map((n) => path.join(base, n));
  const file = '---\nname: reviewer\ndescription: Reads a change.\n---\nLook for bugs first.\n';
  const skill = '---\nname: notes\ndescription: Writes the notes.\n---\n\nWrite them.\n';
  const flow = '---\nname: weekly\ndescription: The report of the week.\n---\n\n## Report\nWrite it.\n';
  for (const p of [A, B]) {
    fs.mkdirSync(path.join(p, '.git'), { recursive: true });
    fs.mkdirSync(path.join(p, '.silo-harness/agents'), { recursive: true });
    fs.writeFileSync(path.join(p, '.silo-harness/agents/reviewer.md'), file);
    fs.writeFileSync(path.join(p, 'AGENTS.md'), '# Rules\n');
    fs.mkdirSync(path.join(p, '.silo-harness/skills/notes'), { recursive: true });
    fs.writeFileSync(path.join(p, '.silo-harness/skills/notes/SKILL.md'), skill);
    fs.mkdirSync(path.join(p, '.silo-harness/flows'), { recursive: true });
    fs.writeFileSync(path.join(p, '.silo-harness/flows/weekly.md'), flow);
  }
  const app = await launch({ project: A, mode: 'ask', mock: true, config: { theme: 'light' }, size: { width: 1280, height: 860 }, scale: 1, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const until = (x, what) => app.waitFor(x, 8000, what);
  const open = async (section, o = {}) => {
    await ev(`window.__oc_debug.settings.open(${js(section)}, ${js(o)})`);
    await until(`document.querySelector('#sp-sec-${section}')?.offsetParent !== null`, section);
    await sleep(300);
  };
  const close = async () => {
    await ev(`document.querySelector('#settings').close()`);
    await until(`!document.querySelector('#settings').open`, 'Settings to close');
  };
  const type = async (sel, text) => {
    await ev(`(() => { const i = document.querySelector(${js(sel)}); i.focus(); i.select?.(); })()`);
    await app.cdp('Input.insertText', { text });
  };
  const press = (box, label) => ev(`(() => { const b = [...document.querySelectorAll(${js(`${box} button`)})].find((x) => x.innerText.trim() === ${js(label)}); b?.click(); return Boolean(b); })()`);
  const text = () => ev(`document.querySelector('#agent-form-text')?.value`);
  const asked = () => ev(`document.querySelector('#confirm-dialog').open && document.querySelector('#confirm-title').textContent`);
  const go = async (project) => {
    await ev(`window.oc.getConfig().then((c) => window.oc.setConfig({ ...c, workingDirectory: ${js(project)} }))`);
    await until(`window.oc.getConfig().then((c) => c.workingDirectory === ${js(project)})`, 'the other project');
    await sleep(400);
  };
  const fromMenu = async (page, label) => {
    await app.click(`#${page}-new`);
    await until(`[...document.querySelectorAll('[role="menuitem"]')].some((b) => b.offsetParent)`, 'the menu');
    await ev(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.offsetParent && b.textContent.trim().startsWith(${js(label)})).click()`);
  };
  const reload = async () => {
    await ev(`location.reload()`);
    await sleep(500);
    await until(`!document.querySelector('#customize-row')?.hidden && window.__oc_debug?.settings`, 'the window again');
  };
  const has = (p, f, words) => fs.existsSync(path.join(p, f)) && fs.readFileSync(path.join(p, f), 'utf8').includes(words);

  // ---------- 1. What was typed is not lost ----------
  await open('agents');
  await app.click('#sp-row-agent-project-reviewer .sp-open');
  await until(`document.querySelector('#agent-form')`, 'the form');
  await app.key('Escape');
  await until(`!document.querySelector('#agent-form')`, 'the form to close');
  check('1: Escape closes a form nobody typed in', !(await asked()));
  await app.click('#sp-row-agent-project-reviewer .sp-open');
  await until(`document.querySelector('#agent-form')`, 'the form');
  await type('#agent-form-text', 'Twenty minutes of writing.');
  await app.key('Escape');
  await until(`document.querySelector('#confirm-dialog').open`, 'the question');
  check('1: with something typed in it, it asks', (await asked()) === 'Discard what you typed?', await asked());
  await app.settle();
  await app.screenshotThemes(path.join(shots, '1-asks'));
  await app.key('Escape');
  await until(`!document.querySelector('#confirm-dialog').open`, 'the question to go');
  check('1: a second Escape goes back to the text, with the focus in it', (await text()) === 'Twenty minutes of writing.' && (await ev(`document.activeElement.id`)) === 'agent-form-text', await ev(`document.activeElement.id`));

  // ---------- 2. A selection dragged past the edge ----------
  const box = await ev(`(() => { const r = document.querySelector('#agent-form-text').getBoundingClientRect(); const s = document.querySelector('#settings').getBoundingClientRect(); return { x: r.left + 90, y: r.top + 14, out: Math.max(4, s.left - 40) }; })()`);
  const mouse = (type, x, y, more = {}) => app.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
  await mouse('mousePressed', box.x, box.y);
  await mouse('mouseMoved', box.out + 80, box.y);
  await mouse('mouseMoved', box.out, box.y);
  await mouse('mouseReleased', box.out, box.y);
  await sleep(200);
  check('2: Settings stays open', await ev(`document.querySelector('#settings').open`), box);
  await mouse('mousePressed', box.out, box.y);
  await mouse('mouseReleased', box.out, box.y);
  await until(`!document.querySelector('#settings').open`, 'Settings to close');
  check('2: … and a press beside it closes it, as before', true);

  // ---------- 3. A reload ----------
  await open('instructions');
  await app.click('#sp-sec-instructions [aria-label="Edit AGENTS.md"]');
  await until(`document.querySelector('#sp-sec-instructions textarea.sp-file-text')`, 'the editor');
  await type('#sp-sec-instructions textarea.sp-file-text', '# Rules\nNew rule.');
  await open('hooks', { scope: 'project' });
  await press('#sp-sec-hooks', 'Add hook');
  await type('#hook-run', './acme-check.sh');
  await reload();
  await open('agents');
  await until(`document.querySelector('#agent-form-text')`, 'the form again');
  check('3: after a reload the form is there with what was typed, under its row', (await text()) === 'Twenty minutes of writing.' && (await ev(`document.querySelector('#agent-form').previousElementSibling.querySelector('.sp-row-name').textContent`)) === 'reviewer');
  await app.key('Escape');
  check('3: … the editor of a file and a hook too', (await ev(`document.querySelector('#sp-sec-instructions textarea.sp-file-text')?.value`)) === '# Rules\nNew rule.' && (await ev(`document.querySelector('#hook-run')?.value`)) === './acme-check.sh');
  await open('instructions');
  await press('#sp-sec-instructions', 'Save');
  await until(`!document.querySelector('#sp-sec-instructions textarea.sp-file-text')`, 'the editor to close');
  check('3: … and it can still be saved', has(A, 'AGENTS.md', 'New rule.\n'));

  // ---------- 4. Another project on screen ----------
  await open('agents');
  check('4: the form names the project it is for', (await ev(`document.querySelector('#agent-form').innerText`)).includes('customer-a'));
  await close();
  await go(B);
  await open('agents');
  check('4: with another project on screen it is at the top, not under its agent of the same name', (await text()) === 'Twenty minutes of writing.' && (await ev(`document.querySelector('#agent-form').previousElementSibling === null`)));
  await app.settle();
  await app.screenshotThemes(path.join(shots, '4-other-project'));
  await press('#agent-form', 'Save');
  await until(`!document.querySelector('#agent-form')`, 'the form to close');
  const said = await ev(`document.querySelector('#sp-sec-agents .sp-inline-status').innerText`);
  check('4: saved in its own project, and said', has(A, '.silo-harness/agents/reviewer.md', 'Twenty minutes') && fs.readFileSync(path.join(B, '.silo-harness/agents/reviewer.md'), 'utf8') === file && /reviewer is saved in customer-a/.test(said), said);
  await open('hooks');
  check('4: a hook kept for the other project is not shown in this one', !(await ev(`document.querySelector('#hook-form')?.offsetParent`)) || (await ev(`document.querySelector('#hook-form').innerText`)).includes('customer-a'));
  await close();
  await go(A);
  await open('hooks');
  await until(`document.querySelector('#hook-form')`, 'the hook');
  await close();
  await go(B);
  await open('hooks');
  await press('#hook-form', 'Add');
  await until(`!document.querySelector('#hook-form')`, 'the hook to be added');
  check('4: a hook goes where its form was opened', has(A, '.silo-harness/settings.json', 'acme-check') && !fs.existsSync(path.join(B, '.silo-harness/settings.json')), await ev(`document.querySelector('#sp-row-hooks-open').innerText`));
  await close();
  await go(A);
  await open('mcp');
  await fromMenu('mcp', 'New server');
  check('4: the MCP form names it too', (await ev(`document.querySelector('#mcp-scope option[value=project]').textContent`)) === 'customer-a (.mcp.json)', await ev(`document.querySelector('#mcp-scope option[value=project]').textContent`));
  await type('#mcp-spec', 'npx -y docs');
  await ev(`(() => { const s = document.querySelector('#mcp-scope'); s.value = 'project'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await close();
  await go(B);
  await open('mcp');
  await app.click('#mcp-add-btn');
  await until(`!document.querySelector('#mcp-add-error').hidden`, 'the refusal');
  check('4: … and is refused once another project is on screen', /This form is for customer-a/.test(await ev(`document.querySelector('#mcp-add-error').innerText`)) && ![A, B].some((p) => fs.existsSync(path.join(p, '.mcp.json'))), await ev(`document.querySelector('#mcp-add-error').innerText`));

  await ev(`document.querySelector('#mcp-add-cancel').click()`);

  // ---------- 5. The file of a skill and of a flow ----------
  for (const [page, one, at, was, typed] of [
    ['skills', '#skill-form', '.silo-harness/skills/notes/SKILL.md', skill, skill.replace('Write them.', 'Write them in German.')],
    ['flows', '#flow-form', '.silo-harness/flows/weekly.md', flow, flow.replace('Write it.', 'Write it in German.')],
  ]) {
    const [kind, name] = page === 'skills' ? ['skill', 'notes'] : ['flow', 'weekly'];
    await close();
    await go(A);
    await open(page);
    await app.click(`#sp-row-${kind}-project-${name} .sp-open`);
    await until(`document.querySelector('${one}')`, 'the editor');
    check(`5: ${page}: the editor names the project`, (await ev(`document.querySelector('${one}').innerText`)).includes('customer-a'));
    await type(`${one}-text`, typed);
    await app.key('Escape');
    await until(`document.querySelector('#confirm-dialog').open`, 'the question');
    await app.key('Escape');
    await reload();
    await open(page);
    await until(`document.querySelector('${one}')`, 'the editor again');
    check('5: … after a reload it is there with what was typed, under its row', (await ev(`document.querySelector('${one}-text').value`)) === typed && (await ev(`document.querySelector('${one}').previousElementSibling?.querySelector('.sp-row-name').textContent`)) === name);
    await close();
    await go(B);
    await open(page);
    check('5: … with another project on screen at the top', (await ev(`document.querySelector('${one}-text')?.value`)) === typed && (await ev(`document.querySelector('${one}').previousElementSibling === null`)));
    await app.settle();
    await app.screenshotThemes(path.join(shots, `5-${page}`));
    await press(one, 'Save');
    await until(`!document.querySelector('${one}')`, 'the editor to close');
    const line = await ev(`document.querySelector('#sp-sec-${page} .sp-inline-status').innerText`);
    check('5: … and saved in its own project, and said', fs.readFileSync(path.join(A, at), 'utf8') === typed && fs.readFileSync(path.join(B, at), 'utf8') === was && new RegExp(`${name} is saved in customer-a`).test(line), line);
    // One that nobody typed in belongs to nothing any more
    await fromMenu(page, `New ${kind}`);
    await until(`document.querySelector('${one}')`, 'a new one');
    await close();
    await go(A);
    await open(page);
    check('5: … and one that nobody typed in is gone with its project', !(await app.exists(one)));
  }

  await app.close();
  fs.rmSync(base, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
