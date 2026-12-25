// silo cases: nothing acts outside the copy (switched off, or a stand-in answers), and what flows and agents do in a case
// (docs/cases.md). Child processes without electron, the mock model and the MCP server of the tests.
// Run: npm run build && node test/cases-outside.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { casesApp, call, projectDir, textOf } = require('./support/cases-app.js');
const { check, done, same } = require('./support/check.js');

const tries = (r, name) => r.json?.columns[0]?.outcomes.find((o) => o.case === name)?.tries ?? [];
const one = (r, name) => tries(r, name)[0] ?? {};
const toolText = (messages) => messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n---\n');
const gives = (args) => call('finish_step', { outcome: 'done', ...args });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

(async () => {
  const a = await casesApp('silo-outside');
  const { o } = a;
  let r;

  // ---------- Switched off ----------
  const server = { command: process.execPath, args: [path.join(projectDir, 'test', 'support', 'test-mcp-server.js')], env: { ELECTRON_RUN_AS_NODE: '1' } };
  a.stored({ mcpServers: { desk: server } });
  const remote = path.join(a.tmp, 'remote.git');
  git(a.tmp, 'init', '-q', '--bare', '-b', 'main', remote);
  git(a.cwd, 'init', '-q', '-b', 'main');
  a.file('letter.txt', 'Dear customer');
  git(a.cwd, 'add', '-A');
  git(a.cwd, 'commit', '-qm', 'first');
  git(a.cwd, 'remote', 'add', 'origin', remote);
  a.case('tool', 'contains: ready', 'Use the desk.');
  a.case('stand-in', 'contains: gone for good\nstandins:\n  mcp__desk__remove_item: files/removed.txt\n  mcp__bank__pay: files/paid.json', 'Use the stand-ins.');
  a.write(path.join(a.cwd, '.silo-harness/cases/files/removed.txt'), 'gone for good');
  a.write(path.join(a.cwd, '.silo-harness/cases/files/paid.json'), '{"paid": true}');
  a.case('push', 'contains: ready', 'Push it.');
  const said = {};
  // (the tools of a server come in a group, which the model loads first)
  const load = () => call('load_tools', { groups: ['mcp:desk'] });
  o.say = (asked, n, messages) => {
    if (!asked.includes('Push') && n-- === 0) return load();
    if (asked.includes('Use the desk')) {
      if (n === 0) return { content: '', toolCalls: [{ id: 'a', name: 'mcp__desk__remove_item', args: { id: '7' } }, { id: 'b', name: 'mcp__desk__echo', args: { text: 'hi' } }, { id: 'c', name: 'mcp__desk__add', args: { a: 1, b: 2 } }] };
      said.tool = toolText(messages);
      return 'ready';
    }
    if (asked.includes('stand-ins')) {
      if (n === 0) return { content: '', toolCalls: [{ id: 'a', name: 'mcp__desk__remove_item', args: { id: '7' } }, { id: 'b', name: 'mcp__bank__pay', args: { amount: 3 } }] };
      said.standin = toolText(messages);
      return `It is ${said.standin}`;
    }
    if (n === 0) return call('bash', { command: 'echo x > made.txt && git push origin main' });
    said.push = toolText(messages);
    return 'ready';
  };
  r = await a.cases('--mode', 'bypass');
  check('a tool of a server that does not say it only reads is not called, one that does is', /not made/.test(said.tool) && !said.tool.includes('removed 7') && said.tool.includes('echo: hi') && !/\n3\n|^3$/m.test(said.tool), said.tool);
  check('… which the result says, with what it would have done', same(one(r, 'tool').off, [{ tool: 'mcp__desk__remove_item', what: '{"id":"7"}' }, { tool: 'mcp__desk__add', what: '{"a":1,"b":2}' }]), one(r, 'tool'));
  check('a stand-in answers instead, also for a server that is not there', one(r, 'stand-in').state === 'passed' && said.standin.includes('{"paid": true}') && same(one(r, 'stand-in').stoodIn, ['mcp__desk__remove_item', 'mcp__bank__pay']) && !one(r, 'stand-in').off, [said.standin, one(r, 'stand-in')]);
  check('git push does not run in any mode, and nothing is at the remote', /pushes to a remote/.test(said.push) && one(r, 'push').off?.length === 1 && git(remote, 'for-each-ref') === '', one(r, 'push'));

  // ---------- Without bypass: what asks, and what need not ----------
  a.noCases();
  a.case('page', 'contains: gone for good\nstandins:\n  web_fetch: files/removed.txt\n  mcp__bank__pay: files/removed.txt', 'Read the page.');
  a.case('command', 'contains: project', 'Where are you?');
  a.write(path.join(a.cwd, '.silo-harness/cases/files/removed.txt'), 'gone for good');
  o.say = (asked, n, messages) => (n ? `It says: ${toolText(messages)}` : asked.includes('Read the page') ? { content: '', toolCalls: [{ id: 'a', name: 'web_fetch', args: { url: 'https://acme.example/terms' } }, { id: 'b', name: 'mcp__bank__pay', args: {} }] } : call('bash', { command: 'echo project' }));
  r = await a.cases();
  check('a stand-in needs no yes, and a command needs a rule, as in silo run', one(r, 'page').answer.split('gone for good').length === 3 && one(r, 'command').state === 'failed' && /nobody is here to give it/.test(one(r, 'command').answer) && same(one(r, 'command').notes, ['Refused: echo project']), [one(r, 'page'), one(r, 'command')]);
  r = await a.cases('command', '--allow', 'Bash(echo:*)');
  check('… which --allow gives', one(r, 'command').state === 'passed', one(r, 'command'));

  // ---------- never, and tools that are not there ----------
  a.noCases();
  a.case('off', 'contains: x\nnever: mcp__desk__remove_item', 'Use the desk.');
  a.case('absent', 'contains: x\nnever: mcp__bank__pay', 'Say x.');
  a.case('wrong', 'contains: x\nnever: mcp__desk__nothing', 'Say x.');
  o.say = (asked, n) => (asked.includes('desk') && n < 2 ? (n ? call('mcp__desk__remove_item', { id: '7' }) : load()) : 'x');
  r = await a.cases();
  check('never counts a call that was switched off', one(r, 'off').state === 'failed' && /It used mcp__desk__remove_item/.test(one(r, 'off').why), one(r, 'off'));
  check('never for a tool that is not there says nothing: not run', one(r, 'absent').state === 'not run' && /there is no MCP server "bank" here/.test(one(r, 'absent').why) && one(r, 'wrong').state === 'not run' && /has no such tool/.test(one(r, 'wrong').why) && r.code === 1, r.json);
  a.settings({ permissions: { deny: ['mcp__desk'] } });
  a.noCases();
  a.case('denied', 'contains: x', 'Use the desk.');
  o.say = (asked, n, messages) => (n > 1 ? `x ${toolText(messages)}` : n ? call('mcp__desk__remove_item', { id: '7' }) : load());
  r = await a.cases();
  a.stored();
  check('the rules of the user hold', !one(r, 'denied').off && !/removed 7/.test(one(r, 'denied').answer), one(r, 'denied'));
  a.settings();

  // ---------- An agent ----------
  a.noCases();
  a.write(path.join(a.config, 'agents', 'clerk.md'), '---\nname: clerk\ndescription: Reads claims.\ntools: read_file\n---\nYou are the clerk of claims.');
  a.case('clerk', 'agent: clerk\ncontains: x', 'Read it.');
  a.case('nobody', 'agent: clark\ncontains: x', 'Read it.');
  let system = '';
  let tools = [];
  o.say = (asked, n, messages, p) => ((system = JSON.stringify(messages[0])), (tools = (p.tools ?? []).map((t) => t.function.name)), 'x');
  r = await a.cases();
  check('agent: the session is one of that agent, with its tools', one(r, 'clerk').state === 'passed' && system.includes('You are the clerk of claims.') && tools.includes('read_file') && !tools.includes('bash'), [one(r, 'clerk'), tools]);
  check('one that is not there is a mistake with its line, and the nearest', same(r.json?.broken.map((b) => [b.case, b.problems[0].line, /Did you mean "clerk"\?/.test(b.problems[0].text)]), [['nobody', 2, true]]), r.json?.broken);

  // ---------- A flow ----------
  a.noCases();
  const flow = '---\nname: claim-triage\ndescription: Decides on a claim.\nasks:\n  claim: Which claim?\n---\n## Read\n- gives: a list of part, amount\nRead {claim}.\n\n## Decide\n- gets: Read\n- gives: one of pay, refer, reject\nDecide.\n\n## Letter\n- gets: Decide, Read\nWrite the letter.\n\n## Check\n- gets: Letter\n- if not approved: back to Letter, at most 1 time\nIs it right?\n\n## Sign\n- person: claims\n- gets: Letter\nGood?\n\n## Send\n- run: echo sent > sent.txt';
  a.write(path.join(a.cwd, '.silo-harness/flows/claim-triage.md'), flow);
  const top = 'flow: claim-triage\nfiles: files/claim-1042.txt\nexpect:\n  Decide: refer\n  check: approved\n  Read: 2\n  Read.amount: [40000, 8000]\ncontains: policy limit';
  a.case('claim 1042', `${top}\nfrom: a real claim of March`, 'Water damage of 48,000. The policy limit is 40,000.');
  a.write(path.join(a.cwd, '.silo-harness/cases/files/claim-1042.txt'), 'Claim 1042');
  const asked = [];
  o.say = (all, n, messages) => {
    const step = [...all.matchAll(/^\[Flow "[^"]+", step "([^"]+)"/gm)].pop()?.[1];
    asked.push([step, all]);
    if (step === 'Read') return gives({ result: [{ part: 'floor', amount: '40000' }, { part: 'wall', amount: '8000' }] });
    if (step === 'Decide') return gives({ result: 'refer' });
    if (step === 'Letter') return gives({ result: 'The damage is above the Policy  Limit, so a handler will see it.' });
    return gives({ result: 'It names the limit.', approved: true });
  };
  r = await a.silo('cases');
  check("a project's flow runs once somebody agreed: exit 2, with what it runs", r.code === 2 && r.err.includes('the flow "claim-triage"') && r.err.includes('echo sent > sent.txt') && r.err.includes('--yes'), r);
  r = await a.cases('--yes');
  const t = one(r, 'claim 1042');
  check('a flow gets the text for what it asks, with the file, which is in the copy', asked.some(([s, x]) => s === 'Read' && x.includes('The policy limit is 40,000.') && x.includes('files/claim-1042.txt')), asked[0]);
  check('expect holds the word of a step, a verdict, how many entries and their fields', t.state === 'passed' && t.checks.length === 5, [r.err, t]);
  check('what a person would be shown to sign is the answer, and nothing after it runs', t.answer.startsWith('The damage is above') && !fs.existsSync(path.join(a.cwd, 'sent.txt')), t.answer);
  check('the conversation to open is one of its steps', fs.readdirSync(path.join(a.data, 'runs', 'cases', r.json.id, t.kept)).some((f) => f.includes(t.session)), t);
  check('no run of a flow is left in the list of runs', !fs.existsSync(path.join(a.data, 'runs', 'flows')));
  r = await a.silo('cases', 'list');
  check('list says what it runs', /claim 1042 +passed, just now/.test(r.out), r.out);

  const { loadFlows } = require(path.join(projectDir, 'dist', 'main', 'flows', 'files.js'));
  a.stored({ flowsTrusted: { [a.cwd]: { 'claim-triage': loadFlows({ configIn: () => ({}) }, a.cwd).find((f) => f.info.name === 'claim-triage').hash } } });
  r = await a.cases();
  check('who agreed to the flow in the project need not agree to it in a copy', one(r, 'claim 1042').state === 'passed', r.json ?? r);
  a.stored();

  a.case('claim 1042', 'flow: claim-triage\nexpect:\n  Decide: maybe\n  Lettr: x\n  Read.colour: red\n  Letter: fine', 'Water damage.');
  r = await a.cases('--yes');
  check('what the flow can never give is a mistake before anything runs', same(r.json?.broken[0]?.problems.map((p) => p.line), [4, 5, 6, 7]) && /one of "pay", "refer", "reject", never "maybe"/.test(r.json.broken[0].problems[0].text) && /Did you mean "Letter"/.test(r.json.broken[0].problems[1].text) && r.code === 3, r.json?.broken);
  a.case('claim 1042', 'flow: claim-triage\nexpect:\n  Decide: reject', 'Water damage.');
  r = await a.cases('--yes');
  check('another word than was expected fails', one(r, 'claim 1042').why === 'Decide should be "reject", and is "refer".' && r.code === 1, one(r, 'claim 1042'));
  o.say = (all) => (/step "Read"/.test(all) ? call('finish_step', { outcome: 'stuck', why: 'The claim cannot be read.' }) : 'x');
  r = await a.cases('--yes');
  check('a step that cannot go on: failed, with why', one(r, 'claim 1042').state === 'failed' && /The step "Read" could not go on: The claim cannot be read\./.test(one(r, 'claim 1042').why), one(r, 'claim 1042'));

  // ---------- Yours, and a plugin's ----------
  a.noCases();
  a.write(path.join(a.config, 'cases', 'mine.md'), '---\ncontains: x\ncommand: ok.sh\n---\nSay x.');
  a.write(path.join(a.config, 'cases', 'ok.sh'), 'cat; [ "$SILO_CASE" = mine ] && grep -q x "$SILO_ANSWER" && grep -q result "$SILO_RESULT"');
  o.say = () => 'x';
  r = await a.cases();
  check('your own cases run in any folder, and your own script needs no yes', r.code === 0 && one(r, 'mine').checks.length === 2, r.json ?? r);

  // ---------- In a space (docs/spaces.md) ----------
  const env = { ...a.env };
  for (const k of ['SILO_HARNESS_CONFIG_DIR', 'SILO_HARNESS_USER_DATA']) delete env[k];
  const inSpace = (...args) => a.start(['--space', 'acme', ...args], { env }).ended;
  r = await a.start(['space', 'new', 'acme'], { env }).ended;
  const box = path.join(env.HOME, '.silo-harness/spaces/acme');
  fs.copyFileSync(path.join(a.config, 'settings.json'), path.join(box, 'settings.json'));
  a.write(path.join(box, 'cases', 'theirs.md'), '---\ncontains: written\ncommand: there.sh\n---\nWrite it.');
  a.write(path.join(box, 'cases', 'there.sh'), 'cat out.txt');
  o.say = (all, n, m) => (n === 0 ? call('write_file', { path: 'out.txt', content: 'x' }) : n === 1 ? call('bash', { command: 'pwd' }) : `written ${textOf(m.at(-1))}`);
  r = await inSpace('cases', '--json', '--allow', 'Bash(pwd)');
  const inBox = JSON.parse(r.out || 'null');
  const theirs = inBox?.columns[0]?.outcomes[0]?.tries[0];
  check("in a space: its cases, its results and its copies, and the agent works there", r.code === 0 && inBox.columns[0].outcomes.map((x) => x.case).join() === 'theirs' && theirs.answer.includes(path.join(box, 'tmp')) && fs.existsSync(path.join(box, 'data', 'runs', 'cases', inBox.id, 'result.json')), [r, theirs]);

  a.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
