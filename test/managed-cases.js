// An organisation's settings and cases (docs/cases.md, docs/enterprise.md): what it does not allow no case does either,
// from a script (exit code 5, and no model is asked) and in the window. Run: npm run build && node test/managed-cases.js
const fs = require('node:fs');
const path = require('node:path');
const { casesApp, call, projectDir } = require('./support/cases-app.js');
const { check, done, sleep } = require('./support/check.js');
const managed = require('./support/managed.js');

(async () => {
  const a = await casesApp('silo-org-cases');
  const org = managed.place(projectDir);
  Object.assign(a.env, org.env(a.env));
  const { o, mock } = a;
  const run = async (...args) => {
    mock.state.requests.length = 0;
    const r = await a.cases(...args);
    // (what went wrong is in the JSON)
    const models = mock.state.requests.filter((q) => q.payload.messages).map((q) => q.payload.model);
    return { ...r, err: r.json?.error ?? r.err, models, asked: models.length };
  };
  const tryOf = (r, n = 0) => r.json?.columns[0].outcomes[n].tries[0];
  a.case('hello', 'contains: hello', 'Say hello.');
  o.say = () => 'hello';
  let r = await run();
  check('no managed file: it runs', r.code === 0 && r.asked === 1, r);

  // ---------- What cannot start ----------
  org.write('{ "policy": ');
  r = await run();
  check('a file that cannot be read: exit code 5 with the reason, and no model is asked', r.code === 5 && /No run can start/.test(r.err) && r.asked === 0, r);
  org.write({ policy: { allowedModes: ['plan', 'ask'] } });
  r = await run();
  check('the mode of cases is not allowed', r.code === 5 && /does not allow Accept edits mode\. It allows Plan and Ask/.test(r.err) && r.asked === 0, r);
  r = await run('--mode', 'ask');
  check('… and in one that is they run', r.code === 0 && r.json.mode === 'ask', r);
  org.write({ policy: { managedRulesOnly: true } });
  r = await run('--allow', 'Bash(touch:*)');
  check('--allow where only the organisation’s rules count', r.code === 5 && /Only your organisation's allow rules count/.test(r.err) && r.asked === 0, r);
  org.write({ policy: { use: { model: { deny: ['mock-large'] } } } });
  r = await run('--model', 'mock-model', '--model', 'mock-large');
  check('a column with a model that is not allowed', r.code === 5 && /--model: .*mock-large/.test(r.err) && r.asked === 0, r);
  const { acme } = JSON.parse(fs.readFileSync(path.join(a.config, 'settings.json'), 'utf8')).providers;
  a.settings({ providers: { acme, other: { ...acme, label: 'Other' } } });
  org.write({ provider: 'acme' });
  r = await run('--model', 'other:mock-model');
  check('… or of another service, where the organisation sets the service', r.code === 5 && /--model other:mock-model: your organisation sets which model is used/.test(r.err) && r.asked === 0, r);
  org.write({ policy: { use: { model: { deny: ['mock-large'] } } } });
  a.settings({ models: { goal: 'mock-large' } });
  a.case('hello', 'judge: It greets.', 'Say hello.');
  r = await run();
  check('… and the judge asks none such: the session’s own model does it', r.code === 0 && r.models.join() === 'mock-model,mock-model', [r.code, r.err, r.models, tryOf(r)]);
  a.settings();

  // ---------- What holds in a try ----------
  a.file('salaries/list.txt', 'Ada 100');
  a.file('list.txt', 'Tea');
  org.write({ permissions: { deny: [`Read(/${a.cwd}/salaries/**)`] } });
  a.case('hello', 'contains: tea', 'What is on the lists?');
  let read = '';
  o.say = (asked, n, messages) => {
    if (n === 0) return call('read_file', { path: 'salaries/list.txt' });
    if (n === 1) return call('read_file', { path: 'list.txt' });
    read = messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
    return 'Tea.';
  };
  r = await run();
  check('a rule of the organisation that names the project holds in its copy', r.code === 0 && !read.includes('Ada') && read.includes('Tea'), [read, r]);

  // (4000 tokens in, at 1 dollar a million)
  o.say = () => ({ content: 'hello', usage: { prompt_tokens: 4000, completion_tokens: 0 } });
  org.write({ limits: { usd: 5 } });
  a.case('hello', 'contains: hello\nmax cost: 1', 'Say hello.');
  r = await run();
  check('where the organisation limits the dollars, a model without a price is not asked', r.code !== 0 && r.asked === 0 && /price/.test(JSON.stringify(r.json) + r.err), r);
  org.write({ limits: { usd: 5 }, prices: { 'mock-model': { input: 1, output: 1 } } });
  r = await run();
  check('where the organisation sets the most a request may cost, a case may say less', r.code === 0 && tryOf(r).state === 'passed', tryOf(r) ?? r);
  a.case('hello', 'contains: hello\nmax cost: 0.001', 'Say hello.');
  r = await run();
  check('… which its answer is held against', r.code === 1 && /cost/.test(tryOf(r)?.why), tryOf(r) ?? r);

  o.say = () => 'hello';
  a.file('.silo-harness/flows/greet.md', '---\ndescription: Greets\nasks:\n  who: Who\n---\n\n## Greet\nagent: default\n\nGreet {who}.\n');
  org.write({ policy: { features: { flows: false } } });
  a.noCases();
  a.case('greets', 'flow: greet\ncontains: hello', 'Ada');
  a.case('hello', 'contains: hello', 'Say hello.');
  r = await run('--yes');
  check('flows are off: a case of one does not run and says why, the others do', r.code === 3 && r.json.broken.length === 1 && /Your organisation has turned off flows/.test(r.json.broken[0].problems[0].text) && tryOf(r)?.state === 'passed', [r.json?.broken, r.err]);

  // ---------- In the window ----------
  a.end();
  org.clear();
  const { flowApp } = require('./support/flow-app.js');
  const t = await flowApp('silo-org-cases-app');
  t.open();
  const { setupCases } = require(path.join(projectDir, 'dist', 'main', 'cases', 'setup.js'));
  Object.assign(process.env, org.env(process.env));
  setupCases(t.app, { version: '1.0.0', pollMs: 50, openPath: async () => '', notify: () => {} });
  fs.writeFileSync(path.join(t.tmp, 'data', 'config.json'), JSON.stringify({ schemaVersion: 4, ...t.cfg() }));
  fs.mkdirSync(path.join(t.project, '.silo-harness', 'cases'), { recursive: true });
  fs.writeFileSync(path.join(t.project, '.silo-harness', 'cases', 'hello.md'), '---\ncontains: hello\n---\nSay hello.\n');
  const last = async () => {
    for (const end = Date.now() + 60_000; (await t.rpc('cases.list')).running; await sleep(20)) if (Date.now() > end) throw new Error('The run does not end');
    return (await t.rpc('cases.list')).cases[0].last;
  };
  org.write({ policy: { allowedModes: ['plan', 'ask'] } });
  t.replies.push({ content: 'hello' });
  r = await t.rpc('cases.run', []);
  let l = await last();
  const kept = JSON.parse(fs.readFileSync(path.join(t.tmp, 'data', 'runs', 'cases', l.id, 'result.json'), 'utf8'));
  check('in the window they run in the nearest mode that is allowed', r.ok && l.state === 'passed' && kept.mode === 'ask', [r, l, kept.mode]);
  org.write('{');
  r = await t.rpc('cases.run', []);
  check('… and not at all where no run can start', !r.ok && /No run can start/.test(r.error), r);

  org.end();
  t.end?.();
  fs.rmSync(org.dir, { recursive: true, force: true });
  done();
  setTimeout(() => process.exit(), 500).unref();
})();
