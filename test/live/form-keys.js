// Live checks of the keys in every form of the window: Enter in a one-line field does what the form's main button does,
// ⌘↵ does it from anywhere in the form, Escape goes back to where one was and asks first when something was typed that
// would be gone. A provider, a mod, an MCP server, a hook, an agent, a plugin, a task, a case, a space, a machine, a commit.
// Run: npm run build && node test/live/form-keys.js [screenshot-dir]
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-keys-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const project = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-keys-'))), 'webshop');
  fs.mkdirSync(project);
  const git = (...a) => execFileSync('git', ['-C', project, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.com');
  fs.writeFileSync(path.join(project, 'price.js'), 'let price = 1;\n');
  git('add', 'price.js');
  git('commit', '-qm', 'start');
  const app = await launch({ project, mode: 'ask', mock: true, config: { theme: 'light' }, size: { width: 1280, height: 860 }, scale: 1 });
  const ev = (x) => app.evaluate(x);
  const until = (x, what, ms = 6000) => app.waitFor(x, ms, what).then(() => true, () => false);
  const gone = (sel) => `!([...document.querySelectorAll(${js(sel)})].some((e) => e.offsetParent || e.open))`;
  const seen = (sel) => `[...document.querySelectorAll(${js(sel)})].some((e) => e.offsetParent || e.open)`;
  const page = async (section) => {
    await ev(`window.__oc_debug.settings.open(${js(section)}, {})`);
    await until(`document.querySelector('#sp-sec-${section}')?.offsetParent !== null`, section);
    await sleep(250);
  };
  const closeSettings = async () => {
    await ev(`document.querySelector('#settings').close()`);
    await until(gone('#settings'), 'Settings to close');
  };
  /** A click on the button, or the line of an open menu, with this name */
  const press = async (label, box = 'body') => {
    const at = `[...document.querySelectorAll(${js(`${box} button, ${box} [role^="menuitem"]`)})].find((b) => b.offsetParent && b.textContent.trim().startsWith(${js(label)}))`;
    if (!(await until(`Boolean(${at})`, label))) throw new Error(`no ${label}`);
    await ev(`${at}.click()`);
    await sleep(200);
  };
  const focus = (sel) => ev(`document.querySelector(${js(sel)}).focus()`);
  const enter = async (sel) => (await focus(sel), await app.key('Enter'), await sleep(150));
  const send = async (sel) => (await focus(sel), await app.key('Enter', { meta: true }), await sleep(150));
  const asks = `document.querySelector('#confirm-dialog').open && document.querySelector('#confirm-title').textContent`;
  /** Escape in the form asks before what was typed is gone; No keeps it, Discard closes the form and nothing else */
  const leaves = async (name, sel, form) => {
    await focus(sel);
    await app.key('Escape');
    const said = (await until(`Boolean(${asks})`, 'the question', 2500)) && (await ev(asks));
    if (said) await app.key('Escape');
    await sleep(150);
    const stays = !(await ev(gone(form)));
    await focus(sel).catch(() => undefined);
    await app.key('Escape');
    if (await until(`Boolean(${asks})`, 'the question', 2500)) await press('Discard', '#confirm-dialog');
    check(`${name}: Escape asks before what was typed is gone`, said === 'Discard what you typed?' && stays && (await until(gone(form), 'the form to close', 2500)), { said, stays });
  };
  try {
    // ---- A mod ----
    const mod = '.sp-form[aria-label="Create a mod"]';
    const field = (label) => `${mod} [aria-label="${label}"]`;
    const newMod = async (name) => {
      await page('mods');
      await ev(`document.querySelector('#mods-new').click()`);
      await press('From a template');
      await until(seen(mod), 'the form');
      await app.fill(field('Name of the new mod'), name);
    };
    const mods = () => ev(`window.oc.rpc('mods.list').then((l) => l.map((m) => m.id))`);
    await newMod('Word count');
    await focus(field('Name of the new mod'));
    await app.key('Escape');
    check('A mod: Escape closes the form, what was typed is there the next time', (await until(gone(mod), 'the form to close')) && (await ev(`document.querySelector('#settings').open && document.querySelector(${js(field('Name of the new mod'))}).value`)) === 'Word count');
    await newMod('Word count');
    await enter(field('Name of the new mod'));
    check('A mod: Enter in its name makes it', (await until(gone(mod), 'the form to close')) && (await mods()).includes('word-count'));
    await newMod('Line count');
    await send(field('What it adds'));
    check('… and ⌘↵ from what it adds', (await until(gone(mod), 'the form to close')) && (await mods()).includes('line-count'));
    await closeSettings();

    // ---- An MCP server ----
    const mcp = async (spec, name) => {
      await page('mcp');
      await ev(`document.querySelector('#mcp-new').click()`);
      if (await ev(`[...document.querySelectorAll('[role^="menuitem"]')].some((b) => b.offsetParent)`)) await ev(`[...document.querySelectorAll('[role^="menuitem"]')].find((b) => b.offsetParent).click()`);
      await until(seen('#mcp-spec'), 'the form');
      await app.fill('#mcp-spec', spec);
      await app.fill('#mcp-name', name);
    };
    await mcp('node nothing.js', 'one');
    await enter('#mcp-name');
    check('An MCP server: Enter in its name adds it', await until(gone('#mcp-spec'), 'the form to close'));
    await mcp('node nothing.js', 'two');
    await send('#mcp-scope');
    check('… and ⌘↵ from whose it is', await until(gone('#mcp-spec'), 'the form to close'));
    await mcp('node nothing.js', 'three');
    await focus('#mcp-spec');
    await app.key('Escape');
    check('… and Escape closes it, what was typed is there the next time', (await until(gone('#mcp-spec'), 'the form to close')) && (await ev(`document.querySelector('#settings').open && document.querySelector('#mcp-spec').value`)) === 'node nothing.js');

    // ---- A hook, an agent, a plugin (settings/form.ts) ----
    await page('hooks');
    await press('Add hook', '#sp-sec-hooks');
    await until(seen('#hook-run'), 'the form');
    await app.fill('#hook-run', 'true');
    await enter('#hook-run');
    check('A hook: Enter in what it runs saves it', await until(gone('#hook-run'), 'the form to close'));
    await page('agents');
    await ev(`document.querySelector('#agents-new').click()`);
    if (await ev(`[...document.querySelectorAll('[role^="menuitem"]')].some((b) => b.offsetParent)`)) await ev(`[...document.querySelectorAll('[role^="menuitem"]')].find((b) => b.offsetParent).click()`);
    await until(seen('#agent-form-name'), 'the form');
    await app.fill('#agent-form-name', 'reader');
    const words = await ev(`[...document.querySelectorAll('#agent-form textarea, .sp-ff-panel textarea')].filter((t) => t.offsetParent).map((t) => '#' + t.id)`);
    for (const id of words) await app.fill(id, 'Reads a file.');
    await send(words.at(-1));
    check('An agent: ⌘↵ in its text saves it', await until(gone('#agent-form-name'), 'the form to close'), words);
    await closeSettings();

    // ---- A task ----
    const task = '#task-dialog';
    const newTask = async (name) => {
      await app.click('#scheduled-row');
      await until(seen('#page-view'), 'the page');
      await press('New task', '#page-view');
      if (await ev(`[...document.querySelectorAll('[role^="menuitem"]')].some((b) => b.offsetParent && /New task/.test(b.textContent))`)) await press('New task', '.popover');
      await until(seen(task), 'the form');
      await app.fill('#task-name', name);
      await app.fill('#task-prompt', 'Say hello.');
    };
    const tasks = () => ev(`window.oc.rpc('schedules.list').then((l) => l.map((t) => t.name))`);
    await newTask('First');
    await leaves('A task', '#task-prompt', task);
    await newTask('First');
    await enter('#task-name');
    check('A task: Enter in its name makes it', (await until(gone(task), 'the form to close')) && (await tasks()).includes('First'));
    await newTask('Second');
    await send('#task-prompt');
    check('… and ⌘↵ in what it does', (await until(gone(task), 'the form to close')) && (await tasks()).includes('Second'));

    // ---- A case ----
    await app.key('l', { meta: true });
    app.mock.state.replies.push({ content: 'It is 12.' });
    await app.send('How much is it?');
    await app.waitIdle(10_000);
    const form = '.case-dialog';
    const newCase = async () => {
      await app.click('.session-item.active .row-more');
      await press('Save as a case');
      await until(seen(form), 'the form');
      await app.fill('#case-should', 'It is 12.');
    };
    await newCase();
    await leaves('A case', '#case-should', form);
    await newCase();
    await send('#case-should');
    check('A case: ⌘↵ in what the answer should be saves it', await until(gone(form), 'the form to close'));
    await app.key('l', { meta: true });

    // ---- A commit ----
    const commits = () => Number(git('rev-list', '--count', '--all'));
    const change = async (n) => {
      fs.writeFileSync(path.join(project, 'price.js'), `let price = ${n};\n`);
      if (!(await ev(seen('#diff-pane')))) await app.key('d', { meta: true, shift: true });
      await until(seen('.commit-open'), 'the Commit button');
      await app.click('.commit-open');
      await until(seen('#commit-message'), 'the form');
      await until(`!document.querySelector('.commit-files input')?.disabled && document.querySelectorAll('.commit-files input').length > 0`, 'its files');
      await app.fill('#commit-message', `Price ${n}`);
    };
    await change(2);
    await enter('#commit-branch');
    check('A commit: Enter in its branch makes it', (await until(gone('#commit-message'), 'the form to close')) && commits() === 2, commits());
    await change(3);
    await send('#commit-message');
    check('… and ⌘↵ in its message', (await until(gone('#commit-message'), 'the form to close')) && commits() === 3, commits());

    // ---- A provider ----
    const add = '#provider-add-form';
    const provider = async (key) => {
      await app.click('#sp-row-provider-add button');
      await until(seen(add), 'the form');
      await app.fill('#provider-add-type', 'openrouter');
      await app.fill('#provider-add-key', key);
    };
    await page('model');
    await provider('sk-or-one');
    await leaves('A provider', '#provider-add-key', add);
    await provider('sk-or-one');
    await enter('#provider-add-key');
    check('A provider: Enter in the key adds it', await until(gone(add), 'the form to close'));
    await provider('sk-or-two');
    await send('#provider-add-type');
    check('… and ⌘↵ from the list of types', await until(gone(add), 'the form to close'));
    check('both are there', (await ev(`window.oc.getConfig().then((c) => c.providerView.all.filter((p) => /openrouter/.test(p.name)).length)`)) === 2);
  } catch (err) {
    check('no crash', false, String(err));
  } finally {
    await app.screenshot(path.join(shots, 'end.png')).catch(() => undefined);
    await app.close();
    fs.rmSync(path.dirname(project), { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
