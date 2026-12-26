// Signing what a flow waits with from the phone page: the real server of the remote over a real run. What the page is
// sent, that an old page cannot approve a newer text, and what the run and its record say of it.
// Run: npm run build && node test/flows-phone.js
const fs = require('node:fs');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { flowApp, gives, refuses, stuck, dist } = require('./support/flow-app.js');
const { check, done, same, eventually } = require('./support/check.js');
const { setupRemote } = dist('remote/setup.js');
const { MAX_SIGN } = dist('remote/sanitize.js');
const { readRecord } = dist('flows/record-file.js');
const { noteChange } = dist('sessions/index.js');
const { recordText } = dist('flows/record-text.js');

/** The page's event stream: each list of waiting flows it was sent */
function lists(base) {
  const got = [];
  const req = http.get(`${base}api/events`, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (c) => {
      buf += c;
      for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
        const m = /^event: flows\ndata: (.*)$/.exec(buf.slice(0, i));
        if (m) got.push(JSON.parse(m[1]));
      }
    });
  });
  return { got, close: () => req.destroy() };
}

(async () => {
  const t = await flowApp('flows-phone');
  t.open();
  setupRemote(t.app);
  const { urls } = await t.rpc('remote.start');
  const base = urls[0];
  const get = async (route) => {
    const r = await fetch(`${base}api/${route}`);
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  };
  const post = async (body, route = 'sign') => {
    const r = await fetch(`${base}api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-silo-harness-remote': '1' }, body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  };
  const phone = lists(base);
  check('the page is told at once that nothing waits', await eventually(() => same(phone.got, [[]])), phone.got);

  // ---------- To sign, and an old page ----------
  t.script.Write = ({ n }) => gives(n === 1 ? '# Week 52\n\nThree letters sent.' : '# Week 52\n\nFour letters sent.');
  t.script.Send = gives('Sent.');
  const text = '## Write\nWrite.\n\n## Sign-off\n- person: Ada\n- gets: Write\n- if not approved: back to Write\nMay this go out?\n\n## Send\n- gets: Write\nSend it.';
  const run = await t.start('letters', text);
  const at = await t.until(run, 'waiting');
  check('it is in the list of the page, without the text', await eventually(() => same(phone.got.at(-1), [{ run, flow: 'letters', startedAt: at.startedAt, step: 'Sign-off', hash: at.signoff.hash }])), phone.got);
  const first = await get(`signoff?run=${run}`);
  check('the page gets what is to be signed, whole', first.status === 200 && first.person === 'Ada' && first.text === 'May this go out?' && same(first.shows, at.signoff.shows) && first.hash === at.signoff.hash && first.cut === undefined, first);
  check('and nothing of where it is on the Mac', !JSON.stringify([first, phone.got]).includes(t.tmp), first);

  const answer = { run, step: 'Sign-off', hash: first.hash };
  check('to send back takes a note', (await post({ ...answer, approve: false, note: ' ' })).status === 400);
  check('an answer has to say which', (await post(answer)).status === 400 && (await post({ ...answer, approve: 'yes' })).status === 400);
  check('sent back from the phone', (await post({ ...answer, approve: false, note: 'It was four.' })).ok === true);
  check('the list is empty while it is done again', await eventually(() => phone.got.at(-1).length === 0), phone.got);
  const again = await t.until(run, 'waiting');
  check('the step got the note', t.requestsOf('Write').at(-1).payload.messages.some((m) => JSON.stringify(m.content).includes('It was four.')));
  const old = await post({ ...answer, approve: true });
  check('a page that still shows the old text cannot approve the new one', old.status === 409 && /Look at it again/.test(old.error) && t.run(run).state === 'waiting' && again.signoff.hash !== first.hash, old);
  const second = await get(`signoff?run=${run}`);
  check('approved with what is shown now', second.shows[0].markdown.includes('Four') && (await post({ ...answer, hash: second.hash, approve: true })).ok === true);
  await t.until(run, 'done');
  const late = await post({ ...answer, hash: second.hash, approve: true });
  check('a second answer comes too late, in words', late.status === 404 && /Nothing waits for you here/.test(late.error) && (await get(`signoff?run=${run}`)).status === 404, late);
  const record = readRecord(path.join(t.tmp, 'data', 'flows', run));
  const written = recordText(record);
  check('the record says that it came from the phone, and what that proves', record.signatures.length === 2 && record.signatures.every((s) => s.via === 'phone') && /Answer: approved, by .*, on a phone/.test(written) && written.includes('whoever had the link'), record.signatures);

  // A file changes while the page shows it: what was seen is not what would be signed
  const edited = path.join(t.project, 'page.html');
  t.script.Make = ({ n }) => (n === 1 ? { content: '', toolCalls: [{ id: 'w1', name: 'write_file', args: { path: 'page.html', content: 'one' } }] } : gives('Made.'));
  const made = await t.start('page', '## Make\n- may: change files\nMake it.\n\n## Look\n- person: you\nGood?');
  await t.until(made, 'waiting');
  const page = await get(`signoff?run=${made}`);
  check('the changed files are named from the project', same(page.files, ['page.html']), page.files);
  fs.writeFileSync(edited, 'two');
  const moved = await post({ run: made, step: 'Look', hash: page.hash, approve: true });
  const fresh = await get(`signoff?run=${made}`);
  check('a file that changed since is asked about again', moved.status === 409 && /^page\.html changed since/.test(moved.error) && fresh.since === 'page.html changed' && fresh.hash !== page.hash, moved);
  check('and the page is told of the new one', await eventually(() => phone.got.at(-1)?.[0]?.hash === fresh.hash), phone.got.at(-1));
  check('which can be signed', (await post({ run: made, step: 'Look', hash: fresh.hash, approve: true })).ok === true);
  await t.until(made, 'done');

  // What another session wrote since it was asked for: named at once, and nothing to sign for
  const beside = await t.start('beside', '## Look\n- person: you\nGood?');
  await t.until(beside, 'waiting');
  const chat = t.app.store.create({ title: 'Tidy up' });
  await noteChange(chat, null, path.join(t.project, 'tidy.txt'), Buffer.from('x'), t.app.store);
  fs.writeFileSync(path.join(t.project, 'tidy.txt'), 'x');
  const both = await get(`signoff?run=${beside}`);
  check('what another session wrote meanwhile stands apart at the first look, and the signature holds', same(both.others, [{ by: 'Tidy up', files: ['tidy.txt'] }]) && !both.files && (await post({ run: beside, step: 'Look', hash: both.hash, approve: true })).ok === true, both);
  await t.until(beside, 'done');

  // Many of them: the first ones and a number, and the whole list when it is asked for
  const many = await t.start('many', '## Make\n- run: mkdir data; for i in $(seq 1 260); do echo $i > data/$i.txt; done; echo three > page.html\n\n## Look\n- person: you\nGood?');
  await t.until(many, 'waiting');
  const some = await get(`signoff?run=${many}`);
  const all = await get(`changed?run=${many}`);
  check('of a long list the page gets the first ones and how many more, and all of them when it asks', some.files.length === 200 && some.files[0] === 'page.html' && some.more === 61 && some.how['data/1.txt'] === 'new' && all.status === 200 && all.files.length === 261 && same(all.files[0], { name: 'page.html', how: 'changed' }), [some.more, all.files?.slice(0, 2)]);
  await t.runs.stop(many);
  check('… and none when nothing waits any more', (await get(`changed?run=${many}`)).status === 404);

  // ---------- A log that a program keeps writing ----------
  const repo = path.join(t.tmp, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  fs.writeFileSync(path.join(repo, '.gitignore'), '*.log\n');
  const logs = await t.start('logs', '## Make\n- run: echo x > pay.txt; echo x > dev.log\n\n## Look\n- person: you\nGood?', {}, { cwd: repo });
  await t.until(logs, 'waiting');
  fs.appendFileSync(path.join(repo, 'dev.log'), 'more');
  let now = await get(`signoff?run=${logs}`);
  const asked = await post({ run: logs, step: 'Look', hash: now.hash, approve: true });
  now = await get(`signoff?run=${logs}`);
  check('a log that changed meanwhile may be left out on the phone too', asked.status === 409 && now.since === 'dev.log changed' && same(now.mayLeave, ['dev.log']), [asked, now]);
  const never = await post({ run: logs, step: 'Look', hash: now.hash, files: ['pay.txt'] }, 'leave-out');
  check('… and not a file git would add', never.status === 409 && /Git does not ignore pay\.txt/.test(never.error), never);
  const left = await post({ run: logs, step: 'Look', hash: now.hash, files: ['dev.log'] }, 'leave-out');
  now = await get(`signoff?run=${logs}`);
  check('left out, it stands apart', left.ok === true && same(now.out.map((x) => x.name), ['dev.log']) && !now.since && !now.mayLeave && !now.files.includes('dev.log'), [left, now]);
  fs.appendFileSync(path.join(repo, 'dev.log'), 'more');
  const signed = await post({ run: logs, step: 'Look', hash: now.hash, approve: true });
  await t.until(logs, 'done');
  const [kept] = readRecord(path.join(t.tmp, 'data', 'flows', logs)).signatures;
  check('and the rest is signed, with where it was left out in the record', signed.ok === true && kept.answer === 'approved' && kept.leftOut[0].file === 'dev.log' && kept.leftOut[0].via === 'phone', kept);
  check('in a run that waits for nothing there is nothing to leave out', (await post({ run: logs, step: 'Look', hash: now.hash, files: [] }, 'leave-out')).status === 404);

  // ---------- Not a signature: a loop that ran out, a step that is stuck ----------
  t.script.Check = refuses('Too short.');
  const loop = await t.start('loop', '## Write\nWrite.\n\n## Check\n- if not approved: back to Write, at most 1 time\nGood?');
  await t.until(loop, 'stuck');
  const open = await get(`signoff?run=${loop}`);
  check('a loop that ran out can be decided from the phone too', open.why === 'loop' && open.shows[0].markdown.includes('Too short.') && (await post({ run: loop, step: 'Check', hash: open.hash, approve: true })).ok === true, open);
  await t.until(loop, 'done');
  t.script.Ask = ({ n }) => (n === 1 ? stuck('Which year?') : gives('2026.'));
  const ask = await t.start('ask', '## Ask\nFind out.');
  await t.until(ask, 'stuck');
  const which = await get(`signoff?run=${ask}`);
  check('and a step that is stuck gets its answer', which.why === 'stuck' && (await post({ run: ask, step: 'Ask', hash: which.hash, approve: false, note: 'This one.' })).ok === true, which);
  await t.until(ask, 'done');
  let looked = 0;
  t.script.Ask = () => (looked++ ? gives('Found.') : stuck('No page.'));
  const twice = await t.start('ask', '## Ask\nFind out.');
  await t.until(twice, 'stuck');
  check('… or none: it is only tried again', (await post({ run: twice, step: 'Ask', hash: (await get(`signoff?run=${twice}`)).hash, approve: false })).ok === true);
  await t.until(twice, 'done');

  // ---------- Somebody else has to sign ----------
  {
    const id = await t.start('others', '## Sign\n- person: Ada (somebody-else)\nMay this go out?\n\n## Send\nSend it.');
    await t.until(id, 'waiting');
    const s = await get(`signoff?run=${id}`);
    check('the phone says who has to sign: it has the account of the Mac', /^somebody-else has to sign this, as the flow says/.test(s.mayNot ?? ''), s);
    const r = await post({ run: id, step: s.step, hash: s.hash, approve: true });
    check('… and an answer from it signs nothing', r.status === 409 && /somebody-else/.test(r.error) && !t.journal(id).some((e) => e.t === 'signed'), r);
    t.runs.stop(id);
  }

  // ---------- Too long to read on a phone ----------
  const third = Math.ceil(MAX_SIGN / 3) + 5;
  for (const name of ['One', 'Two', 'Three']) t.script[name] = gives(name[0].repeat(third));
  const long = await t.start('long', '## One\nWrite.\n\n## Two\nWrite.\n\n## Three\nWrite.\n\n## Look\n- person: you\n- gets: One, Two, Three\nGood?');
  await t.until(long, 'waiting');
  const part = await get(`signoff?run=${long}`);
  const refused = await post({ run: long, step: 'Look', hash: part.hash, approve: true });
  check('what cannot all be shown is approved on the Mac only', part.cut === true && part.shows[0].markdown.length === third && /more characters on the Mac/.test(part.shows[2].markdown) && refused.status === 409 && /on your Mac/.test(refused.error) && t.run(long).state === 'waiting', refused);
  check('there it can be', (await t.sign(long, true)).ok === true);
  await t.until(long, 'done');

  // ---------- Ended from the phone ----------
  const ends = await t.start('ends', '## Look\n- person: you\nGood?');
  await t.until(ends, 'waiting');
  check('a run that waits can be ended from the phone too', (await post({ run: ends }, 'end-run')).ok === true && t.run(ends).state === 'stopped');
  check('… and none that waits for nobody', (await post({ run: ends }, 'end-run')).status === 404 && (await post({ run: long }, 'end-run')).status === 404);

  check('a run there is not', (await get('signoff?run=../../x')).status === 404 && (await post({ run: 'none', step: 'x', hash: 'x', approve: true })).status === 404);
  const before = await fetch(`${base.replace(/[0-9a-f]{8}\/$/, '00000000/')}api/signoff?run=${run}`);
  check('without the link there is nothing', before.status === 404 && (await before.text()) === '');
  phone.close();
  await t.rpc('remote.stop');
  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
