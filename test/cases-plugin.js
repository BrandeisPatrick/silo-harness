// Cases that travel with a plugin (docs/cases.md, docs/plugins.md): what `silo plugin check` and the review say of them,
// and which one counts when a plugin builds on another. Run: npm run build && node test/cases-plugin.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-cases-plugin-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { checkPlugin, partsLine, Plugins } = dist('plugins/index.js');
const { loadCases } = dist('cases/index.js');
const { check, done, same } = require('./support/check.js');

const plugin = (name, files, manifest = {}) => {
  const dir = path.join(tmp, 'src', name);
  for (const [f, text] of Object.entries({ '.claude-plugin/plugin.json': JSON.stringify({ name, version: '1.0.0', ...manifest }), ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
};

(async () => {
  const svc = new Plugins({ trash: async (d) => fs.rmSync(d, { recursive: true, force: true }) });
  const base = plugin('abase', {
    'cases/claim.md': '---\ncontains: base\n---\nIs it covered?\n',
    'cases/letter.md': '---\ncommand: checks/size.sh 200\nfiles: files/claim.txt\n---\nWrite the letter to files/claim.txt.\n',
    'cases/checks/size.sh': 'exit 0\n',
    'cases/files/claim.txt': 'Claim 1042',
    'cases/files/note.md': 'An attachment, and no case.',
  });
  const kit = plugin(
    'zkit',
    {
      'cases/claim.md': '---\nflow: triage\ncontains: kit\n---\nIs it covered?\n',
      'cases/odd.md': '---\ncontains: x\nfils: a.txt\n---\nGo.\n',
      'cases/theirs.md': '---\ncontains: x\nfiles: prices/2026.csv\n---\nGo by prices/2026.csv.\n',
    },
    { dependencies: ['abase'] },
  );

  // ---------- Who makes it ----------
  let r = await checkPlugin(svc, base);
  check('check knows cases, and an attachment that ends in .md is none', !r.findings.length && r.facts.parts.length === 2 && partsLine(r.facts) === '2 cases', [r.findings, r.facts?.parts]);
  r = await checkPlugin(svc, kit);
  check('a mistake in a case is found, by file and line', r.findings.some((f) => f.file === 'cases/odd.md' && f.line === 3 && f.wrong && /fils/.test(f.text)), r.findings);
  const theirs = r.findings.filter((f) => f.file === 'cases/theirs.md');
  check('… and a file that only the project has is no mistake here, but said', theirs.length === 1 && !theirs[0].wrong && theirs[0].line === 3 && /^files: prices\/2026\.csv is not beside the case/.test(theirs[0].text), r.findings);

  const FLOW = '---\nname: triage\ndescription: Decides.\nasks:\n  claim: Which claim?\n---\n## Decide\n- gives: one of pay, refer\nDecide on {claim}.\n\n## Sign\n- person: head of claims\nRight?\n\n## Result\nSay it.\n';
  const own = plugin('claims', {
    'flows/triage.md': FLOW,
    'agents/reader.md': '---\nname: reader\ndescription: Reads.\n---\nRead.\n',
    'cases/good.md': '---\nflow: triage\nexpect:\n  Decide: pay\n---\n1042\n',
    'cases/mine.md': '---\nflow: claims:triage\nanswers:\n  claim: "1042"\ncontains: x\n---\n',
    'cases/step.md': '---\nflow: triage\nexpect:\n  Decid: pay\n---\n1042\n',
    'cases/word.md': '---\nflow: triage\nexpect:\n  Decide: payed\n---\n1042\n',
    'cases/answer.md': '---\nflow: triage\nanswers:\n  claimm: "1042"\ncontains: x\n---\n',
    'cases/flow.md': '---\nflow: triaage\ncontains: x\n---\n1042\n',
    'cases/late.md': '---\nflow: triage\nexpect:\n  Result: approved\n---\n1042\n',
    'cases/agent.md': '---\nagent: readr\ncontains: x\n---\nRead it.\n',
    'cases/reads.md': '---\nagent: reader\ncontains: x\n---\nRead it.\n',
  });
  r = await checkPlugin(svc, own);
  const found = r.findings.filter((f) => f.file.startsWith('cases/')).map((f) => `${f.wrong ? '' : 'look: '}${f.file}:${f.line}: ${f.text}`).sort();
  check('its cases are held against its own flows and agents, as `silo cases` does it', same(found.map((t) => t.split(': ')[0]), ['cases/agent.md:2', 'cases/answer.md:4', 'cases/flow.md:2', 'cases/late.md:4', 'cases/step.md:4', 'cases/word.md:4']), found);
  check('… with what was meant', /Did you mean "triage"/.test(found[2]) && /Did you mean "Decide"/.test(found[4]) && /Did you mean "reader"/.test(found[0]) && /comes after "Sign"/.test(found[3]), found);
  const over = plugin('claims-more', { 'cases/base.md': '---\nflow: triage\nexpect:\n  Decid: pay\n---\n1042\n', 'cases/gone.md': '---\nflow: letter\ncontains: x\n---\nGo.\n' }, { dependencies: ['claims'] });
  r = await checkPlugin(svc, over);
  check('a flow of one it builds on that is not here is only worth a look', r.findings.filter((f) => f.file.startsWith('cases/')).every((f) => !f.wrong) && r.findings.filter((f) => f.file.startsWith('cases/')).length === 2, r.findings);

  // ---------- Who installs it ----------
  const install = async (dir) => {
    const { review } = await svc.fetch(dir);
    return [review, await svc.install(review.token, {})];
  };
  const [review] = await install(base);
  const part = (name) => review.parts.find((p) => p.kind === 'case' && p.name === name);
  check('the review says what each runs', part('claim')?.detail === 'Is it covered?' && part('letter')?.detail === 'Write the letter to files/claim.txt.' && /checks\/size\.sh 200/.test(part('letter').says ?? '') && !part('claim').says, review.parts);
  await install(own);
  r = await checkPlugin(svc, over);
  check('… and with that one here it is held against it', same(r.findings.filter((f) => f.wrong).map((f) => `${f.file}:${f.line}`), ['cases/base.md:4', 'cases/gone.md:2']), r.findings);
  svc.remove('claims');
  await install(kit);
  const project = path.join(tmp, 'project');
  fs.mkdirSync(path.join(project, 'prices'), { recursive: true });
  fs.writeFileSync(path.join(project, 'prices/2026.csv'), 'a,1');
  const cases = loadCases(project);
  check('a plugin’s case goes over the one of that name in the plugin it builds on, and the others are there', same(cases.map((c) => [c.info.name, path.basename(path.dirname(path.dirname(c.info.file)))]).sort(), [['claim', 'zkit'], ['letter', 'abase'], ['odd', 'zkit'], ['theirs', 'zkit']]), cases.map((c) => c.info.file));
  check('… and the file it names is found in the project', !cases.find((c) => c.info.name === 'theirs').info.problems.length, cases.find((c) => c.info.name === 'theirs').info.problems);

  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
