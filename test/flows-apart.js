// What another run or session wrote while a flow waits for a signature (src/main/flows/meanwhile.ts): it stands apart, by
// name, and is not signed for. In doubt it is in: what a program wrote, what this run touched too, and whatever cannot be
// proved. Run: npm run build && node test/flows-apart.js
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { flowApp, dist, gives, call } = require('./support/flow-app.js');
const { check, done, eventually, same } = require('./support/check.js');

const CLAIM = `---
name: claim
description: A letter for a claim.
asks:
  claim: Which claim?
---
## Draft
- may: change files
Write the letter of {claim}.

## Sign
- person: you
Send the letter of {claim}?

## Result
- may: change files
Add a row for {claim}.`;

(async () => {
  const t = await flowApp('flows-apart');
  t.open();
  const { noteChange, noteHooks } = dist('sessions/index.js');
  const { readRecord } = dist('flows/record-file.js');
  const { recordText } = dist('flows/record-text.js');
  const { store } = t.app;
  const folder = (id) => path.join(t.tmp, 'data', 'flows', id);
  const put = (dir, file, text) => (fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }), fs.writeFileSync(path.join(dir, file), text));
  const git = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
  let places = 0;
  /** A repository of its own: a.txt and sheet.csv are git's, notes.txt was new before the run, out/ is ignored */
  const project = (repo = true) => {
    const dir = path.join(t.tmp, `p${++places}`);
    fs.mkdirSync(dir);
    put(dir, 'a.txt', 'a\n');
    put(dir, 'sheet.csv', 'id\n');
    if (repo) {
      put(dir, '.gitignore', 'out/\n');
      git(dir, 'init', '-q');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'one');
    }
    put(dir, 'notes.txt', 'mine\n');
    put(dir, 'out/old.csv', 'old\n');
    return dir;
  };
  /** A session that is no part of the run, and what its file tools do */
  const session = (title, more = {}) => {
    const s = store.create({ title, ...more });
    store.append(s, { role: 'user', content: 'Go.' });
    return s;
  };
  /** As write_file does it: noted first, then written */
  const writes = async (s, file, text) => {
    await noteChange(s, null, file, Buffer.from(text), store);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    // (no two writes in the same millisecond: which came first would be a guess)
    await new Promise((r) => setTimeout(r, 3));
  };
  const waits = async (cwd, text = '## Boss\n- person: you\nIs it right?', id = 'boss') => {
    const run = await t.start(id, text, {}, { cwd });
    await t.until(run, 'waiting');
    await new Promise((r) => setTimeout(r, 3));
    return run;
  };
  const signoff = (run) => t.run(run).signoff;
  /** Signs, and gives what was asked again when it was: the files that are signed for now, and those that stand apart */
  const signs = async (run) => {
    const r = await t.sign(run, true);
    if (r.ok) return { ok: true };
    return { ok: false, error: r.error, files: signoff(run).files ?? [], others: signoff(run).others ?? [] };
  };
  const signed = (run) => readRecord(folder(run)).signatures.at(-1);

  // ---------- In doubt it is in ----------
  // Each of these in a folder of its own: a run waits for its signature, something is written, and it is signed
  const doubt = async (what, file, act, { repo = true, flow, asked = true } = {}) => {
    const dir = project(repo);
    const run = flow ? await waits(dir, flow, 'doubt') : await waits(dir);
    const s = session('Another');
    await act({ dir, s, run, at: path.join(dir, file) });
    const r = await signs(run);
    check(`in: ${what}`, asked ? !r.ok && r.files.includes(file) && !r.others.some((o) => o.files.includes(file)) : r.ok, r);
    if (!asked || !r.ok) await t.runs.stop(run);
  };
  await doubt('a file a program wrote while another session was at work', 'program.txt', async ({ s, dir, at }) => {
    await writes(s, path.join(dir, 'its-own.txt'), 'x');
    fs.writeFileSync(at, 'by a program');
  });
  await doubt('a file another session wrote and a program changed after it', 'sheet.csv', async ({ s, at }) => {
    await writes(s, at, 'id\n1\n');
    fs.appendFileSync(at, 'evil\n');
  });
  await doubt('a file a program changed before the other session wrote it', 'sheet.csv', async ({ s, at }) => {
    fs.appendFileSync(at, 'evil\n');
    await writes(s, at, 'id\nevil\n1\n');
  });
  await doubt('a program between two writes of the other session', 'sheet.csv', async ({ s, at }) => {
    await writes(s, at, 'id\n1\n');
    fs.appendFileSync(at, 'evil\n');
    await writes(s, at, 'id\n1\nevil\n2\n');
  });
  await doubt('a new file a program made, and the other session wrote over', 'new.txt', async ({ s, at }) => {
    fs.writeFileSync(at, 'evil');
    await writes(s, at, 'evil and more');
  });
  await doubt('the same in a folder without git', 'sheet.csv', async ({ s, at }) => {
    await writes(s, at, 'id\n1\n');
    fs.appendFileSync(at, 'evil\n');
  }, { repo: false });
  await doubt('a file whose mode a program changed after it', 'sheet.csv', async ({ s, at }) => {
    await writes(s, at, 'id\n1\n');
    fs.chmodSync(at, 0o755);
  });
  await doubt('a new one that may be run', 'new.sh', async ({ s, at }) => {
    await writes(s, at, 'echo hello\n');
    fs.chmodSync(at, 0o755);
  });
  await doubt('a new one everybody may write', 'new.txt', async ({ s, at }) => {
    await writes(s, at, 'hello\n');
    fs.chmodSync(at, 0o666);
  });
  await doubt('what a hook of the user (a program) made of it', 'sheet.csv', async ({ s, at }) => {
    await writes(s, at, 'id\n1\n');
    fs.writeFileSync(at, 'id\n1\n\n');
    await noteHooks(s, at, store);
  });
  await doubt('a write that was noted and did not happen, a program having written there', 'sheet.csv', async ({ s, at }) => {
    await noteChange(s, null, at, Buffer.from('id\n1\n'), store);
    fs.writeFileSync(at, 'id\nevil\n');
  });
  await doubt('a file of a session that was deleted since', 'new.txt', async ({ s, at }) => {
    await writes(s, at, 'hello\n');
    store.delete(s.id);
  });
  await doubt('… and that had a fork, which wrote nothing', 'new.txt', async ({ s, at }) => {
    await writes(s, at, 'hello\n');
    store.fork(s.id);
    store.delete(s.id);
  });
  await doubt('a file that is a link now', 'sheet.csv', async ({ s, dir, at }) => {
    await writes(s, at, 'id\n1\n');
    fs.renameSync(at, path.join(dir, 'real.csv'));
    fs.symlinkSync('real.csv', at);
  });
  await doubt('a file that was the same before the run began: a write from then proves nothing', 'sheet.csv', async ({ s, at }) => {
    // (the clock of the write is before the run)
    await writes(s, at, 'id\n1\n');
    for (const w of store.get(s.id).changes[at].log ?? []) w[0] = 1000;
  });
  await doubt("git's own settings, whoever wrote them", '.git/config', async ({ s, at }) => writes(s, at, `${fs.readFileSync(at, 'utf8')}[core]\n\tfsmonitor = x\n`));
  await doubt('… nor a hook in .git', '.git/hooks/pre-commit', async ({ s, at }) => writes(s, at, '#!/bin/sh\n'));
  await doubt('a file git follows with a mode git would not have given it', 'sheet.csv', async ({ s, at }) => {
    await writes(s, at, 'id\n1\n');
    fs.chmodSync(at, 0o666);
  });

  // What this run touched as well: its steps, what they started, and forks of them
  const BOTH = '## Make\n- may: change files\nMake it.\n\n## Boss\n- person: you\nIs it right?';
  t.script.Make = ({ n }) => (n === 1 ? call('write_file', { path: 'made.txt', content: 'by the run\n' }) : gives('Made.'));
  await doubt('a file this run wrote and another session after it', 'made.txt', async ({ s, run, at }) => {
    check('(it is the run’s own at first)', same(signoff(run).files, ['made.txt']) && !signoff(run).others, signoff(run));
    await writes(s, at, 'by the run\nand another\n');
  }, { flow: BOTH });
  t.script['doubt/Make'] = ({ n }) => (n % 2 ? call('write_file', { path: 'made.txt', content: 'by the run\n' }) : gives('Made.'));
  await doubt('a file this run wrote, whose step has been forked', 'late.txt', async ({ dir, run }) => {
    const step = t.run(run).steps[0].sessions[0].id;
    store.fork(step);
    fs.writeFileSync(path.join(dir, 'late.txt'), 'x');
  }, { flow: BOTH });
  for (const [what, link] of [['a session its step started', (step) => ({ parentId: step, origin: 'spawn' })], ['one that such a session started', (step) => ({ parentId: store.create({ parentId: step, origin: 'spawn' }).id })]]) {
    await doubt(`what ${what} wrote`, 'deep.txt', async ({ dir, run }) => {
      const step = t.run(run).steps[0].sessions[0].id;
      await writes(session('Below', link(step)), path.join(dir, 'deep.txt'), 'x');
    }, { flow: BOTH });
  }
  await doubt('anything, when the session of a step is gone: what it wrote is not known', 'elsewhere.txt', async ({ dir, s, run }) => {
    store.delete(t.run(run).steps[0].sessions[0].id);
    await writes(s, path.join(dir, 'elsewhere.txt'), 'x');
  }, { flow: BOTH });

  // ---------- What is known to be another's stands apart ----------
  const apart = async (what, files, act, { repo = true } = {}) => {
    const dir = project(repo);
    const run = await waits(dir);
    const s = session('Tidy up');
    await act({ dir, s, run, at: (f) => path.join(dir, f) });
    const r = await signs(run);
    check(`apart: ${what}`, r.ok, r);
    if (!r.ok) return void (await t.runs.stop(run));
    await t.until(run, 'done');
    const kept = signed(run);
    check('… and the record names it so', !kept.files.length && same(kept.others, [{ by: 'Tidy up', files }]), kept);
  };
  await apart('files another session wrote: new, changed, one that was changed already, one git ignores', ['a.txt', 'new.txt', 'notes.txt', 'out/old.csv'], async ({ s, at }) => {
    await writes(s, at('new.txt'), 'new\n');
    await writes(s, at('a.txt'), 'b\n');
    await writes(s, at('a.txt'), 'c\n');
    await writes(s, at('notes.txt'), 'mine and more\n');
    await writes(s, at('out/old.csv'), 'older\n');
  });
  await apart('the same without git', ['a.txt', 'new.txt', 'out/old.csv'], async ({ s, at }) => {
    await writes(s, at('new.txt'), 'new\n');
    await writes(s, at('a.txt'), 'b\n');
    await writes(s, at('out/old.csv'), 'older\n');
  }, { repo: false });
  await apart('one that was put back, then written again', ['a.txt'], async ({ s, at }) => {
    await writes(s, at('a.txt'), 'b\n');
    fs.writeFileSync(at('a.txt'), 'a\n');
    await writes(s, at('a.txt'), 'c\n');
  });
  await apart('one that was committed meanwhile', ['a.txt'], async ({ s, dir, at }) => {
    await writes(s, at('a.txt'), 'b\n');
    git(dir, 'commit', '-qam', 'two');
  });
  await apart('what a crash left only in the notes of the other session', ['a.txt'], async ({ s, at }) => {
    await writes(s, at('a.txt'), 'b\n');
    delete s.changes;
    dist('sessions/index.js').readNotes(s, store);
  });

  {
    // Two others at one file, one after the other: both are named. And a file that was shown apart may change again
    const dir = project();
    const run = await waits(dir);
    const [a, b] = [session('Ann'), session('Ben')];
    await writes(a, path.join(dir, 'a.txt'), 'b\n');
    await writes(b, path.join(dir, 'a.txt'), 'c\n');
    await writes(b, path.join(dir, 'b.txt'), 'c\n');
    fs.writeFileSync(path.join(dir, 'program.txt'), 'x');
    let r = await signs(run);
    check('two others at one file are both named, beside what is signed', !r.ok && r.error.startsWith('program.txt changed since') && same(r.files, ['program.txt']) && same(r.others, [{ by: 'Ann and Ben', files: ['a.txt'] }, { by: 'Ben', files: ['b.txt'] }]), r);
    const whole = await t.rpc('flows.changed', run);
    check('the whole list has them too, with whose they are', same(whole, [{ name: 'program.txt', how: 'new' }, { name: 'a.txt', how: 'changed', by: 'Ann and Ben' }, { name: 'b.txt', how: 'new', by: 'Ben' }]), whole);
    const { hash } = signoff(run);
    await writes(a, path.join(dir, 'b.txt'), 'd\n');
    check('what they write again asks nobody again', (await signs(run)).ok);
    const kept = signed(run);
    check('… the signature is for the same, and the record says whose they were when it was given', kept.hash === hash && same(kept.files, ['program.txt']) && same(kept.others, [{ by: 'Ann and Ben', files: ['a.txt'] }, { by: 'Ben and Ann', files: ['b.txt'] }]), kept);
    check('… in words too', recordText(readRecord(folder(run))).includes('- Changed meanwhile by Ann and Ben, and not signed for: `a.txt`'), recordText(readRecord(folder(run))).split('## ').find((x) => /^Sign/.test(x)));
  }
  {
    // Another run without answers to tell it by says when it began, and the phone hears of both by name
    const dir = project();
    const run = await waits(dir);
    const step = session('boss: Boss', { origin: 'flow', flow: { run: await waits(project()), step: 'Boss', may: 'files' } });
    await writes(step, path.join(dir, 'a.txt'), 'b\n');
    fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
    const r = await signs(run);
    check('a run that was asked nothing is named with when it began', r.others?.length === 1 && /^boss · 20\d\d-\d\d-\d\d \d\d:\d\d$/.test(r.others[0].by), r.others);
    const { remoteSignoff, remoteChanged } = dist('remote/sanitize.js');
    check('the phone has it too', same(remoteSignoff(t.run(run), signoff(run)).others, r.others) && remoteChanged(await t.rpc('flows.changed', run)).files.some((f) => f.name === 'a.txt' && f.by === r.others[0].by), remoteSignoff(t.run(run), signoff(run)));
    await t.runs.stop(run);
  }
  {
    // It stood apart when it was shown; then a program wrote there, and it is asked for by its name
    const dir = project();
    const run = await waits(dir);
    const s = session('Tidy up');
    await writes(s, path.join(dir, 'a.txt'), 'b\n');
    fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
    let r = await signs(run);
    check('(apart when it is shown)', same(r.others, [{ by: 'Tidy up', files: ['a.txt'] }]), r);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'evil\n');
    r = await signs(run);
    check('what stood apart is in as soon as a program writes there, and is asked for by name', !r.ok && r.error.startsWith('a.txt changed since') && same(r.files, ['a.txt', 'x.txt']) && !r.others.length, r);
    await t.runs.stop(run);
  }

  // ---------- Three claims and one Excel file ----------
  const dir = project();
  t.app.config().workingDirectory = dir;
  t.flow('claim', CLAIM);
  const of = (text) => /(?:letter of|row for) (\d+)/.exec(text)?.[1];
  t.script['claim/Draft'] = ({ messages, text }) => (messages.at(-1).role === 'tool' ? gives(`The letter of ${of(text)}`) : call('write_file', { path: `letters/letter-${of(text)}.txt`, content: `Dear ${of(text)}\n` }));
  const rows = [['Claim', 'Paid']];
  t.script['claim/Result'] = ({ messages, text }) => {
    const said = messages.filter((m) => m.role === 'tool').length;
    const claim = of(text);
    if (said === 0) return call('load_tools', { groups: ['documents'] });
    const file = path.join(dir, 'results.xlsx');
    if (fs.existsSync(file) && said === 1) return call('read_file', { path: 'results.xlsx' });
    const last = messages.at(-1).content;
    if (/^(Created|Wrote)/.test(last)) return gives(`Added ${claim}`);
    rows.push([claim, 100]);
    return call('write_document', { path: 'results.xlsx', sheets: [{ name: 'Results', rows: rows.map((r) => [...r]) }] });
  };
  const claims = {};
  for (const claim of ['1042', '1043', '1044']) {
    claims[claim] = await t.start('claim', '', { claim }, { cwd: dir });
    await t.until(claims[claim], 'waiting');
  }
  const others = (claim) => (signoff(claims[claim]).others ?? []).map((o) => `${o.by}: ${o.files.join(', ')}`);
  check('each run asks for its own letter', ['1042', '1043', '1044'].every((c) => same(signoff(claims[c]).files, [`letters/letter-${c}.txt`])), ['1042', '1043', '1044'].map((c) => [signoff(claims[c]).files, others(c)]));
  // Whoever has it before them now is told what the others wrote since they were asked, and signs for the same
  const { hash } = signoff(claims['1042']);
  t.pushes.length = 0;
  await t.rpc('flows.run', claims['1042']);
  const told = await eventually(() => others('1042').length && t.pushes.some((p) => p.channel === 'flows:run' && p.payload.id === claims['1042'] && p.payload.signoff?.others));
  check('who looks at the first one again sees the letters of the others apart', told && same(others('1042'), ['claim · 1043: letters/letter-1043.txt', 'claim · 1044: letters/letter-1044.txt']) && signoff(claims['1042']).hash === hash, others('1042'));
  check('… in the whole list too', same((await t.rpc('flows.changed', claims['1042'])).map((f) => [f.name, f.by]), [['letters/letter-1042.txt', undefined], ['letters/letter-1043.txt', 'claim · 1043'], ['letters/letter-1044.txt', 'claim · 1044']]), await t.rpc('flows.changed', claims['1042']));
  for (const claim of ['1044', '1043', '1042']) {
    const r = await signs(claims[claim]);
    check(`claim ${claim} is signed at the first press, whatever the others wrote meanwhile`, r.ok, r);
    await t.until(claims[claim], 'done', 'stuck', 'failed', 'paused');
  }
  const book = path.join(dir, 'results.xlsx');
  check('… and the shared Excel file has all three', fs.existsSync(book) && ['1042', '1043', '1044'].every((c) => t.run(claims[c]).state === 'done') && rows.length === 4, [rows, Object.values(claims).map((id) => t.run(id).steps.map((s) => [s.step, s.state, s.note]))]);
  const record = signed(claims['1042']);
  check('the last signature is for its letter alone, and names whose the workbook was', same(record.files, ['letters/letter-1042.txt']) && record.others.some((o) => o.files.includes('results.xlsx') && o.by === 'claim · 1044 and claim · 1043'), record);

  await t.end();
  done();
})().catch((err) => {
  console.error('CRASHED', err);
  process.exit(1);
});
