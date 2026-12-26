// silo run --flow: a flow without the window, started as a script starts it (test/support/flow-cli.js). Progress and
// answer, exit codes, what does not start, and the consent a flow of a project or of another folder needs. The rest
// is in flows-run-sign.js, flows-run-agent.js and flows-run-stops.js.
// Run: npm run build && node test/flows-run.js
const fs = require('node:fs');
const path = require('node:path');
const { gives, approves, refuses, call, textOf } = require('./support/flow-app.js');
const { tmp, config, data, cwd, env, write, run, flow, mine, suite } = require('./support/flow-cli.js');
const { check, same } = require('./support/check.js');

suite(async ({ state, script }) => {
  let r;
  const stored = JSON.stringify({ schemaVersion: 4, permissionMode: 'bypass', workingDirectory: tmp });
  write(path.join(data, 'config.json'), stored);

  // ---------- From start to end ----------
  mine('notes', '## Write\nWrite about {what}.\n\n## Check\n- gets: Write\n- if not approved: back to Write, at most 2 times\nGood?', 'asks:\n  what: What about?\n');
  script.Write = ({ n }) => gives(`Notes, version ${n}.`);
  script.Check = ({ messages }) => (JSON.stringify(messages).includes('version 2') ? approves() : refuses('Too short.'));
  r = await run('--flow', 'notes', '--answer', 'what=a=b');
  check('it runs to its end: exit 0, and the approved work is all of standard output, not what the check said of it', r.code === 0 && r.out === 'Notes, version 2.\n', r);
  check('each step is a line on standard error as it goes', /notes · a=b, mock-model \(Acme\), ask mode, /.test(r.err) && /begins +Write\n[\s\S]*done +Write[\s\S]*begins +Check[\s\S]*begins +Write, round 2[\s\S]*done +Check, round 2/.test(r.err) && /Done in .* of work: .* tokens/.test(r.err), r.err);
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
  check('a command nobody is there to allow is refused, with the rule that would: a person decides, exit 4', r.code === 4 && r.err.includes('did not run') && /--allow 'Bash\([^']+\)'/.test(r.err) && !fs.existsSync(path.join(cwd, 'ran.txt')), r);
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

  // ---------- What a step may do holds here too ----------
  mine('look', '## Look\nDo.');
  const said = [];
  script.Look = ({ n, messages }) => {
    if (messages.at(-1).role === 'tool') said.push(textOf(messages.at(-1)));
    return n === 1 ? call('bash', { command: 'touch no.txt' }) : gives('ok');
  };
  r = await run('--flow', 'look', '--mode', 'bypass');
  check('a step that looks changes nothing, --mode bypass or not', r.code === 0 && !fs.existsSync(path.join(cwd, 'no.txt')) && /only looks/.test(said[0]), said);
});
