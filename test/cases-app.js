// Cases in the window (docs/cases.md), without a window: "Save as a case" from a session and from a flow's, the list, a
// run with what somebody has to agree to first, the conversation of a try among the sessions, and a stop.
// Run: npm run build && node test/cases-app.js
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, gives, call, projectDir } = require('./support/flow-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const dist = (p) => require(path.join(projectDir, 'dist', 'main', p));

(async () => {
  const t = await flowApp('silo-cases-app');
  t.open();
  const { setupCases } = dist('cases/setup.js');
  const opened = [];
  const notices = [];
  const { app, project } = t;
  setupCases(app, { version: '1.0.0', pollMs: 50, openPath: async (f) => (opened.push(f), ''), notify: (title, body) => notices.push(body) });
  // The tries are processes of their own, which read the settings from the disk as `silo run` does
  const store = () => fs.writeFileSync(path.join(t.tmp, 'data', 'config.json'), JSON.stringify({ schemaVersion: 4, ...t.cfg() }));
  const file = (rel, text) => (fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true }), fs.writeFileSync(path.join(project, rel), text), path.join(project, rel));
  const list = async () => (await t.rpc('cases.list')).cases;
  const one = async (name) => (await list()).find((c) => c.name === name);
  const over = async () => {
    for (const end = Date.now() + 60_000; (await t.rpc('cases.list')).running; await sleep(20)) if (Date.now() > end) throw new Error('The run does not end');
  };
  store();

  // ---------- Save as a case ----------
  file('claim.txt', 'Water damage of 48,000. The policy limit is 40,000.');
  const id = app.runtime.foregroundId();
  let draft = await t.rpc('cases.draft', id);
  check('a session nobody wrote in yet has nothing to save', draft.asked === '' && !draft.flow, draft);
  t.replies.push({ content: 'Pay it all.' });
  app.runtime.send(id, 'Is this covered? See @claim.txt and @gone.txt');
  await waitFor(() => t.events.some((e) => e.type === 'run_end' && e.sid === id), 20_000, 'the first answer');
  app.store.rename(id, 'Claim 1042: "water" / damage.');
  draft = await t.rpc('cases.draft', id);
  check('a session gives its title, what was asked and its files', same(draft, { name: 'Claim 1042 water damage', asked: 'Is this covered? See @claim.txt and @gone.txt', files: ['claim.txt'], pictures: 0, project: 'project' }), draft);
  const save = (more) => t.rpc('cases.save', id, { name: draft.name, asked: draft.asked, files: draft.files, should: 'It is above the limit:\n a handler looks at it "first".', flow: false, where: 'project', ...more });
  let r = await save({ should: '  ' });
  check('without the right answer there is no case', !r.ok && /Say what the answer should have been/.test(r.error), r);
  r = await save({});
  const text = fs.readFileSync(path.join(project, '.silo-harness/cases/Claim 1042 water damage.md'), 'utf8');
  check('the file says what is asked, and the answer in the words of the user', r.ok && r.name === 'Claim 1042 water damage' && text.includes("judge: 'The answer comes to this") === false && text.includes('a handler looks at it \\"first\\".') && text.includes('files:\n  - claim.txt') && text.endsWith('---\nIs this covered? See @claim.txt and @gone.txt\n') && /\n# contains: /.test(text), text);
  let c = await one('Claim 1042 water damage');
  check('it is a case without a mistake, which has not run', c && !c.problems.length && !c.last && c.source === 'project' && c.tries === 1, c);
  r = await save({});
  check('a second one of the name is another file', r.ok && r.name === 'Claim 1042 water damage-2', r);
  r = await save({ where: 'user', name: 'readme' });
  check('… and yours go into your own folder, under a name that is read', r.ok && r.name === 'case' && fs.existsSync(path.join(t.home, 'cases', 'case.md')), r);
  for (const f of [path.join(t.home, 'cases', 'case.md'), path.join(project, '.silo-harness/cases/Claim 1042 water damage-2.md')]) fs.rmSync(f);
  const other = path.join(t.tmp, 'other');
  fs.mkdirSync(other);
  const far = app.store.create({ cwd: other });
  r = await t.rpc('cases.save', far.id, { name: 'far', asked: 'Go.', files: [], should: 'It goes.', flow: false, where: 'project' });
  check('a session of another project keeps its case there, and says so', r.ok && r.elsewhere === true && fs.existsSync(path.join(other, '.silo-harness/cases/far.md')) && !(await one('far')), r);
  await t.rpc('cases.openFile', 'Claim 1042 water damage');
  check('its file opens', opened.length === 1 && opened[0].endsWith('Claim 1042 water damage.md'), opened);

  // ---------- A run ----------
  t.replies.push({ content: 'Pay it all, I say.' }, { nonStream: true, content: '{"answer":"no","reason":"It pays instead."}' });
  t.pushes.length = 0;
  r = await t.rpc('cases.run', ['Claim 1042 water damage']);
  let view = await t.rpc('cases.list');
  check('it runs at once, and says how far it is', r.ok && view.running && same(view.cases[0].now, { done: 0, of: 1 }), [r, view]);
  check('one run at a time', /Cases run already/.test((await t.rpc('cases.run', [])).error));
  await over();
  c = await one('Claim 1042 water damage');
  check('how it did is in the list', c.last?.state === 'failed' && c.last.passed === 0 && /The judge says no: It pays instead\./.test(c.last.why) && !c.now, c);
  check('the window is told, and the user when it is over', t.pushes.some((p) => p.channel === 'cases:changed') && same(notices, ['0 of 1 case passed every try.']), notices);
  let detail = await t.rpc('cases.look', c.name);
  check('behind the row: the file, and each try with why', detail.text === text && detail.tries.length === 1 && detail.tries[0].opens && detail.tries[0].usd > 0, detail);
  r = await t.rpc('cases.openTry', c.name, 0);
  const s = app.store.get(r.sessionId);
  check('the conversation of a try is a session of the project then', r.ok && s?.cwd === project && s.title === 'Claim 1042 water damage' && !s.mode && !s.changes && JSON.stringify(s.messages).includes('Pay it all, I say.') && t.pushes.some((p) => p.channel === 'sessions:changed'), [r, s && Object.keys(s)]);
  r = await t.rpc('cases.openTry', c.name, 0);
  check('… and is there once', r.ok && app.store.list().filter((x) => x.title === 'Claim 1042 water damage').length === 1);
  fs.rmSync(path.join(t.tmp, 'data', 'runs', 'cases', fs.readdirSync(path.join(t.tmp, 'data', 'runs', 'cases'))[0], 'tries'), { recursive: true });
  detail = await t.rpc('cases.look', c.name);
  r = await t.rpc('cases.openTry', c.name, 0);
  check('one that is no longer kept says so', !detail.tries[0].opens && !r.ok && /no longer kept/.test(r.error), r);

  // ---------- What somebody has to agree to ----------
  fs.rmSync(path.join(project, '.silo-harness/cases'), { recursive: true });
  file('.silo-harness/cases/size.md', '---\ncommand: size.sh\n---\nWrite.');
  const script = file('.silo-harness/cases/size.sh', '#!/bin/sh\nexit 0\n');
  r = await t.rpc('cases.run', []);
  check("a project's script is shown first, and nothing runs", !r.ok && same(r.consent?.shows, [{ case: 'size', what: 'runs the script size.sh', text: '#!/bin/sh\nexit 0\n' }]) && !(await t.rpc('cases.list')).running, r);
  const { hash } = r.consent;
  fs.writeFileSync(script, '#!/bin/sh\nexit 0 # other\n');
  r = await t.rpc('cases.run', [], hash);
  check('a yes to what it was before is none', !r.ok && r.consent && r.consent.hash !== hash, r);
  r = await t.rpc('cases.run', [], r.consent.hash);
  await over();
  check('agreed to, it runs', r.ok && (await one('size')).last.state === 'passed', await one('size'));
  r = await t.rpc('cases.run', ['size']);
  await over();
  check('… and is not asked about again', r.ok, r);

  // ---------- A flow ----------
  file('.silo-harness/flows/triage.md', '---\nname: triage\ndescription: Decides.\nasks:\n  claim: Which claim?\n---\n## Decide\n- gives: one of pay, refer\nDecide on {claim}.');
  t.script.Decide = () => gives('refer');
  const started = await t.flows.start({ name: 'triage', cwd: project, sessionId: id, answers: { claim: 'the one of: May' }, agreed: t.flows.find(project, 'triage').hash });
  await t.until(started.runId, 'done');
  draft = await t.rpc('cases.draft', id);
  check('a session that started a flow offers it, with what it was given', same(draft.flow, { name: 'triage', answers: { claim: 'the one of: May' } }), draft.flow);
  r = await save({ name: 'triage of May', flow: true });
  const flowCase = fs.readFileSync(path.join(project, '.silo-harness/cases/triage of May.md'), 'utf8');
  check('its case runs the flow with the same answers, and says which words can be expected', r.ok && flowCase.includes('flow: triage\nanswers:\n  claim: "the one of: May"\njudge: ') && flowCase.includes('# expect:\n#   Decide: pay\n'), flowCase);
  file('.silo-harness/cases/triage of May.md', flowCase.replace(/judge: .*\n/, '').replace('# expect:\n#   Decide: pay', 'expect:\n  Decide: refer'));
  store();
  r = await t.rpc('cases.run', ['triage of May']);
  await over();
  check('the flow was agreed to, so it runs', r.ok && (await one('triage of May')).last?.state === 'passed', [r, await one('triage of May')]);
  r = await t.rpc('cases.openTry', 'triage of May', 0);
  check('the conversation of its step opens as an ordinary session', r.ok && !app.store.get(r.sessionId).flow && !app.store.get(r.sessionId).parentId, r);

  // ---------- The part, and what cannot run ----------
  const part = (await app.parts.list(project)).find((p) => p.id === 'cases');
  check('it is a part on the Customize page', part?.now === '2 cases' && same(part.opens, { page: 'cases' }) && part.project.text === '2 cases', part);
  t.replies.push({ content: 'x', delayMs: 60_000 });
  file('.silo-harness/cases/slow.md', '---\ncontains: x\ntries: 3\n---\nGo.');
  const asked = t.state.requests.length;
  r = await t.rpc('cases.run', ['slow']);
  await waitFor(() => t.state.requests.length > asked, 20_000, 'the first try asks');
  await t.rpc('cases.stop');
  await over();
  check('a stop ends it, and says nothing of how it did', r.ok && !(await one('slow')).last && notices.length === 4, [await one('slow'), notices]);
  file('.silo-harness/cases/wrong.md', '---\ntries: 3\n---\nGo.');
  r = await t.rpc('cases.run', ['wrong']);
  check('a file with a mistake is said with its line', !r.ok && /^wrong, line 1: Nothing here says/.test(r.error), r);
  t.pushes.length = 0;
  file('.silo-harness/cases/wrong.md', '---\ncontains: x\n---\nGo.');
  await waitFor(() => t.pushes.some((p) => p.channel === 'cases:changed'), 5000, 'the change of a file');
  check('a file that changes is read again', !(await one('wrong')).problems.length);
  app.updateConfig((x) => ({ ...x, worktreeSetup: { [project]: 'exit 3' } }));
  store();
  r = await t.rpc('cases.run', ['wrong', 'slow']);
  await over();
  view = await t.rpc('cases.list');
  check('a copy that cannot be made is said once, above the list', /The command that sets up a copy/.test(view.problem ?? ''), view.problem);

  await t.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
