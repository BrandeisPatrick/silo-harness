// The permission mode of a run (src/main/flows): that of the session that started it, written down when it starts, and
// not whatever the app's default is; an agent's file can only narrow it; and it is the same after a restart.
// Run: npm run build && node test/flows-mode.js
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, call, gives, dist } = require('./support/flow-app.js');
const { check, done, same, waitFor } = require('./support/check.js');
const { setupSchedules } = dist('schedules/setup.js');

const flow = (name, body, top = '') => `---\nname: ${name}\ndescription: About ${name}.\n${top}---\n${body}`;

(async () => {
  const t = (await flowApp('flows-mode')).open(); // the app's default is Bypass
  const { script, project, home } = t;
  let front = t.app.runtime.foregroundId();
  const modeOf = (id) => t.app.configFor(id).permissionMode;
  const sessionOf = (run, step) => t.step(run, step).sessions.at(-1).id;
  const agent = (name, mode) => {
    fs.mkdirSync(path.join(home, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(home, 'agents', `${name}.md`), `---\nname: ${name}\ndescription: Helps.\npermissionMode: ${mode}\n---\nYou help.`);
  };
  const touches = (file) => () => (fs.existsSync(path.join(project, file)) ? gives('did it') : call('bash', { command: `touch ${file}`, description: 'x' }));
  const waits = (run, step) => waitFor(() => t.step(run, step).waits === 'approval', 8000, `a card in ${step}`);
  /** Allows what a step asks for */
  const allow = async (run, step) => {
    const id = sessionOf(run, step);
    const card = await waitFor(() => t.events.findLast((e) => e.sid === id && e.type === 'approval_request'), 5000, 'the card');
    t.app.runtime.respondApproval(card.id, true);
  };

  // ---------- The starter's, not the default ----------
  t.app.runtime.setMode(front, 'ask');
  t.flow('two', flow('two', '## Do\n- may: change files\nDo it.\n\n## Then\n- may: run commands\nDo more.\n\n## Check\n- run: touch by-command'));
  script.Do = touches('one');
  script.Then = touches('two');
  const run = await t.start('two');
  await waits(run, 'Do');
  check('started in Ask with Bypass as the default: a step asks before it acts', modeOf(sessionOf(run, 'Do')) === 'ask' && !fs.existsSync(path.join(project, 'one')));
  check('the mode is in the journal and in the run', t.journal(run)[0].mode === 'ask' && t.run(run).mode === 'ask');

  // ---------- After a restart ----------
  await t.quit();
  t.open();
  front = t.app.runtime.foregroundId();
  t.app.runtime.setMode(front, 'ask');
  await waits(run, 'Do');
  check('after a restart it asks still', modeOf(sessionOf(run, 'Do')) === 'ask' && !fs.existsSync(path.join(project, 'one')));
  // What the user does in one session holds there
  t.app.runtime.setMode(sessionOf(run, 'Do'), 'bypass');
  await allow(run, 'Do');
  await waits(run, 'Then');
  check('a mode set by hand in one step holds for that session alone', fs.existsSync(path.join(project, 'one')) && modeOf(sessionOf(run, 'Then')) === 'ask' && !fs.existsSync(path.join(project, 'two')));
  await allow(run, 'Then');
  await waits(run, 'Check');
  check('and a command of the flow asks as well', modeOf(sessionOf(run, 'Check')) === 'ask' && !fs.existsSync(path.join(project, 'by-command')));
  await t.rpc('flows.stop', run);

  // ---------- An agent's file ----------
  const starter = t.app.runtime.create({ cwd: project, mode: 'auto' }).id;
  agent('loose', 'bypassPermissions');
  agent('tight', 'default');
  agent('planner', 'plan');
  t.flow('files', flow('files', '## Loose\n- agent: loose\nDo it.\n\n## Tight\n- agent: tight\nDo it.\n\n## Planner\n- agent: planner\n- may: change files\nDo it.\n\n## Plain\nDo it.'));
  for (const s of ['Loose', 'Tight', 'Plain']) script[s] = gives('done');
  script.Planner = ({ n }) => (n === 1 ? call('write_file', { path: 'by-planner', content: 'x' }) : gives('looked'));
  const files = await t.start('files', null, {}, { sessionId: starter });
  await t.until(files, 'done');
  check("a file that asks for a looser mode does not get it: the starter's holds", modeOf(sessionOf(files, 'Loose')) === 'auto' && modeOf(sessionOf(files, 'Plain')) === 'auto', modeOf(sessionOf(files, 'Loose')));
  check('one that asks for a tighter one does', modeOf(sessionOf(files, 'Tight')) === 'ask');
  const planned = t.app.store.get(sessionOf(files, 'Planner'));
  check('one written to plan only looks, whatever the step may do, and hands over like any other', planned.flow.may === 'look' && modeOf(planned.id) === 'ask' && !fs.existsSync(path.join(project, 'by-planner')), [planned.flow, planned.mode]);

  // ---------- Shown before it starts ----------
  const inProject = path.join(project, '.silo-harness', 'flows');
  t.flow('theirs', flow('theirs', '## Do\nDo it.'), inProject);
  const asked = await t.rpc('flows.start', front, 'theirs', {});
  const inAuto = await t.rpc('flows.start', starter, 'theirs', {});
  check('what it runs names the mode', asked.consent.runs.includes('Works in the mode Ask: commands and edits ask first') && inAuto.consent.runs.some((l) => l.startsWith('Works in the mode Auto:')), asked.consent.runs);
  check('which is no change of the file', asked.consent.hash === inAuto.consent.hash);

  // ---------- Plan mode ----------
  t.app.runtime.setMode(front, 'plan');
  const no = await t.flows.start({ name: 'files', cwd: project, sessionId: front });
  check('a session that plans starts none', !no.ok && no.error.includes('Plan mode'), no);
  t.app.updateConfig({ permissionMode: 'plan' });
  t.app.runtime.setMode(front, 'bypass');
  t.flow('round', flow('round', '## Work\n- may: change files\nDo it.\n\n## Sign\n- person: you\n- if not approved: back to Work\nGood?'));
  script.Work = gives('work');
  const round = await t.start('round');
  await t.until(round, 'waiting');
  check('one that does not plan does, though new sessions start in Plan', modeOf(sessionOf(round, 'Work')) === 'bypass');
  t.app.runtime.setMode(sessionOf(round, 'Work'), 'plan');
  await t.sign(round, false, 'Again.');
  await t.until(round, 'paused');
  check('a step whose own session was put into Plan mode waits until it is out of it', t.run(round).reason.includes('"Work"') && t.run(round).reason.includes('Plan mode'), t.run(round).reason);
  t.app.runtime.setMode(sessionOf(round, 'Work'), 'ask');
  check('and goes on then', (await t.rpc('flows.resume', round)).ok);
  await t.until(round, 'waiting');
  await t.rpc('flows.stop', round);

  // ---------- A schedule names its own ----------
  t.app.updateConfig({ permissionMode: 'acceptEdits' });
  const svc = setupSchedules(t.app, { setInterval: () => 1, clearInterval: () => {} });
  svc.start();
  const every = { kind: 'every', minutes: 60 };
  const fresh = svc.create({ name: 'fresh', flow: { name: 'round' }, when: every, cwd: project }, 'user');
  const inside = svc.create({ name: 'inside', flow: { name: 'round' }, when: every, target: 'session', sessionId: starter, cwd: project }, 'user');
  for (const s of [fresh, inside]) svc.runNow(s.id);
  await waitFor(() => [fresh, inside].every((s) => svc.get(s.id).history[0].status === 'needs_you'), 8000, 'both runs');
  check("a schedule's run has the mode new sessions start in, or that of the session it goes on in", same([fresh, inside].map((s) => t.run(svc.get(s.id).history[0].runId).mode), ['acceptEdits', 'auto']));
  await t.end();
  done();
})().catch((err) => {
  check('suite crashed', false, err && err.stack);
  done();
});
