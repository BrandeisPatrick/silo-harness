// Going on with a flow that was changed (src/main/flows/reuse.ts): what the new run keeps of the one before, what is done
// anew and why, that nothing signed is kept, and that a run reads the same from its journal. On the mock model; the
// command line is in test/flows-run-go-on.js.
// Run: npm run build && node test/flows-go-on.js
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { flowApp, call, gives, approves, refuses, stuck, textOf, projectDir } = require('./support/flow-app.js');
const { check, done, same, waitFor } = require('./support/check.js');

const HEAD = '---\nname: contracts\ndescription: Reads contracts.\n---\nYou work for a law firm.\n\n';
const LIST = '## List\n- gives: list of id\nName the contracts.\n\n';
const READ = '## Read\n- each: contract in List, at most 9\nRead contracts/{contract}.\n\n';
const SORT = '## Sort\n- gets: Read\nSort them.\n\n';
const SIGN = '## Sign\n- person: you\n- if not approved: back to Sort\nIs this right?\n\n';
const LEGAL = '## Legal\n- person: the lawyer\n- gets: Sort\nMay it go out?\n\n';
const LETTER = '## Letter\n- gets: Sort\n- may: change files\nWrite the letter.\n';

(async () => {
  const t = (await flowApp('flows-go-on')).open();
  const { script } = t;
  const contracts = path.join(t.project, 'contracts');
  fs.mkdirSync(contracts);
  const ids = ['C-1', 'C-2', 'C-3'];
  for (const id of ids) fs.writeFileSync(path.join(contracts, id), `the text of ${id}`);
  const nth = (x) => x.messages.filter((m) => m.role === 'tool').length + 1;
  const idOf = (text) => /C-\d/.exec(text)[0];
  const entryOf = (x) => idOf(JSON.stringify(x.messages.filter((m) => m.role === 'user').at(-1)).split('id: ')[1] ?? '');
  script.List = gives(ids.map((id) => ({ id })));
  script.Read = (x) => (nth(x) === 1 ? call('read_file', { path: `contracts/${entryOf(x)}` }) : gives(`${entryOf(x)}: 30 days`));
  script.Sort = gives('C-1, C-2, C-3');
  script.Letter = (x) => (nth(x) === 1 ? call('write_file', { path: 'letter.md', content: 'Dear client' }) : gives('Wrote letter.md.'));
  script.Report = gives('All is done.');
  const asked = () => Object.fromEntries(['List', 'Read', 'Check', 'Sort', 'Letter', 'Report'].map((s) => [s, t.requestsOf(s).length]));
  const more = (before) => Object.fromEntries(Object.entries(asked()).filter(([k, n]) => n > before[k]).map(([k, n]) => [k, n - before[k]]));
  const goOn = (id, answers) => t.rpc('flows.goOn', front(), id, answers);
  const front = () => t.app.runtime.foregroundId();
  const go = async (id, answers) => {
    const plan = await goOn(id, answers);
    const r = await t.rpc('flows.start', front(), 'contracts', plan.answers, undefined, { run: id, hash: plan.hash });
    if (!r.ok) throw new Error(r.error);
    return r.runId;
  };
  const kept = (plan) => plan.kept.map((k) => (k.entries ? `${k.step} ${k.entries.kept}/${k.entries.of}` : k.step)).join();
  const flow = (...steps) => t.flow('contracts', HEAD + steps.join(''));
  const first = async (...steps) => (flow(...steps), t.start('contracts'));
  const record = (id) => {
    const file = path.join(t.tmp, `${id}.md`);
    require(path.join(__dirname, '..', 'dist/main/flows/record-file.js')).writeRecord(path.join(t.tmp, 'data', 'flows', id), file, undefined, { now: Date.now(), by: 'test' });
    return fs.readFileSync(file, 'utf8');
  };

  /** The files each part of a step read, as the record has them */
  const read = (id, step) => {
    const { readRecord } = require('../dist/main/flows/index.js');
    return readRecord(path.join(t.tmp, 'data', 'flows', id), { now: 1, by: 'test' }).steps.find((s) => s.step === step).parts.map((p) => p.read?.map((r) => `${r.file} ${r.sha256.slice(0, 6)}`).join());
  };
  const holds = (n, text) => `contracts/${n} ${createHash('sha256').update(text).digest('hex').slice(0, 6)}`;

  // ---------- "Legal signs too", once everything is read ----------
  let second;
  {
    const id = await first(LIST, READ, SORT, SIGN, LETTER);
    await t.until(id, 'waiting');
    const as = await goOn(id);
    check('with the file as it was, it is the same flow', as.changed === false && kept(as) === 'List,Read 3/3,Sort', as);
    flow(LIST, READ, SORT, SIGN, LEGAL, LETTER);
    const plan = await goOn(id);
    check('the flow has changed: what is kept is said by name, and why the rest is not', plan.changed && kept(plan) === 'List,Read 3/3,Sort' && same(plan.anew, ['Letter']) && same(plan.first, { step: 'Legal', why: 'it is new' }) && plan.ends === true && !plan.signed.length && plan.run === id, plan);
    check('looking at it starts nothing', t.run(id).state === 'waiting' && t.runs.list().length === 1);
    const other = await t.rpc('flows.start', front(), 'contracts', {}, undefined, { run: id, hash: 'x' });
    check('a start that names something else than what was shown is refused', !other.ok && /something else by now/.test(other.error) && t.runs.list().length === 1, other);
    const before = asked();
    second = await go(id);
    const at = await t.until(second, 'waiting');
    check('it stands where the other stood, and no agent did anything twice', at.signoff.step === 'Sign' && same(more(before), {}) && at.spent.tokens === 0, [at.signoff.step, more(before), at.spent]);
    check('what it shows to sign is what was kept', at.signoff.shows[0].markdown === 'C-1, C-2, C-3' && !at.signoff.before, at.signoff);
    check('it says what it has from which run', same(at.after, { run: id, startedAt: t.run(id).startedAt, kept: [{ step: 'List' }, { step: 'Read', entries: { kept: 3, of: 3 } }, { step: 'Sort' }] }) && ['List', 'Read', 'Sort'].every((s) => t.step(second, s).note === 'kept') && t.step(second, 'Read').kept === 3, [at.after, at.steps]);
    check('each part leads to the session that did it', same(t.step(second, 'Read').sessions.map((s) => [s.id, s.label, s.kept]), t.step(id, 'Read').sessions.map((s) => [s.id, s.label, true])), t.step(second, 'Read').sessions);
    check('the one before has ended, and says where it went on', t.run(id).state === 'stopped' && t.run(id).next === second && same(t.journal(id).slice(-2).map((f) => f.t), ['stop', 'next']), t.journal(id).slice(-2));
    await t.sign(second, true);
    await waitFor(() => t.run(second).signoff?.step === 'Legal', 15000, 'the lawyer is asked');
    check('the lawyer is asked for the first time', !t.run(second).signoff.before && t.run(second).signoff.person === 'the lawyer');
    await t.sign(second, true);
    await t.until(second, 'done');
    check('and the letter is written then', same(more(before), { Letter: 2 }) && fs.existsSync(path.join(t.project, 'letter.md')), more(before));
    const text = record(second);
    check('the record names the run it goes on from, what was kept, and who did it when', text.includes(`| Goes on from | the run ${id}`) && text.includes('| Kept from it | List, Read, Sort |') && /#### Round 1, entry 2 \(C-2\): done, kept from the run \d/.test(text) && (text.match(/- By: mock \(/g) ?? []).length === 6, text.slice(0, 6000));
    const files = ids.map((n) => holds(n, `the text of ${n}`));
    check('… and which files were read for it, there and not here', same(read(second, 'Read'), files) && text.includes(`Read, in the run ${id}:`) && t.journal(second)[0].reads === true && !t.journal(second).some((f) => f.t === 'read' && f.step === 'Read'), read(second, 'Read'));
    check('that of the one before says where it went on', new RegExp(`It went on as the run ${second}, with the changed flow`).test(record(id)));
  }

  // ---------- It is done, and a step is added at the end ----------
  let third;
  {
    fs.rmSync(path.join(t.project, 'letter.md'));
    flow(LIST, READ, SORT, SIGN, LEGAL, LETTER, '\n## Report\nSay what was done.\n');
    const plan = await goOn(second);
    const by = t.journal(second).find((f) => f.t === 'signed').by;
    check('what was signed is not kept: both are asked again', same(plan.signed.map((s) => [s.step, s.by]), [['Sign', by], ['Legal', by]]) && kept(plan) === 'List,Read 3/3,Sort,Letter' && same(plan.anew, ['Report']) && !plan.ends, plan);
    const before = asked();
    third = await go(second);
    const at = await t.until(third, 'waiting');
    const was = t.journal(second).find((f) => f.t === 'signed').at;
    check('whoever signs sees that they did before, and what is not done again', same(at.signoff.before, { by, at: was, done: ['Letter'] }), at.signoff);
    check('… on the phone too', same(require('../dist/main/remote/sanitize.js').remoteSignoff(at, at.signoff).before, at.signoff.before));
    check('… with the files that were read there', same(read(third, 'Read'), read(second, 'Read')), read(third, 'Read'));
    check('what was done in the first run is said to be of the first run', /kept from the run \d/.test(record(third)) && t.journal(third).find((f) => f.t === 'kept' && f.step === 'Read').units[0].run === t.journal(second)[0].after.run, t.journal(third)[1]);
    await t.sign(third, true);
    await waitFor(() => t.run(third).signoff?.step === 'Legal', 15000, 'the lawyer is asked again');
    await t.sign(third, true);
    await t.until(third, 'done');
    check('the letter is not written a second time', same(more(before), { Report: 1 }) && !fs.existsSync(path.join(t.project, 'letter.md')) && t.step(third, 'Letter').note === 'kept', more(before));
    check('a run that is over stays as it was, with where it went on', t.run(second).state === 'done' && t.run(second).next === third);
    await t.quit();
    t.open();
    check('after a restart it all reads the same', t.run(third).state === 'done' && t.step(third, 'Read').kept === 3 && t.run(third).after.run === second && t.run(second).next === third && t.run(second).state === 'done');
  }

  // ---------- Closed in the middle of the start ----------
  {
    flow(LIST, READ, SORT, SIGN);
    const id = await t.start('contracts');
    await t.until(id, 'waiting');
    flow(LIST, READ, SORT, SIGN, LEGAL);
    const next = await go(id);
    await t.until(next, 'waiting');
    await t.quit();
    const file = path.join(t.tmp, 'data', 'flows', id, 'journal.jsonl');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(0, -2).join('\n') + '\n');
    t.open();
    check('the run before had no line of it yet: it ends when the app opens, so that no two go on', t.run(id).state === 'stopped' && t.run(id).next === next && t.run(next).state === 'waiting', [t.run(id).state, t.run(id).next]);
    await t.rpc('flows.stop', next);
  }

  // ---------- Sent back: what comes after is no longer what it was ----------
  {
    flow(LIST, READ, SORT, SIGN, LEGAL, LETTER, '\n## Report\nSay what was done, and when.\n');
    const id = await go(third);
    await t.until(id, 'waiting');
    const before = asked();
    script.Sort = gives('C-3, C-1, C-2');
    await t.sign(id, false, 'By date.');
    await waitFor(() => t.run(id).signoff && t.step(id, 'Sort').round === 2, 15000, 'it is asked again');
    const session = t.step(id, 'Sort').sessions.at(-1);
    const told = t.toldTo(session.id)[0];
    check('it is done again in a session of its own, which gets the note and the earlier try', !session.kept && /By date\./.test(told) && /<file path="the earlier try"[^>]*>\nC-1, C-2, C-3/.test(told), told);
    check('what is kept of others stands', same(more(before), { Sort: 1 }) && t.step(id, 'Read').note === 'kept' && t.run(id).signoff.shows[0].markdown === 'C-3, C-1, C-2' && !t.run(id).signoff.before.done, [more(before), t.run(id).signoff]);
    await t.sign(id, true);
    await waitFor(() => t.run(id).signoff?.step === 'Legal', 15000, 'the lawyer');
    await t.sign(id, true);
    await t.until(id, 'done');
    check('the letter is of the new order, so it is written again', more(before).Letter === 2 && fs.existsSync(path.join(t.project, 'letter.md')), more(before));
    script.Sort = gives('C-1, C-2, C-3');
  }

  // ---------- What it works from is not the same ----------
  {
    const id = await first(LIST, READ, SORT, SIGN);
    await t.until(id, 'waiting');
    const why = async (...steps) => {
      flow(...steps);
      const p = await goOn(id);
      return `${kept(p)} | ${p.anew.join()} | ${p.first ? `${p.first.step}: ${p.first.why}` : ''}`;
    };
    const all = [
      [await why(LIST, READ.replace('Read contracts', 'Read all of contracts'), SORT, SIGN), 'List | Read,Sort | Read: its text changed'],
      [await why(LIST, READ.replace('at most 9', 'at most 2'), SORT, SIGN), 'List | Read,Sort | Read: its settings changed'],
      [await why(LIST, SORT.replace('- gets: Read\n', ''), SIGN.replace('Sort', 'List')), 'List | Sort | Sort: it stands in another place'],
      [await why(LIST, READ, SORT, SIGN.replace('right', 'good'), LETTER), 'List,Read 3/3,Sort | Letter | Sign: its text changed'],
      [await why(LIST, READ, SORT.replace('- gets: Read\n', '- gets: Read\n- model: portkey:other\n'), SIGN), 'List,Read 3/3 | Sort | Sort: its settings changed'],
    ];
    for (const [is, want] of all) check(`kept, done anew, and why: ${want}`, is === want, is);
    t.flow('contracts', (HEAD + LIST + READ + SORT + SIGN).replace('a law firm', 'a bank'));
    const background = await goOn(id);
    check('what every step gets to read first is another: nothing is kept', !background.kept.length && background.first.step === 'List' && /every step/.test(background.first.why), background);
    t.flow('contracts', (HEAD + LIST + READ + SORT + SIGN).replace('description:', 'model: portkey:other\ndescription:'));
    const model = await goOn(id);
    check('so it is with another model', !model.kept.length && /it was done by mock, and would be by other now/.test(model.first.why), model.first);
    // (what it held is written down: a new date alone is no news)
    fs.writeFileSync(path.join(contracts, 'C-3'), 'the text of C-3');
    flow(LIST, READ, SORT, SIGN, LEGAL);
    check('a file that was only saved again is as it was', kept(await goOn(id)) === 'List,Read 3/3,Sort', await goOn(id));
    // A file one of them read is another by now, though its date is old
    const file = path.join(contracts, 'C-2');
    fs.writeFileSync(file, 'the new text of C-2');
    fs.utimesSync(file, new Date(2020, 1, 1), new Date(2020, 1, 1));
    const plan = await goOn(id);
    check('entry by entry: the one whose file changed is read anew, and what is made of all of them', kept(plan) === 'List,Read 2/3' && same(plan.anew, ['Read', 'Sort']) && same(plan.first, { step: 'Read', entry: 'C-2', why: 'contracts/C-2 changed since it was read' }), plan);
    const before = asked();
    const next = await go(id);
    await t.until(next, 'waiting');
    check('and only that one is', same(more(before), { Read: 2, Sort: 1 }) && t.step(next, 'Read').note === '2 of 3 kept' && same(t.step(next, 'Read').sessions.map((s) => [s.label, !!s.kept]).sort(), [['C-1', true], ['C-2', false], ['C-3', true]]), [more(before), t.step(next, 'Read')]);
    // Its session is deleted: nobody can tell any more what it read
    const gone = t.step(next, 'Read').sessions.find((s) => s.label === 'C-1').id;
    t.app.store.delete(gone);
    const less = await goOn(next);
    check('one whose session is deleted is done anew', kept(less) === 'List,Read 2/3' && less.first.entry === 'C-1' && /its session is deleted/.test(less.first.why), less);
  }

  // ---------- A run from before Silo wrote down what is read ----------
  {
    fs.writeFileSync(path.join(contracts, 'C-2'), 'the text of C-2');
    const id = await first(LIST, READ, SORT, SIGN);
    await t.until(id, 'waiting');
    await t.quit();
    const file = path.join(t.tmp, 'data', 'flows', id, 'journal.jsonl');
    const lines = t.journal(id).filter((f) => f.t !== 'read').map(({ reads: _, ...f }) => `${JSON.stringify(f)}\n`);
    fs.writeFileSync(file, lines.join(''));
    t.open();
    flow(LIST, READ, SORT, SIGN, LEGAL);
    check('all of it can be kept', kept(await goOn(id)) === 'List,Read 3/3,Sort', await goOn(id));
    fs.writeFileSync(path.join(contracts, 'C-3'), 'the text of C-3');
    check('there a new date has to do, and it is read anew', (await goOn(id)).first.why === 'contracts/C-3 changed since it was read', await goOn(id));
    const next = await go(id);
    await t.until(next, 'waiting');
    check('the record does not say that nothing was read: nobody wrote it down', same(read(next, 'Read').map((r) => !!r), [false, false, true]) && record(next).includes(`Which files it read, nobody wrote down: the run ${id} is from before Silo did.`), read(next, 'Read'));
  }

  // ---------- One could not be done, and what follows is made entry by entry ----------
  {
    const CHECK = '## Check\n- each: contract in Read, at most 9\nIs {contract} right?\n\n';
    let scan = true;
    script.Read = (x) => (nth(x) === 1 ? call('read_file', { path: `contracts/${entryOf(x)}` }) : scan && entryOf(x) === 'C-2' ? stuck('It is a scan.') : gives(`${entryOf(x)}: 30 days`));
    script.Check = (x) => gives(`${x.entry} is right`);
    const id = await first(LIST, READ, CHECK, SORT, SIGN);
    await t.until(id, 'stuck');
    await t.sign(id, true);
    await t.until(id, 'waiting');
    scan = false;
    flow(LIST, READ, CHECK, SORT, SIGN, LEGAL);
    const plan = await goOn(id);
    check('what somebody let through is not kept, nor what was made of it', kept(plan) === 'List,Read 2/3,Check 2/3' && same(plan.anew, ['Read', 'Check', 'Sort']) && plan.first.entry === 'C-2' && plan.first.why === 'it was let through', plan);
    const before = asked();
    const next = await go(id);
    await t.until(next, 'waiting');
    check('they are done anew one by one', same(more(before), { Read: 2, Check: 1, Sort: 1 }) && !t.run(next).through && t.step(next, 'Check').note === '2 of 3 kept', [more(before), t.run(next).steps]);
    // The same where the step that is done anew may change files: then what came after may be of other files
    const FIX = READ.replace('- each', '- may: change files\n- each');
    scan = true;
    const files = await first(LIST, FIX, CHECK, SORT, SIGN);
    await t.until(files, 'stuck');
    await t.sign(files, true);
    await t.until(files, 'waiting');
    flow(LIST, FIX, CHECK, SORT, SIGN, LEGAL);
    const other = await goOn(files);
    check('after a step that may change files nothing is kept', kept(other) === 'List,Read 2/3' && same(other.anew, ['Read', 'Check', 'Sort']), other);
    scan = false;
    script.Read = (x) => (nth(x) === 1 ? call('read_file', { path: `contracts/${entryOf(x)}` }) : gives(`${entryOf(x)}: 30 days`));
  }

  // ---------- Side by side, and a check that sends back ----------
  {
    const both = (...more) => `## Look\n- if not approved: back to List, at most 2 times\n### Law\nIs it legal?\n### Money\nIs it paid?\n${more.join('')}\n${SIGN.replace('Sort', 'List')}`;
    script.Law = approves('It is legal.');
    script.Money = ({ n }) => (n === 1 ? refuses('C-1 is not paid.') : approves('It is paid.'));
    script.Tax = approves('It is taxed.');
    const id = await first(LIST, both());
    await t.until(id, 'waiting');
    flow(LIST, both('### Tax\nIs it taxed?\n'));
    const plan = await goOn(id);
    check('one more beside them: the others keep their last result', kept(plan) === 'List,Law,Money' && same(plan.anew, ['Look']) && same(plan.first, { step: 'Tax', why: 'it is new' }), plan);
    const next = await go(id);
    await t.until(next, 'waiting');
    check('and only the new one is done', t.requestsOf('Tax').length === 1 && t.step(next, 'Law').note === 'kept' && t.step(next, 'Tax').note === 'approved' && t.run(next).loops[0].used === 0, t.run(next).steps);
  }

  // ---------- What the run wrote is still to be signed for ----------
  {
    fs.rmSync(path.join(t.project, 'letter.md'), { force: true });
    const git = (...a) => execFileSync('git', ['-C', t.project, '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...a]);
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'one');
    const id = await first(LIST, READ, SORT, LETTER, `\n${SIGN}`);
    const one = await t.until(id, 'waiting');
    check('the first run wrote a letter, and has it signed', same(one.signoff.files, ['letter.md']), one.signoff);
    flow(LIST, READ, SORT, LETTER, `\n${SIGN}`, LEGAL);
    const next = await go(id);
    const at = await t.until(next, 'waiting');
    check('the one that goes on kept it, and has it signed as well', same(at.signoff.files, ['letter.md']) && same(at.signoff.how, { 'letter.md': 'new' }) && t.step(next, 'Letter').note === 'kept', at.signoff);
    fs.writeFileSync(path.join(t.project, 'letter.md'), 'Dear nobody');
    const no = await t.sign(next, true);
    check('changed since, it is shown again', !no.ok && /letter\.md changed/.test(no.error), no);
  }

  // ---------- In a copy of the project ----------
  {
    const WRITE = LETTER.replace('- gets: Sort\n', '');
    const copy = (...steps) => t.flow('contracts', (HEAD + steps.join('')).replace('description:', 'copy: yes\ndescription:'));
    copy(WRITE, `\n${SIGN.replace('Sort', 'Letter')}`);
    const id = await t.start('contracts');
    const one = await t.until(id, 'waiting');
    copy(WRITE, `\n${SIGN.replace('Sort', 'Letter')}`, LEGAL.replace('Sort', 'Letter'));
    const next = await go(id);
    const at = await t.until(next, 'waiting');
    check('it goes on in the copy the run before worked in', same(at.worktree, one.worktree) && at.cwd === one.cwd && same(at.signoff.files, one.signoff.files) && at.signoff.files.includes('letter.md'), [at.worktree, one.worktree, at.signoff, one.signoff]);
    flow(WRITE, `\n${SIGN.replace('Sort', 'Letter')}`);
    const out = await goOn(next);
    check('a flow that no longer works in one keeps nothing', !out.kept.length && /no longer works in a copy/.test(out.first.why), out);
    copy(WRITE, `\n${SIGN.replace('Sort', 'Letter')}`);
    fs.rmSync(one.worktree.path, { recursive: true, force: true });
    const gone = await goOn(next);
    check('nor does one whose copy is gone', !gone.kept.length && /the copy of the project it worked in is gone/.test(gone.first.why), gone);
  }

  // ---------- The agent changes the flow, and goes on ----------
  {
    const session = front();
    const heard = () => t.app.store.get(session).messages.filter((m) => m.role === 'user' && textOf(m).startsWith('[Flow ')).map(textOf);
    const say = async (reply) => {
      const from = t.events.length;
      for (const r of [{ content: 'ok' }, reply]) t.state.replies.first({ when: (p) => !JSON.stringify(p.messages.at(-1)).includes('[Flow'), ...r });
      t.app.runtime.send(session, 'Go.');
      await waitFor(() => t.events.slice(from).some((e) => e.sid === session && e.type === 'run_end' && !e.continued), 15000, 'the turn');
      return t.app.store.get(session).messages.filter((m) => m.role === 'tool').map(textOf).at(-1);
    };
    script.Sort = gives('C-1, C-2, C-3');
    t.app.updateConfig({ toolSet: 'all' });
    const id = await first(LIST, READ, SORT, SIGN);
    await t.until(id, 'waiting');
    // Its own file, so that it is changed by the tool
    fs.mkdirSync(path.join(t.project, '.silo-harness', 'flows'), { recursive: true });
    fs.rmSync(path.join(t.home, 'flows', 'contracts.md'));
    fs.writeFileSync(path.join(t.project, '.silo-harness', 'flows', 'contracts.md'), HEAD + LIST + READ + SORT + SIGN);
    const written = await say(call('flow_write', { text: HEAD + LIST + READ + SORT + SIGN + LEGAL }));
    check('whoever changes the flow of a run that waits is told how to go on with it', written.includes(`flow_start with keep: "${id}"`), written);
    check('with one that nobody knows, or several at once, nothing starts', /^Not started: There is no run nope to go on from\./.test(await say(call('flow_start', { name: 'contracts', keep: 'nope' }))) && /Give one of them/.test(await say(call('flow_start', { name: 'contracts', keep: id, each: [{}] }))));
    const from = t.events.length;
    const start = say(call('flow_start', { name: 'contracts', keep: id }));
    const card = await waitFor(() => t.events.slice(from).find((e) => e.sid === session && e.type === 'approval_request'), 8000, 'the card, in Bypass too: it ends a run that waits');
    const text = card.detail;
    check('the card says what is kept and that the run before ends', text.includes(`Kept from the run ${id}: List, Read, Sort`) && text.includes('The run before ends with that.'), text);
    check('until it is allowed, nothing has happened', t.run(id).state === 'waiting');
    t.app.runtime.respondApproval(card.id, true);
    const said = await start;
    const next = /\(run ([\w-]+)\)/.exec(said)?.[1];
    check('it hears which run it is, and what that kept', said.startsWith('Started the flow "contracts" (run ') && said.includes(`Kept from the run ${id}: List, Read, Sort.`), said);
    await t.until(next, 'waiting');
    await waitFor(() => heard().length, 8000, 'the message');
    check('and one message when it waits', heard().length === 1 && heard()[0].includes(next), heard());
    fs.rmSync(path.join(t.project, '.silo-harness'), { recursive: true });
  }

  // ---------- One of the command line ----------
  {
    const { execFile } = require('node:child_process');
    const silo = (...args) => new Promise((resolve) => execFile(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), 'run', ...args, '--json'], { cwd: t.project, env: { ...process.env, HOME: path.join(t.tmp, 'home'), SILO_HARNESS_USER_DATA: path.join(t.tmp, 'data') } }, (_e, out) => resolve(JSON.parse(out))));
    fs.writeFileSync(path.join(t.home, 'settings.json'), JSON.stringify({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${t.port}/v1`, apiKey: 'k', model: 'mock' }, prices: { mock: { input: 1, output: 1 } } }));
    flow(LIST, READ, SORT, SIGN);
    const one = await silo('--flow', 'contracts');
    check('a command ran it, and it waits', one.state === 'waiting', one);
    flow(LIST, READ, SORT, SIGN, LEGAL);
    const folder = path.join(t.tmp, 'data', 'runs', 'flows', one.run);
    const plan = await goOn(one.run);
    check('the app says what it would keep, and leaves it where it is', kept(plan) === 'List,Read 3/3,Sort' && fs.existsSync(path.join(folder, 'journal.jsonl')), plan);
    const no = await t.rpc('flows.start', front(), 'contracts', {}, undefined, { run: one.run, hash: 'x' });
    check('a start that is refused leaves it there too', !no.ok && fs.existsSync(path.join(folder, 'journal.jsonl')) && !fs.existsSync(path.join(folder, 'lock')), no);
    const before = asked();
    const next = await go(one.run);
    await t.until(next, 'waiting');
    check('gone on from, it is the app\'s, and has ended', same(more(before), {}) && !fs.existsSync(folder) && t.run(one.run).next === next && t.step(next, 'Read').sessions.every((s) => t.app.store.get(s.id)), t.run(one.run));
    const two = await silo('--flow', 'contracts');
    const three = await silo('--resume', two.run, '--end');
    flow(LIST, READ, SORT, SIGN, LEGAL, LETTER);
    const over = await go(two.run);
    script.Sort = { status: 400, error: 'too long' };
    const failed = await silo('--flow', 'contracts');
    check('one that failed there goes on there', failed.state === 'failed' && (await goOn(failed.run)) === null && t.runs.whyNotFrom(failed.run).endsWith(`run --flow contracts --keep ${failed.run}`), [failed.state, t.runs.whyNotFrom(failed.run)]);
    script.Sort = gives('C-1, C-2, C-3');
    await t.until(over, 'waiting');
    const theirs = fs.readFileSync(path.join(t.tmp, 'data', 'runs', 'flows', two.run, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    check('one that is over stays the command\'s, and names the run that went on', three.state === 'stopped' && theirs.at(-1).t === 'next' && theirs.at(-1).run === over && t.step(over, 'Sort').sessions.every((s) => t.app.store.get(s.id)), theirs.at(-1));
  }

  // ---------- When it does not go ----------
  {
    script.Sort = () => ({ ...gives('later'), delayMs: 1500 });
    const id = await first(LIST, SORT.replace('- gets: Read\n', ''));
    await t.untilStep(id, 'Sort', 'running');
    check('a run that is at work is not gone on from', (await goOn(id)) === null);
    const r = await t.rpc('flows.start', front(), 'contracts', {}, undefined, { run: id, hash: 'x' });
    check('… and says so', !r.ok && /That run is at work/.test(r.error) && t.run(id).state === 'running', r);
    await t.until(id, 'done');
    flow('## List\n- gives: nothing\nDo.\n');
    check('a file with mistakes offers nothing', (await goOn(id)) === null);
    check('nor is there anything for a run nobody knows', (await goOn('20200101-000000-000000')) === null);
  }
  await t.end();
  done();
})();
