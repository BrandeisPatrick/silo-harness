// Flows on the command line while nobody looks (bin/silo.js, src/main/flows/unattended.ts): what could not be done is
// asked about once, with a command for each answer, and a provider that does not answer is waited for.
// Run: npm run build && node test/flows-run-batch.js
const fs = require('node:fs');
const path = require('node:path');
const { tmp, data, write, start, run, mine, env, runName, suite } = require('./support/flow-cli.js');
const { gives, stuck, projectDir } = require('./support/flow-app.js');
const { check, same, waitFor } = require('./support/check.js');

const items = (n) => gives(Array.from({ length: n }, (_, i) => ({ id: `C-00${i + 1}` })));
const journal = (id) => fs.readFileSync(path.join(data, 'runs', 'flows', id, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

suite(async ({ script }) => {
  // ---------- What could not be done ----------
  {
    mine('contracts', '## List\n- gives: list of id\nDo.\n\n## Read\n- each: contract in List, at most 60\nRead {contract}.\n\n## Report\nDo.');
    script.List = items(5);
    script.Read = ({ entry, n }) => (n < 3 && (entry === 2 || entry === 4) ? stuck(`Page ${entry} is a scan.`) : gives(`read ${entry}`));
    script.Report = gives('The report');
    let r = await run('--flow', 'contracts');
    const id = runName(r);
    check('one question at the end, each by its name and why: exit 4', r.code === 4 && same([...r.out.matchAll(/^## (.*)$/gm)].map((m) => m[1]), ['Read: C-002', 'Read: C-004']) && r.out.includes('Page 4 is a scan.'), [r.code, r.out]);
    check('the command for each answer is there to paste', r.err.includes('2 of 5 in "Read" could not be done.') && [`--resume ${id} --again`, `--resume ${id} --send-back "…"`, `--resume ${id} --approve`, `--resume ${id} --end`].every((c) => r.err.includes(c)), r.err);
    r = await run('--resume', id, '--again', '--json');
    const json = JSON.parse(r.out);
    check('tried again without a note; a program reads why it waits', r.code === 4 && json.waits.why === 'stuck' && journal(id).filter((e) => e.t === 'begin' && e.step === 'Read').length === 7, [r.code, json.waits]);
    r = await run('--resume', id, '--approve');
    check('gone on without them, and it is said that they are not done', r.code === 0 && r.out === 'The report\n' && /done +Read .*3 of 5, 2 let through/.test(r.err) && /\nLet through without a result: Read: C-002; Read: C-004, by /.test(r.err) && /done, 2 let through/.test((await start(['list'], 'flow').ended).out), r);
    mine('alone', '## Look\nDo.\n\n## Report\nDo.');
    script.Look = stuck('No access.');
    r = await run('--flow', 'alone');
    r = await run('--resume', runName(r), '--approve');
    check('one step alone: never "done"', /let through +Look .*by /.test(r.err) && !/done +Look/.test(r.err), r.err);
    r = await run('--flow', 'alone');
    const over = JSON.parse((await run('--resume', runName(r), '--approve', '--json')).out);
    check('… and a program reads it too', over.ok && over.through.length === 1 && over.steps[0].through === 1 && !over.steps[1].through, over);
    script.Read = stuck('A scan.');
    r = await run('--flow', 'contracts', '--json');
    const other = JSON.parse(r.out).run;
    r = await run('--resume', other, '--end');
    check('ended: that is what was asked for, so exit 0, and it cannot go on', r.code === 0 && journal(other).at(-1).t === 'stop' && (await run('--resume', other, '--again')).code === 2, r);
    r = await run('--resume', 'last', '--approve', '--end');
    check('one answer at a time', r.code === 2 && /--approve and --end do not go together/.test(r.err), r.err);
  }

  // ---------- A provider that is down ----------
  {
    // (the tries of one request, and the first wait, take no time here)
    const quick = write(path.join(tmp, 'quick.js'), `const at = (f) => require(${JSON.stringify(path.join(projectDir, 'dist/main'))} + '/' + f);
if (/silo\\.js$/.test(process.argv[1])) { at('providers/retry.js').retryTiming.sleep = async () => {}; Object.assign(at('flows/patience.js').patience, { waits: [Number(process.env.WAIT), 3600000], lookMs: 50 }); }`);
    const before = env.NODE_OPTIONS;
    env.NODE_OPTIONS = `${before} --require ${quick}`;
    env.WAIT = '300';
    mine('one', '## One\nDo.');
    let fails = 6;
    script.One = () => (fails-- > 0 ? { status: 503, error: 'down for maintenance', passes: true } : gives('back'));
    let r = await run('--flow', 'one');
    check('it waits, says until when and why, and goes on by itself', r.code === 0 && r.out === 'back\n' && /Waits for the provider, tries again at \d\d:\d\d\. .*down for maintenance/.test(r.err), r);
    env.WAIT = '3600000';
    fails = Infinity;
    const p = start(['--flow', 'one']);
    await waitFor(() => /tries again at/.test(p.err), 15000, 'it waits');
    const list = await start(['list'], 'flow').ended;
    check('the list of runs says so too', /waits for the provider, tries again at \d\d:\d\d, at "One"/.test(list.out), list.out);
    p.child.kill('SIGINT');
    r = await p.ended;
    const id = runName(r);
    check('stopped meanwhile, it says how to go on', r.code === 130 && r.err.includes(`--resume ${id}`), r.err);
    fails = 0;
    r = await run('--resume', id);
    check('and whoever goes on with it does not wait for the hour', r.code === 0 && r.out === 'back\n', r);
    env.NODE_OPTIONS = before;
  }
});
