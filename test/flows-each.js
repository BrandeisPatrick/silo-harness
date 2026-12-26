// Several runs of a flow at once in the app (src/main/flows/runs.ts startEach, tell.ts): one card, a run of its own for each,
// and one message for all of them. And the runs of `silo run --flow` that wait for somebody: they stand in the app too, and
// whoever answers them there makes them runs of the app (src/main/flows/taken.ts). The command line's side of several at
// once: test/flows-run-each.js.
// Run: npm run build && node test/flows-each.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, call, gives, textOf, projectDir, dist } = require('./support/flow-app.js');
const { check, done, eventually, same, sleep, waitFor } = require('./support/check.js');

const CLAIM = '---\nname: claim\ndescription: Decides a claim.\nlimits: $2, 30 min\nasks:\n  claim: Which claim?\n  tone: How? (plain)\n---\n## Decide\nDecide {claim}.\n\n## Sign\n- person: you\nPay {claim}?\n\n## Pay\nPay {claim}.';
const numberIn = (text) => /(?:Decide|Pay) (\d+)/.exec(text)?.[1];
const claims = (n, from = 1042) => Array.from({ length: n }, (_, i) => ({ claim: String(from + i) }));

(async () => {
  const t = (await flowApp('flows-each')).open();
  const { script, state } = t;
  t.flow('claim', CLAIM);
  script.Decide = ({ text }) => gives(`Pay ${numberIn(text)}.`);
  script.Pay = ({ text }) => gives(`Paid ${numberIn(text)}.`);
  const front = t.app.runtime.foregroundId();
  const startEach = (each, ...more) => t.rpc('flows.startEach', front, 'claim', each, ...more);
  const runs = () => t.rpc('flows.runs');

  // ---------- From the window ----------
  {
    const wrong = await startEach([{ claim: '1' }, { claim: ' ' }, { claim: '3' }]);
    const strange = await startEach([{ claim: '1' }, { claims: '2' }]);
    const twice = await startEach([{ claim: '1' }, { claim: '2' }, { claim: ' 1 ' }]);
    check('one answer that is not right stops all of them, and is named', !wrong.ok && /^Number 2 of 3: .*Which claim\?/.test(wrong.error) && /^Number 2 of 2: "claim" does not ask for "claims"/.test(strange.error) && /^Number 1 and number 3 are the same: 1, plain/.test(twice.error), [wrong, strange, twice]);
    check('none, or more than 200, are none', !(await startEach([])).ok && /201 runs, and 200 at once/.test((await startEach(claims(201))).error) && !(await runs()).length);
    const r = await startEach(claims(6));
    check('six are started, in the order of the list', r.ok && r.runs.length === 6 && same([...r.runs].sort(), r.runs), r);
    for (const id of r.runs) await t.until(id, 'waiting');
    const first = r.runs.map((id) => t.journal(id)[0]);
    check('each is a run of its own, that knows it was started with the others', same(first.map((f) => [f.answers.claim, f.batch.nr, f.batch.of]), claims(6).map((c, i) => [c.claim, i + 1, 6])) && new Set(first.map((f) => f.batch.id)).size === 1, first[0]);
    check('… which the lists say too', (await runs()).filter((x) => x.batch?.id === first[0].batch.id).length === 6 && t.run(r.runs[3]).batch.nr === 4);
    await sleep(80);
    check('one notification, when the last of them stands still', t.notices.length === 1 && t.notices[0].title === 'Runs of a flow need you' && /6 runs wait for a signature/.test(t.notices[0].body), t.notices);
    await t.sign(r.runs[0], true);
    await t.until(r.runs[0], 'done');
    await sleep(80);
    check('that one is done which was signed a moment ago is no news', t.notices.length === 1, t.notices);
    check('one of them goes on alone', t.journal(r.runs[0]).some((f) => f.t === 'signed') && r.runs.slice(1).every((id) => t.run(id).state === 'waiting'));
    const one = await startEach(claims(1, 1090));
    await t.until(one.runs[0], 'waiting');
    check('one alone is no batch', one.ok && !t.journal(one.runs[0])[0].batch);
    for (const id of r.runs.slice(2)) await t.rpc('flows.stop', id);
    await t.sign(r.runs[1], true);
    await t.until(r.runs[1], 'done');
    await sleep(80);
    check('and one more when all are over', same(t.notices.slice(1).map((n) => [n.title, n.body]), [['A flow needs you', t.notices[1]?.body], ['The runs of a flow are done', '"claim", 6 runs: 2 are done, 4 are stopped.']]), t.notices);
    await t.rpc('flows.stop', one.runs[0]);
  }

  // ---------- From the agent ----------
  const session = t.app.runtime.create({ cwd: t.project }).id;
  const cards = () => t.events.filter((e) => e.sid === session && e.type === 'approval_request');
  const heard = () => t.app.store.get(session).messages.filter((m) => m.role === 'user' && /^\[Flow "claim", run/.test(textOf(m))).map(textOf);
  const say = async (...replies) => {
    const from = t.events.length;
    for (const r of replies) state.replies.first({ when: (p) => !JSON.stringify(p.messages.at(-1)).includes('[Flow'), ...r });
    t.app.runtime.send(session, 'Go.');
    await waitFor(() => t.events.slice(from).some((e) => e.sid === session && e.type === 'run_end' && !e.continued), 15000, 'the turn');
    return t.app.store.get(session).messages.filter((m) => m.role === 'tool').map(textOf).at(-1);
  };
  let batch;
  {
    t.app.updateConfig({ permissionMode: 'ask', toolSet: 'all' });
    t.app.runtime.setMode?.(session, 'ask');
    const bad = await say({ content: 'ok' }, call('flow_start', { name: 'claim', each: ['1042'] }));
    const empty = await say({ content: 'ok' }, call('flow_start', { name: 'claim', each: [{ claim: '1' }, {}] }));
    check('a list that is not right starts nothing, and nobody is asked', /each\[0\] must be an object/.test(bad) && /^Not started: Number 2 of 2/.test(empty) && !cards().length, [bad, empty]);
    const before = t.notices.length;
    let slow = true;
    script.Decide = ({ text }) => gives(`Pay ${numberIn(text)}.`, slow && numberIn(text) === '1202' ? { delayMs: 400 } : {});
    const start = say({ content: 'started' }, call('flow_start', { name: 'claim', answers: { tone: 'kind' }, each: claims(4, 1200) }));
    const card = await waitFor(() => cards()[0], 5000, 'the card');
    check('one card for all of them: each by its answers, the steps once, and what they may cost together', /4 runs/.test(card.detail) && /tone: kind\n1\. claim: 1200\n2\. claim: 1201\n3\. claim: 1202\n4\. claim: 1203\nEach is a run of its own, with its own signatures and limits: \$8 at most for all 4\./.test(card.detail) && (card.detail.match(/1\. Decide/g) ?? []).length === 1, card.detail);
    t.app.runtime.respondApproval(card.id, true);
    const said = await start;
    check('the agent hears that there is one message for all', /^Started 4 runs of the flow "claim"\./.test(said) && /one message for all of them/.test(said), said);
    slow = false;
    batch = (await runs()).filter((r) => r.sessionId === session && r.batch?.of === 4).reverse();
    for (const r of batch) await t.until(r.id, 'waiting');
    await waitFor(() => heard().length && !t.app.runtime.isRunning(session), 8000, 'the message');
    await sleep(150);
    check('one message when the last of them stands still, not four', heard().length === 1 && /^\[Flow "claim", run [\w-]+ and 3 more\] 4 runs wait for a signature\.\n/.test(heard()[0]) && batch.every((r) => heard()[0].includes(`claim · ${1199 + r.batch.nr}, kind (${r.id}): `) || heard()[0].includes(`(${r.id}): `)), heard());
    check('and one notification', t.notices.length === before + 1, t.notices.slice(before));
    check('each has heard of it, as its journal says', batch.every((r) => t.journal(r.id).filter((f) => f.t === 'told').length === 1));
    await t.sign(batch[1].id, true);
    await t.until(batch[1].id, 'done');
    await sleep(120);
    check('what comes after a signature is not told again', heard().length === 1, heard().length);
    const { unframe } = require(path.join(projectDir, 'dist/renderer/transcript/origin.js'));
    const shown = unframe('flow', heard()[0]);
    check('the chat shows it as news of the runs, in a line', shown.note === '4 runs wait for a signature' && shown.sender === 'claim' && shown.run === batch[0].id, shown);
  }

  // ---------- Some done, some not, and the app closed on the way ----------
  {
    const other = t.app.runtime.create({ cwd: t.project }).id;
    t.app.updateConfig({ permissionMode: 'bypass' });
    t.app.runtime.setMode?.(other, 'bypass');
    t.flow('sort', '---\nname: sort\ndescription: Sorts.\nasks:\n  it: What?\n---\n## Sort\nSort {it}.');
    script.Sort = ({ text }) => (/Sort red/.test(text) ? { content: '', toolCalls: [{ id: 's1', name: 'finish_step', args: { outcome: 'stuck', why: 'No red here.' } }] } : /Sort blue/.test(text) ? gives('Blue.', { delayMs: 60000 }) : gives('Green, sorted.'));
    state.replies.first({ content: 'Hello.' });
    t.app.runtime.send(other, 'Go.');
    await waitFor(() => t.app.store.get(other).messages.length > 1 && !t.app.runtime.isRunning(other), 5000, 'its turn');
    const r = await t.flows.startEach(t.flows.find(t.project, 'sort'), { cwd: t.project, sessionId: other, tell: true }, [{ it: 'red' }, { it: 'green' }, { it: 'blue' }]);
    await t.until(r.runs[0], 'stuck');
    await t.until(r.runs[1], 'done');
    await sleep(80);
    const to = () => t.app.store.get(other).messages.filter((m) => m.role === 'user').map(textOf).filter((x) => x.startsWith('[Flow'));
    check('while one is at work nothing is said', !to().length, to());
    await t.quit();
    script.Sort = gives('Blue, sorted.');
    t.open();
    await t.until(r.runs[2], 'done');
    await waitFor(() => to().length, 8000, 'the message');
    await sleep(120);
    check('after a restart: one message still, of those that were over before too', to().length === 1 && /3 runs: 1 needs a decision, 2 are done\./.test(to()[0]) && r.runs.every((id) => to()[0].includes(id)), to());
    const last = t.app.store.get(other).messages.find((m) => m.role === 'user' && textOf(m).startsWith('[Flow'));
    check('with the results of those that are done as material', /Green, sorted\./.test(JSON.stringify(last)) && /Blue, sorted\./.test(JSON.stringify(last)), JSON.stringify(last).slice(0, 300));
  }

  // ---------- Runs of the command line that wait ----------
  const data = path.join(t.tmp, 'data');
  const theirs = path.join(data, 'runs', 'flows');
  fs.writeFileSync(path.join(t.home, 'settings.json'), JSON.stringify({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${t.port}/v1`, apiKey: 'k', model: 'mock' }, prices: { mock: { input: 1, output: 1 } } }));
  const env = { ...process.env, SILO_HARNESS_CONFIG_DIR: t.home, SILO_HARNESS_USER_DATA: data, HOME: path.join(t.tmp, 'home') };
  const command = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), 'run', ...args], { cwd: t.project, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const r = { out: '', err: '' };
      child.stdout.on('data', (d) => (r.out += d));
      child.stderr.on('data', (d) => (r.err += d));
      child.on('close', (code) => resolve({ ...r, code, run: /(\d{8}-\d{6}-[0-9a-f]{6})/.exec(r.err)?.[1] }));
    });
  const listed = async (id) => (await runs()).find((r) => r.id === id);
  t.flow('letter', '---\nname: letter\ndescription: A letter.\nasks:\n  to: To whom?\n---\n## Write\n- may: change files\nWrite to {to}.\n\n## Sign\n- person: you\n- if not approved: back to Write\nSend it to {to}?\n\n## Send\nSend it to {to}.');
  const nth = (x) => x.messages.filter((m) => m.role === 'tool').length + 1;
  const to = (text) => /to (\w+)/.exec(text)?.[1];
  script.Write = (x) => (nth(x) === 1 ? call('write_file', { path: `to-${to(x.text)}.md`, content: `Dear ${to(x.text)}` }) : gives(`Wrote to ${to(x.text)}.`));
  script.Send = (x) => gives(`Sent to ${to(x.text)}.`);
  const letter = (name, ...more) => command('--flow', 'letter', '--answer', `to=${name}`, '--mode', 'bypass', ...more);
  {
    const changed = t.pushes.filter((p) => p.channel === 'flows:changed').length;
    const service = t.app.service('flows');
    const heard = [];
    service.onCommandRuns(() => heard.push(service.waiting().map((x) => x.id)));
    const r = await letter('Ann');
    const { run: id } = r;
    check('a command stops at the signature', r.code === 4 && !!id, r.err);
    const asked = JSON.parse(fs.readFileSync(path.join(theirs, id, 'journal.jsonl'), 'utf8').trim().split('\n').at(-1));
    await eventually(() => t.pushes.filter((p) => p.channel === 'flows:changed').length > changed);
    const one = await listed(id);
    check('the app lists it by itself, as a run of the command line', one?.command === true && one.state === 'waiting' && t.pushes.filter((p) => p.channel === 'flows:changed').length > changed, one);
    check('the phone hears of it too, and what waits has it by then', heard.length >= 1 && heard.at(-1).includes(id), heard);
    const beside = await t.rpc('flows.waiting', front);
    check('it is among those of this project that wait', beside.some((x) => x.id === id));
    const run = await t.rpc('flows.run', id);
    check('what it shows is what the command showed, bound to the same hash', run.signoff.hash === asked.hash && run.signoff.files.includes('to-Ann.md') && same((await t.rpc('flows.changed', id)).map((f) => f.name), ['to-Ann.md']), run.signoff);
    check('looking takes nothing over: it is the command’s still', fs.existsSync(path.join(theirs, id)) && !fs.existsSync(path.join(data, 'flows', id)) && run.steps.every((s) => !s.sessions.length));
    const no = await t.rpc('flows.sign', id, { step: 'Sign', hash: 'f'.repeat(64), approve: true });
    check('another hash signs nothing, and leaves it where it is', !no.ok && /not what waits/.test(no.error) && fs.existsSync(path.join(theirs, id)), no);

    // Two at once
    const holds = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(theirs, id, 'lock'), String(holds.pid));
    const held = await t.rpc('flows.sign', id, { step: 'Sign', hash: asked.hash, approve: true });
    check('while a command works on it, it cannot be answered here', !held.ok && /A command works on this run at the moment/.test(held.error) && !(await listed(id)) && fs.existsSync(path.join(theirs, id)), held);
    holds.kill();
    fs.rmSync(path.join(theirs, id, 'lock'));

    const sessions = fs.readdirSync(path.join(theirs, id, 'sessions')).filter((f) => f.endsWith('.json'));
    const before = t.notices.length;
    const yes = await t.rpc('flows.sign', id, { step: 'Sign', hash: asked.hash, approve: true, note: 'Fine.' });
    check('signed here with that hash', yes.ok, yes);
    await t.until(id, 'done');
    const journal = t.journal(id);
    check('it goes on in the app, in the one journal it has', !fs.existsSync(path.join(theirs, id)) && same(journal.map((f) => f.t).filter((x) => ['ask', 'taken', 'signed', 'end'].includes(x)), ['ask', 'taken', 'signed', 'end']) && journal.find((f) => f.t === 'signed').hash === asked.hash, journal.map((f) => f.t));
    check('its sessions are the app’s, and nothing is left behind', sessions.length && sessions.every((f) => t.app.store.get(f.slice(0, -5))?.messages.length) && t.step(id, 'Write').sessions.length === 1 && !fs.existsSync(path.join(data, 'flows', id, 'sessions')) && !fs.existsSync(path.join(data, 'flows', id, 'lock')));
    check('no longer marked as the command’s, and told once that it is done', !(await listed(id)).command && t.notices.slice(before).length === 1 && t.notices.at(-1).title === 'A flow is done', t.notices.slice(before));
    const record = path.join(t.tmp, 'record.md');
    dist('flows/record-file.js').writeRecord(path.join(data, 'flows', id), record);
    check('the record says where it went on', /It was a run of the command line until here, and went on in the app/.test(fs.readFileSync(record, 'utf8')));
    const gone = await command('--resume', id, '--approve');
    check('a command that wants to go on with it hears where it is', gone.code === 2 && /is in the app/.test(gone.err), [gone.code, gone.err]);
  }
  {
    // Sent back, with the session that wrote it; ended; and one whose folder changed since
    const [bob, eve, dan, kim] = [await letter('Bob'), await letter('Eve'), await letter('Dan'), await letter('Kim')];
    script.Write = (x) => (/not approved|Not yet/.test(x.text) ? gives('Wrote it again.') : gives('?'));
    const wrote = JSON.parse(fs.readFileSync(path.join(theirs, bob.run, 'journal.jsonl'), 'utf8').split('\n').find((l) => l.includes('"session"'))).session;
    await t.sign(bob.run, false, 'Not yet.');
    await eventually(() => t.journal(bob.run).filter((f) => f.t === 'ask').length === 2, 8000);
    check('sent back: the session that did it has the note, and it asks again', t.toldTo(wrote).some((x) => x.includes('Not yet.')) && t.journal(bob.run).at(-1).t === 'ask', t.toldTo(wrote));
    const end = await t.rpc('flows.stop', eve.run);
    check('ended here', end.ok && t.run(eve.run).state === 'stopped' && !fs.existsSync(path.join(theirs, eve.run)), end);
    // (the app was closed in the middle of taking it: its sessions are there, its folder is not yet)
    const { SessionStore } = dist('sessions/index.js');
    for (const s of new SessionStore(path.join(theirs, kim.run, 'sessions')).all()) t.app.store.adopt({ ...s, messages: s.messages.slice(0, 1), updatedAt: s.updatedAt - 1000 });
    const again = await t.sign(kim.run, true);
    await t.until(kim.run, 'done');
    check('one that was cut off while it was taken is taken as a whole', again.ok && t.app.store.get(t.step(kim.run, 'Write').sessions[0].id).messages.length > 1, again);
    fs.appendFileSync(path.join(t.project, 'to-Dan.md'), '\nby hand');
    const no = await t.sign(dan.run, true);
    check('a folder that changed since asks again, here as there', !no.ok && t.run(dan.run).state === 'waiting' && t.journal(dan.run).filter((f) => f.t === 'ask').length === 2, no);
    await t.quit();
    t.open();
    await eventually(() => t.run(dan.run)?.state === 'waiting');
    check('after a restart they are runs of the app like any other', t.run(dan.run).state === 'waiting' && t.run(bob.run).state === 'waiting' && t.run(kim.run).state === 'done' && !(await listed(dan.run)).command);
  }

  // ---------- --each on the command line, signed in the app ----------
  {
    const r = await command('--flow', 'claim', '--each', 'claim=@list.txt');
    fs.writeFileSync(path.join(t.project, 'list.txt'), '7001\n7002\n7003\n');
    const ok = await command('--flow', 'claim', '--each', 'claim=@list.txt');
    const three = (await runs()).filter((x) => x.command);
    check('runs that one command started belong together here too', r.code === 2 && ok.code === 4 && three.length === 3 && new Set(three.map((x) => x.batch?.id)).size === 1 && same(three.map((x) => x.batch.nr).sort(), [1, 2, 3]), [ok.code, three]);
    for (const x of three) await t.sign(x.id, true);
    for (const x of three) await t.until(x.id, 'done');
    check('and each is signed by itself', three.every((x) => t.journal(x.id).filter((f) => f.t === 'signed').length === 1) && !(await runs()).some((x) => x.command));
  }
  await t.end();
  done();
})().catch((err) => {
  console.error('TEST CRASHED', err);
  process.exit(1);
});
