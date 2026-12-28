// What a run does while nobody looks (src/main/flows): one entry that could not be done keeps no other from being done,
// and a provider that does not answer is waited for (patience.ts). On the mock model; the state alone is in
// test/flows-state.js, the command line in test/flows-run-batch.js.
// Run: npm run build && node test/flows-batch.js
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, dist, call, gives, stuck } = require('./support/flow-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');

const LIST = '## List\n- gives: list of id\nDo.\n\n';
const items = (n) => gives(Array.from({ length: n }, (_, i) => ({ id: `C-${String(i + 1).padStart(3, '0')}` })));
const EACH = `${LIST}## Read\n- each: contract in List, at most 60\nRead {contract}.\n\n`;

(async () => {
  // The tries of one request take no time here; what comes after them is what this is about
  dist('providers/retry.js').retryTiming.sleep = async () => {};
  const { patience } = dist('flows/patience.js');
  const { waits } = patience;
  check('it waits a minute, ten, thirty and an hour at a time, for a night in all', same(waits.slice(0, 5).map((ms) => ms / 60_000), [1, 10, 30, 60, 60]) && waits.reduce((a, b) => a + b) > 11 * 3600_000 && waits.reduce((a, b) => a + b) < 13 * 3600_000, waits);
  const t = (await flowApp('flows-batch')).open();
  const { script } = t;

  // ---------- Sixty, three of them scans, one with an error of its own ----------
  {
    script.List = items(60);
    const scans = new Set([4, 27, 50]);
    script.Read = ({ entry, n }) => (n > 1 ? gives(`read ${entry} again`) : scans.has(entry) ? stuck('It is a scan.') : entry === 33 ? { status: 400, error: 'too many images' } : gives(`read ${entry}`));
    const id = await t.start('contracts', `${EACH}## Report\n- gets: Read\nDo.`);
    const at = await t.until(id, 'stuck', 'failed');
    check('the others are all read, and there is one question at the end', at.state === 'stuck' && at.reason.startsWith('4 of 60 in "Read" could not be done.') && same(t.step(id, 'Read').progress, { done: 56, of: 60, open: 4 }), [at.state, at.reason, t.step(id, 'Read').progress]);
    check('with each by its name and why', same(at.signoff.shows.map((s) => s.title), ['Read: C-004', 'Read: C-027', 'Read: C-033', 'Read: C-050']) && at.signoff.shows[0].markdown === 'It is a scan.' && /too many images/.test(at.signoff.shows[2].markdown), at.signoff.shows);
    check('and the user hears of it once', t.notices.filter((n) => /contracts/.test(n.body)).length === 1, t.notices);
    script.Report = gives('done');
    check('tried again without a word, they are done and nothing else is', (await t.sign(id, false)).ok && (await t.until(id, 'done', 'stuck')).state === 'done' && t.requestsOf('Read').filter((r) => !r.payload.stream).length <= 1 && t.toldTo(t.step(id, 'Report').sessions[0].id)[0].includes('read 27 again'));
  }

  // ---------- Let through is not done ----------
  {
    script.List = items(60);
    script.Rules = ({ entry }) => (entry === 50 ? stuck('The annex is missing.') : gives(`rule ${entry}`));
    script.Report = gives('59 contracts read, one could not be.');
    const id = await t.start('rules', `${LIST}## Rules\n- each: contract in List, at most 60\nRead {contract}.\n\n## Report\n- gets: Rules\nDo.\n\n## Sign\n- person: you\n- gets: Report\nGood?`);
    await t.until(id, 'stuck');
    await t.sign(id, true);
    const { signoff } = await t.until(id, 'waiting');
    const line = `Let through without a result: Rules: C-050, by ${t.journal(id).find((e) => e.t === 'signed').by}`;
    check('59 of 60: it stands above the next signature, with who said so', same(signoff.through, [line]) && same(t.step(id, 'Rules').progress, { done: 59, of: 60 }) && t.step(id, 'Rules').note === '59 of 60, 1 let through', [signoff.through, t.step(id, 'Rules')]);
    check('and whoever writes the report is told', t.toldTo(t.step(id, 'Report').sessions[0].id)[0].includes('(Not done: The annex is missing.)'));
    // It is part of what is signed: the same run with another word there is another signature
    const file = path.join(path.join(t.tmp, 'data', 'flows', id), 'journal.jsonl');
    const was = fs.readFileSync(file, 'utf8');
    await t.quit();
    fs.writeFileSync(file, was.replace(/("t":"signed"[^\n]*"by":")[^"]*/, '$1somebody else'));
    t.open();
    await t.until(id, 'waiting');
    const r = await t.sign(id, true, undefined, signoff.hash);
    check('who let it through is part of what is signed', !r.ok && t.run(id).signoff.hash !== signoff.hash && t.run(id).signoff.since === 'Something changed', [r, t.run(id).signoff]);
    await t.quit();
    fs.writeFileSync(file, was);
    t.open();
    check('and as it was shown it is signed', (await t.sign(id, true, undefined, signoff.hash)).ok && (await t.until(id, 'done')).state === 'done', t.run(id));
    const told = await waitFor(() => t.notices.find((n) => n.title === 'A flow is done' && n.body.startsWith('"rules"')), 3000, 'the word at the end');
    check('the list of runs, and the word when it is over', (await t.rpc('flows.runs')).find((x) => x.id === id).through === 1 && told.body.includes(line), told);
    const { recordText } = dist('flows/record-text.js');
    const { readRecord } = dist('flows/index.js');
    const record = readRecord(path.join(t.tmp, 'data', 'flows', id));
    const text = recordText(record);
    check('the record says it: at the run, at the entry, above the signature', same(record.letThrough, [line]) && record.steps.find((s) => s.step === 'Rules').parts.filter((p) => p.letThrough).map((p) => p.of).join() === 'C-050' && same(record.signatures.at(-1).letThrough, [line]) && /\| Let through \| Without a result: Rules: C-050, by /.test(text) && /entry 50 \(C-050\): stuck, let through by /.test(text) && /### Rules: let through\n/.test(text), [record.letThrough, record.signatures.map((s) => [s.step, s.answer, s.letThrough])]);
  }

  // ---------- A provider that is down for a while ----------
  const down = (more = {}) => ({ status: 500, error: 'the service is down', passes: true, ...more });
  patience.waits = [300, 600, 60_000];
  patience.lookMs = 50;
  {
    let up = false;
    script.List = items(5);
    script.Read = ({ entry }) => (up || entry === 1 ? gives(`read ${entry}`) : down());
    const id = await t.start('down', EACH);
    const waits = await waitFor(() => t.run(id).later && t.run(id), 8000, 'it waits');
    check('it waits for the provider, and says until when and why', waits.state === 'running' && /the service is down/.test(waits.later.why) && waits.later.until > Date.now() - 100 && (await t.rpc('flows.runs')).find((r) => r.id === id).later.until === waits.later.until, waits.later);
    await waitFor(() => t.run(id).later?.until > waits.later.until, 8000, 'the second wait');
    const lines = t.journal(id);
    const [last, next] = [lines.findLast((e) => e.t === 'later' && e.nth === 1), lines.find((e) => e.t === 'begin' && e.at >= waits.later.until)];
    check('waiting is not work', next.at - last.at > 100 && next.ms - last.ms < 30, [last, next]);
    up = true;
    const over = await t.until(id, 'done', 'failed', 'stuck');
    check('and goes on by itself when it answers', over.state === 'done' && same(t.step(id, 'Read').progress, { done: 5, of: 5 }) && t.step(id, 'Read').sessions.length === 5, over);
    check('nobody was told but of the end', same(t.notices.filter((n) => /"down"/.test(n.body)).map((n) => n.title), ['A flow is done']), t.notices);
    const nths = t.journal(id).filter((e) => e.t === 'later').map((e) => e.nth);
    check('what runs side by side waits for the same time', nths.filter((n) => n === 1).length > 1 && Math.max(...nths) === 2, nths);
  }
  {
    let n = 0;
    script.One = () => (n++, down());
    const id = await t.start('gone', '## One\nDo.');
    patience.waits = [40, 40];
    const at = await t.until(id, 'failed');
    check('after the last of the waits a person is asked, and it says how often it tried', /the service is down/.test(at.reason) && /tried again 2 times/.test(at.reason) && t.journal(id).filter((e) => e.t === 'later').length === 2, at.reason);
    script.One = gives('back');
    check('who tries again', (await t.rpc('flows.resume', id)).ok && (await t.until(id, 'done')).state === 'done');
  }

  // ---------- What no wait cures ----------
  {
    patience.waits = [60_000];
    script.List = items(5);
    for (const [name, reply] of [['key', { status: 401, error: 'bad key' }], ['model', { status: 404, error: 'no such model' }], ['credit', { status: 429, error: 'insufficient_quota' }]]) {
      script.Read = () => reply;
      const id = await t.start(name, EACH);
      const at = await t.until(id, 'failed', 'stuck');
      check(`${name}: it asks at once, and the other entries are not tried`, at.state === 'failed' && !t.journal(id).some((e) => e.t === 'later') && t.step(id, 'Read').sessions.length <= 3, [at.state, at.reason, t.step(id, 'Read').sessions.length]);
      await t.rpc('flows.stop', id);
    }
    // A service that names the time
    script.One = () => down({ status: 429, error: 'slow down', headers: { 'retry-after': '7200' } });
    let id = await t.start('asked', '## One\nDo.');
    const { later } = await waitFor(() => t.run(id).later && t.run(id), 8000, 'it waits');
    check('a service that asks for two hours gets them', Math.abs(later.until - Date.now() - 7_200_000) < 5000, later.until - Date.now());
    script.One = gives('x');
    check('unless the user says now', (await t.rpc('flows.resume', id)).ok && (await t.until(id, 'done')).state === 'done');
    script.One = () => down({ status: 429, error: 'come back on Monday', headers: { 'retry-after': '200000' } });
    id = await t.start('days', '## One\nDo.');
    check('one that asks for days is one to ask about', (await t.until(id, 'failed')).reason.includes('56 h'), t.run(id).reason);
  }

  // ---------- Closed while it waits, and a Mac that slept ----------
  {
    script.One = down();
    const id = await t.start('night', '## One\nDo.');
    const { later } = await waitFor(() => t.run(id).later && t.run(id), 8000, 'it waits');
    await t.quit();
    let now = Date.now();
    t.open({ now: () => now });
    await waitFor(() => t.run(id)?.later, 5000, 'it waits again');
    const asked = t.requestsOf('One').length;
    await sleep(150);
    check('opened again it waits until the same time', t.run(id).later.until === later.until && t.requestsOf('One').length === asked);
    // (the timer of a Mac that slept did not go on; the clock on the wall did)
    script.One = gives('after the night');
    now = later.until + 5 * 3600_000;
    const over = await t.until(id, 'done', 'failed');
    check('after a sleep it tries at once, and the sleep was no work', over.state === 'done' && over.spent.minutes < 1, over);
    check('a pause holds it, and an end ends it', await (async () => {
      now = Date.now();
      script.One = down();
      const p = await t.start('held', '## One\nDo.');
      await waitFor(() => t.run(p).later, 8000, 'it waits');
      const held = await t.rpc('flows.pause', p);
      const at = t.run(p);
      return held.ok && at.state === 'paused' && !at.later && (await t.rpc('flows.stop', p)).ok && t.run(p).state === 'stopped';
    })());
  }

  // ---------- Closed while a card was open ----------
  {
    const why = async (id, text, step, until) => {
      await t.start(id, text);
      const run = (await t.rpc('flows.runs')).find((r) => r.name === id).id;
      await until(run, step);
      await t.quit();
      t.open();
      const { reason, state } = await t.until(run, 'paused', 'running', 'done');
      return { run, reason, state };
    };
    const card = (run, step) => waitFor(() => t.step(run, step).waits === 'approval', 8000, 'the card');
    t.app.updateConfig({ permissionMode: 'ask' });
    let r = await why('asks', '## Push\n- run: touch pushed', 'Push', card);
    check('a command that waited for a yes has not run, and that is what it says', r.state === 'paused' && /closed while "Push" waited for your yes\. Its command has not run\./.test(r.reason) && !fs.existsSync(path.join(t.project, 'pushed')), r);
    await t.rpc('flows.resume', r.run);
    await card(r.run, 'Push');
    check('gone on with, it asks again', !fs.existsSync(path.join(t.project, 'pushed')) && t.step(r.run, 'Push').waits === 'approval');
    await t.rpc('flows.stop', r.run);
    script.Send = ({ n }) => call('bash', { command: `touch sent-${n}`, description: 'x' });
    r = await why('sends', '## Send\n- may: act outside\nDo.', 'Send', card);
    check('a step that acts outside: what it asked for was not done, what it did before is in its session', r.state === 'paused' && /closed while "Send", which acts outside, waited for your yes\. What it asked for was not done\./.test(r.reason), r);
    await t.rpc('flows.stop', r.run);
    // The yes is on the disk before the command starts
    r = await why('ran', '## Push\n- run: touch began; sleep 20', 'Push', async (run, step) => {
      await card(run, step);
      t.app.runtime.respondApproval(t.events.findLast((e) => e.type === 'approval_request').id, true);
      await waitFor(() => fs.existsSync(path.join(t.project, 'began')), 8000, 'the command');
    });
    check('one that had its yes was in the middle, as before', r.state === 'paused' && /closed in the middle of "Push", which runs a command\. Look at what it did already/.test(r.reason), r);
  }
  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
