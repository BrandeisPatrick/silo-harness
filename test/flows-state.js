// Unit checks for a flow's journal and what is worked out from it (src/main/flows/journal.ts, state.ts, next.ts): which
// step comes next, loops, entries, signatures and limits, with no session and no model.
// Run: npm run build && node test/flows-state.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const at = (f) => require(path.join(projectDir, 'dist/main/flows', f));
const { parseFlow, mayStart } = at('parse.js');
const { Journal, readJournal, newRunId, runIds } = at('journal.js');
const { replay, apply, runOf, summaryOf } = at('state.js');
const { nextMove } = at('next.js');
const { handed, inputOf, openProblems } = at('material.js');
const { limitsFor, limitReached, badLimits, limitsTyped } = at('limits.js');
const { readLimits } = at('parse.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flows-state-'));
const MIN = 60_000;

/** A run on a journal of its own, with a script in place of the agents: script[step] is an outcome or a function */
class Play {
  constructor(text, { answers = {}, limits = { usd: 5, minutes: 60 } } = {}) {
    this.flow = parseFlow(`---\nname: a\ndescription: b\nasks:\n  week: Which?\n---\n${text}`, { file: '/p/a.md', source: 'project' });
    if (!mayStart(this.flow)) throw new Error(JSON.stringify(this.flow.problems));
    this.id = newRunId(Date.now());
    this.journal = Journal.create(root, this.id, text);
    this.clock = 1000;
    this.ms = 0;
    this.began = [];
    this.sessions = 0;
    this.state = replay([this.journal.add({ t: 'start', id: this.id, flow: this.flow, cwd: '/p', answers, limits }, this.clock, 0)]);
  }
  add(fact) {
    apply(this.state, this.journal.add(fact, ++this.clock, this.ms));
  }
  /** Goes on until a person is needed, it is over, or `until` says stop */
  go(script = {}, until = () => false) {
    for (let i = 0; i < 500; i++) {
      const move = nextMove(this.state, this.ms, this.wall);
      if (!move || until(this)) return this.run();
      if (move.write) this.add(move.write);
      else if (move.ask) {
        this.add({ t: 'ask', ...move.ask, hash: `h${++this.sessions}` });
        return this.run();
      } else {
        for (const { step, unit } of move.begin) {
          const id = { step: step.step.name, ...(unit.entry === undefined ? {} : { entry: unit.entry }) };
          const fresh = !unit.session;
          const session = unit.session ?? `s${++this.sessions}`;
          this.began.push({ ...id, session, fresh, again: unit.again, given: unit.given, gets: handed(this.state, step.step) });
          this.add({ t: 'begin', ...id, session });
        }
        for (const { step, unit } of move.begin) {
          const id = { step: step.step.name, ...(unit.entry === undefined ? {} : { entry: unit.entry }) };
          const s = script[step.step.name];
          const out = typeof s === 'function' ? s({ entry: unit.entry, round: step.round, unit }) : s;
          if (out && out.fail) this.add({ t: 'fail', ...id, why: out.fail, ...(out.own ? { own: true } : {}) });
          else if (out && out.later) this.add({ t: 'later', ...id, why: out.why, until: out.later, nth: out.nth });
          else this.add({ t: 'done', ...id, out: out ?? { text: `${step.step.name} ${step.round}` } });
        }
      }
    }
    throw new Error('it goes on for ever');
  }
  sign(approve, more = {}) {
    this.add({ t: 'signed', step: this.state.ask.step, hash: this.state.ask.hash, approve, ...more });
  }
  run() {
    const fromDisk = replay(readJournal(this.journal.dir));
    if (!same(runOf(fromDisk), runOf(this.state))) check('the journal alone says the same as the run', false, { disk: runOf(fromDisk), run: runOf(this.state) });
    return runOf(this.state);
  }
  step(name) {
    return this.run().steps.find((s) => s.step === name);
  }
  beganSteps() {
    return this.began.map((b) => (b.entry === undefined ? b.step : `${b.step}#${b.entry}`));
  }
}
const no = (...problems) => ({ text: 'no', approved: false, problems });
const yes = { text: 'fine', approved: true };

// ---------- One after the other ----------
{
  const p = new Play('## A\nOne.\n\n## B\nTwo.\n');
  check('a new run stands at its first step', p.run().state === 'running' && summaryOf(p.state).at === 'A' && p.step('A').state === 'todo' && p.step('A').round === 0);
  const run = p.go();
  check('steps run in the order of the file, and the run is done', run.state === 'done' && same(p.beganSteps(), ['A', 'B']) && run.endedAt > run.startedAt, run.state);
  check('without gets, a step gets the one before it', same(p.began[1].gets, [{ from: 'A', text: 'A 1' }]) && same(p.began[0].gets, []));
  check('a done run is at no step', summaryOf(p.state).at === undefined && run.steps.every((s) => s.state === 'done' && s.round === 1));
}

// ---------- Side by side ----------
{
  const p = new Play('## First\nx\n\n## Read\n- gets: First\n\n### Sales\nx\n\n### Support\nx\n\n## Write\n- gets: Read, First\nx\n');
  p.go({}, (x) => x.began.length === 3);
  check('the steps of a group start together', same(p.beganSteps(), ['First', 'Sales', 'Support']));
  p.go();
  check('a group hands on the results of the steps in it', same(p.began[3].gets.map((g) => g.from), ['Sales', 'Support', 'First']), p.began[3].gets);
  check('what the group gets, its steps get', same(p.began[1].gets.map((g) => g.from), ['First']));
  check('the run lists a group and then its steps', same(p.run().steps.map((s) => s.step), ['First', 'Read', 'Sales', 'Support', 'Write']));
}

// ---------- A loop ----------
const loop = '## Write\nx\n\n## Polish\n- gets: Write\nx\n\n## Check\n- gets: Polish\n- if not approved: back to Write, at most 2 times\nx\n\n## Send\n- gets: Polish\nx\n';
{
  const p = new Play(loop);
  let seen;
  const run = p.go({
    Check: ({ round }) => {
      if (round === 2) seen = p.run();
      return round < 3 ? no('the sum is wrong', 'no source') : yes;
    },
  });
  check('a check that does not approve sends the run back, as often as it takes', run.state === 'done' && same(p.beganSteps(), ['Write', 'Polish', 'Check', 'Write', 'Polish', 'Check', 'Write', 'Polish', 'Check', 'Send']), p.beganSteps());
  check('the loop is counted', same(run.loops, [{ from: 'Check', to: 'Write', used: 2, max: 2 }]) && p.step('Write').round === 3);
  const [w1, p1, c1, w2, p2, c2] = p.began;
  check('the maker goes on in its session, with the problems', w2.session === w1.session && same(w2.again.problems, ['the sum is wrong', 'no source']) && w2.again.from === 'Check');
  check('a step in between goes on in its session: what it got changed', p2.session === p1.session && p2.again.why === 'changed' && p2.gets[0].text === 'Write 2');
  check('a checker is new each round', c2.session !== c1.session && c2.fresh && !c2.again);
  check('a checker has a session a round, a maker one', p.step('Check').sessions.length === 3 && p.step('Write').sessions.length === 1 && p.step('Write').sessions[0].round === 3);
  check('while the run is back, the check says what it found', seen.steps[2].state === 'running' || seen.steps[2].state === 'done', seen.steps[2].state);
}
{
  const p = new Play('## Fix\nx\n\n## Tests\n- run: npm test\n- if not approved: back to Fix, at most 2 times\n');
  // An agent takes a minute, a command a second
  const takes = (ms, out) => () => ((p.clock += ms), out);
  p.go({ Fix: takes(MIN), Tests: ({ round }) => takes(1000, { text: 'x', approved: round === 3, exit: round < 3 ? 1 : 0 })() });
  const ms = (name) => p.step(name).endedAt - p.step(name).startedAt;
  check("the time of a step is that of its last round: what was done between two rounds is not in it", p.step('Tests').round === 3 && ms('Tests') < 1100 && ms('Fix') >= MIN && ms('Fix') < MIN + 100, [ms('Tests'), ms('Fix')]);
}
{
  const p = new Play(loop);
  p.go({ Check: no('a', 'b') }, (x) => x.beganSteps().filter((s) => s === 'Write').length === 1 && x.state.used.get('Check') === 1);
  check('the check shows that it did not approve, and how much', p.step('Check').state === 'refused' && p.step('Check').note === '2 problems' && p.step('Write').state === 'todo', p.step('Check'));
}
{
  const p = new Play(loop);
  let run = p.go({ Check: no('the sum is wrong') });
  check('a loop that ran out is stuck, and a person decides', run.state === 'stuck' && run.signoff?.step === 'Check' && /still does not approve after 2 tries/.test(run.reason), run.reason);
  check('it shows the open problems and what they are about', run.signoff.shows[0].markdown === '1. the sum is wrong' && run.signoff.shows[1].title === 'Write', run.signoff.shows);
  check('it went back twice, no more', p.beganSteps().filter((s) => s === 'Write').length === 3);
  p.sign(false, { note: 'Take the sum from the ledger.' });
  run = p.go({ Check: no('still wrong') });
  check('sent back by the person, the count starts anew', run.state === 'stuck' && p.beganSteps().filter((s) => s === 'Write').length === 6, p.beganSteps());
  const first = p.began.filter((b) => b.step === 'Write')[3];
  check('their note and the open problems go with it', first.again.note === 'Take the sum from the ledger.' && first.again.by === 'person' && same(first.again.problems, ['the sum is wrong']), first.again);
  p.sign(true);
  run = p.go();
  check('approved as it is, the run goes on', run.state === 'done' && p.beganSteps().at(-1) === 'Send');
}

// ---------- A check of several, and a command ----------
{
  const p = new Play('## Fix\nx\n\n## Review\n- if not approved: back to Fix, at most 3 times\n\n### Right\nx\n\n### Safe\nx\n\n### Tests\n- run: npm test\n');
  const run = p.go({ Right: ({ round }) => (round === 1 ? no('a case fails') : yes), Safe: yes, Tests: ({ round }) => (round === 1 ? { text: '1 failed\n[exit code: 1]', approved: false, exit: 1 } : { text: '48 passed\n[exit code: 0]', approved: true, exit: 0 }) });
  const back = p.began.filter((b) => b.step === 'Fix')[1];
  check('a group is judged together, and each problem names its step', run.state === 'done' && same(back.again.problems, ['Right: a case fails', 'Tests: `npm test` ended with exit code 1. What it printed:\n1 failed']), back.again.problems);
  check('a command says what it printed last', p.step('Tests').note === '48 passed', p.step('Tests').note);
}

// ---------- Only if ----------
{
  const text = '## Sort\n- gives: one of refund, question\nx\n\n## Refund\n- only if: Sort is refund\nx\n\n## Answer\nx\n';
  const p = new Play(text);
  p.go({ Sort: { text: 'question', value: 'question' } });
  check('a step whose word was not given is skipped, and says why', same(p.beganSteps(), ['Sort', 'Answer']) && p.step('Refund').state === 'skipped' && p.step('Refund').note === '"Sort" gave "question", not "refund"', p.step('Refund'));
  check('the step after a skipped one gets the one before that', p.began[1].gets[0].from === 'Sort');
  const q = new Play(text);
  q.go({ Sort: { text: 'refund', value: 'refund' } });
  check('with the word it runs', same(q.beganSteps(), ['Sort', 'Refund', 'Answer']));
}

// ---------- Each ----------
const each = '## Sort\n- gives: list of id, text\nx\n\n## Answer\n- each: ticket in Sort, at most 5\n{ticket}\n\n## Check\n- each: draft in Answer, at most 5\n- if not approved: back to Answer, at most 2 times\n{draft}\n\n## You\n- person: lead\n- gets: Answer\n- if not approved: back to Answer\nRead them.\n\n## Send\n- gets: Answer\nx\n';
const list = (n) => ({ text: 'list', value: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), text: `t${i + 1}` })) });
{
  const p = new Play(each);
  let most = 0;
  const count = ({ entry }) => {
    most = Math.max(most, p.state.steps.get('Answer').units.filter((u) => u.state === 'running').length);
    return { text: `answer ${entry + 1} v${p.state.steps.get('Answer').round}` };
  };
  let run = p.go({ Sort: list(7), Answer: count, Check: ({ entry, round }) => (round === 1 && (entry === 1 || entry === 3) ? no(`bad ${entry}`) : yes) });
  check('one session for each entry, three at a time, no more than the file says', p.step('Answer').sessions.length === 5 && most === 3 && same(p.step('Answer').progress, { done: 5, of: 5 }), { most, step: p.step('Answer').progress });
  check('what was left out is said', p.step('Answer').note === '2 left out: at most 5' && /2 more entries were not worked on/.test(run.signoff.shows[0].markdown), p.step('Answer').note);
  check('only the entries that were not approved go back', same(p.began.filter((b) => b.step === 'Answer').map((b) => b.entry), [0, 1, 2, 3, 4, 1, 3]) && same(p.began.filter((b) => b.step === 'Check').map((b) => b.entry), [0, 1, 2, 3, 4, 1, 3]), p.beganSteps());
  const again = p.began.filter((b) => b.step === 'Answer' && b.again);
  check('each to the session that made it, with its own problems', again[0].session === p.began.find((b) => b.step === 'Answer' && b.entry === 1).session && same(again.map((b) => b.again.problems), [['bad 1'], ['bad 3']]));
  check('the results stay in the order of the entries', same([...run.signoff.shows[0].markdown.matchAll(/answer (\d) v(\d)/g)].map((m) => m[1] + m[2]), ['11', '22', '31', '42', '51']), run.signoff.shows[0].markdown);
  check('an entry is given whole, with its fields', p.began.find((b) => b.step === 'Answer').given === 'id: 1\ntext: t1');
  p.sign(false, { note: 'Friendlier.', entries: [2] });
  run = p.go({ Answer: count, Check: yes });
  check('a person can send single entries back', p.began.filter((b) => b.step === 'Answer').length === 8 && p.began.filter((b) => b.step === 'Answer').at(-1).entry === 2 && run.state === 'waiting');
  p.sign(true);
  check('and approves the rest', p.go().state === 'done');
}
{
  const p = new Play(each);
  const run = p.go({ Sort: list(0) });
  check('an empty list is no fault: the step is over, and says so', run.state === 'waiting' && same(p.step('Answer').progress, { done: 0, of: 0 }) && /the list was empty/.test(run.signoff.shows[0].markdown), run.signoff?.shows);
  const q = new Play(each);
  let during;
  const stuck = q.go({ Sort: list(5), Answer: ({ entry }) => (entry === 4 && (during = q.run()), entry === 0 ? { text: 'no page for it', stuck: true } : { text: 'ok' }) });
  check('one entry that is stuck: the others go on to their end, and then a person decides', stuck.state === 'stuck' && q.began.filter((b) => b.step === 'Answer').length === 5 && stuck.signoff.shows[0].markdown === 'no page for it' && during.state === 'running' && during.steps[1].state === 'running' && same(during.steps[1].progress, { done: 3, of: 5, open: 1 }), [stuck.signoff, during.steps[1]]);
  q.sign(true);
  check('let go as it is, the others are done and it says so', /\(Not done: no page for it\)/.test(q.go({ Check: yes }).signoff.shows[0].markdown), q.run().signoff?.shows);
}
{
  const p = new Play('## Sort\n- gives: list of id\nx\n\n## Write\n- each: one in Sort, at most 5\n- may: change files\n{one}\n');
  let most = 0;
  p.go({ Sort: list(3), Write: () => ((most = Math.max(most, p.state.steps.get('Write').units.filter((u) => u.state === 'running').length)), { text: 'x' }) });
  check('entries that change files run one after the other', most === 1);
}

// ---------- What could not be done, and the others ----------
{
  const p = new Play(each);
  const bad = { 1: { text: 'It is a scan.', stuck: true }, 3: { fail: 'HTTP 400: too long', own: true } };
  let run = p.go({ Sort: list(5), Answer: ({ entry }) => bad[entry] ?? { text: `answer ${entry + 1}` } });
  check('stuck or ended in an error: one question at the end, with each by its name and why', run.state === 'stuck' && run.reason.startsWith('2 of 5 in "Answer" could not be done.') && same(run.signoff.shows, [{ title: 'Answer: 2, t2', markdown: 'It is a scan.' }, { title: 'Answer: 4, t4', markdown: 'It ended in an error: HTTP 400: too long' }]) && p.step('Answer').note === '2 of 5 could not be done' && same(p.step('Answer').progress, { done: 3, of: 5, open: 2 }), [run.reason, run.signoff.shows, p.step('Answer')]);
  p.sign(false);
  run = p.go({ Answer: ({ entry }) => (entry === 3 ? bad[3] : { text: 'read it' }) });
  check('tried again: only those, each in its session, and what is left is asked about', same(p.began.slice(-2).map((b) => [b.entry, b.fresh, b.again.why]), [[1, false, 'stuck'], [3, false, 'failed']]) && run.state === 'stuck' && run.signoff.shows.length === 1 && /^1 of 5 .* Try again, .* go on without it\.$/.test(run.reason), [p.began.slice(-2), run.reason]);
  p.sign(true, { by: 'ada' });
  run = p.go({ Check: yes });
  check('let through is not done: neither in the count nor in the note', same(p.step('Answer').progress, { done: 4, of: 5 }) && p.step('Answer').through === 1 && p.step('Answer').note === '4 of 5, 1 let through' && summaryOf(p.state).through === 1, p.step('Answer'));
  check('… and it stands above the signature after it, with who said so', same(run.signoff.through, ['Let through without a result: Answer: 4, t4, by ada']), run.signoff);
  check('gone on without it, the next steps read that it was not done', run.state === 'waiting' && /### 4\. 4, t4\n\(Not done: It ended in an error: HTTP 400: too long\)/.test(run.signoff.shows[0].markdown), run.signoff?.shows);
}
{
  // The key is refused: every other entry would end the same
  const p = new Play(each);
  let run = p.go({ Sort: list(5), Answer: ({ entry }) => (entry === 0 ? { text: 'x', stuck: true } : entry === 1 ? { fail: 'the key was refused' } : { text: 'ok' }) });
  check('an error that stops them all: nothing new starts, and it says so at once', run.state === 'failed' && /the key was refused/.test(run.reason) && p.began.filter((b) => b.step === 'Answer').length === 3, [run.state, run.reason]);
  p.add({ t: 'again', step: 'Answer', halted: true });
  run = p.go();
  check('put right, that one and the rest go on; what was stuck before is asked about at the end', same(p.began.slice(4).map((b) => b.entry), [1, 3, 4]) && run.state === 'stuck' && run.signoff.shows.length === 1 && run.signoff.shows[0].markdown === 'x', [p.beganSteps(), run.reason]);
}
{
  // As it was written before: no line says that the error was one entry's own, so the run stands still, as it did
  const p = new Play(each);
  for (const f of [{ t: 'open', step: 'Sort' }, { t: 'begin', step: 'Sort', session: 's1' }, { t: 'done', step: 'Sort', out: list(5) }, { t: 'go', from: 'Sort' }, { t: 'open', step: 'Answer' }, { t: 'begin', step: 'Answer', entry: 0, session: 's2' }, { t: 'fail', step: 'Answer', entry: 0, why: 'HTTP 500' }]) p.add(f);
  check('a run of before that stood at an error stands there still', p.go().state === 'failed' && !p.began.length);
  p.add({ t: 'again', step: 'Answer' });
  check('and goes on when the user says so', p.go({ Check: yes }).state === 'waiting' && p.began.filter((b) => b.step === 'Answer').length === 5);
}

{
  const p = new Play('## List\n- gives: list of id\nx\n\n## Do\n- each: thing in List, at most 5\nx {thing}\n\n## Check\n- if not approved: back to List, at most 1 time\n\ny\n\n## Sign\n- person: you\n');
  p.go({ List: { text: 'nothing found', stuck: true } });
  p.sign(true, { by: 'ada' });
  p.go({}, () => p.state.at === 1);
  check('let through by whoever said so', p.step('List').note === 'let through by ada' && p.run().through.length === 1, p.step('List'));
  let run = p.go({ List: list(2), Check: no('all of it') });
  const got = p.began.find((b) => b.step === 'Check').gets[0].text;
  check('a list that was let through is no empty list', /^\(There was nothing to work on: "List" gave no list\.\)$/.test(got), got);
  // (the check sent it back: this time there is one)
  check('done after all, it is let through no longer', run.signoff.why === 'loop' && !run.signoff.through && !run.through && !p.step('List').through, run.signoff);
  p.sign(true, { by: 'bob' });
  run = p.go();
  check('… and a person who goes on: that is no approval by the check', p.step('Check').note === 'let through by bob' && same(run.signoff.through, ['Let through though a check did not approve: Check, by bob']), [p.step('Check'), run.signoff]);
  p.sign(true);
  check('it is on the run when it is over', p.go().state === 'done' && p.run().through.length === 1);
}

// ---------- The provider does not answer ----------
{
  const p = new Play(each);
  p.wall = 1000;
  let run = p.go({ Sort: list(5), Answer: ({ entry }) => (entry < 2 ? { later: 5000, nth: 1, why: 'HTTP 500' } : { text: 'ok' }) });
  check('it waits, and nothing of the step starts before its time; what ran beside it is done', run.state === 'running' && same(run.later, { until: 5000, why: 'HTTP 500' }) && same(summaryOf(p.state).later, run.later) && p.step('Answer').state === 'running' && p.step('Answer').later === 5000 && p.began.length === 4 && same(p.step('Answer').progress, { done: 1, of: 5 }), [run.later, p.step('Answer'), p.beganSteps()]);
  p.wall = 5000;
  run = p.go({ Answer: ({ entry }) => (entry === 0 ? { later: 9000, nth: 2, why: 'HTTP 502' } : { text: 'ok' }) });
  check('then all of them go on, in their sessions', same(p.began.slice(4).map((b) => [b.entry, b.fresh]), [[0, false], [1, false], [3, true]]) && run.later.until === 9000, p.began.slice(4));
  p.add({ t: 'resume' });
  run = p.go({ Check: yes });
  check('and at once when the user says so', run.state === 'waiting' && !run.later && !p.step('Answer').later);
}
{
  const p = new Play('## A\nx\n');
  p.wall = 1000;
  p.go({ A: { later: 5000, nth: 1, why: 'x' } });
  p.wall = 6000;
  p.go({ A: () => (p.add({ t: 'spent', session: 's1', tokens: 10 }), { later: 7000, nth: 1, why: 'x' }) });
  const { nth } = p.state.steps.get('A').later;
  p.add({ t: 'pause', reason: 'x', hand: true });
  check('paused, it waits for nothing but the user', p.run().state === 'paused' && !p.run().later);
  p.wall = 8000;
  p.add({ t: 'resume' });
  p.add({ t: 'begin', step: 'A', session: 's1' });
  p.add({ t: 'spent', session: 's1', tokens: 20 });
  check('an answer in between makes the next failure a first one', nth === 1 && p.state.steps.get('A').later === undefined);
}

// ---------- A signature ----------
const sign = '## Write\nx\n\n## Check\n- gets: Write\n- if not approved: back to Write, at most 2 times\nx\n\n## Sign\n- person: head of sales\n- gets: Write\n- if not approved: back to Write\nGood for {week}, {today}?\n\n## Send\nx\n';
{
  const p = new Play(sign, { answers: { week: '51' } });
  let run = p.go({ Check: ({ round }) => (round < 3 ? no('x') : yes) });
  check('the run waits for the person, who sees what is signed', run.state === 'waiting' && run.signoff.person === 'head of sales' && /^Good for 51, \d{4}-\d\d-\d\d\?$/.test(run.signoff.text) && run.signoff.shows[0].markdown === 'Write 3' && p.step('Sign').waits === 'signature', run.signoff);
  p.sign(false, { note: 'Shorter, please.' });
  run = p.go({ Check: ({ round }) => (round < 6 ? no('x') : yes) });
  check('sent back, the checks before the person count anew', run.state === 'waiting' && run.loops[0].used === 2 && run.loops[1].used === 1, run.loops);
  check('the note goes to the maker', p.began.filter((b) => b.step === 'Write')[3].again.note === 'Shorter, please.');
  p.sign(true, { note: 'Good.' });
  run = p.go();
  check('what was signed goes on, with what the person adds', run.state === 'done' && p.began.at(-1).gets[0].text === 'Write 6\n\nThe person who signed adds: Good.' && p.step('Sign').note === 'signed', p.began.at(-1).gets);
}
{
  const p = new Play('## Write\nx\n\n## Sign\n- person: you\nGood?\n');
  p.go();
  p.sign(false, { note: 'no' });
  const run = p.go();
  check('sent back with nowhere to go, the run is stuck and says so', run.state === 'stuck' && /was sent back: no\. The flow does not say/.test(run.reason) && p.step('Sign').state === 'stuck', run.reason);
  p.add({ t: 'again', step: 'Sign' });
  check('and is asked again', p.go().state === 'waiting');
}

// ---------- Stuck, failed, cut off ----------
{
  const p = new Play('## A\nx\n\n## B\nx\n');
  let run = p.go({ A: { text: 'There is no file.', stuck: true } });
  check('a step that is stuck stops the run with its reason', run.state === 'stuck' && p.step('A').state === 'stuck' && p.step('A').note === 'There is no file.' && run.signoff.shows[0].markdown === 'There is no file.');
  p.sign(false, { note: 'It is in data/.' });
  run = p.go({ A: { fail: 'the model did not answer' } });
  check('sent back, it goes on in its session with the note', p.began[1].session === p.began[0].session && p.began[1].again.note === 'It is in data/.' && p.began[1].again.why === 'stuck');
  check('an error fails the run, with the step in the reason', run.state === 'failed' && run.reason === '"A" ended in an error: the model did not answer' && p.step('A').state === 'failed');
  p.add({ t: 'again', step: 'A' });
  check('and it can be tried again', p.go().state === 'done' && p.began[2].again.why === 'failed' && p.began[2].session === p.began[0].session);
}
{
  const p = new Play('## A\nx\n\n## B\nx\n');
  p.add({ t: 'open', step: 'A' });
  p.add({ t: 'begin', step: 'A', session: 's1' });
  p.add({ t: 'wait', step: 'A', on: 'approval' });
  check('a step that waits for a card says so, and so does the run', p.step('A').waits === 'approval' && p.run().state === 'waiting' && p.step('A').sessions[0].state === 'waiting');
  p.add({ t: 'cut', step: 'A' });
  check('cut off, it is to do again', p.run().state === 'running' && p.step('A').state === 'todo');
  p.go();
  check('in the session it had, in the same round', p.began[0].session === 's1' && p.step('A').round === 1);
  const q = new Play('## A\nx\n');
  q.add({ t: 'open', step: 'A' });
  q.add({ t: 'begin', step: 'A', session: 's1' });
  q.add({ t: 'pause', reason: 'Because.' });
  check('paused, nothing starts, and the reason is there', q.go().state === 'paused' && q.run().reason === 'Because.' && q.began.length === 0 && q.step('A').state === 'waiting');
  q.add({ t: 'stop' });
  check('stopped, it says where', q.run().state === 'stopped' && q.run().reason === 'Stopped at "A".' && q.step('A').state === 'stopped' && nextMove(q.state, 0) === null);
}

// ---------- Going on from a run with a changed flow ----------
{
  /** What `p` gave in this step, as a run that goes on from it has it (reuse.ts) */
  const kept = (p, name) => {
    const { step, units } = p.state.steps.get(name);
    return { t: 'kept', step: name, of: units.length, units: units.map((u) => ({ ...(u.entry === undefined ? {} : { entry: u.entry, label: u.label }), out: u.out, input: inputOf(p.state, step, u.given), run: p.id, session: u.session, began: 1, at: 2 })) };
  };
  const flow = (more = '') => `## List\n- gives: list of id\nDo.\n\n## Read\n- each: contract in List, at most 9\nRead {contract}.\n\n## Sort\n- gets: Read\nSort.\n\n## Sign\n- person: you\n- gets: Sort\n- if not approved: back to Sort\nGood?\n\n## Letter\n- gets: Sort\nWrite.\n${more}`;
  const items = (...ids) => ({ text: 'the list', value: ids.map((id) => ({ id })) });
  const script = { List: items('A', 'B', 'C'), Read: ({ entry }) => ({ text: `read ${entry}` }), Sort: { text: 'sorted' }, Letter: { text: 'a letter' }, Report: { text: 'a report' } };
  const one = new Play(flow());
  one.go(script);
  one.sign(true, { by: 'ada' });
  one.go(script);
  const on = (text, names, of = one) => {
    const p = new Play(text);
    for (const n of names) p.add(kept(of, n));
    return p;
  };
  const all = ['List', 'Read', 'Sort', 'Letter'];

  const p = on(flow('\n## Report\nSay it.\n'), all);
  let run = p.go(script);
  check('what is kept is done without anybody doing it, up to the person', !p.began.length && run.state === 'waiting' && ['List', 'Read', 'Sort'].every((n) => p.step(n).note === 'kept') && p.step('Read').sessions.length === 3 && p.step('Read').sessions.every((s) => s.kept), [p.beganSteps(), run.steps]);
  p.sign(true);
  run = p.go(script);
  check('after the signature the kept letter counts, and only what is new is done', p.beganSteps().join() === 'Report' && run.state === 'done' && p.step('Letter').note === 'kept', p.beganSteps());

  const back = on(flow('\n## Report\nSay it.\n'), all);
  back.go(script);
  back.sign(false, { note: 'By date.' });
  back.go({ ...script, Sort: { text: 'sorted by date' } });
  back.sign(true);
  back.go(script);
  check('sent back: what was made of the order before is not kept', back.beganSteps().join() === 'Sort,Letter,Report' && back.step('Read').note === 'kept', back.beganSteps());

  const other = on(flow().replace('Do.', 'Do it well.'), all.slice(1));
  other.go({ ...script, List: items('A', 'X', 'C') });
  check('a step before gives something else: the entry that it is keeps nothing, the others do', other.beganSteps().join() === 'List,Read#1,Sort' && other.step('Read').note === '2 of 3 kept', [other.beganSteps(), other.step('Read')]);

  const same3 = on(flow().replace('Do.', 'Do it well.'), all.slice(1));
  same3.go(script);
  check('it gives the same: all of them do', same3.beganSteps().join() === 'List', same3.beganSteps());

  const fewer = on(flow().replace('Do.', 'Do it well.'), all.slice(1));
  fewer.go({ ...script, List: items('A') });
  check('it gives fewer: what was made of all of them is made anew', fewer.beganSteps().join() === 'List,Sort' && fewer.step('Read').note === 'kept', [fewer.beganSteps(), fewer.step('Read')]);

  // (the order is another, and with it the entry of each)
  const moved = on(flow().replace('Do.', 'Do it well.'), all.slice(1));
  moved.go({ ...script, List: items('C', 'B', 'A') });
  check('an entry keeps what it gave when it is the same one in the same place', moved.beganSteps().filter((x) => x !== 'List').join() === 'Read#0,Read#2,Sort', moved.beganSteps());

  // (the lines a run begins with, cut off at any of them)
  const start = { ...readJournal(p.journal.dir)[0], after: { run: one.id, startedAt: 1, signed: [{ step: 'Sign', by: 'ada', at: 2 }], parts: 4 } };
  const lines = [start, ...readJournal(p.journal.dir).slice(1, 5)];
  check('one that was cut off while it began is no run, and does nothing again', lines.every((_, n) => replay(lines.slice(0, n + 1)) === null || n === 4) && replay(lines).after.kept.length === 4, lines.map((l) => l.t));
  one.add({ t: 'next', run: 'later', by: 'ada' });
  check('the run before says where it went on, and stays what it was', one.run().next === 'later' && one.run().state === 'done');
}

// ---------- Limits ----------
{
  const p = new Play('## A\nx\n\n## B\nx\n', { limits: { usd: 1, minutes: 10 } });
  p.go({ A: () => (p.add({ t: 'spent', session: 's1', tokens: 500, usd: 0.4 }), p.add({ t: 'spent', session: 's1', tokens: 900, usd: 1.25 }), { text: 'x' }) });
  let run = p.run();
  check('at a limit no step starts, and the run says which one it is', run.state === 'paused' && run.reached === 'usd' && same(p.beganSteps(), ['A']) && run.reason === 'The limit of $1 is reached ($1.25 spent). Raise it to go on, or end the run.', run.reason);
  check('the last figure of a session counts, and the step has it', same(run.spent, { usd: 1.25, tokens: 900, minutes: 0 }) && p.step('A').usd === 1.25, run.spent);
  check('and up to what it goes on', same(run.raise, { usd: 3 }), run.raise);
  p.add({ t: 'resume', limits: { usd: 3 } });
  p.ms = 11 * MIN;
  run = p.go();
  check('raised, the next limit still holds', run.state === 'paused' && run.reached === 'minutes' && run.limits.usd === 3 && run.limits.minutes === 10, run.reason);
  p.add({ t: 'resume', limits: { minutes: 20 } });
  check('and then it goes on', p.go().state === 'done' && p.run().spent.minutes === 11);
}
{
  const p = new Play('## A\nx\n\n## B\nx\n', { limits: { usd: 1, tokens: 1000 } });
  const run = p.go({ A: () => (p.add({ t: 'spent', session: 's1', tokens: 1200 }), { text: 'x' }) });
  check('without a price only tokens and time count, and no dollars are shown', run.reached === 'tokens' && run.spent.usd === undefined);
}
{
  // The limit to go on with is above what was spent, however far a step went over its own
  const raise = (limits, spent, ms = 0) => {
    const p = new Play('## A\nx\n\n## B\nx\n', { limits });
    p.ms = ms;
    return p.go({ A: () => (p.add({ t: 'spent', session: 's1', ...spent }), p.add({ t: 'spent', session: 's2', tokens: 1 }), { text: 'x' }) }).raise;
  };
  const got = [raise({ usd: 2 }, { tokens: 1, usd: 2.38 }), raise({ usd: 0.02 }, { tokens: 1, usd: 0.14 }), raise({ usd: 9 }, { tokens: 1, usd: 9 }), raise({ tokens: 1000 }, { tokens: 5000 }), raise({ tokens: 2_000_000 }, { tokens: 2_034_567 }), raise({ usd: 9, minutes: 30 }, { tokens: 1 }, 31.2 * MIN)];
  check('… and it is more than was spent, also when some of that has no price', same(got, [{ usd: 4 }, { usd: 0.25 }, { usd: 14 }, { tokens: 60_000 }, { tokens: 3_040_000 }, { minutes: 42 }]), got);
  check('as --limits reads it', same(got.slice(1, 4).map((l) => limitsTyped(l)), ['$0.25', '$14', '60k tokens']) && [...got, { usd: 1.5, minutes: 42 }, { tokens: 1234 }].every((l) => same(readLimits(limitsTyped(l)), { limits: l, bad: [] })));
}
check('what the file leaves out comes from the settings, then from the app', same(limitsFor({ usd: 4 }, { usd: 9, minutes: 30 }), { usd: 4, minutes: 30 }) && same(limitsFor({}, undefined), { usd: 5, minutes: 60 }) && same(limitsFor({ tokens: 9 }, {}), { usd: 5, minutes: 60, tokens: 9 }));
check('limits are numbers above 0', badLimits({ usd: 3 }) === null && badLimits(undefined) === null && [{ usd: 0 }, { usd: '3' }, { euro: 3 }, [], 'x', { minutes: Infinity }].every((l) => badLimits(l)));

// ---------- The file ----------
{
  const p = new Play(loop);
  p.go({ Check: ({ round }) => (round < 2 ? no('x') : yes) });
  const dir = p.journal.dir;
  check('the run has a copy of the file', fs.readFileSync(path.join(dir, 'flow.md'), 'utf8') === loop && runIds(root).includes(p.id));
  p.journal.result('Check the sums!', 3, 2, 4, 'text');
  check('results are files too', same(fs.readdirSync(path.join(dir, 'results')), ['03-check-the-sums-005-round-2.md']));
  p.journal.close();
  const file = path.join(dir, 'journal.jsonl');
  const whole = fs.readFileSync(file, 'utf8');
  const lines = whole.trimEnd().split('\n');
  // The app may die at any byte: every beginning of the file is a run that can go on
  let ok = true;
  for (let cut = lines[0].length + 1; cut < whole.length; cut += 7) {
    fs.writeFileSync(file, whole.slice(0, cut));
    const state = replay(readJournal(dir));
    if (!state || runOf(state).steps.length !== 4) ok = false;
  }
  check('a journal cut anywhere still says how the run stood', ok);
  fs.writeFileSync(file, whole.slice(0, -10));
  const before = readJournal(dir).length;
  const again = Journal.open(root, p.id);
  again.add({ t: 'stop' }, 5, 5);
  again.close();
  check('after a half line the next one is on a line of its own', before === lines.length - 1 && readJournal(dir).length === before + 1 && runOf(replay(readJournal(dir))).state === 'stopped');
  fs.writeFileSync(file, `${lines[0]}\n{"t":"tomorrow","at":1,"ms":1}\n${lines[1]}\n`);
  check('a line from a newer version is passed over', readJournal(dir).length === 2);
  fs.writeFileSync(file, whole.slice(0, 20));
  check('a journal that does not say how the run began is no run', replay(readJournal(dir)) === null && replay([]) === null);
  let threw = false;
  try {
    again.add({ t: 'stop' }, 5, 5);
  } catch {
    threw = true;
  }
  check('a line that cannot be written is an error, never passed over', threw);
}

fs.rmSync(root, { recursive: true, force: true });
done();
