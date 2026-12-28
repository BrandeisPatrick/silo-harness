// Live check of tasks that start a flow, in the real window (mock model): the New task form's "Starts a flow" with the
// flow's questions, a flow of the project nobody agreed to yet, a run that waits for a signature while the next one
// starts, and what the card and the task's page say of each. Screenshots in light and dark.
// Run: npm run build && node test/live/schedule-flows.js [shots-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-schedule-flows-shots-'));
fs.mkdirSync(SHOTS, { recursive: true });
const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-schedule-flows-project-'));
  const flows = path.join(project, '.silo-harness', 'flows');
  fs.mkdirSync(flows, { recursive: true });
  fs.writeFileSync(path.join(flows, 'weekly-report.md'), '---\nname: weekly-report\ndescription: Gathers the figures of a week and has them signed.\nasks:\n  topic: What is the report about?\n  week: Which week? (this one)\n---\n## Sign\n- person: you\nMay the report about {topic} go out?\n');
  fs.writeFileSync(path.join(flows, 'nightly-tests.md'), '---\nname: nightly-tests\ndescription: Runs the tests.\n---\n## Tests\n- run: npm test\n');
  const app = await launch({ project, mock: true, mode: 'ask', config: { theme: 'light' } });
  const rpc = (m, ...a) => app.evaluate(`oc.rpc(${js(m)}, ...${js(a)})`);
  const shoot = async (name) => {
    for (const t of ['light', 'dark']) {
      await app.evaluate(`document.documentElement.dataset.theme = ${js(t)}`);
      await sleep(250);
      await app.screenshot(path.join(SHOTS, `${name}-${t}.png`));
    }
    await app.evaluate(`document.documentElement.dataset.theme = 'light'`);
  };
  const task = async (name) => (await rpc('schedules.list')).find((s) => s.name === name);
  const card = (name) => app.evaluate(`(() => { const c = [...document.querySelectorAll('.task-card')].find((c) => c.querySelector('.pg-card-title').textContent === ${js(name)}); return c && { text: c.querySelector('.pg-card-text').textContent, foot: c.querySelector('.pg-card-foot').innerText.trim(), dot: !!c.querySelector('.pg-dot.attention') }; })()`);
  const rows = () => app.evaluate(`[...document.querySelectorAll('.run-row')].map((r) => ({ state: r.dataset.state, text: r.innerText.replace(/\\s+/g, ' ').trim() }))`);
  const open = async (name) => {
    await app.click(`.task-card[data-task="${(await task(name)).id}"]`);
    await app.waitFor(`document.querySelector('#page-view')?.dataset.page === 'task'`, 5000, `the page of ${name}`);
  };
  const newTask = async () => {
    await app.click('#task-new');
    await app.waitFor(`[...document.querySelectorAll('.popover .pop-item')].length > 0`, 5000, 'the menu');
    await app.evaluate(`[...document.querySelectorAll('.popover .pop-item')].find((b) => b.querySelector('.pop-title')?.textContent === 'New task').click()`);
    await app.waitFor(`!!document.querySelector('#task-dialog[open]')`, 5000, 'the form');
    await app.click('label:has(#task-does-flow)');
    await app.waitFor(`document.querySelectorAll('#task-flow option').length === 2`, 5000, 'the flows');
  };
  try {
    await app.send('hello');
    await app.waitIdle();
    await app.waitFor(`!document.querySelector('#scheduled-row').hidden`, 10_000, 'the Scheduled row');
    await app.click('#scheduled-row');
    await app.waitFor(`!!document.querySelector('#scheduled-body')`, 5000, 'the page');

    // ---------- The form ----------
    await newTask();
    check('"Starts a flow" shows the flows of the folder in place of the instructions', !(await app.evaluate(`!!document.querySelector('#task-prompt').offsetParent`)) && (await app.evaluate(`document.querySelector('#task-flow').value`)) === 'nightly-tests');
    await app.fill('#task-flow', 'weekly-report');
    const form = await app.evaluate(`({ asks: [...document.querySelectorAll('#task-flow-about [data-ask]')].map((x) => [x.dataset.ask, x.placeholder]), agree: document.querySelector('#task-flow-agree')?.textContent, name: document.querySelector('#task-name').placeholder })`);
    check('a flow that asks something has its questions here, with their defaults', js(form.asks) === js([['topic', ''], ['week', 'this one']]), form);
    check("one of the project that nobody agreed to yet says so, and how to agree", /not agreed/.test(form.agree) && form.agree.includes('/flow weekly-report'), form.agree);
    check('the task may take its name', form.name === 'weekly-report', form.name);
    await app.click('#task-save');
    await app.waitFor(`!document.querySelector('#task-problem').hidden`, 3000, 'the problem');
    check('an open question is asked for before it is saved', /What is the report about\?/.test(await app.text('#task-problem')) && (await app.evaluate('document.activeElement?.dataset.ask')) === 'topic', await app.text('#task-problem'));
    await app.fill('#task-flow-about [data-ask="topic"]', 'sales');
    await shoot('form');
    await app.click('#task-save');
    await app.waitFor(`!document.querySelector('#task-dialog')`, 5000, 'the form to close');
    const made = await task('weekly-report');
    check('it is kept with the answer', js(made?.flow) === js({ name: 'weekly-report', answers: { topic: 'sales' } }) && made.prompt === '', made);
    const c = await card('weekly-report');
    check('its card names the flow', /weekly-report/.test(c.text) && /^Active/.test(c.foot) && !c.dot, c);

    // ---------- Not agreed to yet ----------
    await open('weekly-report');
    await app.click('#task-run-now');
    await sleep(400);
    check('Run now does not start it, and says why', (await rpc('flows.runs')).length === 0 && (await task('weekly-report')).runs === 0 && /Couldn't run it: "weekly-report" came with this project, and you have not agreed/.test(await app.evaluate(`document.body.innerText`)));
    await shoot('not-agreed');

    // ---------- A signature ----------
    const front = await app.evaluate('(async () => (await oc.sessions.list())[0].id)()');
    const no = await rpc('flows.start', front, 'weekly-report', { topic: 'x' });
    const yes = await rpc('flows.start', front, 'weekly-report', { topic: 'x' }, no.consent.hash);
    await rpc('flows.stop', yes.runId);
    await app.click('#task-run-now');
    await app.waitFor(`document.querySelector('.run-row')?.dataset.state === 'waiting'`, 10_000, 'a run that waits');
    await app.click('#task-run-now');
    await app.waitFor(`document.querySelectorAll('.run-row[data-state="waiting"]').length === 2`, 10_000, 'the next one beside it');
    const rs = await rows();
    check('a run that waits for a signature is not in the way of the next', rs.length === 2 && rs.every((r) => /Waiting for you/.test(r.text)), rs);
    check('the page says which flow, and what it was told', /weekly-report/.test(await app.text('#task-flow-name')) && /topic: sales/.test(await app.text('#page-view')));
    await shoot('task');
    const run = (await rpc('flows.runs')).find((r) => r.state === 'waiting');
    const { signoff } = await rpc('flows.run', run.id);
    await rpc('flows.sign', run.id, { step: signoff.step, hash: signoff.hash, approve: true });
    await app.waitFor(`document.querySelector('.run-row')?.dataset.state === 'done'`, 10_000, 'the signed run');
    check('signed, that run is done and the other waits still', js((await rows()).map((r) => r.state)) === js(['done', 'waiting']), await rows());

    // ---------- The list ----------
    await app.evaluate(`document.querySelector('.run-row[data-state="waiting"]').click()`);
    await app.waitFor(`!document.querySelector('#page-view')?.dataset.page`, 5000, 'its session').catch(() => {});
    await shoot('session');
    await rpc('schedules.create', { name: 'Tests at night', flow: { name: 'nightly-tests' }, when: { kind: 'cron', expr: '0 3 * * *' }, cwd: project });
    await rpc('schedules.create', { name: 'Morning summary', prompt: 'Summarise what changed yesterday.', when: { kind: 'cron', expr: '30 8 * * 1-5' }, cwd: project });
    const last = (await rpc('flows.runs')).find((r) => r.state === 'waiting');
    await rpc('flows.stop', last.id);
    await rpc('schedules.runNow', made.id);
    await app.click('#scheduled-row');
    await app.waitFor(`document.querySelectorAll('.task-card').length === 3 && /Waiting/.test(document.querySelector('.task-card[data-task="${made.id}"] .pg-card-foot').innerText)`, 10_000, 'the list');
    const w = await card('weekly-report');
    check('a task whose run waits says so on its card', /^Waiting for you/.test(w.foot) && w.dot, w);
    await shoot('list');
  } catch (err) {
    check(`no error: ${err.message}`, false, err.stack);
    await app.screenshot(path.join(SHOTS, 'error.png')).catch(() => {});
  } finally {
    await app.close();
  }
  process.exit(done() ? 1 : 0);
})();
