// Flows and runs as the main process would send them (src/shared/flows.ts), for test/flow-panel.js and
// test/live/flow-panel.js: an audit with a group, two loops and a signature, and one that sorts letters (one agent for
// each, a step that is skipped).

let line = 10;
const step = (name, kind, more = {}) => ({ name, line: (line += 4), kind, brief: '', may: 'look', ...more });

const audit = {
  name: 'audit-and-fix',
  description: 'Three reviewers look at the shop at the same time, one agent fixes what they find, and you sign before anything is sent.',
  file: '/tmp/storefront/.silo/flows/audit-and-fix.md',
  source: 'project',
  background: 'The shop is in TypeScript. Prices are in cents.',
  copy: true,
  limits: { usd: 8, minutes: 90 },
  asks: [
    { name: 'area', question: 'Which part of the shop?', default: 'cart, tax and checkout' },
    { name: 'ticket', question: 'Which ticket is this for?' },
  ],
  problems: [],
  steps: [
    step('Look', 'group', {
      steps: [
        step('Audit cart totals', 'agent', { agent: 'code-reviewer', brief: 'Check that the totals in `src/cart.ts` add up.' }),
        step('Audit tax rates', 'agent', { agent: 'code-reviewer', brief: 'Check the tax rates against `rates.json`.' }),
        step('Security review of checkout', 'agent', { agent: 'security-reviewer', brief: 'Look for ways to pay less than the price.' }),
      ],
    }),
    step('Fix', 'agent', { may: 'files', gets: ['Look'], brief: 'Fix every problem in the reports of {Look}.\n\n- One change for each problem\n- A test for each change' }),
    step('Tests', 'command', { command: 'npm test', back: { to: 'Fix', max: 4 } }),
    step('Review', 'agent', { agent: 'code-reviewer', gives: { oneOf: ['approved', 'not approved'] }, back: { to: 'Fix', max: 3 }, brief: 'Read the whole change as if you had never seen it.' }),
    step('Your turn', 'person', { person: 'you', back: { to: 'Fix' }, brief: 'Is this what the shop should do?' }),
    step('Pull request', 'agent', { may: 'outside', brief: 'Open a pull request with the reports in its text.' }),
  ],
};

const letters = {
  name: 'sort-letters',
  description: 'Reads every letter in the inbox folder and drafts an answer to the angry ones.',
  file: '/Users/ada/.silo/flows/sort-letters.md',
  source: 'user',
  background: '',
  copy: false,
  limits: { tokens: 2_000_000, minutes: 30 },
  asks: [],
  problems: [],
  steps: [
    step('List the letters', 'agent', { gives: { list: ['file', 'sender'] }, brief: 'List every letter in inbox/.' }),
    step('Read each letter', 'agent', { each: { word: 'letter', in: 'List the letters', max: 40 }, brief: 'Read {letter} and say how the sender feels.' }),
    step('Ask the lawyer', 'person', { person: 'our lawyer', onlyIf: { step: 'Read each letter', is: 'threat' }, brief: 'One of them threatens to sue.' }),
    step('Write the answers', 'agent', { may: 'files', brief: 'Draft an answer to each angry letter.' }),
  ],
};

const REPORT = [
  '**Three problems, all fixed.**',
  '',
  '1. A discount of 100% made the total negative (`src/cart.ts`).',
  '2. The tax for Brandenburg was the one of Berlin (`src/rates.json`).',
  '3. The price came from the browser at checkout. It now comes from the server.',
  '',
  '| Part | Tests before | Tests now |',
  '| --- | --- | --- |',
  '| Cart | 17 | 21 |',
  '| Tax | 9 | 12 |',
  '| Checkout | 14 | 15 |',
  '',
  'Nothing else was touched. The old totals stay readable for orders from before today, because the export for the accountant still asks for them.',
].join('\n');

const signoff = (hash = 'h1', more = {}) => ({
  step: 'Your turn',
  person: 'you',
  text: 'Is this what the shop should do?',
  shows: [
    { title: 'Fix', markdown: REPORT },
    { title: 'Review', markdown: 'Approved. The change is small and every part of it has a test.' },
  ],
  files: ['src/cart.ts', 'src/rates.json', 'src/checkout/price.ts', 'test/cart.js', 'test/checkout/price.js'],
  hash,
  ...more,
});

/**
 * The audit at one moment. `now`: the clock; `ids`: real session ids to use (the live check opens them); `session`:
 * where it was started.
 */
function auditRun(moment, { now = 1_000_000_000, ids = [], session = 'main' } = {}) {
  const MIN = 60_000;
  const id = (n) => ids[n % (ids.length || 1)] ?? `s${n}`;
  const at = { looking: 0, fixing: 1, testing: 2, refixing: 3, paused: 3, signing: 4, sending: 5, done: 6, stuck: 7 }[moment];
  const started = now - [2, 6, 8, 9, 22, 24, 27, 31][at] * MIN;
  const st = (name, state, more = {}) => ({ step: name, state, round: state === 'todo' || state === 'skipped' ? 0 : 1, sessions: [], ...more });
  const ran = (from, to) => ({ startedAt: started + from * MIN, endedAt: to === undefined ? undefined : started + to * MIN });
  const session1 = (n, state = 'done', round = 1) => ({ id: id(n), round, state });
  const looking = at === 0;
  const steps = [
    st('Look', looking ? 'running' : 'done', ran(0, looking ? undefined : 3.2)),
    st('Audit cart totals', 'done', { ...ran(0, 1.4), note: '2 problems', tokens: 48_200, usd: 0.31, sessions: [session1(0)] }),
    st('Audit tax rates', looking ? 'running' : 'done', { ...ran(0, looking ? undefined : 2.1), note: looking ? undefined : 'nothing found', tokens: 39_000, usd: 0.24, sessions: [session1(1, looking ? 'running' : 'done')] }),
    st('Security review of checkout', looking ? 'running' : 'done', { ...ran(0, looking ? undefined : 3.2), note: looking ? undefined : '1 problem', tokens: 61_000, usd: 0.44, sessions: [session1(2, looking ? 'running' : 'done')] }),
    st('Fix', 'todo'),
    st('Tests', 'todo'),
    st('Review', 'todo'),
    st('Your turn', 'todo'),
    st('Pull request', 'todo'),
  ];
  const loops = [
    { from: 'Tests', to: 'Fix', used: 0, max: 4 },
    { from: 'Review', to: 'Fix', used: 0, max: 3 },
    { from: 'Your turn', to: 'Fix', used: 0 },
  ];
  const set = (name, more) => Object.assign(steps.find((s) => s.step === name), more);
  if (at >= 1) set('Fix', { ...ran(3.2), state: 'running', round: 1, sessions: [session1(3, 'running')], tokens: 80_000, usd: 0.7 });
  if (at >= 2) {
    set('Fix', { ...ran(3.2, 7.4), state: 'done', note: '5 files', sessions: [session1(3)] });
    set('Tests', { ...ran(7.4), state: 'running', round: 1, sessions: [session1(4, 'running')] });
  }
  if (at >= 3) {
    set('Tests', { ...ran(7.4, 7.9), state: 'refused', note: '1 of 48 failed', sessions: [session1(4, 'refused')] });
    set('Fix', { ...ran(8), state: 'running', round: 2, note: undefined, sessions: [session1(3), session1(1, 'running', 2)] });
    loops[0].used = 1;
  }
  if (at >= 4) {
    set('Fix', { ...ran(12, 15.3), state: 'done', round: 3, note: '5 files', tokens: 412_000, usd: 2.9, sessions: [session1(3), session1(1, 'done', 2), session1(2, 'done', 3)] });
    set('Tests', { ...ran(15.3, 15.9), state: 'done', round: 3, note: '48 passed', sessions: [session1(4, 'refused'), session1(5, 'refused', 2), session1(6, 'done', 3)] });
    set('Review', { ...ran(16, 21), state: 'done', round: 2, note: 'approved', tokens: 120_000, usd: 0.8, sessions: [session1(0, 'refused'), session1(1, 'done', 2)] });
    loops[1].used = 1;
    set('Your turn', { ...ran(21), state: 'waiting', round: 1, waits: 'signature' });
  }
  if (at >= 5) {
    set('Your turn', { ...ran(21, 23), state: 'done', note: 'signed by Ada', waits: undefined });
    set('Pull request', { ...ran(23), state: 'running', round: 1, sessions: [session1(3, 'running')] });
  }
  if (moment === 'done') set('Pull request', { ...ran(23, 26), state: 'done', note: 'opened #42', sessions: [session1(3)] });
  if (moment === 'stuck') set('Pull request', { ...ran(23, 30), state: 'stuck', note: 'GitHub refuses the push: the branch is protected, and only an owner may change that.', sessions: [session1(3, 'stuck')] });
  const usd = [0.62, 1.4, 1.9, 2.1, 4.9, 5, 5.32, 5.4][at];
  const run = {
    id: 'run-audit',
    flow: audit,
    state: moment === 'signing' ? 'waiting' : moment === 'done' ? 'done' : moment === 'stuck' ? 'stuck' : moment === 'paused' ? 'paused' : 'running',
    sessionId: session,
    cwd: '/tmp/storefront',
    worktree: { path: '/tmp/storefront-audit', branch: 'flow/audit-and-fix-1' },
    startedAt: started,
    endedAt: moment === 'done' ? now : undefined,
    steps,
    loops,
    spent: { usd, tokens: Math.round(usd * 160_000), minutes: (now - started) / MIN },
    limits: { ...audit.limits },
  };
  if (moment === 'signing') run.signoff = signoff();
  if (moment === 'paused') Object.assign(run, { reached: 'usd', raise: { usd: 14 }, reason: 'It has used the $8 it may cost.', spent: { ...run.spent, usd: 8.12 } });
  if (moment === 'stuck') {
    run.reason = '"Pull request" could not be done. Try again, with a note if there is something it needs to know. Or go on without it.';
    run.signoff = { step: 'Pull request', person: 'you', why: 'stuck', text: run.reason, shows: [{ title: 'Pull request', markdown: 'GitHub refuses the push: the branch `main` is protected, and only an **owner** of the repository may change that.' }], hash: 'x1' };
  }
  return run;
}

/**
 * The letters, in the middle of reading them: 7 of 30, one agent each. `moment`: 'later', their provider does not
 * answer; 'undone', all are read but three; 'through', one was let through, and it is over
 */
function lettersRun({ moment, now = 1_000_000_000, ids = [], session = 'main' } = {}) {
  const id = (n) => ids[n % (ids.length || 1)] ?? `s${n}`;
  const names = ['Frau Berger, broken lamp', 'M. Okafor, where is my refund', 'Stadtwerke, meter reading', 'J. Lindqvist, thank you', 'Hotel Sonne, invoice 2291', 'A. Petrov, second reminder', 'Dr. Huang, wrong size', 'Familie Kraus, late delivery', 'P. Novak, change of address', 'Tierheim, donation receipt'];
  const sessions = Array.from({ length: 11 }, (_, n) => ({ id: id(n), round: 1, entry: n, label: names[n % names.length], state: n < 7 ? 'done' : 'running' }));
  const undone = [['Stadtwerke, meter reading', 'The letter is a scan, and nothing in it can be read.'], ['Hotel Sonne, invoice 2291', 'It ended in an error: the letter is too long for the model (HTTP 400).'], ['Dr. Huang, wrong size', 'The file is empty.']];
  const reading = {
    later: { state: 'running', progress: { done: 7, of: 30 }, later: now + 1_800_000, sessions: sessions.map((s) => ({ ...s, state: 'done' })) },
    undone: { state: 'stuck', progress: { done: 27, of: 30, open: 3 }, note: '3 of 30 could not be done', endedAt: now },
    through: { state: 'done', progress: { done: 29, of: 30 }, through: 1, note: '29 of 30, 1 let through', endedAt: now, sessions: sessions.map((s, n) => ({ ...s, state: n === 2 ? 'stuck' : 'done' })) },
  }[moment];
  const text = '3 of 30 in "Read each letter" could not be done. Try these again, with a note if there is something they need to know. Or go on without them.';
  const run = {
    id: 'run-letters',
    flow: letters,
    state: 'running',
    sessionId: session,
    cwd: '/Users/ada/letters',
    startedAt: now - 240_000,
    steps: [
      { step: 'List the letters', state: 'done', round: 1, note: '30 letters', startedAt: now - 240_000, endedAt: now - 200_000, tokens: 12_000, sessions: [{ id: id(0), round: 1, state: 'done' }] },
      { step: 'Read each letter', state: 'running', round: 1, startedAt: now - 200_000, tokens: 210_000, progress: { done: 7, of: 30 }, sessions, ...reading },
      { step: 'Ask the lawyer', state: 'skipped', round: 0, sessions: [], note: 'no letter is a threat' },
      { step: 'Write the answers', state: 'todo', round: 0, sessions: [] },
    ],
    loops: [],
    spent: { tokens: 222_000, minutes: 4 },
    limits: letters.limits,
  };
  if (moment === 'later') run.later = { until: now + 1_800_000, why: 'Acme is overloaded. (HTTP 529)' };
  if (moment === 'undone') Object.assign(run, { state: 'stuck', reason: text, signoff: { step: 'Read each letter', person: 'you', why: 'stuck', text, shows: undone.map(([label, markdown]) => ({ title: `Read each letter: ${label}`, markdown })), hash: 'u1' } });
  if (moment === 'through') {
    Object.assign(run, { state: 'done', endedAt: now, through: ['Let through without a result: Read each letter: Stadtwerke, meter reading, by Ada'] });
    Object.assign(run.steps[3], { state: 'done', round: 1, startedAt: now - 60_000, endedAt: now, sessions: [{ id: id(1), round: 1, state: 'done' }] });
  }
  return run;
}

/** A flow file with mistakes: two that keep it from starting, one that does not */
const broken = {
  ...letters,
  name: 'weekly-report',
  description: 'Collects the numbers of the week and writes them up.',
  file: '/tmp/storefront/.silo/flows/weekly-report.md',
  source: 'project',
  problems: [
    { line: 31, text: 'This step has no text, so its agent would only get the results before it.', warning: true },
    { line: 12, text: 'No step is called "Collect numbres". Did you mean "Collect numbers"?' },
    { line: 24, text: '"back to: Send" comes after this step. A run can only go back.' },
  ],
};

module.exports = { audit, letters, broken, auditRun, lettersRun, signoff, step };
