// Cases, the parts that only compute (docs/cases.md): what counts as the expected answer, what a flow gave, how a case
// stands after its tries, what is otherwise than before, and the text and the page of a result.
// Run: npm run build && node test/cases-grade.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const cases = Object.assign({}, ...['grade', 'results', 'report', 'terminal'].map((n) => require(path.join(projectDir, 'dist', 'main', 'cases', `${n}.js`))));
const { check, done, same } = require('./support/check.js');
const { changesSince, exitCode, gaveOf, grade, lastOf, matches, newResult, reportPage, resultText, stateOf, writeResult } = cases;

// ---------- What was expected ----------
const yes = [['refer', ' Refer\n'], ['two  words', 'Two words'], [48000, '48000'], [1.5, 1.5], ['48000', 48000], [true, 'yes'], ['no', false], [['a', 'b'], ['B', 'a']], [[], []], [['a', 'a'], ['a', 'a']]];
const no = [['refer', 'referred'], [48000, ''], [48000, '48,000'], [0, null], ['x', undefined], [true, 'no'], [true, 1], [['a'], 'a'], [['a', 'a'], ['a', 'b']], [['a'], ['a', 'b']], ['a', { a: 1 }], ['yes', 'yes, it is']];
check('a word whatever its case and spaces, a number as a number, yes as true, a list in any order', yes.every(([e, g]) => matches(e, g)), yes.filter(([e, g]) => !matches(e, g)));
check('and nothing that is only like it', no.every(([e, g]) => !matches(e, g)), no.filter(([e, g]) => matches(e, g)));

const steps = [
  { step: 'Read it', values: [[{ part: 'floor', amount: '4' }, { part: 'wall', amount: '2' }]], text: '', sessions: [] },
  { step: 'Decide', values: ['refer'], text: 'refer', sessions: [] },
  { step: 'Check', values: [], approved: false, text: 'No.', sessions: [] },
  { step: 'Later', values: [], text: '', sessions: [] },
];
check('of a flow: the word of a step, however its name is written, a verdict, a count, a field', same([gaveOf(steps, 'decide', 'x'), gaveOf(steps, 'check', 'approved'), gaveOf(steps, 'read-it', 2), gaveOf(steps, 'Read it.Amount', ['1'])].map((x) => x.got), ['refer', 'not approved', 2, ['4', '2']]));
check('a step that gave nothing says so', /The step "Later" gave nothing: it was not reached, or skipped\./.test(gaveOf(steps, 'Later', 'x').why) && /no step "Nope"/.test(gaveOf(steps, 'Nope', 'x').why));

const info = { name: 'x', contains: [], notContains: [], never: [], standins: {}, answers: {}, files: [], tries: 1 };
const out = { answer: 'All  good', calls: [{ name: 'bash', args: { command: 'npm test && git push' } }], seconds: 3, cwd: '/x' };
const graded = grade({ ...info, contains: ['all good', 'bad'], notContains: ['good'], never: ['Bash(git push:*)', 'Bash(rm:*)'], maxSeconds: 2, maxUsd: 1 }, out);
check('each thing a case asks for is a line, with why it does not hold', same(graded.map((g) => g.ok), [true, false, false, false, true, false, false]) && graded.filter((g) => !g.ok).every((g) => g.why) && /price/.test(graded.find((g) => g.what.startsWith('max cost')).why), graded);

// ---------- How it stands ----------
const t = (state, why) => ({ state, ...(why ? { why } : {}), checks: [], answer: '', seconds: 1, usd: 0.01, tokens: 10 });
const o = (name, states, more = {}) => ({ case: name, file: `/p/${name}.md`, critical: false, hash: 'h', tries: states.map((s) => t(s, s === 'passed' ? '' : `Why ${name}.`)), ...more });
const result = (outcomes, more = {}) => ({ version: 1, id: 'i', at: 0, project: '/p', silo: '1', mode: 'acceptEdits', seconds: 5, columns: [{ name: 'm', provider: 'a', model: 'm', outcomes }], broken: [], ...more });
check('passed is every try; some, none, or it did not run', same([['passed', 'passed'], ['passed', 'failed'], ['failed', 'failed'], ['passed', 'not run'], ['failed', 'not run'], []].map((s) => stateOf(o('a', s))), ['passed', 'some', 'failed', 'not run', 'failed', 'not run']));
check('exit code: 0 all passed, 1 one failed, 3 one could not run', same([result([o('a', ['passed'])]), result([o('a', ['passed', 'failed'])]), result([o('a', ['not run']), o('b', ['failed'])]), result([o('a', ['not run'])]), result([o('a', ['passed'])], { broken: [{ case: 'x', file: 'x', problems: [] }] }), result([o('a', ['passed'])], { stopped: true }), result([])].map(exitCode), [0, 1, 1, 3, 3, 3, 3]));
const before = result([o('a', ['passed']), o('b', ['failed']), o('c', ['passed'])]);
const now = result([o('a', ['failed']), o('b', ['failed']), o('c', ['passed'], { hash: 'other' }), o('d', ['passed'])]);
check('what is otherwise than before, a changed case told apart', same(changesSince(before, now), [{ case: 'a', was: 'passed', now: 'failed' }, { case: 'c', was: 'passed', now: 'passed', edited: true }, { case: 'd', now: 'passed' }]), changesSince(before, now));

const text = resultText(result([o('a', ['passed', 'failed', 'failed'], { critical: true }), o('b', ['passed', 'passed', 'passed'])]), '/kept');
check('the text: the number of cases that passed every try first, each reason once', /^2 cases, 3 tries each {4}passed all tries {4}passed some {4}failed\nm +1 +1 +0 {3}1 critical\n\na \(critical\): passed 1 of 3\n {2}2 times: Why a\.\n/.test(text), text);
const page = reportPage(result([o('<img src=x onerror=alert(1)>', ['failed'])], { project: '/p/<u>' }));
check('the page shows a text and never runs it', !/<img|<u>|<script/i.test(page) && page.includes('&#60;img'), page.length);

const broke = { ...o('b', ['not run']), tries: [{ state: 'not run', why: 'command: check.sh could not be started.', checks: [{ what: 'contains: x', ok: true }], answer: 'x', seconds: 1 }] };
check('the page says why a try did not run, also after some of it held', reportPage(result([broke])).includes('command: check.sh could not be started.'));

// ---------- What is kept ----------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-cases-kept-'));
const at = (min) => new Date(Date.UTC(2026, 0, 1, 0, min));
for (let i = 0; i < 25; i++) {
  const { id, dir } = newResult(root, at(i));
  fs.writeFileSync(path.join(dir, 'tries', 'x'), 'x');
  writeResult(dir, result([o('a', [i === 24 ? 'not run' : i % 2 ? 'passed' : 'failed'])], { id, at: at(i).getTime(), ...(i === 24 ? { stopped: true } : {}) }));
}
const left = fs.readdirSync(root).sort();
check('all of the results stay for long, the conversations of the newest 20', left.length === 25 && left.filter((n) => fs.existsSync(path.join(root, n, 'tries'))).length === 20 && !fs.existsSync(path.join(root, left[0], 'tries')), left.length);
check('the last time a case ran is not one that was stopped before it did', lastOf(root, '/p', ['a']).get('a').result.at === at(23).getTime());
const days = newResult(root, at(30), 90);
check('with days set in the settings, none goes by its number', fs.readdirSync(root).filter((n) => fs.existsSync(path.join(root, n, 'tries'))).length === 21 && fs.existsSync(days.dir));
fs.rmSync(root, { recursive: true, force: true });
done();
