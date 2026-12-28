// Going on with a changed flow on the command line (silo run --flow … --keep, src/main/flows/reuse.ts): what is said
// before it starts, where its answers and sessions come from, and when it does not go. What is kept and why is in
// test/flows-go-on.js.
// Run: npm run build && node test/flows-run-go-on.js
const fs = require('node:fs');
const path = require('node:path');
const { tmp, data, env, write, start, run, mine, suite } = require('./support/flow-cli.js');
const { gives } = require('./support/flow-app.js');
const { check, same, waitFor } = require('./support/check.js');

const runs = path.join(data, 'runs', 'flows');
const journal = (id) => fs.readFileSync(path.join(runs, id, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const json = async (...args) => JSON.parse((await run(...args, '--json')).out);

suite(async ({ script }) => {
  const TOP = 'asks:\n  claim: Which claim?\n';
  const LIST = '## List\n- gives: list of id\nOf {claim}.\n\n';
  const READ = '## Read\n- each: page in List, at most 9\nRead {page}.\n\n';
  const SIGN = '## Sign\n- person: you\n- gets: Read\nRight?\n\n';
  const made = [];
  script.List = () => (made.push('List'), gives([{ id: 'P-1' }, { id: 'P-2' }]));
  script.Read = ({ entry }) => (made.push(`Read ${entry}`), gives(`page ${entry} is read`));
  script.Sum = () => (made.push('Sum'), gives('It comes to 40.'));
  mine('claim', LIST + READ + SIGN, TOP);
  const one = await json('--flow', 'claim', '--answer', 'claim=C-7');
  check('a run waits for a signature', one.state === 'waiting' && same(made.splice(0).sort(), ['List', 'Read 1', 'Read 2']), one);

  let r = await run('--resume', one.run);
  check('with its flow as it was, nothing is said of it', r.code === 4 && !/has changed/.test(r.err), r.err);
  mine('claim', `${LIST + READ + SIGN}## Sum\n- gets: Read\nAdd them up.`, TOP);
  r = await run('--resume', one.run);
  check('its flow has changed since: the command that goes on with it as it is now is there to paste', r.code === 4 && r.err.includes(`The flow has changed since. To go on with it as it is now, and keep what did not change: `) && r.err.includes(`run --flow claim --keep ${one.run}`), r.err);

  r = await run('--flow', 'claim', '--keep', one.run);
  const at = (text) => r.err.indexOf(text);
  check('what is kept is said by name before it starts, and what is not', r.code === 4 && r.err.includes(`Kept from the run ${one.run}: List, Read`) && r.err.includes('Done anew: Sum (Sum: it is new)') && r.err.includes('The run before ends with that.') && at('Kept from') < at('waits'), r.err);
  check('it stands where that one stood, and no agent did anything', !made.length && r.out.includes('page 1 is read') && r.out.includes('page 2 is read'), [made, r.out]);
  const two = fs.readdirSync(runs).filter((n) => n !== one.run && fs.existsSync(path.join(runs, n, 'journal.jsonl')))[0];
  check('the answer is that of the run before', journal(two)[0].answers.claim === 'C-7' && journal(two)[0].after.run === one.run);
  const kept = journal(two).filter((f) => f.t === 'kept').flatMap((f) => f.units.map((u) => u.session));
  check('the sessions that did it are its own now', kept.length === 3 && kept.every((s) => fs.existsSync(path.join(runs, two, 'sessions', `${s}.json`))), kept);
  check('the one before has ended and names it', same(journal(one.run).slice(-2).map((f) => [f.t, f.run]), [['stop', undefined], ['next', two]]));
  r = await run('--resume', one.run, '--approve');
  check('it cannot be signed any more', r.code === 2 && /is over \(stopped\)/.test(r.err), r.err);
  fs.rmSync(path.join(runs, one.run), { recursive: true });
  const three = await json('--resume', two, '--approve');
  check('and it goes on to its end, with the one before deleted', three.ok && three.result === 'It comes to 40.' && same(made.splice(0), ['Sum']), three);

  // ---------- One that is over; `last`; another answer ----------
  mine('claim', `${LIST + READ + SIGN}## Sum\n- gets: Read\nAdd them up, in euros.`, TOP);
  r = await run('--resume', two, '--approve');
  check('a run that is over says how to go on from it', r.code === 2 && r.err.includes(`run --flow claim --keep ${two}`), r.err);
  mine('other', '## Sum\nDo.');
  await run('--flow', 'other');
  made.length = 0;
  r = await run('--flow', 'claim', '--keep', 'last');
  check('"last" is the last one of that flow, over or not', r.code === 4 && r.err.includes(`Kept from the run ${two}: List, Read`) && r.err.includes('Asked again, as a signature is never kept: "Sign"') && !/ends with that/.test(r.err) && !made.length, r.err);
  check('whoever signs sees that they did before', /signed this in the run before, .*\. It is asked again, since the flow has changed\.\n/.test(r.err), r.err);
  const record = path.join(tmp, 'record.md');
  await run('--resume', 'last', '--approve', '--record', record);
  check('the record says who had signed before, and that it does not count', /Signed in the run before too, by .*, 20\d\d-.*, which does not count here/.test(fs.readFileSync(record, 'utf8')), fs.readFileSync(record, 'utf8'));
  made.length = 0;
  r = await run('--flow', 'claim', '--keep', 'last', '--answer', 'claim=C-8');
  check('another answer: what has it in its text is done anew, and all after it', r.err.includes('Nothing is kept from the run ') && r.err.includes('(List: an answer in its text is another)') && same(made.sort(), ['List', 'Read 1', 'Read 2']), [r.err, made]);
  const none = await json('--flow', 'claim', '--answer', 'claim=C-7');
  made.length = 0;
  // Its files are looked at from the place the command works in
  const moved = write(path.join(tmp, 'elsewhere', 'claim.md'), fs.readFileSync(path.join(tmp, 'config', 'flows', 'claim.md'), 'utf8').replace('euros', 'dollars'));
  r = await run('--flow', moved, '--keep', none.run, '--yes');
  check('a flow that is named by its file keeps it as well', r.code === 4 && r.err.includes(`Kept from the run ${none.run}: List, Read`) && !made.length, r.err);

  // ---------- When it does not go ----------
  const no = async (...args) => ((x) => [x.code, x.err])(await run(...args));
  let [code, err] = await no('--flow', 'claim', '--keep', '20200101-000000-000000', '--answer', 'claim=C-7');
  check('a run nobody knows', code === 1 && err.includes('There is no run 20200101-000000-000000 to go on from.'), [code, err]);
  [code, err] = await no('--flow', 'other', '--keep', none.run);
  check('one of another flow', code === 1 && err.includes(`The run ${none.run} is one of "claim", not of "other".`), [code, err]);
  [code, err] = await no('--resume', none.run, '--keep', 'last');
  check('--keep starts a run', code === 2 && err.includes('silo run --flow <name> --keep <run>'), [code, err]);
  [code, err] = await no('--flow', 'claim', '--keep', 'last', '--each', 'claim=*.pdf');
  check('and one', code === 2 && err.includes('--keep goes on from one run'), [code, err]);
  const waits = await json('--flow', 'claim', '--answer', 'claim=C-7');
  env.SILO_AGENT_SESSION = 'an-agent';
  [code, err] = await no('--flow', 'claim', '--keep', waits.run);
  check('an agent ends no run that waits for a person', code === 2 && err.includes('A person ends a run: run this in a terminal of your own.') && !journal(waits.run).some((f) => f.t === 'stop'), [code, err]);
  delete env.SILO_AGENT_SESSION;
  const before = fs.readdirSync(runs).length;
  script.Sum = { ...gives('slow'), delayMs: 4000 };
  const busy = start(['--flow', 'other']);
  await waitFor(() => /Sum/.test(busy.err), 20000, 'it works');
  const name = /(\d{8}-\d{6}-[0-9a-f]{6})/.exec(busy.err)[1];
  [code, err] = await no('--flow', 'other', '--keep', name);
  check('one another command works on', code === 1 && /Another command \(process \d+\) works on this run already/.test(err) && fs.readdirSync(runs).length === before + 1, [code, err]);
  await busy.ended;
  check('and that one goes on to its end', journal(name).at(-1).t === 'end', journal(name).at(-1));
});
