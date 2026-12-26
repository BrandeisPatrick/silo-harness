// Unit checks for reading a flow file (src/main/flows/parse.ts): the steps, and every mistake by its line.
// Run: npm run build && node test/flows-parse.js
const path = require('node:path');
const fs = require('node:fs');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { parseFlow, allSteps, mayStart } = require(path.join(projectDir, 'dist/main/flows'));

const parse = (text, more) => parseFlow(text, { file: '/p/.silo-harness/flows/mine.md', source: 'project', ...more });
/** A flow with a good front matter; the first step is in line 5 */
const steps = (text, more) => parse(`---\nname: a\ndescription: b\n---\n${text}`, more);
const said = (flow) => flow.problems.map((p) => `${p.line}${p.warning ? ' (warning)' : ''}: ${p.text}`);
/** The flow has this problem in this line, and no other */
const one = (label, flow, line, text) => check(label, flow.problems.length === 1 && flow.problems[0].line === line && text.test(flow.problems[0].text), said(flow));
const none = (label, flow) => check(label, flow.problems.length === 0, said(flow));

// ---------- The shipped examples ----------
const dir = path.join(projectDir, 'skills/create-flow/examples');
const examples = Object.fromEntries(fs.readdirSync(dir).map((f) => [f.replace('.md', ''), parseFlow(fs.readFileSync(path.join(dir, f), 'utf8'), { file: path.join(dir, f), source: 'user' })]));
check('there are five examples', same(Object.keys(examples).sort(), ['contract-review', 'customer-import', 'fix-and-review', 'support-tickets', 'weekly-report']), Object.keys(examples));
for (const [name, flow] of Object.entries(examples)) check(`${name} reads without a problem`, flow.problems.length === 0 && flow.name === name && mayStart(flow), said(flow));

const taught = /```markdown\n([\s\S]*?)\n```/.exec(fs.readFileSync(path.join(dir, '..', 'SKILL.md'), 'utf8'))[1];
check('the flow the skill teaches with reads too', parseFlow(taught, { file: 'x.md', source: 'user' }).problems.length === 0, parseFlow(taught, { file: 'x.md', source: 'user' }).problems);
const weekly = examples['weekly-report'];
check('limits are read', same(weekly.limits, { usd: 4, minutes: 40 }) && same(examples['customer-import'].limits, { usd: 10, minutes: 120 }), weekly.limits);
check(
  'an example in brackets is no default: nobody gets the answer "a number, such as 1042"',
  same(
    ['Which claim? (a number, such as 1042)', 'Which one? (e.g. 1042)', 'Which side? (for example the buyer)', 'Whose? (like Anna)', 'Who? (Anna)', 'Which? (the ones we like)'].map((q) => {
      const { question, default: is, example } = parse(['---', 'name: x', 'description: y', 'asks:', `  a: ${q}`, '---', '## A', 'Do.'].join('\n')).asks[0];
      return [question, is ?? '', example ?? ''];
    }),
    [
      ['Which claim?', '', 'a number, such as 1042'],
      ['Which one?', '', 'e.g. 1042'],
      ['Which side?', '', 'for example the buyer'],
      ['Whose?', '', 'like Anna'],
      ['Who?', 'Anna', ''],
      ['Which?', 'the ones we like', ''],
    ],
  ),
);
check('what it asks, with the default in brackets', same(weekly.asks, [{ name: 'week', question: 'Which week?', default: 'the last full week' }]), weekly.asks);
check('the text before the first step is the background', weekly.background.startsWith('The readers are the management team.') && weekly.background.endsWith('said to be missing.'));
check('steps have the kind that does them', same(allSteps(weekly.steps).map((s) => `${s.name}:${s.kind}`), ['Gather:group', 'Sales:agent', 'Support:agent', 'Write:agent', 'Check the figures:agent', 'Sign-off:person', 'Send:agent']));
check('a group holds the steps under it', same(weekly.steps[0].steps.map((s) => s.agent), ['number-reader', 'number-reader']));
check('gets, back and may', same(weekly.steps[2].gets, ['Write', 'Sales', 'Support']) && same(weekly.steps[2].back, { to: 'Write', max: 3 }) && weekly.steps[4].may === 'outside' && weekly.steps[1].may === 'look');
check('a person sends back without a number', same(weekly.steps[3].back, { to: 'Write' }) && weekly.steps[3].person === 'head of sales');
check('the brief is the text, its words not filled in', weekly.steps[0].steps[0].brief.includes('for {week}.'));
check('a heading knows its line', weekly.steps[1].line === fs.readFileSync(weekly.file, 'utf8').split('\n').indexOf('## Write') + 1);
const tickets = examples['support-tickets'];
check('each, and a fixed list', same(tickets.steps[1].each, { word: 'ticket', in: 'Sort', max: 30 }) && same(tickets.steps[0].gives, { list: ['id', 'customer', 'problem', 'kind'] }));
check('one of a few words', same(examples['contract-review'].steps[1].gives, { oneOf: ['holds', 'does not hold', 'unsure'] }));
const fix = examples['fix-and-review'];
check('a command is a step, and it runs commands', fix.steps[2].kind === 'command' && fix.steps[2].command === 'npm test' && fix.steps[2].may === 'commands' && fix.copy === true);
check('a group can send work back', same(fix.steps[3].back, { to: 'Fix', max: 3 }) && fix.steps[3].kind === 'group');

// ---------- The smallest file ----------
const small = parse('## Write\nWrite a haiku.\n');
check('a file without a top part is a flow named after the file', small.name === 'mine' && small.steps.length === 1 && mayStart(small), said(small));
check('…and only its description is missed, as a warning', small.problems.length === 1 && small.problems[0].warning === true, said(small));
none('CRLF and a BOM read the same', parse('\uFEFF---\r\nname: a\r\ndescription: b\r\n---\r\n## Write\r\nWrite.\r\n'));
none('settings may use a star, capitals and space', steps('## Write\n* May:  Change files\nWrite.'));
none('a list in the text is text once the text began', steps('## Write\nDo this:\n- title: short\n- body: long'));
none('a heading in a code block is text', steps('## Write\nLike this:\n```\n## Not a step\n{nothing}\n```'));
none('{today} is always there', steps('For {today}.\n\n## Write\nThe news of {today}.'));
none('a step is named without regard to capitals', steps('## Write\nw\n## Check\n- gets: write\n- if not approved: back to WRITE, at most 2 times\nc'));
check('…and is stored as its heading says', same(steps('## Write\nw\n## Check\n- gets: write\nc').steps[1].gets, ['Write']));

// ---------- A setting without its colon, and the words of a slash command ----------
const meant = (line, want) => one(`"${line}" is meant as a setting`, steps(`## Write\nw\n## Check\n- ${line}\n- gets: Write\nLook at it.`), 8, new RegExp(`Did you mean "${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\?`));
for (const [line, want] of [
  ['a person signs', 'person: you'], ['A person must approve it.', 'person: you'], ['signed by the head of sales', 'person: head of sales'], ['person head of sales', 'person: head of sales'], ['person', 'person: you'],
  // (with the accounts that may, and who may not: a signature nobody is held to is worse than none)
  ['a person signs (mriedel, jdoe)', 'person: you (mriedel, jdoe)'], ['signed by the finance director of the group in Zurich (mriedel, jdoe)', 'person: finance director of the group in Zurich (mriedel, jdoe)'], ['person head of sales (mriedel)', 'person: head of sales (mriedel)'], ['person (mriedel)', 'person: you (mriedel)'],
  ['other than Write', 'other than: Write'], ['other than who signed Write', 'other than: Write'], ['not the person who signed write', 'other than: Write'], ['not signed by who signed Write', 'other than: Write'],
  ['agent reviewer', 'agent: reviewer'], ['the reviewer agent', 'agent: reviewer'],
  ['gives a list of id, title', 'gives: list of id, title'], ['may change files', 'may: change files'], ['can only look', 'may: look'], ['model qwen3', 'model: qwen3'],
  ['each ticket in Write', 'each: ticket in Write, at most 30'], ['back to write', 'if not approved: back to Write, at most 3 times'], ['if it is wrong, back to Write, at most 2 times', 'if not approved: back to Write, at most 2 times'], ['if not approved go back', 'if not approved: back to the step that puts it right, at most 3 times'], ['only if Write is refund', 'only if: Write is refund'],
]) meant(line, want);
one('gets without a colon', steps('## Write\nw\n## Check\n- gets Write\nc'), 8, /Did you mean "gets: Write"\?/);
one('a command that is the whole step', steps('## Test\n- run npm test'), 6, /Did you mean "run: npm test"\?/);
one('it says what is wrong with it', steps('## W\n- agent x\nw'), 6, /^"agent x" looks like a setting and is none: a setting has a colon/);
check('the settings go on after it', same(steps('## Write\nw\n## Sign\n- a person signs\n- colour: red\n- gets: Write').problems.map((x) => x.line), [8, 9]));
for (const text of ['- Fix each typo\n- title: short', '- Run the tests and write down what fails', '- run npm test\nWrite down what fails.', '- Agents.md says how\n- person: is no setting here', '- each file in src has a header', '- May the reader find the way', '- Model the data first', '- only if the tests pass, write the notes', '- A person reads this in a hurry, so be short', '- The person who signs reads it', '- Check that it gives a number for each week', '- Go back to the sources', '- Nothing other than the summary', '- other than the tests', '- not the one who signed', '- not Write', 'Do this:\n- a person signs\n- agent reviewer'])
  none(`${JSON.stringify(text)} is the text of a step`, steps(`## Write\n${text}`));
one('$ARGUMENTS is asked for', steps('## Write\nWrite about $ARGUMENTS.'), 6, /Nothing fills in \$ARGUMENTS: that is a slash command's\. Ask for it under "asks"/);
one('… and $1', steps('For issue $1.\n\n## Write\nw'), 5, /Nothing fills in \$1/);
one('… and in a command, where it would be empty', steps('## T\n- run: ./check.sh $1'), 6, /run: \$1 is empty here/);
none('… but not where it is money or code', steps("It costs $1 at most, or $1.50, $2 per call.\n\n## Write\nUse `awk '{print $1}'`, and spend under $5.\n```\necho $1 $ARGUMENTS\n```\n## T\n- run: awk '{print $1}' a.txt"));

// ---------- Mistakes in the top part ----------
one('an unknown setting, with the nearest one', parse('---\nname: a\ndescription: b\nlimit: $4\n---\n## W\nw'), 4, /"limit" is not a setting of a flow\. Did you mean "limits"\?/);
one('a limit that says nothing', parse('---\nname: a\ndescription: b\nlimits: $4, 5 dollars\n---\n## W\nw'), 4, /limits: "5 dollars" does not do/);
one('a limit of nothing', parse('---\nname: a\ndescription: b\nlimits: $0\n---\n## W\nw'), 4, /"\$0" does not do/);
check('tokens and hours', same(parse('---\nname: a\ndescription: b\nlimits: 1.5M tokens, 1.5 h\n---\n## W\nw').limits, { tokens: 1500000, minutes: 90 }));
one('copy is yes or no', parse('---\nname: a\ndescription: b\ncopy: maybe\n---\n## W\nw'), 4, /copy: write yes or no/);
one('a name is one word', parse('---\nname: my flow\ndescription: b\n---\n## W\nw'), 2, /name: "my flow" does not do/);
one('a model names its provider', parse('---\nname: a\ndescription: b\nmodel: qwen3\n---\n## W\nw'), 4, /names no provider/);
one('asks is a map', parse('---\nname: a\ndescription: b\nasks: Which week?\n---\n## W\nw'), 4, /one line for each thing to ask/);
one('an ask has a question', parse('---\nname: a\ndescription: b\nasks:\n  week:\n  day: Which day?\n---\n## W\n{week} {day}'), 5, /"week" has no question/);
one('the top part is not closed', parse('---\nname: a\n## W\nw'), 1, /cannot be read: no closing ---/);

// ---------- Mistakes in the steps ----------
one('an unknown setting of a step', steps('## Write\nw\n## Check\n- if not aproved: back to Write, at most 3 times\nc'), 8, /"if not aproved" is not a setting of a step\. Did you mean "if not approved"\?/);
one('one that is close to none lists them all', steps('## Write\n- colour: red\nw'), 6, /They are: agent, person, run, gets/);
one('a setting twice', steps('## Write\n- may: look\n- may: look\nw'), 7, /"may" is there twice/);
one('a setting that says nothing', steps('## Write\n- agent:\nw'), 6, /"agent" says nothing/);
one('no such step, with the nearest one', steps('## Write\nw\n## Check\n- gets: Wirte\nc'), 8, /gets: there is no step "Wirte"\. Did you mean "Write"\?/);
one('a step used before it has run', steps('## Write\n- gets: Check\nw\n## Check\nc'), 6, /"Check" has not run yet/);
one('a step used that runs at the same time', steps('## Both\n### A\na\n### B\n- gets: A\nb'), 9, /"A" runs at the same time/);
one('a loop with no number', steps('## Write\nw\n## Check\n- if not approved: back to Write\nc'), 8, /say how often, such as "back to Write, at most 3 times"/);
one('…nor one of a thousand', steps('## Write\nw\n## Check\n- if not approved: back to Write, at most 1000 times\nc'), 8, /1 to 20/);
one('a loop written another way', steps('## Write\nw\n## Check\n- if not approved: try again\nc'), 8, /write "back to Write, at most 3 times"/);
one('back to a group', steps('## Both\n### A\na\n### B\nb\n## Check\n- if not approved: back to Both, at most 3 times\nc'), 11, /several steps side by side\. Name one/);
one('back to a command', steps('## T\n- run: npm test\n## Check\n- if not approved: back to T, at most 3 times\nc'), 8, /a command does "T"/);
one('a loop inside a group', steps('## W\nw\n## Both\n### A\n- if not approved: back to W, at most 2 times\na\n### B\nb'), 9, /goes under the ## heading "Both"/);
one('side by side and changing files', steps('## Both\n### A\n- may: change files\na\n### B\nb'), 7, /runs side by side with others, so it can only look or run commands/);
one('a person side by side with others', steps('## Both\n### A\n- person: me\n### B\nb'), 7, /cannot do it side by side/);
one('settings above the steps they belong to', steps('## Both\n- agent: reader\n### A\na\n### B\nb'), 6, /"agent" goes under the ### steps of "Both"/);
one('a ### with no ## above it', steps('### A\na'), 5, /has no ## step above it/);
one('a word nobody asks for', steps('## Write\nFirst line.\nAbout {topic}.'), 7, /Nothing fills in \{topic\}/);
one('…in the background too', steps('For {topic}.\n## Write\nw'), 5, /Nothing fills in \{topic\}/);
one('…with the nearest one that is asked for', parse('---\nname: a\ndescription: b\nasks:\n  topic: What about?\n---\n## W\n{topik}'), 8, /Did you mean "topic"\?/);
one('an answer has no place in a command', parse('---\nname: a\ndescription: b\nasks:\n  file: Which?\n---\n## T\n- run: cat {file}'), 8, /runs as it is written/);
none('…but braces of its own are fine there', steps("## T\n- run: awk '{print}' a.txt"));
one('each over a step without a list', steps('## Sort\ns\n## Do\n- each: x in Sort, at most 3\n{x}'), 8, /"Sort" gives no list/);
one('each without a number', steps('## Sort\n- gives: list of a, b\ns\n## Do\n- each: x in Sort\n{x}'), 9, /say how many at most, such as "x in Sort, at most 30"/);
one('each written another way', steps('## Sort\n- gives: list of a, b\ns\n## Do\n- each: all of them\nd'), 9, /write "ticket in Sort, at most 30"/);
none('each over the results of another each', steps('## Sort\n- gives: list of a, b\ns\n## Do\n- each: x in Sort, at most 3\n{x}\n## Check\n- each: y in Do, at most 3\n{y}'));
one('a shape that is none', steps('## Sort\n- gives: a table\ns'), 6, /write "list of a, b, c" or "one of a, b, c"/);
one('two steps of one name', steps('## Write\nw\n## write\nw'), 7, /Two steps are called "write" \(the other is in line 5\)/);
one('a value that is never given', steps('## Sort\n- gives: one of refund, question\ns\n## Pay\n- only if: Sort is refnd\np'), 9, /never gives "refnd"\. Did you mean "refund"\?/);
one('only if after a step without a word', steps('## Sort\ns\n## Pay\n- only if: Sort is refund\np'), 8, /does not give one word/);
check('a value is stored as it is given', same(steps('## Sort\n- gives: one of Refund, Question\ns\n## Pay\n- only if: sort is refund\np').steps[1].onlyIf, { step: 'Sort', is: 'Refund' }));
one('a step without a text', steps('## Write\n- may: look'), 5, /does not say what to do/);
one('two who do one step', steps('## W\nw\n## Write\n- person: me\n- run: ls\nw'), 7, /has person and run/);
one('a shape for a person', steps('## W\nw\n## Sign\n- person: me\n- gives: one of a, b\nw'), 9, /"gives" does nothing here: a person does "Sign"/);
one('a permission that is none', steps('## Write\n- may: change file\nw'), 6, /may: "change file" does not do\. Did you mean "change files"\?/);
one('no steps', parse('---\nname: a\ndescription: b\n---\nJust text.'), 5, /The flow has no steps/);
const outside = steps('## Send\n- may: act outside\ns');
check('acting outside with no person before it is a warning', outside.problems.length === 1 && outside.problems[0].warning === true && outside.problems[0].line === 6 && mayStart(outside), said(outside));
none('…and none after a signature', steps('## W\nw\n## Sign\n- person: me\nok?\n## Send\n- may: act outside\ns'));
const push = steps('## Sign\n- person: me\nok?\n## Publish\n- run: git push\n- may: act outside');
none('a command may be said to act outside', push);
check('… which the step has, where one that says nothing runs commands', push.steps[1].may === 'outside' && steps('## T\n- run: npm test').steps[0].may === 'commands', push.steps[1]);
check('… with the same warning when no person signs before it', same(steps('## Publish\n- run: git push\n- may: act outside').problems.map((x) => [x.line, x.warning]), [[7, true]]));
none('… and side by side with others, which it may be without saying so', steps('## Sign\n- person: me\nok?\n## Both\n### A\n- run: git push\n- may: act outside\n### B\nb'));
one('nothing else is said of a command', steps('## T\n- run: npm test\n- may: look'), 7, /may: a command is not held back by it\. Write "act outside"/);
one('… and what is misspelled is named', steps('## T\n- run: git push\n- may: act outsid'), 7, /Did you mean "act outside"\?/);
one('an agent there is none of', steps('## Write\n- agent: wirter\nw', { agents: ['writer', 'reader'] }), 6, /there is no agent "wirter"\. Did you mean "writer"\?/);
none('…and one there is', steps('## Write\n- agent: Writer\nw', { agents: ['writer'] }));

// ---------- All at once ----------
const bad = parse(`---
name: bad
description: Every mistake we expect
limits: 5 dollars
colour: red
---
## Write
Write {topic}.
## Check
- if not aproved: back to Write, at most 3 times
Check.
## Again
- gets: Wirte
- if not approved: back to Write
Check.
## Two
### A
- may: change files
do
### B
do
## Send
- may: act outside
Send it.
`);
check('every mistake is named, in the order of the lines', same(bad.problems.map((p) => p.line), [4, 5, 8, 10, 13, 14, 18, 23]), said(bad));
check('a file with mistakes is still read', bad.steps.length === 5 && !mayStart(bad));
for (const text of ['', '---', '## ', '###', '- a: b', '## A\n## A\n## A', '\0'.repeat(50), '---\nasks: [a, b]\nname: {}\n---\n## {a}\n- each: {a} in {a}, at most 9999999999999\n- gets: ,,,\n- only if: is is is\n']) {
  let ok = true;
  try {
    ok = Array.isArray(parse(text).problems);
  } catch (err) {
    ok = err.message;
  }
  check(`never throws: ${JSON.stringify(text.slice(0, 20))}`, ok === true, ok);
}
done();
