// silo run --flow <name> --each (bin/silo-each.js, src/main/run-each.ts): one run for each file or each line of a list, a
// few at a time, each with its own journal and signature; one table and one exit code for all of them.
// Run: npm run build && node test/flows-run-each.js
const fs = require('node:fs');
const path = require('node:path');
const { cwd, data, tmp, start, run, mine, write, suite } = require('./support/flow-cli.js');
const { dist, gives } = require('./support/flow-app.js');
const { check, same, waitFor } = require('./support/check.js');

const file = (name, text = 'x') => write(path.join(cwd, name), text);
const folders = () => (fs.existsSync(path.join(data, 'runs', 'flows')) ? fs.readdirSync(path.join(data, 'runs', 'flows')) : []);
const journal = (id) => fs.readFileSync(path.join(data, 'runs', 'flows', id, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

suite(async ({ script, settings }) => {
  // ---------- What it stands for ----------
  {
    const { startsOf } = dist('run-each.js');
    const of = (each) => startsOf(each, cwd).starts;
    const wrong = (each) => {
      try {
        startsOf(each, cwd);
      } catch (err) {
        return err.usage && err.message;
      }
      return '';
    };
    for (const f of ['contracts/c10.docx', 'contracts/c9.docx', 'contracts/C11.DOCX', 'contracts/~$c9.docx', 'contracts/.c1.docx', 'contracts/notes.txt', 'contracts/old/c1.docx', 'top.docx']) file(f);
    check('files by a pattern, 9 before 10, whatever the case; none that Word or the system hides', same(of('contract=contracts/*.docx'), ['contracts/c9.docx', 'contracts/c10.docx', 'contracts/C11.DOCX'].map((contract) => ({ contract }))), of('contract=contracts/*.docx'));
    check('through folders with **, and by a whole path', of('contract=**/*.docx').length === 5 && same(of(`c=${cwd}/contracts/*.txt`), [{ c: `${cwd}/contracts/notes.txt` }]), of('contract=**/*.docx'));
    file('claims.txt', '1042\r\n\n  1043 \n1042\n1044 = last\n');
    const list = startsOf('claim=@claims.txt', cwd);
    check('a line of a list for each; one that is there twice runs once, and is named', same(list, { starts: [{ claim: '1042' }, { claim: '1043' }, { claim: '1044 = last' }], twice: ['1042'] }), list);
    file('claims.csv', 'claim;amount\n1042;"1,5"\n;\n1043;\n');
    check('a table, whose first line says what each column is', same(of('claims.csv'), [{ claim: '1042', amount: '1,5' }, { claim: '1043', amount: '' }]) && same(of('@claims.csv'), of('claims.csv')), of('claims.csv'));
    check('a folder, nothing found, or no name: it says what to write', /contracts\/ is a folder\. .*"contract=contracts\/\*"/.test(wrong('contract=contracts/')) && /no file here is called x\*\./.test(wrong('contract=x*')) && /--each "claim=@list"/.test(wrong('claim=list')) && /in quotes/.test(wrong('contracts/*.docx')) && /missing\.txt could not be read \(ENOENT\)/.test(wrong('claim=@missing.txt')), [wrong('contract=contracts/'), wrong('contract=x*'), wrong('claim=list')]);
    file('many.txt', Array.from({ length: 201 }, (_, i) => i).join('\n'));
    check('no more than 200 at once', /201 runs, and 200/.test(wrong('claim=@many.txt')), wrong('claim=@many.txt'));
  }

  // ---------- Six of them ----------
  const asks = 'asks:\n  claim: Which claim?\n';
  {
    settings({ prices: { 'mock-model': { input: 1, output: 1 } } });
    mine('claim', '## Decide\nDecide {claim}.\n\n## Sign\n- person: you\nPay {claim}?\n\n## Pay\nPay {claim}.', asks);
    file('six.txt', '1042\n1043\n1044\n1045\n1046\n1047\n');
    let at = 0;
    let most = 0;
    script.Decide = ({ text }) => {
      most = Math.max(most, ++at);
      setTimeout(() => at--, 150);
      return gives(`Pay ${/Decide (\d+)/.exec(text)[1]}.`, { delayMs: 150 });
    };
    script.Pay = ({ text }) => gives(`Paid ${/Pay (\d+)/.exec(text)[1]}.`);
    let r = await run('--flow', 'claim', '--each', 'claim=@six.txt');
    const rows = r.out.trim().split('\n');
    const ids = rows.slice(1).map((l) => /\d{8}-\d{6}-[0-9a-f]+/.exec(l)[0]);
    check('one table, a line for each, in the order of the list; they wait: exit 4', r.code === 4 && rows.length === 7 && /^FOR +STATE +RUN/.test(rows[0]) && rows.slice(1).every((l, i) => new RegExp(`^${1042 + i} +waits for you +\\S+ +Sign$`).test(l)), [r.code, r.out]);
    check('each is a run of its own, with its journal and its question', new Set(ids).size === 6 && ids.every((id, i) => journal(id)[0].answers.claim === String(1042 + i) && journal(id).at(-1).t === 'ask'), ids);
    check('it says how many at a time, where each stops, how each went, and what to do now, once', /^6 runs, 3 at a time$/m.test(r.err) && /Each run stops at \$5, 60 min/.test(r.err) && (r.err.match(/begins/g) ?? []).length === 6 && /6 of 6/.test(r.err) && /6 runs: 6 wait for you\./.test(r.err) && (r.err.match(/--approve/g) ?? []).length === 1, r.err);
    for (const id of ids.slice(0, 2)) await run('--resume', id, '--approve');
    check('each is signed by itself', ids.map((id) => journal(id).some((e) => e.t === 'signed')).join() === 'true,true,false,false,false,false');
    r = await run('--flow', 'claim', '--each', 'claim=@six.txt', '--parallel', '2', '--json', '--record', path.join(tmp, 'records'));
    const json = JSON.parse(r.out);
    check('a program reads each result with what it was started with, and what all came to', r.code === 4 && !json.ok && json.runs.length === 6 && json.runs[2].answers.claim === '1044' && json.runs[2].waits.step === 'Sign' && json.spent.tokens === json.runs.reduce((n, x) => n + x.spent.tokens, 0) && json.spent.usd > 0, r.out.slice(0, 600));
    check('a record for each, by what it is about', same(fs.readdirSync(path.join(tmp, 'records')).sort(), ['1042.md', '1043.md', '1044.md', '1045.md', '1046.md', '1047.md']), fs.readdirSync(path.join(tmp, 'records')));
    check('no more at once than was asked for', most <= 3 && most > 1, most);
    r = await run('--flow', 'claim', '--each', 'claim=@six.txt', '--stream');
    const events = r.out.trim().split('\n').map((l) => JSON.parse(l));
    check('as a stream, each event says of which run it is; the last is of all', events[0].type === 'each' && events.slice(1, -1).every((e) => e.type === 'notice' || e.of.about) && events.filter((e) => e.type === 'step').every((e) => e.of.run) && events.at(-1).type === 'end' && !events.at(-1).of && events.at(-1).runs.length === 6, events.slice(0, 3));
  }

  // ---------- When it does not go well ----------
  {
    mine('quick', '## Do\nDo {claim}.', asks);
    script.Do = ({ text }) => (/104[35]/.test(text) ? { status: 400, error: 'too long' } : gives('Fine.\nReally.'));
    let r = await run('--flow', 'quick', '--each', 'claim=@six.txt');
    check('one that fails stops no other: exit 1, and the table says which and why', r.code === 1 && (r.out.match(/ done /g) ?? []).length === 4 && /^1043 +failed .*too long/m.test(r.out) && /^1042 +done .*Fine\. Really\.$/m.test(r.out) && /4 done, 2 failed/.test(r.err), r);
    let before = folders().length;
    r = await run('--flow', 'quick', '--each', 'claims=@six.txt');
    check('what is wrong with all of them is said once, and none starts', r.code === 2 && /does not ask for "claims"\. It asks for: claim/.test(r.err) && folders().length === before, r);
    r = await run('--flow', 'quick', '--each', 'claims.csv');
    check('… a column too many as well', r.code === 2 && /does not ask for "amount"/.test(r.err) && folders().length === before, r.err);
    r = await run('--flow', 'quick', '--each', 'claim=@six.txt', '--answer', 'claim=1');
    check('an answer for all that each has too', r.code === 2 && /"claim" is in --answer too/.test(r.err), r.err);
    r = await run('--resume', 'last', '--each', 'claim=@six.txt');
    check('it is for new runs', r.code === 2 && /--each starts new runs/.test(r.err) && (await run('--flow', 'quick', '--parallel', '2', '--answer', 'claim=1')).code === 2, r.err);
    file('gaps.csv', 'claim\n1042\n""\n');
    script.Do = gives('Fine.');
    fs.writeFileSync(path.join(cwd, 'gap.csv'), 'claim,more\n1042,a\n,b\n');
    mine('two', '## Do\nDo {claim} {more}.', 'asks:\n  claim: Which claim?\n  more: What more?\n');
    r = await run('--flow', 'two', '--each', 'gap.csv');
    check('a line with a hole is that one’s: the others run', r.code === 1 && /^1042, a +done/m.test(r.out) && /^b +not started +"two" needs an answer to: Which claim\?/m.test(r.out), r);

    // Ctrl-C: those at work can go on, the rest did not begin
    let begun = 0;
    script.Do = () => {
      begun++;
      return gives('late', { delayMs: 20_000 });
    };
    before = folders().length;
    const p = start(['--flow', 'quick', '--each', 'claim=@six.txt', '--parallel', '2']);
    await waitFor(() => begun === 2, 15_000, 'two at work');
    p.child.kill('SIGINT');
    r = await p.ended;
    check('stopped: the two at work are kept to go on with, and the others are named', r.code === 130 && (r.out.match(/ paused /g) ?? []).length === 2 && (r.out.match(/ not started/g) ?? []).length === 4 && folders().length === before + 2, r);
  }

  // ---------- More of them than are kept ----------
  {
    script.Do = gives('Fine.');
    file('sixty.txt', Array.from({ length: 60 }, (_, i) => `c${i}`).join('\n'));
    const r = await run('--flow', 'quick', '--each', 'claim=@sixty.txt', '--parallel', '8', '--json');
    const json = JSON.parse(r.out);
    check('all sixty are there at the end, more than are kept of single ones', r.code === 0 && json.ok && json.runs.length === 60 && json.runs.every((x) => fs.existsSync(path.join(x.results, '..', 'journal.jsonl'))), [r.code, json.runs?.length, r.err.slice(0, 500)]);
  }
});
