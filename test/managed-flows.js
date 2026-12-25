// A flow under an organisation's settings: it does not start where no run may, nor on a model that is not allowed, and a
// step that would begin after the file changed does not either. Run: npm run build && node test/managed-flows.js
const fs = require('node:fs');
const { flowApp, dist, gives, projectDir } = require('./support/flow-app.js');
const { check, done } = require('./support/check.js');
const managed = require('./support/managed.js');

const { forgetPolicy } = dist('config/policy.js');

(async () => {
  const org = managed.place(projectDir);
  const t = await flowApp('managed-flows', { cfg: { permissionMode: 'auto' } });
  t.open();
  const start = (id, text) => t.start(id, text).then(() => '', (err) => err.message);
  t.script.One = gives('1');
  t.script.Two = gives('2');

  org.write('{');
  forgetPolicy();
  let no = await start('plain', '## One\nDo it.\n');
  check('a file that cannot be used: the flow does not start, and says why', /^No run can start: .*managed-settings\.json/.test(no) && !t.runs.list?.().length, no);
  org.clear();

  org.write({ policy: { use: { model: { deny: ['mock-large'] } } } });
  no = await start('large', '## One\nDo it.\n\n## Two\n- model: portkey:mock-large\nGo on.\n');
  check('a step on a model that is not allowed: it does not start, and names the step', no === '"Two" cannot start. Your organisation does not allow the model mock-large.', no);
  check('… and no model was asked', t.state.requests.length === 0, t.state.requests.length);

  // Allowed at the start, not any more at the second step
  org.clear();
  let gate;
  const held = new Promise((r) => (gate = r));
  t.script.One = () => (org.write({ policy: { use: { provider: { deny: ['*'] } } } }), gate(), gives('1'));
  const id = await t.start('later', '## One\nDo it.\n\n## Two\nGo on.\n');
  await held;
  const run = await t.until(id, 'failed', 'stuck', 'paused', 'stopped', 'waiting', 'done');
  check('the list closes while it runs: the next step asks no service, and the run says why', run.state !== 'done' && t.requestsOf('Two').length === 0 && /does not allow a model service/.test(JSON.stringify(run)), run);

  await t.end();
  org.end();
  fs.rmSync(org.dir, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
