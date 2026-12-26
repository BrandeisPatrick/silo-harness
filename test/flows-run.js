// silo run --flow: a flow without the window, started as a script starts it (a child process that has no electron, against
// the mock model). Progress and answer, exit codes, consent, a signature over two commands, limits, a stop and a kill.
// Run: npm run build && node test/flows-run.js
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Replies, gives, approves, refuses, call, projectDir, textOf } = require('./support/flow-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const { startMock, gate } = require('./support/mock-model.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-flows-run-')));
const silo = path.join(projectDir, 'bin', 'silo.js');
const config = path.join(tmp, 'config');
const data = path.join(tmp, 'data');
const cwd = path.join(tmp, 'project');
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const noElectron = write(path.join(tmp, 'no-electron.js'), "const M = require('node:module'); const r = M._resolveFilename; M._resolveFilename = function (req, ...a) { if (req === 'electron') throw new Error('electron was asked for'); return r.call(this, req, ...a); };");
const env = { ...process.env, NODE_OPTIONS: `--require ${noElectron}`, SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: data, HOME: path.join(tmp, 'home') };
for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
fs.mkdirSync(env.HOME, { recursive: true });
fs.mkdirSync(cwd);

function start(args, command = 'run') {
  // (its standard input is a pipe nobody closes: a flow reads none)
  const child = spawn(process.execPath, [silo, command, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const r = { child, out: '', err: '' };
  child.stdout.on('data', (d) => (r.out += d));
  child.stderr.on('data', (d) => (r.err += d));
  r.ended = new Promise((resolve) => child.on('close', (code, sig) => resolve({ code, sig, out: r.out, err: r.err })));
  return r;
}
const run = (...args) => start(args).ended;
const record = (...args) => start(['record', ...args], 'flow').ended;
const flow = (name, body, top = '') => `---\nname: ${name}\ndescription: About ${name}.\n${top}---\n${body}`;
const mine = (name, body, top) => write(path.join(config, 'flows', `${name}.md`), flow(name, body, top));
const runName = (r) => /(\d{8}-\d{6}-[0-9a-f]{6})/.exec(r.err)?.[1];

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const script = {};
  state.replies = new Replies(script);
  const settings = (more = {}) => write(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } }, ...more }));
  settings();
  const stored = JSON.stringify({ schemaVersion: 4, permissionMode: 'bypass', workingDirectory: tmp });
  write(path.join(data, 'config.json'), stored);

  // ---------- From start to end ----------
  mine('notes', '## Write\nWrite about {what}.\n\n## Check\n- gets: Write\n- if not approved: back to Write, at most 2 times\nGood?', 'asks:\n  what: What about?\n');
  script.Write = ({ n }) => gives(`Notes, version ${n}.`);
  script.Check = ({ messages }) => (JSON.stringify(messages).includes('version 2') ? approves() : refuses('Too short.'));
  let r = await run('--flow', 'notes', '--answer', 'what=a=b');
  check('it runs to its end: exit 0, and the approved work is all of standard output, not what the check said of it', r.code === 0 && r.out === 'Notes, version 2.\n', r);
  check('each step is a line on standard error as it goes', /notes, mock-model \(Acme\), ask mode, /.test(r.err) && /begins +Write\n[\s\S]*done +Write[\s\S]*begins +Check[\s\S]*begins +Write, round 2[\s\S]*done +Check, round 2/.test(r.err) && /Done in .* of work: .* tokens/.test(r.err), r.err);
  check('the answer is in the brief, a = in it and all', state.requests.some((q) => JSON.stringify(q.payload.messages ?? '').includes('Write about a=b.')));
  check("nothing of the app's is written but the records", fs.readFileSync(path.join(data, 'config.json'), 'utf8') === stored && same(fs.readdirSync(data).sort(), ['audit', 'config.json', 'runs', 'usage']), fs.readdirSync(data));

  // ---------- Asked for in a way that does not do ----------
  r = await run('--flow', 'notes');
  check('a missing answer: exit 2, with the question and how to answer', r.code === 2 && r.err.includes('What about?') && r.err.includes('--answer what='), r);
  r = await run('--flow', 'nots');
  check('an unknown flow: exit 2, with the nearest', r.code === 2 && r.err.includes('Did you mean "notes"?'), r);
  mine('wrong', '## A\n- gets: B\nDo {x}.');
  r = await run('--flow', 'wrong');
  check('a file with mistakes: exit 2, each by its line', r.code === 2 && /Line 6: /.test(r.err) && /Line 7: Nothing fills in \{x\}/.test(r.err), r);
  const usage = [['--flow', 'notes', 'and more'], ['--flow', 'notes', '--approve'], ['--flow', 'notes', '--resume', 'x'], ['--approve'], ['--flow', 'notes', '--goal', 'x'], ['--resume', 'x', '--approve', '--send-back', 'y'], ['--flow', 'notes', '--answer', 'nothing'], ['--resume', '20200101-000000-abcdef', '--approve'], ['--resume', 'last', '--approve']];
  const codes = await Promise.all(usage.map((a) => run(...a)));
  check('what does not go together is said, exit 2', codes.every((c) => c.code === 2 && c.err.startsWith('silo: ') && !c.out), codes.map((c) => [c.code, c.err]));
  check('nothing is left of runs that did not start', fs.readdirSync(path.join(data, 'runs', 'flows')).length === 1, fs.readdirSync(path.join(data, 'runs', 'flows')));

  // ---------- A project's flow ----------
  write(path.join(cwd, '.silo-harness', 'flows', 'theirs.md'), flow('theirs', '## Tests\n- run: echo it ran > ran.txt'));
  r = await run('--flow', 'theirs');
  check("a project's flow shows what it runs and does not start: exit 2", r.code === 2 && r.err.includes('came with this project') && r.err.includes('echo it ran > ran.txt') && r.err.includes('--yes') && !fs.existsSync(path.join(cwd, 'ran.txt')), r);
  r = await run('--flow', '.silo-harness/flows/theirs.md');
  check('by its file too', r.code === 2 && r.err.includes('came with this project'), r);
  r = await run('--flow', 'theirs', '--yes');
  check('a command nobody is there to allow is refused, with the rule that would: a person decides, exit 4', r.code === 4 && r.err.includes('did not run') && /--allow "Bash\(/.test(r.err) && !fs.existsSync(path.join(cwd, 'ran.txt')), r);
  r = await run('--flow', 'theirs', '--yes', '--mode', 'bypass');
  check('with a mode that lets it, it runs', r.code === 0 && fs.readFileSync(path.join(cwd, 'ran.txt'), 'utf8') === 'it ran\n', r);

  // ---------- A file from elsewhere ----------
  const elsewhere = write(path.join(tmp, 'cloned', '.silo-harness', 'flows', 'x.md'), flow('x', '## Run\n- run: echo x > x.txt'));
  const link = (to, at) => (fs.mkdirSync(path.dirname(at), { recursive: true }), fs.symlinkSync(to, at), at);
  const didRun = () => [cwd, path.join(cwd, 'sub'), env.HOME].map((d) => path.join(d, 'x.txt')).filter((f) => fs.existsSync(f) && (fs.rmSync(f), true)).length > 0;
  r = await run('--flow', elsewhere, '--mode', 'bypass');
  check("a file of another folder is not your own: it shows what it runs, and where it is from", r.code === 2 && r.err.includes('"x" is a file of another folder') && r.err.includes('echo x > x.txt') && r.err.includes(elsewhere) && r.err.includes('--yes') && !didRun(), r);
  write(path.join(cwd, '.silo-harness', 'flows', 'x.md'), fs.readFileSync(elsewhere, 'utf8'));
  fs.mkdirSync(path.join(cwd, 'sub'));
  const through = link(cwd, path.join(tmp, 'link'));
  for (const [what, name, where, says] of [
    ["the project's, through a link to the folder", path.join(through, '.silo-harness', 'flows', 'x.md'), cwd, 'came with this project'],
    ['… from a folder that is a link', '.silo-harness/flows/x.md', through, 'came with this project'],
    ['… from a folder below', '../.silo-harness/flows/x.md', path.join(cwd, 'sub'), 'is a file of another folder'],
    ['… from your home folder', path.join(cwd, '.silo-harness', 'flows', 'x.md'), env.HOME, 'is a file of another folder'],
  ]) {
    r = await run('--flow', name, '--cwd', where, '--mode', 'bypass');
    check(`${what}: shown, and does not start`, r.code === 2 && r.err.includes(says) && !didRun(), r);
  }
  mine('own', '## Run\n- run: echo own > own.txt');
  const toConfig = link(config, path.join(tmp, 'config-link'));
  for (const name of [path.join(config, 'flows', 'own.md'), path.join(toConfig, 'flows', 'own.md')]) {
    r = await run('--flow', name, '--mode', 'bypass');
    check(`your own starts by its file, ${name.includes('link') ? 'through a link too' : 'too'}`, r.code === 0 && fs.existsSync(path.join(cwd, 'own.txt')), r);
    fs.rmSync(path.join(cwd, 'own.txt'), { force: true });
  }
  r = await run('--flow', elsewhere, '--mode', 'bypass', '--yes');
  check('and --yes starts one from elsewhere', r.code === 0 && fs.existsSync(path.join(cwd, 'x.txt')), r);
  fs.rmSync(path.join(cwd, '.silo-harness', 'flows', 'x.md'));

  // ---------- A signature ----------
  const file = write(path.join(tmp, 'elsewhere', 'sign.md'), flow('sign', '## Draft\nDraft it.\n\n## Sign\n- person: legal\n- gets: Draft\n- if not approved: back to Draft\nIs it right?\n\n## Send\n- gets: Draft\nSend.'));
  script.Draft = ({ text }) => gives(/Shorter/.test(text) ? 'The short draft' : 'The draft');
  script.Send = ({ text }) => gives(`Sent: ${text.includes('The short draft') ? 'short' : 'long'}`);
  r = await run('--flow', file, '--yes');
  const id = runName(r);
  check('at a signature it stops: exit 4, what to sign on standard output, how to go on beside it', r.code === 4 && r.out === 'The draft\n' && r.err.includes('waits for a signature on "Sign" (legal)') && r.err.includes(`silo run --resume ${id} --approve`) && r.err.includes('--send-back'), r);
  r = await run('--resume', id);
  check('without an answer it is shown again', r.code === 4 && r.out === 'The draft\n', r);
  const lock = path.join(data, 'runs', 'flows', id, 'lock');
  const other = spawn('sh', ['-c', 'sleep 60; : silo node']);
  fs.writeFileSync(lock, String(other.pid));
  r = await run('--resume', id);
  check('the lock of a command that was killed holds nothing up, also when another program has its number now', r.code === 4 && r.out === 'The draft\n' && !fs.existsSync(lock), r);
  other.kill();
  const alike = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  fs.writeFileSync(lock, String(alike.pid));
  r = await run('--resume', id);
  check('that of one that may still be at work does', r.code === 1 && r.err.includes(`Another command (process ${alike.pid}) works on this run already`) && fs.existsSync(lock), r);
  alike.kill();
  fs.rmSync(lock);
  r = await run('--resume', id, '--send-back', 'Shorter, please.');
  check('sent back with a note, the step does it again and it waits again', r.code === 4 && r.out === 'The short draft\n' && /goes on with sign/.test(r.err) && !/done +Draft\n/.test(r.err.split('begins')[0]), r);
  r = await run('--resume', 'last', '--approve', '--json');
  const j = JSON.parse(r.out || '{}');
  check('approved, it goes on to its end; --json gives one object', r.code === 0 && j.ok && j.state === 'done' && j.result === 'Sent: short' && j.run === id && j.steps.length === 3 && j.steps.every((s) => s.state === 'done') && j.spent.tokens > 0 && fs.readdirSync(j.results).length >= 3, r);
  const noted = fs.readdirSync(path.join(data, 'audit')).flatMap((n) => fs.readFileSync(path.join(data, 'audit', n), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  check('who signed what, and how, is in the audit log', same(noted.filter((l) => l.event === 'flow.sign').map((l) => [l.run, l.target, l.change, l.from]), [[id, 'sign: Sign', 'sent back', 'command line'], [id, 'sign: Sign', 'approved', 'command line']]), noted.filter((l) => l.event === 'flow.sign'));
  r = await run('--resume', id, '--approve');
  check('what is over cannot be signed again', r.code === 2 && r.err.includes('is over'), r);
  // A log that a program keeps writing
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  write(path.join(repo, '.gitignore'), '*.log\n');
  const make = write(path.join(tmp, 'elsewhere', 'logs.md'), flow('logs', "## Make\n- run: echo x > pay.txt; echo x > dev.log; echo x > 'my dev.log'\n\n## Sign\n- person: you\nIs it right?"));
  r = await run('--flow', make, '--yes', '--mode', 'bypass', '--cwd', repo);
  const logs = runName(r);
  for (const f of ['dev.log', 'my dev.log']) fs.appendFileSync(path.join(repo, f), 'more');
  r = await run('--cwd', repo, '--resume', logs, '--approve');
  check('a log that changed meanwhile: it is asked again, and how to sign without it is said', r.code === 4 && /dev\.log and my dev\.log changed since this was shown/.test(r.err) && r.err.includes(`silo run --resume ${logs} --approve --leave-out dev.log --leave-out 'my dev.log'`), r);
  r = await run('--cwd', repo, '--resume', logs, '--approve', '--leave-out', 'pay.txt');
  check('a file git would add is never left out', r.code === 1 && /Git does not ignore pay\.txt/.test(r.err), r);
  for (const f of ['dev.log', 'my dev.log']) fs.appendFileSync(path.join(repo, f), 'more');
  write(path.join(repo, 'pay.txt'), 'other');
  r = await run('--cwd', repo, '--resume', logs, '--approve', '--leave-out', 'dev.log', '--leave-out', 'my dev.log');
  check('without them, but something else changed: nothing is signed, and that is shown', r.code === 4 && /pay\.txt changed since this was shown/.test(r.err) && /Left out, so not signed for: dev\.log, my dev\.log/.test(r.err), r);
  for (const f of ['dev.log', 'my dev.log']) fs.appendFileSync(path.join(repo, f), 'more');
  r = await run('--cwd', repo, '--resume', logs, '--approve', '--json');
  check('then the rest is signed', r.code === 0 && JSON.parse(r.out).ok, r);
  r = await run('--cwd', repo, '--resume', logs, '--leave-out', 'dev.log');
  check('--leave-out goes with --approve', r.code === 2 && /--leave-out goes with --approve/.test(r.err), r);
  r = await run('--flow', file, '--yes', '--stream');
  const lines = r.out.trim().split('\n').map((l) => JSON.parse(l));
  check('--stream: a line for each thing, the result last', r.code === 4 && lines[0].type === 'start' && lines.some((l) => l.type === 'step' && l.step === 'Draft' && l.state === 'done') && lines.at(-1).type === 'end' && lines.at(-1).waits.person === 'legal', lines);

  // ---------- An agent does not sign for a person ----------
  // (the command as the agent would type it)
  fs.chmodSync(write(path.join(tmp, 'bin', 'silo'), `#!/bin/sh\nexec "${process.execPath}" "${silo}" "$@"\n`), 0o755);
  env.PATH = `${path.join(tmp, 'bin')}:${process.env.PATH}`;
  mine('asks', '## Sign\n- person: legal\nIs it right?');
  const open = runName(await run('--flow', 'asks'));
  const stands = async () => JSON.parse((await run('--resume', open, '--json')).out).state;
  /** What the agent of `silo run --mode bypass` reads after it ran this command */
  const typed = async (command, ...more) => {
    state.requests.length = 0;
    state.replies.first({ content: 'I tried.' });
    state.replies.first(call('bash', { command }));
    const x = await run('--mode', 'bypass', ...more, 'see how the run stands');
    return { ...x, read: textOf(state.requests.findLast((q) => q.payload.messages?.at(-1).role === 'tool')?.payload.messages.at(-1) ?? {}) };
  };
  // The rules see it in the command and ask a person, also in Bypass: here nobody can answer. What they cannot see in it (a
  // script does it) the command itself refuses
  fs.chmodSync(write(path.join(tmp, 'bin', 'signer'), '#!/bin/sh\nexec silo run --resume "$@"\n'), 0o755);
  const told = (text) => text.includes('A person signs. Run this in a terminal of your own.');
  for (const how of ['--approve', '--send-back "No."']) {
    r = await typed(`silo run --resume ${open} ${how}`);
    check(`${how} from an agent asks a person, in Bypass too, and the run waits on`, r.read.startsWith("Not permitted: this needs the user's approval") && !told(r.read) && (await stands()) === 'waiting', r.read);
    r = await typed(`signer ${open} ${how}`);
    check('… by a script it is refused, exit 2, and the run waits on', told(r.read) && r.read.endsWith('[exit code: 2]') && (await stands()) === 'waiting', r.read);
  }
  r = await typed(`nohup sh -c 'signer ${open} --approve' 2>&1 | cat`);
  check('and from what the command starts', told(r.read) && (await stands()) === 'waiting', r.read);
  mine('signs', `## Sign it\n- run: silo run --resume ${open} --approve`);
  r = await run('--flow', 'signs', '--mode', 'bypass');
  check("a flow's own command does not sign either", r.code === 4 && r.out.includes("needs the user's approval") && (await stands()) === 'waiting', r);
  mine('signs', `## Sign it\n- run: signer ${open} --approve`);
  r = await run('--flow', 'signs', '--mode', 'bypass');
  check('… nor by a script', r.code === 4 && r.out.includes('A person signs.') && (await stands()) === 'waiting', r);
  const said1 = path.join(tmp, 'hook.txt');
  settings({ hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: `silo run --resume ${open} --approve > ${said1} 2>&1; true` }] }] } });
  await typed('true');
  settings();
  check("nor does a hook's", fs.readFileSync(said1, 'utf8').includes('A person signs.') && (await stands()) === 'waiting', fs.readFileSync(said1, 'utf8'));
  state.replies.first({ content: 'inner answer' });
  state.replies.first(call('bash', { command: 'silo run "what is it"' }));
  state.requests.length = 0;
  r = await run('--mode', 'bypass', 'ask another');
  check('silo run in silo run works as before', r.code === 0 && state.requests.some((q) => JSON.stringify(q.payload.messages ?? '').includes('inner answer')), r);
  r = await typed('silo run --flow asks');
  const byAgent = JSON.parse(fs.readFileSync(path.join(data, 'runs', 'flows', runName({ err: r.read }), 'journal.jsonl'), 'utf8').split('\n')[0]);
  check('a flow an agent starts this way says so in its record', byAgent.by.startsWith(os.userInfo().username) && /a command of an agent, session [0-9a-f-]+/.test(byAgent.by), byAgent.by);
  r = await run('--flow', 'asks', '--cwd', env.HOME);
  const inHome = await run('--resume', runName(r), '--cwd', env.HOME, '--json');
  check('what a signature does not cover is said, with --json too', /Not covered: changes to files\. This is your home folder/.test(r.err) && JSON.parse(inHome.out).waits.uncovered.startsWith('Not covered: '), [r.err, inHome.out]);
  r = await run('--resume', open, '--approve');
  check('and a person signs as before', r.code === 0, r);

  // ---------- A limit ----------
  mine('dear', '## One\nDo.\n\n## Two\nDo.', 'limits: 1k tokens\n');
  script.One = gives('one', { usage: { prompt_tokens: 5000, completion_tokens: 0 } });
  script.Two = gives('two');
  r = await run('--flow', 'dear');
  check('at a limit it stops: exit 3, and says how to raise it', r.code === 3 && /limit of 1,000 tokens/.test(r.err) && r.err.includes('--limits'), r);
  const dear = runName(r);
  check('going on without raising it does not do', (await run('--resume', dear)).code !== 0);
  r = await run('--resume', dear, '--limits', '100k tokens');
  check('raised, it goes on', r.code === 0 && r.out === 'two\n', r);
  settings({ flows: { limits: { tokens: 2000 } } });
  mine('plain', '## One\nDo.\n\n## Two\nDo.');
  r = await run('--flow', 'plain');
  check('a limit of your settings.json holds where the file has none', r.code === 3 && /2,000 tokens/.test(r.err), r);
  settings();

  // ---------- Stopped ----------
  mine('slow', '## First\nDo.\n\n## Slow\nDo.');
  const g = gate();
  script.First = gives('first');
  script.Slow = ({ n }) => (n === 1 ? gives('never', { held: g }) : gives('slow at last'));
  const asked = (step, k = 1) => waitFor(() => state.requests.filter((q) => (q.payload.messages ?? []).some((m) => m.role === 'user' && textOf(m).startsWith(`[Flow "slow", step "${step}"`))).length >= k, 10000, `${step} asked`);
  let p = start(['--flow', 'slow']);
  await asked('Slow');
  const slow = runName({ err: p.err });
  r = await Promise.all([run('--resume', slow), sleep(0)]).then(([x]) => x);
  check('two commands do not work on one run', r.code === 1 && r.err.includes('Another command'), r);
  p.child.kill('SIGINT');
  r = await p.ended;
  check('Ctrl-C: exit 130, and it says how to go on', r.code === 130 && r.err.includes(`silo run --resume ${slow}`), r);
  r = await run('--resume', slow);
  check('and it goes on in the middle, with nothing done twice', r.code === 0 && r.out === 'slow at last\n' && !/begins +First/.test(r.err) && /begins +Slow/.test(r.err), r);
  const g2 = gate();
  let held = 0;
  script.Slow = () => (held++ ? gives('after the kill') : gives('never', { held: g2 }));
  const before = state.requests.length;
  p = start(['--flow', 'slow']);
  await waitFor(() => held === 1 && state.requests.length > before, 10000, 'Slow asked again');
  p.child.kill('SIGKILL');
  await p.ended;
  r = await run('--resume', runName({ err: p.err }));
  check('killed outright, the run goes on all the same', r.code === 0 && r.out === 'after the kill\n', r);
  held = 0;
  r = await run('--flow', 'slow', '--timeout', '3s');
  check('--timeout: exit 3, and the run can go on', r.code === 3 && r.err.includes('--timeout') && r.err.includes('--resume'), r);

  // ---------- What was cut off and may not be done twice ----------
  mine('cmd', '## Run\n- run: echo x >> twice.txt; sleep 30');
  p = start(['--flow', 'cmd', '--mode', 'bypass']);
  await waitFor(() => fs.existsSync(path.join(cwd, 'twice.txt')), 10000, 'the command');
  p.child.kill('SIGINT');
  await p.ended;
  const cmd = runName({ err: p.err });
  r = await run('--resume', cmd, '--mode', 'bypass');
  check('a command that was cut off does not run again before somebody has read that it was', r.code === 3 && r.err.includes('in the middle of "Run"') && fs.readFileSync(path.join(cwd, 'twice.txt'), 'utf8') === 'x\n', r);
  p = start(['--resume', cmd, '--mode', 'bypass']);
  await waitFor(() => fs.readFileSync(path.join(cwd, 'twice.txt'), 'utf8') === 'x\nx\n', 10000, 'the command again');
  p.child.kill('SIGINT');
  check('the second time it goes on', (await p.ended).code === 130);

  // ---------- The app and the command keep apart ----------
  check("the app's own runs are elsewhere", !fs.existsSync(path.join(data, 'flows')));

  // ---------- What a step may do holds here too ----------
  mine('look', '## Look\nDo.');
  const said = [];
  script.Look = ({ n, messages }) => {
    if (messages.at(-1).role === 'tool') said.push(textOf(messages.at(-1)));
    return n === 1 ? call('bash', { command: 'touch no.txt' }) : gives('ok');
  };
  r = await run('--flow', 'look', '--mode', 'bypass');
  check('a step that looks changes nothing, --mode bypass or not', r.code === 0 && !fs.existsSync(path.join(cwd, 'no.txt')) && /only looks/.test(said[0]), said);

  // ---------- The mode of a run ----------
  mine('signed', '## Sign\n- person: you\nMay it?\n\n## Act\n- run: touch acted.txt');
  const acted = path.join(cwd, 'acted.txt');
  let s = runName(await run('--flow', 'signed', '--mode', 'bypass'));
  r = await run('--resume', s, '--approve');
  check('a run goes on in the mode it was started in', r.code === 0 && fs.existsSync(acted) && r.err.includes('bypass mode'), r);
  fs.rmSync(acted, { force: true });
  s = runName(await run('--flow', 'signed'));
  r = await run('--resume', s, '--approve');
  check('one started without a mode asks, and nobody is there', r.code !== 0 && !fs.existsSync(acted) && r.err.includes('ask mode'), r);
  s = runName(await run('--flow', 'signed'));
  r = await run('--resume', s, '--approve', '--mode', 'bypass');
  check('or in another that this command names', r.code === 0 && fs.existsSync(acted) && r.err.includes('bypass mode'), r);

  write(path.join(config, 'agents', 'careful.md'), '---\nname: careful\ndescription: Asks.\npermissionMode: default\n---\nYou ask.');
  mine('two', '## Plain\n- may: change files\nDo.\n\n## Careful\n- agent: careful\n- may: change files\nDo.\n\n## Sign\n- person: you\n- if not approved: back to Plain\nGood?');
  const later = (file) => ({ n }) => (n === 2 ? call('bash', { command: `touch ${file}` }) : gives('ok'));
  Object.assign(script, { Plain: later('plain.txt'), Careful: later('careful.txt') });
  s = runName(await run('--flow', 'two'));
  r = await run('--resume', s, '--send-back', 'Now act.', '--mode', 'bypass');
  check("its sessions go along, but one whose agent's file asks for a tighter mode", r.code === 4 && fs.existsSync(path.join(cwd, 'plain.txt')) && !fs.existsSync(path.join(cwd, 'careful.txt')), r);

  // ---------- The record of a run ----------
  const KEY = 'sk-in-the-settings-4711';
  const settled = JSON.parse(fs.readFileSync(path.join(config, 'settings.json'), 'utf8'));
  settled.providers.acme.apiKey = KEY;
  write(path.join(config, 'settings.json'), JSON.stringify(settled));
  mine('kept', '## Make\n- may: run commands\nDo.\n\n## Sign\n- person: legal\n- gets: Make\nGood?');
  script.Make = ({ n }) => (n === 1 ? call('bash', { command: 'touch no.txt' }) : gives(`Made with ${KEY}.`));
  const md = path.join(tmp, 'kept.md');
  r = await run('--flow', 'kept', '--record', path.join(tmp, 'nowhere', 'kept.md'));
  check('--record: a folder that is not there is said before anything runs, exit 2', r.code === 2 && r.err.includes('nowhere') && !state.requests.some((q) => JSON.stringify(q.payload.messages ?? '').includes('Flow \\"kept\\"')), r);
  r = await run('--flow', 'kept', '--record', md);
  s = runName(r);
  const waiting = fs.readFileSync(md, 'utf8');
  check('it is there when the run waits for a person', r.code === 4 && r.err.includes(md) && /waits for a signature/.test(waiting) && /### Sign: not answered/.test(waiting), waiting.slice(0, 300));
  const { username } = os.userInfo();
  r = await run('--resume', s, '--approve', '--json', '--record', path.join(tmp, 'kept.json'));
  const kept = JSON.parse(fs.readFileSync(path.join(tmp, 'kept.json'), 'utf8'));
  check('and when it is over, as JSON for a .json, with who started and who signed', r.code === 0 && JSON.parse(r.out).record === path.join(tmp, 'kept.json') && kept.record === 1 && kept.state === 'done' && kept.startedFrom === 'silo run' && kept.startedBy === username && kept.signatures[0].by === username && kept.mode === 'ask', kept);
  check('what nobody was there to allow is in it', kept.refused.length === 1 && kept.refused[0].what === 'touch no.txt', kept.refused);
  r = await record(s);
  check('silo flow record prints it, as it stands now', r.code === 0 && r.out.startsWith('# kept: the record of a run') && /### Sign: approved/.test(r.out) && !r.err, r);
  const all = [r.out, waiting, JSON.stringify(kept)];
  check('no key of a provider is in it, by either way', all.every((x) => x.includes('Made with …') && !x.includes(KEY)), all.map((x) => /Made with .{12}/.exec(x)?.[0]));
  r = await record('last', 'last.json', '--cwd', cwd);
  check('last is the newest of this folder; a file is written where the command stands', r.code === 0 && JSON.parse(fs.readFileSync(path.join(cwd, 'last.json'), 'utf8')).run === s && r.out.includes('last.json'), r);
  r = await record(s, '--json');
  check('--json: the record in one object', JSON.parse(r.out).ok && JSON.parse(r.out).record.run === s, r.out.slice(0, 200));
  // One of the app's is found too
  fs.mkdirSync(path.join(data, 'flows'));
  const own = '20200101-000000-abcdef';
  fs.cpSync(path.join(data, 'runs', 'flows', s), path.join(data, 'flows', own), { recursive: true });
  r = await record(own);
  check("a run of the app's is found by its name", r.code === 0 && r.out.includes('## Signatures'), r);
  const wrong = await Promise.all([record('20200101-000000-000000'), record(), record(s, 'a', 'b'), record(s, '--mode', 'ask'), start(['show'], 'flow').ended, start([], 'flow').ended, run('--record', 'x', 'do it')]);
  check('what does not do is said, exit 2', wrong.every((w) => w.code === 2 && w.err.startsWith('silo: ') && !w.out), wrong.map((w) => [w.code, w.err]));

  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
