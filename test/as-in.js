// What a person agreed to for a project holds in a copy of it, for the same text, and nowhere else
// (src/main/config/as-in.ts). Run: npm run build && node test/as-in.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { agreedInCopy, inCopy, rulesAsIn } = require(path.join(projectDir, 'dist', 'main', 'config', 'index.js'));
const { check, done, same } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-as-in-')));
const root = path.join(tmp, 'project');
const copy = path.join(tmp, 'copy');
for (const d of [path.join(root, 'web'), path.join(copy, 'web'), path.join(tmp, 'project-two')]) fs.mkdirSync(d, { recursive: true });
const of = { root, dir: path.join(root, 'web'), copy };
const web = path.join(copy, 'web');

check('a path of the project has its place in the copy, and no other has', inCopy(of, path.join(root, 'web', 'a')) === path.join(web, 'a') && inCopy(of, root) === copy && inCopy(of, path.join(tmp, 'project-two')) === undefined);
const cfg = {
  provider: 'x',
  flowsTrusted: { [of.dir]: { triage: 'hash' }, [path.join(tmp, 'project-two')]: { other: 'hash' } },
  casesTrusted: { [root]: { a: 'hash' } },
  allowRules: { [of.dir]: ['Bash(make)', `Edit(//${root.slice(1)}/web/**)`, `Edit(//${root.slice(1)}-two/**)`] },
  skillTools: { [path.join(root, '.silo-harness/skills/a/SKILL.md')]: ['bash'], '/else/SKILL.md': ['bash'] },
};
const before = JSON.stringify(cfg);
const there = agreedInCopy(cfg, of);
check('what was agreed to for the folder holds for its copy, and the rest stays as it was', same(there.flowsTrusted, { ...cfg.flowsTrusted, [web]: { triage: 'hash' } }) && same(there.casesTrusted, cfg.casesTrusted) && there.provider === 'x' && JSON.stringify(cfg) === before, there);
check('a saved rule that names the project by its whole path names the copy too, not a folder with a longer name', same(there.allowRules[web], ['Bash(make)', `Edit(//${root.slice(1)}/web/**)`, `Edit(//${copy.slice(1)}/web/**)`, `Edit(//${root.slice(1)}-two/**)`]), there.allowRules[web]);
check("a skill's tools are agreed to by its file", same(there.skillTools[path.join(copy, '.silo-harness/skills/a/SKILL.md')], ['bash']) && Object.keys(there.skillTools).length === 3);
const home = os.homedir;
os.homedir = () => tmp;
check('a rule with a ~ as well, in any list', same(rulesAsIn({ deny: ['Read(~/project/secret/**)', 'Read(~/other)'], ask: [] }, of), { deny: ['Read(~/project/secret/**)', `Read(//${copy.slice(1)}/secret/**)`, 'Read(~/other)'], ask: [] }), rulesAsIn({ deny: ['Read(~/project/secret/**)'] }, of));
os.homedir = home;
fs.rmSync(tmp, { recursive: true, force: true });
done();
