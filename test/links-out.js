// A link in the project that leads out of it (a repository can bring one): an edit or a command that writes through it
// is judged by where it lands, not by its name.
// Run: npm run build && node test/links-out.js [another checkout]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done, same: equal } = require('./support/check.js');
const same = (name, got, want) => check(name, equal(got, want), got);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-links-')));
const home = path.join(tmp, 'home');
process.env.HOME = home;
const web = path.join(home, 'work/web');
const elsewhere = path.join(home, 'elsewhere');
for (const dir of [path.join(web, 'src'), elsewhere]) fs.mkdirSync(dir, { recursive: true });
// (/usr is outside every project on a Mac and on Linux, and not a temporary folder, where commands may write)
const links = { 'way-out': elsewhere, 'to-come': path.join(elsewhere, 'new.txt'), 'way-in': path.join(web, 'src'), usr: '/usr', 'usr-new.txt': '/usr/silo-not-there.txt', 'two-steps': 'usr', scratch: tmp, round: 'round' };
for (const [name, to] of Object.entries(links)) fs.symlinkSync(to, path.join(web, name));
fs.symlinkSync(web, path.join(home, 'web-link'));

const { compileRules, guardCommand, guardWrite, ruleVerdict } = dist('permissions/index.js');
const { decideApproval } = dist('agent/permissions.js');
const OUT = 'writes outside the working directory';

const ctx = (mode, rules) => ({ mode, cwd: web, rules, mcp: () => undefined, allowed: { mcp: () => false, reason: () => false, program: () => false }, auto: 'check' });
const edit = (rel, mode = 'acceptEdits', rules) => {
  const d = decideApproval('edit_file', path.join(web, rel), path.join(web, rel), {}, ctx(mode, rules));
  return d.kind === 'allow' ? 'runs' : (d.reason ?? d.kind);
};
same('Accept edits: a link out of the project asks, one to a file that is not there yet too, one into it runs', [edit('way-out/a.txt'), edit('to-come'), edit('way-in/a.ts'), edit('src/a.ts'), edit('round/a')], [OUT, OUT, 'runs', 'runs', 'runs']);
same('… in Auto mode it goes to the check', [edit('way-out/a.txt', 'auto'), edit('src/a.ts', 'auto')], [OUT, 'runs']);
same('… a rule for all edits does not cover it, one for that place does', [edit('way-out/a.txt', 'ask', { allow: ['Edit'], deny: [], ask: [] }), edit('way-out/a.txt', 'ask', { allow: ['Edit(~/work/**)', 'Edit(~/elsewhere/**)'], deny: [], ask: [] })], [OUT, 'runs']);
same('… nor for a project that is opened by a link itself', [guardWrite(path.join(home, 'web-link/src/a.ts'), path.join(home, 'web-link')), guardWrite(path.join(home, 'web-link/way-out/a'), path.join(home, 'web-link'))], [null, OUT]);
const deny = compileRules(undefined, { allow: [], ask: [], deny: ['Edit(~/elsewhere/**)'] });
same('a deny rule for a folder holds through a link to a file that is not there yet', ruleVerdict(deny, 'write_file', { path: 'to-come' }, web)?.list, 'deny');

const why = (list) => list.map((c) => [c, guardCommand(c, web)]);
const wrong = (list, want) => why(list).filter(([, r]) => r !== want);
const outside = ['echo x > usr/a', 'echo x >> usr-new.txt', 'echo x > two-steps/a', `echo x > ${web}/usr/a`, 'cd usr && echo x > a', 'cp a usr/', 'cp a usr', 'mv a usr/b', 'echo x | tee usr/a', "sed -i '' s/a/b/ usr/a", 'mkdir -p usr/x', 'touch usr/x', 'ln -s a usr/b', 'ln -s a usr', 'ln -sn -t usr a', 'ln -sfn a usr/b', 'mv usr/a b', 'tar xf a.tar -C usr'];
check('a command that writes through a link asks', !wrong(outside, OUT).length, wrong(outside, OUT));
const gone = ['rm usr/a', 'rm -rf usr/x', 'rm -rf usr/', 'rm -rf usr/*'];
check('… and one that deletes through it', !wrong(gone, 'deletes outside the working directory').length, wrong(gone, 'deletes outside the working directory'));
const plain = ['echo x > src/a', 'echo x > way-in/a', 'echo x > scratch/a', 'echo x > new/deep/a', 'cp usr/a src/a', 'cat usr/a', 'rm usr', 'rm -f usr way-in', 'mv usr usr2', 'ln -sfn src usr', 'echo x > round', 'rm -rf src/x'];
check('… one into the project or a temporary folder does not, nor one that reads, or removes or renames the link itself', !wrong(plain, null).length, wrong(plain, null));

fs.rmSync(tmp, { recursive: true, force: true });
done();
