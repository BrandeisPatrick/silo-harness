// silo cases, its results (docs/cases.md): cases that passed some tries, what is otherwise than before, a column for each
// model and the page, what cannot run, and a stop. Child processes without electron, against the mock model.
// Run: npm run build && node test/cases-results.js
const fs = require('node:fs');
const path = require('node:path');
const { casesApp, call } = require('./support/cases-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');

const tries = (r, name, column = 0) => r.json?.columns[column]?.outcomes.find((o) => o.case === name)?.tries ?? [];
const toolText = (messages) => messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n---\n');

(async () => {
  const a = await casesApp('silo-results');
  const { o } = a;
  let r;

  // ---------- Passed some, and what is otherwise than before ----------
  a.case('sometimes', 'tries: 3\ncontains: yes', 'Is it so?');
  a.case('always', 'contains: yes', 'Is it?');
  let turn = 0;
  o.say = (asked) => (asked.includes('Is it so') ? (turn++ % 3 === 1 ? 'no' : 'yes') : 'yes');
  r = await a.cases('--parallel', '1');
  const old = a.write(path.join(a.tmp, 'old.json'), r.out);
  check('a case that passed some tries did not pass: exit 1', r.code === 1 && same(tries(r, 'sometimes').map((t) => t.state), ['passed', 'failed', 'passed']), r.json);
  r = await a.silo('cases', 'list');
  check('list says how many tries passed, and why not', /sometimes +passed 2 of 3, just now\n {2}The answer does not say "yes"\./.test(r.out), r.out);
  o.say = (asked) => (asked.includes('Is it so') ? 'yes' : 'no');
  a.case('always', 'contains: ["yes"]', 'Is it?');
  a.case('new', 'contains: no', 'Is it new?');
  r = await a.cases('--against', 'last');
  const want = [{ case: 'always', was: 'passed', now: 'failed', edited: true }, { case: 'new', now: 'passed' }, { case: 'sometimes', was: 'some', now: 'passed' }];
  check('--against last: what stands otherwise, what is new, and whether the case itself was changed', same(r.json?.against?.changes, want), r.json?.against);
  r = await a.silo('cases', '--against', old, '--tries', '2');
  check('--against <file>, and --tries for all', r.out.startsWith('3 cases, 2 tries each') && /always: passed before, now failed\. The case itself was changed\./.test(r.out) && /sometimes: passed some tries before, now passed/.test(r.out) && /new: new, passed/.test(r.out), r);

  // ---------- A column for each model, and the page ----------
  const models = new Set();
  o.say = (asked, n, m, p) => (models.add(p.model), p.model === 'small' && asked.includes('Is it?') ? 'no <script>alert(1)</script>' : 'yes, no');
  const page = path.join(a.tmp, 'out.html');
  r = await a.cases('--model', 'mock-model', '--model', 'acme:small', '--report', page);
  check('--model twice: both are asked, a column each', same([...models].sort(), ['mock-model', 'small']) && same(r.json?.columns.map((c) => [c.name, c.provider, c.model]), [['mock-model', 'acme', 'mock-model'], ['acme:small', 'acme', 'small']]) && tries(r, 'always')[0].state === 'passed' && tries(r, 'always', 1)[0].state === 'failed', r.json ?? r);
  const html = fs.readFileSync(page, 'utf8');
  check('--report: one page with nothing from elsewhere and nothing that runs', !/<script|src=|href=|@import|url\(/i.test(html) && html.includes('&#60;script&#62;') && html.includes("default-src 'none'") && html.includes('prefers-color-scheme:dark') && html.includes('acme:small'), html.length);

  // ---------- What cannot run says nothing of the agent ----------
  a.noCases();
  a.case('one', 'contains: x', 'Go.');
  o.say = () => ({ status: 401, error: 'no such key' });
  r = await a.cases();
  check('the model refuses the key: not run, exit 3', r.code === 3 && tries(r, 'one')[0]?.state === 'not run' && /key|401/i.test(tries(r, 'one')[0].why), r.json ?? r);
  a.settings({ worktrees: { setup: 'echo no such thing >&2; exit 4' } });
  r = await a.cases();
  check('the command that sets up a copy fails: nothing runs, and it says so', r.code === 3 && /The command that sets up a copy of the project did not succeed .*exit code 4\): no such thing/.test(tries(r, 'one')[0]?.why), r.json ?? r);
  a.settings({ worktrees: { setup: 'echo ready > ready.txt' } });
  o.say = (asked, n, m) => (n ? toolText(m) : call('read_file', { path: 'ready.txt' }));
  a.case('one', 'contains: ready\nmax time: 1 min', 'Go.');
  r = await a.cases();
  check('… and once it does not, its work is in every copy', r.code === 0, r.json ?? r);
  a.settings();

  // ---------- Stopped ----------
  a.case('one', 'contains: x\ntries: 4', 'Go.');
  o.say = () => ({ content: 'x', delayMs: 60_000 });
  const s = a.start(['cases', '--json']);
  const asked = a.mock.state.requests.length;
  await waitFor(() => a.mock.state.requests.length > asked, 20_000);
  await sleep(200);
  s.child.kill('SIGINT');
  r = await s.ended;
  const halted = JSON.parse(r.out || 'null');
  check('Ctrl-C ends the tries, and the result says so: exit 130', r.code === 130 && halted?.stopped === true && halted.columns[0].outcomes[0].tries.every((t) => t.state === 'not run' && /stopped/.test(t.why)), r);
  a.case('one', 'contains: x\nmax time: 1 s', 'Go.');
  r = await a.cases();
  check('max time ends a try, which failed', r.code === 1 && tries(r, 'one')[0].why === 'It was stopped after 1 s, the most it may take.', r.json ?? r);

  a.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
