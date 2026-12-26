// What several runs of `silo run --flow` in one folder know of each other, and they and the app (src/main/flows/
// elsewhere.ts): what another one wrote stands apart by name and asks nobody again. What a step started itself, what a
// program wrote, and whatever cannot be proved is signed for. In one process: test/flows-apart.js.
// Run: npm run build && node test/flows-run-apart.js
const fs = require('node:fs');
const path = require('node:path');
const { cwd, data, run, mine, env, runName, silo, suite } = require('./support/flow-cli.js');
const { flowApp, call, gives } = require('./support/flow-app.js');
const { check, same } = require('./support/check.js');

const CLAIM = '## Draft\n- may: change files\nWrite the letter of {claim}.\n\n## Sign\n- person: you\nSend the letter of {claim}?\n\n## Result\n- may: change files\nAdd a row for {claim}.';
const ASKS = 'asks:\n  claim: Which claim?\n';
const dirOf = (id) => path.join(data, 'runs', 'flows', id);
const facts = (id) => fs.readFileSync(path.join(dirOf(id), 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const asks = (id) => facts(id).filter((e) => e.t === 'ask');
const sheet = path.join(cwd, 'results.csv');

suite(async ({ script }) => {
  mine('claim', CLAIM, ASKS);
  fs.writeFileSync(sheet, 'claim,paid\n');
  /** Which call of its session this is */
  const nth = (x) => x.messages.filter((m) => m.role === 'tool').length + 1;
  const row = (name) => (n) => (n === 1 ? call('read_file', { path: 'results.csv' }) : n === 2 ? call('write_file', { path: 'results.csv', content: `${fs.readFileSync(sheet, 'utf8')}${name},yes\n` }) : gives('A row.'));
  const claims = {};
  const claimOf = (text) => /(?:letter of|row for) (\d+)/.exec(text)?.[1];
  script.Draft = ({ text, ...x }) => (nth(x) === 1 ? call('write_file', { path: `letter-${claimOf(text)}.md`, content: 'Dear customer' }) : gives(`The letter of ${claimOf(text)}.`));
  script.Result = (x) => row(claimOf(x.text))(nth(x));
  const go = async (claim, ...more) => (claims[claim] = runName(await run('--flow', 'claim', '--answer', `claim=${claim}`, '--mode', 'bypass', ...more)));

  // ---------- Three claims, one sheet ----------
  for (const c of ['1042', '1043', '1044']) await go(c);
  check('three runs wait side by side', Object.values(claims).every((id) => id && asks(id).length === 1), claims);
  const signed = [];
  for (const c of ['1042', '1043', '1044']) signed.push(await run('--resume', claims[c], '--approve'));
  check('each is signed once, though the others wrote into the folder meanwhile', same(signed.map((r) => r.code), [0, 0, 0]) && Object.values(claims).every((id) => asks(id).length === 1), signed.map((r) => [r.code, r.err]));
  check('and all three rows are there', fs.readFileSync(sheet, 'utf8') === 'claim,paid\n1042,yes\n1043,yes\n1044,yes\n', fs.readFileSync(sheet, 'utf8'));
  const last = facts(claims['1044']).find((e) => e.t === 'signed');
  check('what stood apart is in the journal, by name', same(last.others, [{ by: 'claim · 1042 and claim · 1043', files: ['results.csv'] }]), last.others);

  // ---------- In doubt it is signed for ----------
  await go('1050');
  fs.appendFileSync(sheet, 'by hand\n');
  let r = await run('--resume', claims['1050'], '--approve');
  check('a line that somebody typed is asked about again', r.code === 4 && /results\.csv changed/.test(r.err), r.err);
  await go('1051');
  r = await run('--resume', claims['1051'], '--approve');
  fs.appendFileSync(sheet, 'by hand\n');
  r = await run('--resume', claims['1050'], '--approve');
  check('and so is one on top of what another run wrote', r.code === 4 && /results\.csv changed/.test(r.err), r.err);

  // ---------- A run that this one started ----------
  mine('inner', '## Write\n- may: change files\nWrite it.');
  mine('outer', '## Work\n- may: run commands\nWork.\n\n## Sign\n- person: you\nGood?');
  script.Write = (x) => (nth(x) === 1 ? call('write_file', { path: 'inner.md', content: 'from within' }) : gives('Written.'));
  script.Work = (x) => (nth(x) === 1 ? call('bash', { command: `'${process.execPath}' '${silo}' run --flow inner --mode bypass`, description: 'Start it' }) : gives('Worked.'));
  r = await run('--flow', 'outer', '--mode', 'bypass', '--json');
  const outer = JSON.parse(r.out);
  check('what a step started with a command is its own work: it is signed for', outer.waits?.files?.includes('inner.md') && !outer.waits.others, outer.waits);
  r = await run('--flow', 'claim', '--answer', 'claim=1060', '--mode', 'bypass');
  const other = runName(r);
  r = await run('--flow', 'outer', '--mode', 'bypass');
  r = await run('--resume', other, '--approve');
  check('of another run, one that an agent started stands apart like the rest', r.code === 0, r.err);

  // ---------- The app and the command line ----------
  const t = await flowApp('flows-run-apart');
  t.open();
  const before = env.SILO_HARNESS_USER_DATA;
  env.SILO_HARNESS_USER_DATA = path.join(t.tmp, 'data');
  Object.assign(t.script, { Draft: script.Draft, Result: script.Result });
  const text = `---\nname: letters\ndescription: x\n${ASKS}---\n${CLAIM}`;
  const inApp = await t.start('letters', text, { claim: '2001' }, { cwd });
  await t.until(inApp, 'waiting');
  r = await run('--flow', 'claim', '--answer', 'claim=2002', '--mode', 'bypass');
  const byHand = runName(r);
  r = await run('--resume', byHand, '--approve');
  check('a command signs past what the app’s run wrote before it began', r.code === 0, r.err);
  check('the app’s run is signed once, past what the command wrote', (await t.sign(inApp, true)).ok === true && (await t.until(inApp, 'done', 'waiting')).state === 'done', t.run(inApp).signoff);
  const others = t.journal(inApp).find((e) => e.t === 'signed').others ?? [];
  check('… which stands apart by its name', others.some((o) => o.by === 'claim · 2002' && o.files.includes('results.csv')), others);
  // The other way round: the command waits, and the app writes
  r = await run('--flow', 'claim', '--answer', 'claim=2003', '--mode', 'bypass');
  const waits = runName(r);
  const second = await t.start('letters', text, { claim: '2004' }, { cwd });
  await t.until(second, 'waiting');
  await t.sign(second, true);
  await t.until(second, 'done');
  r = await run('--resume', waits, '--approve', '--json');
  const said = fs.readFileSync(path.join(t.tmp, 'data', 'runs', 'flows', waits, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.t === 'signed');
  check('and a command that waited is signed once, past what the app wrote', r.code === 0 && said.others.some((o) => o.by === 'letters · 2004' && o.files.includes('results.csv')), [r.err, r.out.slice(0, 600), said]);
  env.SILO_HARNESS_USER_DATA = before;
  await t.end();
});
