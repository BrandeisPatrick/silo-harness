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
  check('… and a file that only the project has is no mistake here', !r.findings.some((f) => f.file === 'cases/theirs.md'), r.findings);

  // ---------- Who installs it ----------
  const install = async (dir) => {
    const { review } = await svc.fetch(dir);
    return [review, await svc.install(review.token, {})];
  };
  const [review] = await install(base);
  const part = (name) => review.parts.find((p) => p.kind === 'case' && p.name === name);
  check('the review says what each runs', part('claim')?.detail === 'Is it covered?' && part('letter')?.detail === 'Write the letter to files/claim.txt.' && /checks\/size\.sh 200/.test(part('letter').says ?? '') && !part('claim').says, review.parts);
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
