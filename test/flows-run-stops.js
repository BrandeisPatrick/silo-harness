// silo run --flow, cut short: a limit, Ctrl-C, a kill, a timeout, and going on after each with nothing done twice; and the
// record of a run (--record, silo flow record).
// Run: npm run build && node test/flows-run-stops.js
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gives, call, stuck, textOf } = require('./support/flow-app.js');
const { tmp, silo, config, data, cwd, env, write, start, run, record, mine, runName, suite } = require('./support/flow-cli.js');
const { check, same, sleep, waitFor } = require('./support/check.js');
const { gate } = require('./support/mock-model.js');

suite(async ({ state, script, settings }) => {
  let r, s;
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

  // ---------- What it prints to go on with, pasted into a terminal ----------
  const bin = path.join(tmp, 'paste');
  fs.chmodSync(write(path.join(bin, 'silo'), `#!/bin/sh\nexec "${process.execPath}" "${silo}" "$@"\n`), 0o755);
  /** As zsh and bash take the line somebody pastes, with no setting of this Mac's own */
  const paste = (shell, line, more = {}) =>
    new Promise((resolve) => execFile(shell, [shell === 'zsh' ? '-fc' : '-c', line], { cwd, env: { ...env, PATH: `${bin}:${env.PATH}`, ...more } }, (err, out, said) => resolve({ code: err ? err.code : 0, out, err: said })));
  const toGoOn = (x) => /^(?:silo: )?To go on: (.+)$/m.exec(x.err)?.[1] ?? '';
  const shells = ['bash', 'zsh'].filter((x) => ['/bin', '/usr/bin'].some((d) => fs.existsSync(path.join(d, x))));
  const costly = { prices: { 'mock-model': { input: 100, output: 100 } } };
  mine('pricey', '## One\nDo.\n\n## Two\nDo.', 'limits: $0.02\n');
  mine('long', '## One\nDo.\n\n## Two\nDo.', 'limits: 700 tokens\n');
  settings(costly);
  for (const [name, amount] of [['pricey', /--limits '\$[\d.]+'$/], ['long', /--limits '\d+k tokens'$/]]) {
    for (const shell of shells) {
      r = await run('--flow', name);
      const line = toGoOn(r);
      check(`${name}: the printed command names a limit above what is spent, in single quotes`, r.code === 3 && amount.test(line), r);
      const x = await paste(shell, line);
      check(`… and pasted into ${shell} it goes on to the end`, x.code === 0 && x.out === 'two\n', [line, x]);
    }
  }
  r = await run('--flow', 'pricey');
  const spentAll = runName(r);
  let x = await paste('bash', `silo run --resume ${spentAll} --limits "$10"`);
  check('in double quotes a shell eats the $: that is said, with what to write', x.code === 2 && /"0" does not do/.test(x.err) && x.err.includes("'$10, 2 h'") && /single quotes/.test(x.err), x);
  x = await paste('bash', `silo run --resume ${spentAll} --limits "$5"`);
  check('… also when nothing is left of it', x.code === 2 && x.err.includes("'$10, 2 h'"), x);
  // A limit in dollars that cannot hold is said before the money is spent, however the run is asked for
  settings();
  const NOTE = 'The price of mock-model is not known, so the limit of $0.02 cannot hold: the run stops only at 60 min. Set its price under "prices" in settings.json, or a limit in tokens.';
  r = await run('--flow', 'pricey');
  check('without a price for the model, the limit in dollars is said not to hold, before the first step ends', r.code === 0 && r.err.split(NOTE).length === 2 && r.err.indexOf(NOTE) < r.err.indexOf('done         One'), r);
  r = await run('--flow', 'pricey', '--json');
  check('… with --json on standard error, and in the object', r.err === `silo: ${NOTE}\n` && same(JSON.parse(r.out).warnings, [NOTE]), r);
  r = await run('--flow', 'pricey', '--stream');
  check('… and with --stream as a line of it', r.out.split('\n').some((l) => l.includes('"warn":true') && JSON.parse(l).text === NOTE), r.out);
  settings(costly);
  r = await run('--flow', 'pricey', '--json');
  check('with a price nothing is said', JSON.parse(r.out).warnings === undefined && !/cannot hold/.test(r.err), r);
  // In a space each printed command says so: in a terminal of no space the run is not there
  await paste('bash', 'silo space new acme');
  const there = path.join(config, 'spaces', 'acme');
  write(path.join(there, 'settings.json'), fs.readFileSync(path.join(config, 'settings.json'), 'utf8'));
  write(path.join(there, 'flows', 'pricey.md'), fs.readFileSync(path.join(config, 'flows', 'pricey.md'), 'utf8'));
  write(path.join(there, 'flows', 'signed.md'), '---\nname: signed\n---\n## Sign\n- person: legal\nIs it right?');
  r = await paste('bash', 'silo --space acme run --flow pricey');
  x = await paste('bash', toGoOn(r));
  check('in a space the printed command has the space in it, and works outside it', /^silo --space acme run --resume /.test(toGoOn(r)) && x.code === 0 && x.out === 'two\n', [r, x]);
  r = await paste('bash', 'silo run --flow signed', { SILO_SPACE: 'acme' });
  x = await paste('bash', toGoOn(r));
  check('… as at a signature', r.code === 4 && (r.err.match(/silo --space acme run --resume/g) ?? []).length === 2 && x.code === 0, [r, x]);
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

  // ---------- A step that could not do some of its entries ----------
  script.Rules = ({ text }) => (/C-017/.test(text) ? stuck('The appendix with the prices is missing.') : gives('Fine.'));
  mine('contracts', '## List\n- gives: list of name\nList them.\n\n## Rules\n- each: contract in List, at most 5\n- gets: List\nRead it.');
  script.List = gives([{ name: 'C-016' }, { name: 'C-017' }]);
  r = await run('--flow', 'contracts');
  check('what is stuck is asked once, with the entry it is about and why', r.code === 4 && r.err.split('"Rules" could not be done.').length === 2 && /\n {2}Rules: C-017: The appendix with the prices is missing\.\n/.test(r.err), r);

  // ---------- The app and the command keep apart ----------
  check("the app's own runs are elsewhere", !fs.existsSync(path.join(data, 'flows')));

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
});
