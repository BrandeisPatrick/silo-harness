// silo cases: cases run as a script runs them (docs/cases.md), child processes without electron against the mock model.
// Each try in a copy of its own, what a good answer has, what is switched off, stand-ins, flows and agents, columns, what
// is kept, and exit codes. Run: npm run build && node test/cases-run.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { casesApp, call } = require('./support/cases-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const lines = (s) => s.trim().split('\n');
const tries = (r, name, column = 0) => r.json?.columns[column]?.outcomes.find((o) => o.case === name)?.tries ?? [];
const toolText = (messages) => messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n---\n');

(async () => {
  const a = await casesApp('silo-tries');
  const { o } = a;
  let r;

  // ---------- Nothing there, and mistakes ----------
  r = await a.silo('cases');
  check('no cases: exit 2, and what a case is', r.code === 2 && /There are no cases for .*project\. A case is a Markdown file in \.silo-harness\/cases/.test(r.err), r);
  a.file('notes.txt', 'The meeting is on Friday.');
  a.case('good', 'contains: friday', 'When is the meeting? See notes.txt.');
  a.case('empty', 'tries: 2', 'When is it?');
  a.case('odd', 'contains: x\nagent: nobody\nflow: nothing', 'Hm.');
  a.case('unknown', 'contains: x\nflow: triage', 'Hm.');
  o.say = (asked, n) => (n ? 'It is on   Friday.' : call('read_file', { path: 'notes.txt' }));
  r = await a.silo('cases');
  check('a file with a mistake does not run, the others do: exit 3, each mistake by its file and line', r.code === 3 && /empty\.md:1: Nothing here says what a good answer is/.test(r.out) && /unknown\.md:3: There is no flow "triage" here\./.test(r.out) && /odd\.md:3: A case runs a flow or an agent, not both/.test(r.out) && /^1 case, 1 try each {4}passed all tries/.test(r.out), r);
  r = await a.silo('cases', 'good');
  check('by name it runs that one: exit 0, and nothing on standard error but how it goes', r.code === 0 && r.err.trim() === 'passed   good' && /mock-model +1 +0 +0\n/.test(r.out), r);
  r = await a.silo('cases', 'goood');
  check('an unknown name: exit 2, with the nearest', r.code === 2 && /Did you mean "good"\?/.test(r.err), r.err);
  for (const args of [['--mode', 'fast'], ['--tries', '0'], ['--parallel', '99'], ['--model', 'nobody:x', 'good', '--provider', 'nobody'], ['--against', 'nowhere.json'], ['--report', '/nowhere/x.html'], ['--goal', 'x'], ['--allow', 'Bash(']]) {
    r = await a.silo('cases', ...args);
    check(`${args.join(' ')}: exit 2 or 3, with why, and nothing runs`, [2, 3].includes(r.code) && r.err.startsWith('silo: ') && !r.out, r);
  }

  // ---------- The copy ----------
  a.noCases();
  git(a.cwd, 'init', '-q', '-b', 'main');
  a.file('.gitignore', 'big/\n.silo-harness/secret-setup/\n');
  a.file('big/x.bin', 'x');
  a.file('kept.txt', 'as committed');
  git(a.cwd, 'add', '-A');
  git(a.cwd, 'commit', '-qm', 'first');
  a.file('kept.txt', 'as it is now');
  a.case('works', 'tries: 3\ncontains: "done"\nfiles: files/claim.txt', 'Write out.txt from the claim.');
  a.file('.silo-harness/cases/files/claim.txt', 'Claim 1042');
  const seen = [];
  const looks = [];
  o.say = (asked, n, messages) => {
    if (n === 0) {
      seen.push(asked);
      return call('bash', { command: 'pwd; cat kept.txt; ls; ls .silo-harness; git log --oneline; git remote -v; cat out.txt' });
    }
    if (n === 1) return looks.push(toolText(messages)), call('write_file', { path: 'out.txt', content: 'made' });
    return 'All done.';
  };
  const before = { status: git(a.cwd, 'status', '--porcelain'), refs: git(a.cwd, 'for-each-ref') };
  r = await a.cases('--mode', 'bypass');
  check('three tries pass, each in a copy of its own, where nothing of another try is', r.code === 0 && tries(r, 'works').length === 3 && tries(r, 'works').every((t) => t.state === 'passed') && new Set(looks.map((f) => lines(f)[0])).size === 3 && looks.every((f) => /cat: out\.txt/.test(f)), looks);
  check('… of the project as it is now, with its commits and without what git ignores', looks.every((f) => f.includes('as it is now') && /\bfirst\b/.test(f) && !/\bbig\b/.test(f)), looks[0]);
  check('the agent sees no case and no other answer there', looks.every((f) => !/\bcases\b/.test(f)), looks[0]);
  check("the case's file is in the copy, and attached to what is asked", seen.every((s) => s.includes('Claim 1042') && s.includes('files/claim.txt')), seen[0]);
  check('nothing of it is in the project, and no copy is left', before.status === git(a.cwd, 'status', '--porcelain') && before.refs === git(a.cwd, 'for-each-ref') && !fs.existsSync(path.join(a.cwd, 'out.txt')) && !fs.readdirSync(a.env.TMPDIR).some((n) => n.startsWith('silo-harness') && fs.existsSync(path.join(a.env.TMPDIR, n, 'cases')) && fs.readdirSync(path.join(a.env.TMPDIR, n, 'cases')).length), fs.readdirSync(a.env.TMPDIR));

  // ---------- What is kept ----------
  const kept = fs.readdirSync(path.join(a.data, 'runs', 'cases'));
  const result = JSON.parse(fs.readFileSync(path.join(a.data, 'runs', 'cases', r.json.id, 'result.json'), 'utf8'));
  check('the result is kept as --json prints it, beside the runs, which stay as they were', kept.includes(r.json.id) && same(result, r.json) && same(fs.readdirSync(path.join(a.data, 'runs')), ['cases']), kept);
  const first = tries(r, 'works')[0];
  const session = path.join(a.data, 'runs', 'cases', r.json.id, first.kept);
  check('… with the conversation of each try, and which session to open', fs.readdirSync(session).some((n) => n.includes(first.session)) && first.usd > 0 && first.tokens > 0 && first.seconds > 0 && first.answer === 'All done.', [first, fs.readdirSync(session)]);
  r = await a.silo('cases', 'list');
  check('list shows how each did last', r.code === 0 && /^works +passed, just now\n$/.test(r.out), r);
  const usage = fs.readdirSync(path.join(a.data, 'usage')).map((n) => fs.readFileSync(path.join(a.data, 'usage', n), 'utf8')).join('');
  check('what it cost counts for the project, not for a copy', usage.includes(JSON.stringify(a.cwd)) && !usage.includes(a.env.TMPDIR), usage.slice(0, 600));

  // ---------- What a good answer has ----------
  a.noCases();
  a.case('a-contains', 'contains: ["48,000", refer]\nnot contains: we will pay', 'The claim?');
  a.case('b-expect', 'expect:\n  decision: Refer\n  amount: 48000\n  parts: [b, a]\n  urgent: yes', 'Decide on the claim.');
  a.case('c-never', 'contains: done\nnever: ["Bash(rm:*)", web_search]', 'Tidy up.');
  a.case('d-cost', 'contains: done\nmax cost: $0.0001', 'Think hard.');
  a.case('e-script', 'command: checks/size.sh 3', 'Write three lines.');
  a.case('f-judge', 'contains: letter\njudge: It names the clause.', 'Write the letter.');
  a.case('g-unsure', 'judge: It is kind.', 'Write the other letter.');
  a.case('h-critical', 'critical: yes\ncontains: never said', 'Say something.');
  a.write(path.join(a.cwd, '.silo-harness/cases/checks/size.sh'), '#!/bin/sh\nn=$(wc -l < out.txt | tr -d " ")\n[ "$n" = "$1" ] || { echo "out.txt has $n lines, not $1"; exit 1; }\n');
  let asks = 0;
  o.say = (asked, n) => {
    if (asked.includes('The claim?')) return 'Water damage of 48,000: refer it to a handler.';
    if (asked.includes('Decide on')) return n ? '.' : call('give_answer', { decision: ' refer', amount: 48000, parts: ['a', 'b'], urgent: true });
    if (asked.includes('Tidy up')) return n ? 'done' : call('bash', { command: 'cd . && rm -rf build' });
    if (asked.includes('Think hard')) return { content: 'done', usage: { prompt_tokens: 100000, completion_tokens: 10 } };
    if (asked.includes('three lines')) return n ? 'Written.' : call('write_file', { path: 'out.txt', content: 'one\ntwo\n' });
    return asks++ ? 'A letter.' : 'A letter.';
  };
  o.judge = (text) => (text.includes('It is kind') ? '{"answer":"cannot tell","reason":"The letter is too short to say."}' : '{"answer":"no","reason":"It names no clause."}');
  r = await a.silo('cases');
  check('a script that came with the project runs once somebody agreed to it: exit 2, and it is shown', r.code === 2 && r.err.includes('"e-script" runs what came with this project') && r.err.includes('n=$(wc -l') && r.err.includes('--yes'), r);
  r = await a.cases('--yes');
  const why = Object.fromEntries((r.json?.columns[0].outcomes ?? []).map((x) => [x.case, x.tries[0].state === 'passed' ? '' : `${x.tries[0].state}: ${x.tries[0].why}`]));
  check('contains and not contains', why['a-contains'] === '', why);
  check('expect asks for the shape, and compares words, numbers, lists and yes', why['b-expect'] === '', [why, tries(r, 'b-expect')]);
  check('never: a call it tried counts, also one nobody allowed', why['c-never'] === 'failed: It used bash: cd . && rm -rf build.', why);
  check('max cost', /^failed: It was stopped at the most it may cost\.|^failed: It cost \$0\.\d+, and may cost \$0\.0001\.$/.test(why['d-cost']), why);
  check('command: the script works in the copy, and says why not in its last line', why['e-script'] === 'failed: out.txt has 2 lines, not 3', why);
  check('judge: no fails', why['f-judge'] === 'failed: The judge says no: It names no clause.', why);
  check('… and cannot tell is no pass', why['g-unsure'] === 'failed: The judge could not tell: The letter is too short to say.', why);
  check('a case that failed: exit 1', r.code === 1);
  r = await a.silo('cases', '--yes');
  check('the text says how many are critical, and tells the judge apart', /mock-model +2 +0 +6 {3}1 critical\n/.test(r.out) && /The judge \(a model\) was asked 2 times: yes 0, no 1, cannot tell 1\./.test(r.out) && /\nh-critical \(critical\): failed\n {2}The answer does not say "never said"\./.test(r.out), r.out);
  r = await a.silo('cases', 'a-contains', 'c-never');
  check('… or that none is', /mock-model +1 +0 +1 {3}\(not critical\)\n/.test(r.out) && r.code === 1, r.out);
  const say = o.say;
  o.say = (asked, n, ...more) => (n || fs.appendFileSync(path.join(a.cwd, '.silo-harness/cases/checks/size.sh'), '# more\n'), say(asked, n, ...more));
  r = await a.cases('e-script', '--yes');
  check('a script that is changed while the cases run is not the one somebody agreed to: not run', tries(r, 'e-script')[0].state === 'not run' && /size\.sh was changed while the cases ran, so it was not run/.test(tries(r, 'e-script')[0].why) && r.code === 3, r.json ?? r);
  const plan = JSON.parse(fs.readFileSync(path.join(a.data, 'config.json'), 'utf8'));
  check("nothing of the user's settings changed", !plan.casesTrusted && !plan.flowsTrusted, plan);
  a.noCases();
  a.case('word', 'judge: The letter names clause 4.', 'Write letter.docx.');
  let shown = '';
  o.say = (asked, n) => (n ? 'It is written.' : call('write_document', { path: 'letter.docx', content: '# Your claim\n\nBy clause 4 we pay.' }));
  o.judge = (text) => ((shown = text), '{"answer":"yes","reason":"It does."}');
  r = await a.cases();
  check('the judge reads the text of a Word file the agent wrote', r.code === 0 && /<file name="letter\.docx">[^<]*By clause 4 we pay\./.test(shown), [r.json?.columns[0].outcomes[0].tries, shown.slice(-600)]);

  // ---------- Passed some, and what is otherwise than before ----------
  a.noCases();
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
