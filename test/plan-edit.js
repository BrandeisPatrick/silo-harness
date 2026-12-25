// A plan the user changes before it is built: the build follows the user's text, the session keeps both, and the
// Markdown export says what was built and when it was decided.
// Run: npm run build && node test/plan-edit.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { createApp } = dist('app/app.js');
const { ArtifactStore } = dist('outputs/artifacts.js');
const { SessionStore } = dist('sessions/sessions.js');
const { sessionMarkdown } = dist('history/export.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-plan-edit-'));
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
  let config = testConfig({
    provider: 'portkey',
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock', contextWindow: 200000 },
    workingDirectory: tmp, permissionMode: 'plan', maxTurns: 10, autoTitles: false, autoCompact: false,
  });
  const app = createApp({
    userData: tmp,
    appRoot: projectDir,
    loadConfig: () => config,
    saveConfig: (c) => (config = c),
    browser: () => null,
    artifacts: new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(projectDir, 'dist/renderer') }),
  });
  const rt = app.runtime;
  const idle = (id) => waitFor(() => !rt.isRunning(id), 15_000, 'the run to end');
  /** The go-ahead the model read (a note of the app's may follow it) */
  const sentLast = (id) => rt.get(id).messages.filter((m) => m.role === 'user' && !m.content.startsWith('[Session context]')).at(-1).content;
  /** A session with a proposed plan */
  const plan = async (title) => {
    app.updateConfig({ permissionMode: 'plan' });
    const id = rt.create({ cwd: tmp, title }).id;
    state.replies.push({ content: '', toolCalls: [{ id: `p-${title}`, name: 'submit_plan', args: { title, markdown: '1. Use Redis.\n2. Add a test.' } }] });
    rt.send(id, 'Plan it.');
    await idle(id);
    return { id, plan: Object.values(rt.get(id).plans)[0] };
  };

  // ---------- Built as the user changed it ----------
  const a = await plan('Cache');
  state.replies.push({ content: 'Built.' });
  rt.respondPlan(a.id, a.plan.id, 'build-ask', '1. Use a plain Map.\n2. Add a test.\n');
  await idle(a.id);
  check('an edited plan: the model reads that it was approved and the changed text', /^Plan approved\. /.test(sentLast(a.id)) && /I changed the plan first/.test(sentLast(a.id)) && sentLast(a.id).endsWith('1. Use a plain Map.\n2. Add a test.'), sentLast(a.id));
  const kept = new SessionStore(path.join(tmp, 'sessions')).get(a.id)?.plans?.[a.plan.id] ?? rt.get(a.id).plans[a.plan.id];
  check('…the session keeps what was built, what was proposed and when it was decided', kept.status === 'approved' && kept.markdown === '1. Use a plain Map.\n2. Add a test.' && kept.proposed === '1. Use Redis.\n2. Add a test.' && kept.decidedAt > 0, kept);
  const md = sessionMarkdown(rt.get(a.id));
  check('…and the export has the plan as built, with its decision', /### Plan: Cache \(approved \d{4}-\d\d-\d\d \d\d:\d\d UTC, as the user changed it\)\n\n1\. Use a plain Map\./.test(md) && !/Use Redis/.test(md), md);

  // ---------- Left as it was, and sent back ----------
  const b = await plan('Same');
  state.replies.push({ content: 'Built.' });
  rt.respondPlan(b.id, b.plan.id, 'build-ask', '1. Use Redis.\n2. Add a test.');
  await idle(b.id);
  check('the same text is no change', !rt.get(b.id).plans[b.plan.id].proposed && !/I changed the plan/.test(sentLast(b.id)), sentLast(b.id));
  const c = await plan('Back');
  rt.respondPlan(c.id, c.plan.id, 'keep', 'Something else');
  check('sent back: the plan stays as proposed, and the export says so', rt.get(c.id).plans[c.plan.id].markdown === '1. Use Redis.\n2. Add a test.' && /### Plan: Back \(sent back \d{4}-/.test(sessionMarkdown(rt.get(c.id))));

  mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
