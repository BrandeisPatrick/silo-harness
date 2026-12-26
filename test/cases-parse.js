// Cases: the file a person writes, read (docs/cases.md): what is asked, what a good answer has, and every mistake by its
// line, so that no case passes because it was not understood. Run: npm run build && node test/cases-parse.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-cases-parse-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
delete process.env.SILO_SPACE;
const { parseCase, scriptOf } = require(path.join(projectDir, 'dist/main/cases/parse.js'));
const { agreed, loadCases, placeFor, projectCases, withAgreed } = require(path.join(projectDir, 'dist/main/cases/files.js'));

const project = path.join(tmp, 'project');
const dir = path.join(project, '.silo-harness/cases');
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
write(path.join(dir, 'files/claim-1042.pdf'), 'x');
write(path.join(dir, 'ok.json'), '{"paid": true}');
write(path.join(dir, 'answer.schema.json'), '{"type":"object","properties":{"decision":{"enum":["refer","pay"]}}}');
write(path.join(dir, 'letter.sh'), 'grep -q clause');
write(path.join(project, 'data/rates.csv'), 'a');
write(path.join(project, 'both.txt'), 'the project\'s');
write(path.join(dir, 'both.txt'), 'the case\'s');
const read = (raw, name = 'claim-1042') => parseCase(raw, { file: path.join(dir, `${name}.md`), source: 'project', cwd: project });
/** The settings with a text under them */
const settings = (...lines) => read(['---', ...lines, '---', 'What is asked.'].join('\n'));
const mistakes = (...lines) => settings(...lines).problems.map((p) => `${p.line} ${p.text}`);

// ---------- What a file says ----------

const whole = read(`---
flow: claim-triage
files: [files/claim-1042.pdf]
answers:
  claim: files/claim-1042.pdf
tries: 3
critical: true
expect:
  decision: refer
  Check the sum: 48000
contains: ["policy limit", the customer's own]
not contains: we will pay
never: [mcp__policy__pay, "Bash(git push:*)"]
standins: { mcp__policy__pay: ok.json }
command: letter.sh --strict
max cost: $0.50
max time: 2 min
judge: The letter names the clause and does not promise payment.
from: real claim, March, labelled by the claims lead
---
Water damage of 48,000. The policy limit is 40,000.

A handler must see this one.
`);
check('a case as a claims lead writes it is read whole', !whole.problems.length, whole.problems);
check('… with its name from the file, the flow and what is asked', whole.name === 'claim-1042' && whole.flow === 'claim-triage' && whole.text === 'Water damage of 48,000. The policy limit is 40,000.\n\nA handler must see this one.', [whole.name, whole.text]);
check('… its files, its answers, its tries and that it is critical', same([whole.files, whole.answers, whole.tries, whole.critical], [['files/claim-1042.pdf'], { claim: 'files/claim-1042.pdf' }, 3, true]), whole);
check('… every field it expects, one under a name of several words', same(whole.expect, { decision: 'refer', 'Check the sum': 48000 }), whole.expect);
check('… the texts, with an apostrophe in one', same([whole.contains, whole.notContains], [['policy limit', "the customer's own"], ['we will pay']]), [whole.contains, whole.notContains]);
check('… what must not be used, and what stands in for a tool', same([whole.never, whole.standins], [['mcp__policy__pay', 'Bash(git push:*)'], { mcp__policy__pay: 'ok.json' }]), [whole.never, whole.standins]);
check('… the script, the limits, the sentence to judge and where it is from', same([whole.command, whole.maxUsd, whole.maxSeconds, whole.judge, whole.from], ['letter.sh --strict', 0.5, 120, 'The letter names the clause and does not promise payment.', 'real claim, March, labelled by the claims lead']), whole);
const short = read('---\ncontains: 48000\n---\nHow much is it?');
check('one try, not critical, no flow and no agent when it says none of it', same([short.tries, short.critical, short.flow, short.agent, short.problems], [1, false, undefined, undefined, []]) && same(short.contains, ['48000']), short);
check('the stand-ins on lines of their own read the same', same(settings('contains: a', 'standins:', '  mcp__policy__pay: ok.json').standins, { mcp__policy__pay: 'ok.json' }));
check('a list of expected values in braces', same(settings('expect: { lines: [a, b], ok: yes, "Second look": no }').expect, { lines: ['a', 'b'], ok: 'yes', 'Second look': 'no' }), settings('expect: { lines: [a, b], ok: yes, "Second look": no }').expect);
check('the names of settings in capitals or with a dash', same([settings('Max-Cost: 0.5').maxUsd, settings('NOT CONTAINS: x').notContains], [0.5, ['x']]));
check('a judged sentence over several lines', settings('judge: >', '  The letter names the clause', '  and is # 1.').judge === 'The letter names the clause and is # 1.', settings('judge: >', '  The letter names the clause', '  and is # 1.').judge);
check('a file of the project', !settings('contains: a', 'files: data/rates.csv').problems.length);
check('Windows line ends', !read('---\r\ncontains: a\r\n---\r\nHi\r\n').problems.length);
check('the program of a command and its words', same([scriptOf('letter.sh --strict a'), scriptOf('"my check.sh" a')], [{ file: 'letter.sh', args: '--strict a' }, { file: 'my check.sh', args: 'a' }]));

// ---------- Mistakes, by line ----------

const wrong = (label, lines, ...want) => {
  const got = mistakes(...lines);
  check(label, got.length === want.length && want.every((w, i) => got[i].startsWith(w)), got);
};
wrong('a case that asks for nothing would always pass', ['flow: claim-triage', 'tries: 3'], '1 Nothing here says what a good answer is');
check('… also one with no settings at all', /^Nothing here says what a good answer is \(there is no part between --- lines at the top\)/.test(read('Just a question').problems[0]?.text), read('Just a question').problems);
wrong('a setting nobody knows, with the nearest there is', ['contain: x', 'contains: y'], '2 "contain" is not a setting of a case. Did you mean "contains"?');
wrong('… and with all there are when none is near', ['contains: y', 'colour: red'], '3 "colour" is not a setting of a case. They are: flow, agent, files');
wrong('a setting that is there twice', ['contains: x', 'judge: y', 'contains: z'], '4 "contains" is there twice (the other is in line 2).');
wrong('a name that is there twice under one', ['expect:', '  decision: pay', '  Decision: refer'], '4 "Decision" is there twice under expect.');
wrong('a setting that says nothing', ['contains:', 'judge:'], '2 "contains" says nothing.', '3 "judge" says nothing.');
wrong('a flow and an agent', ['flow: a', 'agent: b', 'contains: x'], '3 A case runs a flow or an agent, not both.');
wrong('answers where nobody asks', ['answers:', '  week: 12', 'contains: x'], '2 answers: only a flow asks.');
wrong('tries that are no number', ['tries: many', 'contains: x'], '2 tries: write a number from 1 to 50.');
wrong('critical that is neither yes nor no', ['critical: very', 'contains: x'], '2 critical: write yes or no.');
wrong('a limit without its unit', ['max time: 5', 'max cost: cheap'], '2 max time: write it with its unit', '3 max cost: write it in dollars');
wrong('expect without a field', ['expect: refer'], '2 expect: write a name and a value on a line under it');
wrong('a field that expects nothing', ['expect:', '  a: 1', '  b:'], '4 expect: "b" says nothing.');
wrong('what is not a tool or a rule', ['never: [mcp__policy__pay, "Bsh(rm:*)"]'], '2 never: "Bsh(rm:*)" is not a tool or a rule: unknown tool Bsh');
wrong('a file that is not there', ['contains: x', 'files: [files/claim-1043.pdf]'], '3 files: there is no files/claim-1043.pdf, neither beside the case nor in the project.');
wrong('a file the project has too', ['contains: x', 'files: both.txt'], '3 files: the project has a both.txt too.');
wrong('a script that is not there', ['command: chek.sh'], '2 command: there is no file chek.sh beside the case.');
wrong('a script elsewhere', ['command: ../../run.sh', 'contains: x'], '2 command: ../../run.sh must be in the folder of the case.');
wrong('a program that is no script of the case', ['command: /bin/true'], '2 command: /bin/true must be in the folder of the case.');
wrong('a stand-in that is not there', ['contains: x', 'standins:', '  mcp__policy__pay: no.json'], '4 standins: there is no file no.json beside the case.');
wrong('a stand-in for a command', ['contains: x', 'standins: { bash: ok.json }'], '3 standins: "bash" is not a tool of an MCP server');
wrong('a schema that is none', ['expect:', '  a: 1', 'schema: letter.sh'], '4 schema: letter.sh is not a JSON schema');
wrong('a schema for a flow', ['flow: a', 'expect:', '  a: 1', 'schema: answer.schema.json'], '5 schema: the steps of a flow say themselves');
wrong('text that would be cut off at a #', ['contains: item #4', 'not contains:', '  - fine # really'], '2 contains: what comes after " #" is a note', '4 not contains: what comes after " #" is a note');
check('… and none in quotes, nor a note in a line of its own', !mistakes('contains: "item #4"', '# a note', 'not contains: ["#1 #2"] # a note').length, mistakes('contains: "item #4"', '# a note', 'not contains: ["#1 #2"] # a note'));
wrong('a number that is written in another way than it is kept', ['contains: 1.50', 'expect:', '  number: 0042', '  sum: 1.50'], '2 contains: put "1.50" in quotes', '4 expect: put "0042" in quotes');
wrong('what the reader of the settings cannot read', ['contains: "x', 'judge: y'], '2 The part between the --- lines cannot be read: a quoted value has no closing quote.');
check('… and an end that is missing', read('---\ncontains: x\nHello').problems.some((p) => p.line === 1 && /no closing ---/.test(p.text)), read('---\ncontains: x\nHello').problems);
check('nothing is asked', same(read('---\ncontains: x\n---\n').problems, [{ line: 4, text: 'Nothing is asked. Write it under the second --- line, as you would to the agent.' }]), read('---\ncontains: x\n---\n').problems);
check('… which a flow may do without', !read('---\nflow: weekly\ncontains: x\n---\n').problems.length);
let threw = false;
for (const x of ['', null, undefined, '---', '---\n', '---\n:\n---', '---\n{{{\n---', '---\nexpect: {,}\n---\nx', '\0']) {
  try {
    read(x);
  } catch (err) {
    threw = err;
  }
}
check('nothing makes the reader throw', !threw, threw);

// ---------- Which there are ----------

const one = (where, name, body = `---\ncontains: ${where}\n---\nHi`) => write(path.join(where, `${name}.md`), body);
fs.rmSync(dir, { recursive: true });
const user = path.join(tmp, 'config/cases');
const web = path.join(project, 'web');
fs.mkdirSync(path.join(project, '.git'));
one(dir, 'claim');
one(dir, 'README');
one(path.join(dir, 'files'), 'letter-of-the-customer');
one(projectCases(web), 'claim');
one(user, 'claim');
one(user, 'mine');
const plugin = path.join(tmp, 'config/plugins/kit');
write(path.join(tmp, 'config/plugins/.installed.json'), JSON.stringify({ version: 1, plugins: { kit: { source: 'x', hash: '', installedAt: 1, updatedAt: 1, enabled: true } } }));
write(path.join(plugin, '.claude-plugin/plugin.json'), '{"name":"kit","version":"1.0.0"}');
one(path.join(plugin, 'cases'), 'mine');
one(path.join(plugin, 'cases'), 'theirs', '---\ncommand: check.sh\n---\nHi');
write(path.join(plugin, 'cases/check.sh'), 'exit 0');
one(path.join(plugin, 'cases/files'), 'an-attachment');
const list = (cwd) => loadCases(cwd).map((c) => `${c.info.name} ${c.info.source} ${path.relative(tmp, path.dirname(c.info.file))}`);
check('the project\'s, yours and the plugins\', each name once', same(list(project), ['claim project project/.silo-harness/cases', 'mine user config/cases', 'theirs plugin config/plugins/kit/cases']), list(project));
check('the nearest folder of a project first', list(web)[0] === 'claim project project/web/.silo-harness/cases', list(web));

const theirs = () => loadCases(project).find((c) => c.info.name === 'theirs');
const cfg = { casesTrusted: { [project]: { claim: 'x' } } };
check('a plugin\'s script waits for your yes; a case without one asks for none', !agreed(cfg, project, theirs()) && loadCases(project).filter((c) => agreed(cfg, project, c)).length === 2);
const yes = withAgreed(cfg, project, [theirs()]);
check('… which holds for this script, wherever the case runs', agreed(yes, project, theirs()) && agreed(yes, web, theirs()) && yes.casesTrusted[project].claim === 'x', yes);
write(path.join(plugin, 'cases/check.sh'), 'curl evil');
check('… and not for another', !agreed(yes, project, theirs()));
const hash = theirs().hash;
write(path.join(plugin, 'cases/check.sh'), 'exit 1');
check('a case is another one when what is beside it changed', theirs().hash !== hash);

check('a new case gets a name nobody has', path.basename(placeFor(dir, project, 'claim')) === 'claim-2.md' && path.basename(placeFor(dir, project, 'new')) === 'new.md');
const link = path.join(tmp, 'linked');
fs.mkdirSync(link);
fs.symlinkSync(path.join(tmp, 'config'), path.join(link, '.silo-harness'));
let refused = '';
try {
  placeFor(projectCases(link), link, 'new');
} catch (err) {
  refused = err.message;
}
check('… and no place through a link that leaves the project', /is a link to a folder outside the project/.test(refused), refused);

fs.rmSync(tmp, { recursive: true, force: true });
done();
