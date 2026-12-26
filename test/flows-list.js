// The runs of flows as a whole: silo flow list, the record of every run (silo flow record --all), and what a space that is
// removed says of them (docs/spaces.md, "Removing one"): the work of a customer whose signatures would go with it.
// Run: npm run build && node test/flows-list.js
const fs = require('node:fs');
const path = require('node:path');
const { gives } = require('./support/flow-app.js');
const { tmp, config, data, cwd, env, write, start, run, record, flow, mine, runName, suite } = require('./support/flow-cli.js');
const { check, same } = require('./support/check.js');

const list = (...args) => start(['list', ...args], 'flow').ended;
const json = (r) => JSON.parse(r.out);

suite(async ({ script }) => {
  // (a removed space's folder goes here, not into a Trash)
  env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
  let r = await list();
  check('no flow has run: it says so', r.code === 0 && /No flow has run here yet/.test(r.out), r);
  r = await record('--all', 'none');
  check('… and no folder is made for no record', r.code === 0 && /nothing to write/.test(r.out) && !fs.existsSync(path.join(cwd, 'none')), r);

  const ASKS = 'asks:\n  number: Which claim?\n';
  const SIGN = '## Look\nLook at claim {number}.\n\n## Sign\n- person: legal\n- gets: Look\nRight?\n';
  mine('claim', SIGN, ASKS);
  mine('note', '## Write\nWrite.');
  script.Look = gives('It is covered.');
  script.Write = gives('written');
  const signed = runName(await run('--flow', 'claim', '--answer', 'number=1042'));
  await run('--resume', signed, '--approve');
  const waits = runName(await run('--flow', 'claim', '--answer', 'number=1043'));
  const other = path.join(tmp, 'elsewhere');
  fs.mkdirSync(other);
  const done = runName(await run('--flow', 'note', '--cwd', other));
  // One of the app's own, and one of a command that was killed in the middle of a step
  const app = '20200101-000000-abcdef';
  fs.cpSync(path.join(data, 'runs/flows', signed), path.join(data, 'flows', app), { recursive: true });
  const named = (dir, from, to) => ((f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(from, to)))(path.join(dir, 'journal.jsonl'));
  named(path.join(data, 'flows', app), signed, app);
  const cut = '20200102-000000-abcdef';
  const journal = fs.readFileSync(path.join(data, 'runs/flows', done, 'journal.jsonl'), 'utf8').split('\n');
  write(path.join(data, 'runs/flows', cut, 'journal.jsonl'), `${journal.slice(0, journal.findIndex((l) => l.includes('"t":"begin"')) + 1).join('\n')}\n`);
  named(path.join(data, 'runs/flows', cut), done, cut);
  fs.copyFileSync(path.join(data, 'runs/flows', done, 'flow.md'), path.join(data, 'runs/flows', cut, 'flow.md'));

  r = await list('--json');
  const { runs } = json(r);
  check('silo flow list has every run, newest first, of every folder, of the app and of a command', r.code === 0 && same(runs.map((x) => x.id), [done, waits, signed, cut, app]) && same(runs.map((x) => x.name), ['note', 'claim', 'claim', 'note', 'claim']), r);
  check('… and how each stands; one that was cut off is not at work', same(runs.map((x) => x.state), ['done', 'waiting', 'done', 'paused', 'done']), runs);
  r = await list();
  const lines = r.out.trimEnd().split('\n');
  const line = (id) => lines.find((l) => l.startsWith(id)) ?? '';
  check('… in words, a line for each', lines.length === 6 && /^RUN +FLOW .*BEGAN +STATE +FOLDER/.test(lines[0]) && /claim .*waits for you, at "Sign"/.test(line(waits)) && /note .*\d{4}-\d\d-\d\d \d\d:\d\d +done/.test(line(done)) && line(done).endsWith('elsewhere'), r.out);
  // (what a run is about comes with its answers: flows/about.ts)
  if (fs.existsSync(path.join(__dirname, '../src/main/flows/about.ts'))) check('… with what each is about', /1042/.test(line(signed)) && /1043/.test(line(waits)), r.out);
  const bad = await Promise.all([list('claim'), list('--cwd', cwd), record('--all'), record('--all', 'a', 'b'), record('--all', path.join(cwd, 'x'), '--cwd', cwd)]);
  check('what they do not take is said: exit 2', bad.every((x) => x.code === 2 && x.err.includes('flow')), bad);

  // ---------- The record of every run ----------
  r = await record('--all', 'records');
  const folder = path.join(cwd, 'records');
  const files = fs.readdirSync(folder).sort();
  const read = (id) => fs.readFileSync(path.join(folder, files.find((f) => f.startsWith(id))), 'utf8');
  check('silo flow record --all writes one for each run, by its name and its flow', r.code === 0 && r.out.includes(`Wrote 5 records to ${folder}`) && same(files, [`${app}-claim.md`, `${cut}-note.md`, `${signed}-claim.md`, `${waits}-claim.md`, `${done}-note.md`].sort()), [r, files]);
  check('… as silo flow record has it', read(signed).startsWith('# claim: the record of a run') && /### Sign: approved/.test(read(signed)) && /### Sign: not answered/.test(read(waits)), read(waits).slice(0, 400));
  fs.rmSync(path.join(data, 'runs/flows', cut, 'flow.md'));
  r = await record('--all', 'records2', '--json');
  check('one that cannot be written is named, the others are there, and it ends with 1', r.code === 1 && json(r).written.length === 4 && json(r).failed.length === 1 && json(r).failed[0].run === cut && /flow file/.test(json(r).failed[0].error), r);

  // ---------- A space that is removed ----------
  const silo = (cmd, ...args) => start(args, cmd).ended;
  await silo('space', 'new', 'acme');
  const box = path.join(env.HOME, '.silo-harness/spaces/acme');
  const place = fs.existsSync(box) ? box : path.join(config, 'spaces/acme');
  fs.copyFileSync(path.join(config, 'settings.json'), path.join(place, 'settings.json'));
  write(path.join(place, 'flows/claim.md'), flow('claim', SIGN, ASKS));
  r = await silo('space', 'show', 'acme');
  check('a space in which no flow ran says nothing of flows', r.code === 0 && !/^flows |--all/m.test(r.out), r);
  const mineToo = await start(['--space', 'acme', '--flow', 'claim', '--answer', 'number=7']).ended;
  const inSpace = runName(mineToo);
  await start(['--space', 'acme', '--resume', inSpace, '--approve']).ended;
  await start(['--space', 'acme', '--flow', 'claim', '--answer', 'number=8']).ended;
  r = await silo('space', 'show', 'acme');
  check('silo space show counts its runs of flows, those that wait and those that were signed', /flows +2 runs, 1 of them waiting for a signature, 1 signed/.test(r.out), r);
  check('… and says how to keep their records', r.out.includes('silo --space acme flow record --all acme-flows'), r);
  r = await start(['record', '--all', 'acme-flows', '--space', 'acme'], 'flow').ended;
  check('… which writes those of the space, and no other', r.code === 0 && fs.readdirSync(path.join(cwd, 'acme-flows')).length === 2, r);
  r = await silo('space', 'remove', 'acme');
  check('silo space remove shows the same before it asks', r.code === 1 && /1 of them waiting for a signature/.test(r.out) && /usage totals and runs of flows/.test(r.out), r);
  const receipt = path.join(tmp, 'receipt.json');
  r = await silo('space', 'remove', 'acme', '--yes', '--receipt', receipt);
  const told = fs.existsSync(receipt) ? JSON.parse(fs.readFileSync(receipt, 'utf8')) : {};
  check('… and the receipt has them', r.code === 0 && same(told.flowRuns, { runs: 2, waiting: 1, signed: 1 }) && told.notes.some((n) => /runs of flows went to the Trash .*: 2 runs, 1 of them waiting for a signature, 1 signed\./.test(n)), [r, told]);
});
