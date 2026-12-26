// Live check of custom agents in the real app: asked in plain words, the model starts the project's reviewer; the
// approval card says which agent, model and tools; the sub-session runs on the model its file asks for with those tools
// only; the sidebar and the Environment card name the agent; /agent starts one by hand; Settings → Agents lists the
// files, says what is wrong with one and which model is not there, picks another model and turns one off; a click opens
// one to edit, New agent and Copy write a file, and Try it opens a session that runs as the agent. With the mock model
// behind two providers.
// Run: npm run build && node test/live/agents.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');
const { startMock } = require('../support/mock-model.js');

const js = (v) => JSON.stringify(v);

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-agents-'));
  const project = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-agents-project-'))), 'lexer');
  const write = (file, text) => (fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true }), fs.writeFileSync(path.join(project, file), text));
  write('.claude/agents/code-reviewer.md', '---\nname: code-reviewer\ndescription: Reviews changed code for bugs and missing tests. Use it after a change, before a commit.\ntools: Read, Grep, Glob, Bash\nmodel: haiku\n---\nYou review code. Report each problem with its file and line. Change nothing.\n');
  write('.claude/agents/docs-writer.md', '---\nname: docs-writer\ndescription: Writes and updates the docs.\ndisallowedTools: Bash\n---\nYou write docs in short, plain sentences.\n');
  write('.claude/agents/release.md', '---\nname: release\ndescription: Prepares a release.\ntools: Read, Edit, Teleport\nmodel: sonnet\n---\nYou prepare releases.\n');
  write('src/parse.js', 'module.exports = (s) => s.split(",");\n');
  const mock = await startMock();
  const { state } = mock;
  const base = `http://127.0.0.1:${mock.port}/v1`;
  state.models = ['claude-opus-5-5', 'claude-haiku-5-5', 'claude-haiku-4-5'];
  state.anthropicModels = true;
  const providers = {
    claude: { type: 'anthropic', baseURL: base, apiKey: 'sk-mock-agents-0123456789', model: 'claude-opus-5-5' },
    studio: { type: 'lmstudio', baseURL: `http://127.0.0.1:${mock.port}/none/v1`, model: 'qwen3-8b', models: ['qwen3-8b', 'gpt-oss-20b'] },
  };
  const app = await launch({ project, mock: true, mode: 'ask', size: { width: 1440, height: 900 }, config: { provider: 'claude', providers, autoTitles: false }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const list = () => ev('oc.sessions.list()');
  const idle = () => app.waitFor(`(async () => { const l = await oc.sessions.list(); return l.length > 0 && l.every((m) => !m.status?.running); })()`, 15_000, 'every run to end');
  const card = `document.querySelector('.approval.prompt-card:not(.done)')`;
  const chat = () => state.requests.filter((r) => r.payload?.stream);
  const on = (model, reply) => state.replies.push({ ...reply, when: (p) => p.model === model });
  try {
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('claude-opus-5-5')`, 15_000, 'the pill');
    // More room for the conversation: the side pane is not part of this
    if ((await ev(`document.querySelector('#pane-toggle').getAttribute('aria-pressed')`)) === 'true') await app.click('#pane-toggle');
    const envHeight = () => ev(`Math.round([...document.querySelectorAll('iframe.mod-frame')].find((f) => /environment/i.test(f.title)).getBoundingClientRect().height)`);
    const usual = await envHeight();
    // ---------- The model starts one ----------
    on('claude-opus-5-5', { toolCalls: [{ id: 'c1', name: 'session_spawn', args: js({ title: 'Review the parser', prompt: 'Review src/parse.js. It splits a line of CSV into fields. Look for bugs and missing tests, and report each with its line.', agent: 'code-reviewer' }) }] });
    on('claude-opus-5-5', { content: 'The code-reviewer agent is on it. Its report comes back here.' });
    on('claude-haiku-5-5', { content: 'One bug in `src/parse.js`, line 1: a comma inside quotes splits the field. There is no test for quoted fields.' });
    on('claude-opus-5-5', { content: 'The review found one bug: quoted fields are split at their commas.' });
    await app.send('Have the code-reviewer agent look at the CSV parser');
    await app.waitFor(card, 10_000, 'the card');
    const first = chat()[0].payload;
    check('the model is told of the agents that can start', /code-reviewer: Reviews changed code/.test(js(first.system)) && /docs-writer: /.test(js(first.system)));
    check('… and has the session tools from the first request, since the message asks for an agent', first.tools.some((t) => t.name === 'session_spawn'));
    const said = await ev(`${card}.innerText`);
    check('the card names the sub-session, the agent, its model and its tools', /Review the parser/.test(said) && /Agent: code-reviewer/.test(said) && /Model: claude-haiku-5-5/.test(said) && /Tools: read_file, grep, glob, list_directory, bash/.test(said), said);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-card'));
    await app.click('.approval.prompt-card:not(.done) .allow');
    await idle();
    await app.waitFor(`/quoted fields are split/.test(document.querySelector('#messages').innerText)`, 10_000, 'the report');
    const child = (await list()).find((m) => m.title === 'Review the parser');
    const its = chat().find((r) => r.payload.model === 'claude-haiku-5-5');
    check('it ran on the model of its file, with its instructions and tools only', child.agent === 'code-reviewer' && child.model.model === 'claude-haiku-5-5' && /You review code\./.test(js(its.payload.system)) && !its.payload.tools.some((t) => /edit_file|write_file|session_/.test(t.name)), its?.payload.tools.map((t) => t.name));
    check('the row names the agent', /Review the parser · code-reviewer/.test(await ev(`document.querySelector('#messages').textContent`)));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-chat'));

    // ---------- By hand ----------
    on('claude-opus-5-5', { content: 'The README has a section on quoting.' });
    await app.send('/agent docs-writer Add a section on quoting to the README');
    await app.waitFor(`oc.sessions.list().then((l) => l.some((m) => m.agent === 'docs-writer'))`, 10_000, 'the second agent');
    await idle();
    check('/agent starts one, and says so', /Started "Add a section on quoting to" as docs-writer, on claude-opus-5-5/.test(await ev(`document.querySelector('#messages').innerText`)));

    // ---------- Settings ----------
    await app.openSettings('agents');
    const row = (n) => `document.querySelector('#sp-row-agent-project-${n}')`;
    await app.waitFor(row('release'), 5000, 'the rows');
    const model = (n) => ev(`((a) => (a.hidden ? '' : a.innerText.trim()))(${row(n)}.querySelector('.sp-part-aside'))`);
    check('each agent with the model its file asks for, and none where it is the session\'s', js(await Promise.all(['code-reviewer', 'docs-writer', 'release'].map(model))) === js(['haiku', '', 'sonnet']), await Promise.all(['code-reviewer', 'docs-writer', 'release'].map(model)));
    check('what is wrong with a file is said', /no such tool here: Teleport/.test(await ev(`${row('release')}.innerText`)));
    const gone = `${row('release')}.querySelector('.sp-agent-missing')?.innerText.trim()`;
    await app.waitFor(gone, 8000, 'the word on its model');
    check('a model that is not there is said, with what it uses', (await ev(gone)) === 'sonnet not found, uses claude-opus-5-5', await ev(gone));
    check('… and for no other', (await ev(`[...document.querySelectorAll('.sp-agent-missing')].filter((x) => x.innerText.trim()).length`)) === 1);
    check("the app's own are there, under their own title", /Built in\s*Explore/.test(await ev(`document.querySelector('#sp-sec-agents').innerText`)));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-settings'));

    // One to edit: a click on its text, then the keyboard alone
    const form = `document.querySelector('#agent-form')`;
    const file = (n) => fs.readFileSync(path.join(project, `.claude/agents/${n}.md`), 'utf8');
    const field = (id) => ev(`document.querySelector('#agent-form-${id}').value`);
    const type = (id, value) => ev(`(() => { const i = document.querySelector('#agent-form-${id}'); i.focus(); i.value = ${js(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const formBtn = (t) => ev(`[...document.querySelectorAll('#agent-form button')].find((b) => b.innerText.trim() === ${js(t)}).click()`);
    const focus = () => ev(`document.activeElement?.id || document.activeElement?.getAttribute('aria-label') || document.activeElement?.innerText`);
    await ev(`${row('code-reviewer')}.querySelector('.sp-row-text').click()`);
    await app.waitFor(form, 5000, 'the form');
    check('a click opens it to edit, under its row', (await ev(`${row('code-reviewer')}.nextElementSibling === ${form}`)) && js([await field('name'), await field('when'), await field('which'), await field('tools')]) === js(['code-reviewer', 'Reviews changed code for bugs and missing tests. Use it after a change, before a commit.', 'some', 'Read, Grep, Glob, Bash']));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-edit'));
    await app.key('Escape');
    check('Escape closes one nobody typed in, and goes back to its name', !(await ev(`!!${form}`)) && (await focus()) === 'code-reviewer', await focus());
    await app.key('Enter');
    await app.waitFor(`${form} && document.activeElement?.id === 'agent-form-name'`, 5000, 'the form by keyboard');
    const was = file('code-reviewer');
    await type('when', 'Reviews a change.');
    await app.key('Escape');
    await app.waitFor(`document.querySelector('#confirm-dialog').open`, 5000, 'the question');
    check('Escape in one that was typed in asks first', (await ev(`document.querySelector('#confirm-title').textContent`)) === 'Discard what you typed?');
    await app.key('Escape');
    await app.waitFor(`!document.querySelector('#confirm-dialog').open`, 5000, 'the question to go');
    await ev(`${row('release')}.querySelector('.sp-row-text').click()`);
    check('… and another click does not throw it away', /Save this one or cancel it first/.test(await ev(`${form}.innerText`)));
    await formBtn('Save');
    await app.waitFor(`!${form}`, 5000, 'the save');
    check('saved: the line that changed, and nothing else', file('code-reviewer') === was.replace(/description: .*/, 'description: Reviews a change.'), file('code-reviewer'));
    check('… and in the list', /Reviews a change\./.test(await ev(`${row('code-reviewer')}.innerText`)));
    fs.writeFileSync(path.join(project, '.claude/agents/code-reviewer.md'), was);

    // (a picker closes when the page under it scrolls, and that is told with the next frame, of which a hidden window has few)
    const pick = async (id) => {
      await ev(`new Promise((then) => { document.querySelector('${id}').scrollIntoView({ block: 'center' }); requestAnimationFrame(() => requestAnimationFrame(then)); })`);
      await app.click(id);
    };

    // A new one, for the project
    await app.click('#agents-new');
    await ev(`[...document.querySelectorAll('#sp-sec-agents [role="menuitem"]')].find((b) => /^New agent/.test(b.innerText)).click()`);
    await app.waitFor(form, 5000, 'the new form');
    await formBtn('Create');
    await app.waitFor(`/Give it a name/.test(${form}.innerText)`, 5000, 'what is missing');
    await type('name', 'changelog');
    check('… is said until something is typed', !/Give it a name/.test(await ev(`${form}.innerText`)));
    await type('when', 'Writes the line for the changelog.');
    await type('text', 'You write one line.');
    await ev(`(() => { const s = document.querySelector('#agent-form-which'); s.value = 'read'; s.dispatchEvent(new Event('change', { bubbles: true })); const m = document.querySelector('#agent-form-mode'); m.value = 'plan'; m.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await ev(`[...${form}.querySelectorAll('.segmented label')].find((l) => l.innerText.trim() === ${js(path.basename(project))}).click()`);
    await pick('#agent-form-model');
    await app.waitFor(`[...document.querySelectorAll('.sp-picker-item')].some((i) => /^haiku/.test(i.innerText)) && !/Asking/.test(document.querySelector('.sp-picker-pop').innerText)`, 8000, 'the models');
    check('its model: that of the session, a family, or one by its id without a provider', js(await ev(`[...document.querySelectorAll('.sp-picker-item')].slice(0, 3).map((i) => i.innerText.replace(/\\s+/g, ' ').trim())`)) === js(['Same as the session In use', 'haiku The newest one', 'opus The newest one']), await ev(`[...document.querySelectorAll('.sp-picker-item')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim())`));
    await ev(`[...document.querySelectorAll('.sp-picker-item')].find((i) => /^haiku/.test(i.innerText)).click()`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-new'));
    await formBtn('Create');
    await app.waitFor(row('changelog'), 5000, 'the new row');
    check('a new one is a file beside the others', file('changelog') === '---\nname: changelog\ndescription: Writes the line for the changelog.\ntools: Read, Grep, Glob, WebFetch, WebSearch\nmodel: haiku\nmode: plan\n---\nYou write one line.\n', file('changelog'));
    fs.rmSync(path.join(project, '.claude/agents/changelog.md'));

    // One of the app: to read, to copy
    await ev(`document.querySelector('#sp-row-agent-builtin-Explore .sp-row-text').click()`);
    await app.waitFor(form, 5000, 'Explore');
    check("one of the app's is shown, not changed", (await ev(`document.querySelector('#agent-form-text').readOnly && ![...${form}.querySelectorAll('button')].some((b) => !b.hidden && /^(Save|Create)$/.test(b.innerText.trim()))`)) && /Copy it to change it/.test(await ev(`${form}.innerText`)));
    await formBtn('Copy');
    await app.waitFor(`[...document.querySelectorAll('#agent-form button')].some((b) => b.innerText.trim() === 'Create')`, 5000, 'the copy');
    await type('name', 'Scout');
    await formBtn('Create');
    await app.waitFor(`document.querySelector('#sp-row-agent-user-Scout')`, 5000, 'the copy in the list');
    check('a copy is one of yours', /Yours\s*Scout/.test(await ev(`document.querySelector('#sp-sec-agents').innerText`)));

    // Another model for a project's agent, here only: in its form
    await ev(`${row('code-reviewer')}.querySelector('.sp-open').click()`);
    const picker = '#agent-project-code-reviewer-model';
    await app.waitFor(`document.querySelector('${picker}')`, 5000, 'its form');
    await pick(picker);
    const items = () => ev(`[...document.querySelectorAll('.sp-picker-item')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim())`);
    await app.waitFor(`[...document.querySelectorAll('.sp-picker-item')].some((i) => /claude-haiku-4-5/.test(i.innerText)) && !/Asking/.test(document.querySelector('.sp-picker-pop').innerText)`, 8000, 'the lists');
    const choices = await items();
    check('the picker: its file, the session, then every model with its provider', choices[0] === 'haiku In use' && choices[1] === 'Same as the session' && choices.some((c) => /^qwen3-8b LM Studio$/.test(c)), choices);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-picker'));
    await ev(`[...document.querySelectorAll('.sp-picker-item')].find((i) => /^qwen3-8b/.test(i.innerText)).click()`);
    await app.waitFor(`oc.getConfig().then((c) => c.agentModels?.['code-reviewer'] === 'studio:qwen3-8b')`, 5000, 'the save');
    check('a picked model is saved and shown', (await model('code-reviewer')) === 'qwen3-8b');
    await ev(`${row('docs-writer')}.querySelector('input[type=checkbox]').click()`);
    await app.waitFor(`oc.getConfig().then((c) => (c.agentsOff ?? []).join() === 'docs-writer')`, 5000, 'the switch');
    check('turned off', await ev(`${row('docs-writer')}.classList.contains('sp-off')`));
    await pick(picker);
    await ev(`document.querySelector('.sp-picker-item').click()`);
    await app.waitFor(`oc.getConfig().then((c) => !Object.keys(c.agentModels ?? {}).length)`, 5000, 'the way back');
    check('its file again: nothing stored', (await model('code-reviewer')) === 'haiku');

    await app.key('Escape');

    // The limits on sub-sessions, under Advanced
    await ev(`document.querySelector('#sp-sec-agents .sp-page-advanced .sp-disclosure').click()`);
    await app.waitFor(`document.querySelector('#subagents-maxRunning')?.offsetHeight > 0`, 5000, 'the limits');
    const limit = (key) => ev(`document.querySelector('#subagents-${key}').value`);
    const keys = ['maxRunning', 'maxChildren', 'maxDepth', 'maxTotal'];
    check('the limits on sub-sessions show the usual numbers', js(await Promise.all(keys.map(limit))) === js(['4', '12', '2', '6']), await Promise.all(keys.map(limit)));
    const limitTo = (key, value) => ev(`(() => { const i = document.querySelector('#subagents-${key}'); i.value = '${value}'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await limitTo('maxRunning', '8');
    await app.waitFor(`oc.getConfig().then((c) => c.subagents.maxRunning === 8)`, 5000, 'the limit to be saved');
    check('a changed one is saved, the others stay', js(await ev(`oc.getConfig().then((c) => c.subagents)`)) === js({ maxDepth: 2, maxRunning: 8, maxChildren: 12, maxTotal: 6 }));
    await limitTo('maxDepth', '9');
    await app.waitFor(`/Must be from 1 to 4/.test(document.querySelector('#sp-row-subagents-maxDepth').innerText)`, 5000, 'the refusal');
    check('one out of bounds is refused, and says why', (await ev(`oc.getConfig().then((c) => c.subagents.maxDepth)`)) === 2);
    await limitTo('maxDepth', '1');
    await app.waitFor(`oc.getConfig().then((c) => c.subagents.maxDepth === 1)`, 5000, 'the corrected one');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-limits'));
    await ev(`document.querySelector('#settings-close').click()`);
    await sleep(200);

    // ---------- Try it ----------
    await app.openSettings('agents');
    await app.waitFor(`document.querySelector('#sp-row-agent-user-Scout')`, 5000, 'the rows again');
    await ev(`document.querySelector('#sp-row-agent-user-Scout .sp-open').click()`);
    await app.waitFor(form, 5000, 'Scout');
    await formBtn('Try it');
    await app.waitFor(`!document.querySelector('#settings').open`, 8000, 'Settings to close');
    on('claude-opus-5-5', { content: 'It is in src/parse.js.' });
    state.requests.length = 0;
    await app.waitFor(`/Plan/.test(document.querySelector('.composer-wrap').innerText)`, 5000, 'its mode');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-try'));
    await app.send('Where is the parser?');
    await idle();
    check('Try it: a session of your own that runs as the agent', /You explore code/.test(js(chat()[0].payload.system)) && !chat()[0].payload.tools.some((t) => /edit_file|bash/.test(t.name)), chat()[0].payload.tools.map((t) => t.name));

    // ---------- The agent's own session ----------
    await app.click(`.session-item[data-id="${child.id}"]`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${js(child.id)}`, 8000, 'its session');
    const tip = await ev(`document.querySelector('.session-item[data-id="${child.id}"] .trail-meta.kind')?.dataset.tip`);
    check('the sidebar says which agent a sub-session is', tip === 'Agent: code-reviewer', tip);
    check('its session runs on its own model', /claude-haiku-5-5/.test(await app.text('#model-btn')));
    const tall = await app.waitFor(`(() => { const h = Math.round([...document.querySelectorAll('iframe.mod-frame')].find((f) => /environment/i.test(f.title)).getBoundingClientRect().height); return h > ${usual} && h; })()`, 8000, 'the Environment card to grow').catch(() => 0);
    check('the Environment card has a row for the agent', tall > usual, { usual, tall: tall || (await envHeight()) });
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'agents-session'));
    check('no errors in the window', app.errors().length === 0, app.errors());
  } finally {
    await app.close();
    mock.close();
    fs.rmSync(path.dirname(project), { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
