// What a run is called (src/main/flows/about.ts): the flow's name and what the run was started with, wherever a run is
// named. Run: npm run build && node test/flows-name.js
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, dist, gives } = require('./support/flow-app.js');
const { check, done, eventually, same } = require('./support/check.js');

(async () => {
  // ---------- The few words ----------
  const { aboutOf, titleOf } = dist('flows/about.js');
  const about = (answers, asks = Object.keys(answers)) => aboutOf({ asks: asks.map((name) => ({ name, question: name })) }, answers);
  check('one answer is as it is', about({ claim: '1042' }) === '1042');
  check('more of them in the order the flow asks, not that they were given in', about({ how: 'urgent', claim: '1042' }, ['claim', 'how']) === '1042, urgent');
  check('three at most', about({ a: '1', b: '2', c: '3', d: '4' }) === '1, 2, 3');
  check('one without an answer leaves no hole', about({ a: '', b: '2' }) === '2');
  check('line breaks are none', about({ a: 'Dear all,\n\nplease  look' }) === 'Dear all, please look', about({ a: 'Dear all,\n\nplease  look' }));
  const long = about({ a: 'The letter to the insurance about the water in the cellar' });
  check('a long one is cut', long.length <= 32 && long.startsWith('The letter to the insurance') && long.endsWith('…'), long);
  const file = about({ a: '/Users/ana/Documents/claims/2026/12/letter-1042.docx' });
  check('of a path the end is kept', file.length <= 32 && file.startsWith('…') && file.endsWith('letter-1042.docx'), file);
  check('all of it is a short line', about({ a: 'a'.repeat(40), b: 'b'.repeat(40), c: 'c'.repeat(40) }).length <= 64);
  check('an answer that is a key or a password by its name never is', about({ api_key: 'abc', claim: '7', PASSWORD: 'x', token: 'y' }) === '7' && about({ password: 'x' }) === undefined);
  dist('platform/index.js').remember('abcdefgh-12345678');
  check('nor is a secret the app knows', about({ claim: 'with abcdefgh-12345678' }) === 'with …', about({ claim: 'with abcdefgh-12345678' }));
  check('a flow that asks for nothing has none', aboutOf({ asks: [] }, { today: '2026-12-26' }) === undefined);
  check('a run by its name', titleOf({ name: 'claim', about: '1042' }) === 'claim · 1042' && titleOf({ name: 'claim' }) === 'claim');

  // ---------- Wherever a run is named ----------
  const t = await flowApp('flows-name', { chooseRecord: (name) => (t.asked = path.join(t.tmp, name)) });
  t.open();
  t.flow('claim', '---\nname: claim\ndescription: A claim.\nasks:\n  claim: Which claim?\n---\n## Read\nRead {claim}.\n\n## Boss\n- person: you\nSend the letter?');
  t.script.Read = ({ text }) => gives(`Read ${/\d+/.exec(text.split('\n').at(-1) ?? '')?.[0]}`);
  const ids = [];
  for (const claim of ['1042', '1043', '1044']) {
    ids.push(await t.start('claim', '', { claim }));
    await t.until(ids.at(-1), 'waiting');
  }
  const [run] = ids;
  check('the run, and the list', t.run(run).about === '1042' && same((await t.rpc('flows.runs')).map((r) => r.about).sort(), ['1042', '1043', '1044']), await t.rpc('flows.runs'));
  await eventually(() => t.notices.length === 3);
  check('the notification', t.notices[0]?.body === '"claim · 1042" waits for a signature on "Boss" (you).', t.notices[0]);
  check('the session of a step', t.app.store.get(t.step(run, 'Read').sessions[0].id).title === 'claim · 1042: Read', t.app.store.get(t.step(run, 'Read').sessions[0].id).title);
  const { runLine } = dist('flows/describe.js');
  check('the line of /flow', runLine((await t.rpc('flows.runs')).find((r) => r.id === run)) === `claim · 1042 (${run}): waits for you, at "Boss"`, runLine((await t.rpc('flows.runs')).find((r) => r.id === run)));
  const { remoteWait } = dist('remote/sanitize.js');
  check('the phone', remoteWait(t.run(run), t.run(run).signoff).about === '1042');
  const notes = [];
  t.app.provide('audit', { note: (e) => notes.push(e) });
  await t.sign(run, true);
  await t.until(run, 'done');
  check('the audit line', notes.some((e) => e.event === 'flow.sign' && e.target === 'claim · 1042: Boss'), notes);
  await t.rpc('flows.record', run, 'markdown');
  check('the name of the exported file, and its heading', path.basename(t.asked) === `claim 1042 ${run}.md` && fs.readFileSync(t.asked, 'utf8').startsWith('# claim · 1042: the record of a run'), [t.asked, fs.existsSync(t.asked) && fs.readFileSync(t.asked, 'utf8').split('\n')[0]]);
  t.flow('path', '---\nname: path\ndescription: A path.\nasks:\n  file: Which file?\n---\n## Boss\n- person: you\nIs {file} right?');
  const other = await t.start('path', '', { file: '../a b/c.txt' });
  await t.until(other, 'waiting');
  await t.rpc('flows.record', other, 'json');
  check('an answer makes no path of it', path.basename(t.asked) === `path a-b-c.txt ${other}.json` && JSON.parse(fs.readFileSync(t.asked, 'utf8')).about === '../a b/c.txt', t.asked);

  await t.end();
  done();
})().catch((err) => {
  console.error('CRASHED', err);
  process.exit(1);
});
