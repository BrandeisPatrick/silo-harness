// What the steps of a run read (docs/flows.md, "The record of a run"): each file its agent opened with read_file or was
// given, with the SHA-256 of the whole of it at that moment, and the commit the folder was at when the run began.
// Run: npm run build && node test/flows-read.js
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, gives, call, dist } = require('./support/flow-app.js');
const { check, same, done } = require('./support/check.js');
const { xlsx } = require('./support/xlsx.js')(dist);

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

(async () => {
  const t = await flowApp('flows-read');
  t.open();
  const { project, script } = t;
  const write = (f, text) => (fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true }), fs.writeFileSync(path.join(project, f), text), path.join(project, f));
  const RULES = `${Array.from({ length: 40 }, (_, i) => `Rule ${i + 1}`).join('\n')}\n`;
  write('rules/rules.md', RULES);
  write('given.md', 'Take care.\n');
  write('.env', 'PASSWORD=hunter2\n');
  write('.silo-harness/agents/reader.md', '---\nname: reader\ndescription: Reads.\nskills: letter\n---\nYou read.\n');
  write('.silo-harness/skills/letter/SKILL.md', '---\nname: letter\ndescription: How a letter reads.\n---\nBe kind.\n');
  write('.silo-harness/skills/tone/SKILL.md', '---\nname: tone\ndescription: The tone.\n---\nBe short.\n');
  const book = write('rules/book.xlsx', xlsx({ Rules: '<row r="1"><c r="A1"><v>4</v></c><c r="B1"><v>10</v></c></row>' }));
  git(project, 'init', '-q');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'one');
  const head = git(project, 'rev-parse', 'HEAD');
  const front = t.app.runtime.foregroundId();
  const record = async (id) => dist('flows/index.js').readRecord(path.join(t.tmp, 'data', 'flows', id), { now: Date.now(), by: 't' });
  const text = (r) => dist('flows/index.js').recordAs(r, 'markdown');
  const go = async (name, body, answers = {}) => {
    t.flow(name, body);
    const r = await t.rpc('flows.start', front, name, answers);
    if (!r.ok) throw new Error(JSON.stringify(r));
    await t.until(r.runId, 'done');
    return r.runId;
  };

  const reads = [
    call('read_file', { path: 'rules/rules.md', limit: 10 }),
    call('read_file', { path: 'rules/rules.md', offset: 11 }),
    call('read_file', { path: path.join(project, 'rules/rules.md'), limit: 10 }),
    call('read_file', { path: 'rules/book.xlsx' }),
    call('read_file', { path: '.env' }),
    call('read_file', { path: 'gone.md' }),
    call('skill', { name: 'tone' }),
    call('grep', { pattern: 'Rule 1', path: 'given.md' }),
    gives('Read it.'),
  ];
  script.Read = ({ n }) => reads[n - 1];
  script.Change = ({ n }) => [call('read_file', { path: 'rules/rules.md' }), call('write_file', { path: 'rules/rules.md', content: 'Rule 0\n' }), call('read_file', { path: 'rules/rules.md' }), gives('Changed.')][n - 1];
  script.Look = gives('Nothing.');
  const id = await go('reads', '## Read\n- agent: reader\nRead @given.md and the rules.\n\n## Change\n- may: change files\nChange them.\n\n## Look\nLook.\n\n## Count\n- run: wc -l rules/rules.md\n');
  const r = await record(id);
  const part = (step) => r.steps.find((s) => s.step === step).parts[0];
  const read = (step) => part(step).read ?? [];
  const of = (step, file) => read(step).filter((x) => x.file === file);
  const [rules] = of('Read', 'rules/rules.md');
  check('the record names the file a step read, with the SHA-256 of all of it, once', of('Read', 'rules/rules.md').length === 1 && rules.sha256 === sha(RULES) && rules.bytes === RULES.length, read('Read'));
  check('… and which part of it was read', same(rules.parts, ['lines 1 to 10 of 40', 'lines 11 to 40 of 40']), rules);
  const [xl] = of('Read', 'rules/book.xlsx');
  check('an Excel file too', xl?.sha256 === sha(fs.readFileSync(book)), read('Read'));
  const [given] = of('Read', 'given.md');
  check('what the text attached with @ is said to be that', given?.as === 'attached' && given.sha256 === sha('Take care.\n'), read('Read'));
  check('so are the files of its agent, of the skill that names, and of one it loaded', of('Read', '.silo-harness/agents/reader.md')[0]?.as === 'agent' && of('Read', '.silo-harness/skills/letter/SKILL.md')[0]?.as === 'skill' && of('Read', '.silo-harness/skills/tone/SKILL.md')[0]?.as === 'skill', read('Read'));
  const [env] = of('Read', '.env');
  check('of a file that holds keys only the name: a hash would let anybody try passwords on it', env && env.sha256 === undefined && env.secret === true, env);
  check('a file that was not there was not read', !of('Read', 'gone.md').length);
  const [before, after] = of('Change', 'rules/rules.md');
  check('a file that changed in between stands there twice, each as it was', before.sha256 === sha(RULES) && before.parts === undefined && after.sha256 === sha('Rule 0\n'), read('Change'));
  check('a step that read nothing has none', !part('Look').read && !part('Count').read);
  check('the commit the folder was at, and that all was in it', r.commit?.id === head && r.commit.uncommitted === undefined, r.commit);
  const md = text(r);
  check('as text: the commit', md.includes(`| Commit | ${head}, nothing uncommitted |`), md.slice(0, 1200));
  check('… each file with its hash', md.includes(`- \`rules/rules.md\`, lines 1 to 10 of 40, lines 11 to 40 of 40. ${RULES.length} bytes, SHA-256 ${sha(RULES)}`) && md.includes('- `.env`. 17 bytes; it may hold keys, so it has no hash here'), md.slice(md.indexOf('## Steps'), md.indexOf('## Steps') + 3000));
  check('… and what is not known', /What a search showed .* what a command or an MCP server read, is not known/.test(md), md.slice(md.indexOf('## Steps'), md.indexOf('## Steps') + 600));

  write('rules/more.md', 'x');
  write('given.md', 'Take more care.\n');
  const two = await record(await go('two', '## Look\nLook.'));
  check('what was not in the commit is named', two.commit?.id === head && same([...two.commit.uncommitted].sort(), ['given.md', 'rules/more.md', 'rules/rules.md']), two.commit);
  check('… as text too', /\| Commit \| [0-9a-f]{40}, and 3 files that are not as in it: /.test(text(two)), text(two).slice(0, 900));

  // ---------- A run from before ----------
  const file = path.join(t.tmp, 'data', 'flows', id, 'journal.jsonl');
  const old = t.journal(id).filter((e) => e.t !== 'read').map((e) => (delete e.reads, delete e.base, JSON.stringify(e)));
  fs.writeFileSync(file, `${old.join('\n')}\n`);
  const was = await record(id);
  check('a run from before this says that it does not know', !was.commit && !was.steps[0].parts[0].read && /from before Silo wrote down/.test(text(was)) && !/What a search showed/.test(text(was)), text(was).slice(0, 1500));
  await t.end();

  // ---------- In a folder without git ----------
  const u = await flowApp('flows-read-2');
  u.open();
  u.script.Look = gives('Nothing.');
  u.flow('plain', '## Look\nLook.');
  const p = await u.rpc('flows.start', u.app.runtime.foregroundId(), 'plain', {});
  await u.until(p.runId, 'done');
  const plain = dist('flows/index.js').readRecord(path.join(u.tmp, 'data', 'flows', p.runId), { now: 1, by: 't' });
  check('a folder without git says so', plain.commit && plain.commit.id === undefined && plain.commit.git === false && /\| Commit \| none: the folder is in no git repository \|/.test(text(plain)), plain.commit);
  await u.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
