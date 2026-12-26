// silo run --flow, a signature: the run stops, waits over several commands, is sent back, signed, and asked for again when
// something changed; the mode a run goes on in after it.
// Run: npm run build && node test/flows-run-sign.js
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { gives, call } = require('./support/flow-app.js');
const { tmp, config, data, cwd, write, run, flow, mine, runName, suite } = require('./support/flow-cli.js');
const { check, same } = require('./support/check.js');

suite(async ({ script }) => {
  let r, s;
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

  // ---------- The mode of a run ----------
  mine('signed', '## Sign\n- person: you\nMay it?\n\n## Act\n- run: touch acted.txt');
  const acted = path.join(cwd, 'acted.txt');
  s = runName(await run('--flow', 'signed', '--mode', 'bypass'));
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
});
