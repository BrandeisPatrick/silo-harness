// A plugin made of a project (docs/plugins.md#making-one): silo plugin new <folder> --from <project> takes its flows,
// agents, skills, commands, cases with their files, the scripts these run and its settings; every path in it leads there
// from another project; and what holds a key or names a folder of this Mac stays behind, and is said.
// Run: npm run build && node test/plugin-from.js
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const { check, done, same } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-from-')));
const home = path.join(tmp, 'home');
const env = { ...process.env, HOME: home, SILO_HARNESS_CONFIG_DIR: path.join(home, '.silo-harness'), SILO_HARNESS_USER_DATA: path.join(tmp, 'data'), GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig') };
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const tree = (dir, files) => (Object.entries(files).forEach(([f, t]) => write(path.join(dir, f), t)), dir);
write(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n');
const silo = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [path.join(projectDir, 'bin/silo.js'), ...args], { encoding: 'utf8', cwd, env, input: '' });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};
const git = (dir) => [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'x']].forEach((a) => execFileSync('git', a, { cwd: dir, env, stdio: 'pipe' }));

const flow = (name, steps) => `---\nname: ${name}\ndescription: Adds up the week.\nasks:\n  folder: Which folder? (inbox)\n---\nThe rule book is \`rules/book.xlsx\`.\n\n${steps}`;
const project = path.join(home, 'work', 'purchasing');
tree(project, {
  'README.md': '# purchasing',
  'AGENTS.md': 'Orders go to Anna.\n',
  '.mcp.json': '{"mcpServers":{"erp":{"command":"erp","env":{"TOKEN":"x"}}}}',
  '.silo-harness/flows/week.md': flow('week', '## Totals\n- run: python3 tools/totals.py "{today}" > out.txt; cat out.txt\n\n## Look\n- may: run commands\nRun `sh .silo-harness/scripts/look.sh {folder}` and compare with src/app.ts.\n'),
  '.silo-harness/flows/sum.md': flow('sum', `## Totals\n- run: python3 ${project}/tools/totals.py inbox\n`),
  '.silo-harness/flows/anna.md': flow('anna', '## Look\nRead /Users/anna/notes/week.txt.\n'),
  '.silo-harness/scripts/look.sh': '. "$(dirname "$0")/lib.sh"\n',
  '.silo-harness/scripts/lib.sh': 'true\n',
  '.silo-harness/scripts/other.sh': 'true\n',
  '.silo-harness/agents/caller.md': '---\nname: caller\ndescription: Calls.\n---\nSend `Authorization: Bearer 0a1b2c3d4e5f6a7b8c9d`.\n',
  '.silo-harness/agents/finance/reader.md': '---\nname: reader\ndescription: Reads what it costs.\n---\nUse `python3 tools/rates.py EUR`, then ~/work/purchasing/rules/book.xlsx.\n',
  '.silo-harness/skills/look/SKILL.md': '---\nname: look\ndescription: Looks.\n---\nRun scripts/own.py.\n',
  '.silo-harness/skills/look/scripts/own.py': 'print(1)\n',
  '.silo-harness/skills/look/.env': 'KEY=1\n',
  '.claude/commands/pay/now.md': 'Pay $1 with `sh tools/pay.sh $1`.\n',
  '.silo-harness/cases/small.md': '---\nflow: sum\nanswers:\n  folder: contracts/small\nexpect:\n  Totals: approved\n---\n',
  '.silo-harness/cases/letter.md': '---\nfiles:\n  - letters/a.txt\ncommand: short.sh 60\n---\nWrite the letter.\n',
  '.silo-harness/cases/letters/a.txt': 'a\n',
  '.silo-harness/cases/short.sh': 'exit 0\n',
  '.silo-harness/cases/old.txt': 'x\n',
  '.silo-harness/settings.json': JSON.stringify({
    maxTurns: 20, nope: 1, workingDirectory: '/x', portkey: { apiKey: 'sk-abcdefghijklmnopqrstuv', model: 'm' }, env: { CI: '1', ACME_TOKEN: 'x' },
    permissions: { allow: ['Bash(python3 tools/totals.py:*)'], deny: ['Read(/Users/anna/private/**)', 'Bash(rm -rf *)'] },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'sh "$CLAUDE_PROJECT_DIR"/.silo-harness/hooks/guard.sh' }] }] },
  }),
  '.silo-harness/hooks/guard.sh': 'exit 0\n',
  'tools/totals.py': 'import sys, common\nfrom lib.x import y\nprint("sum", common.token)\ntry: open("tools/limits.json")\nexcept OSError: pass\n',
  'tools/common.py': 'def get_token_from_env(): return "ok"\ntoken = get_token_from_env()\n',
  'tools/lib/x.py': 'y = 1\n',
  'tools/limits.json': '{}',
  'tools/unused.py': 'x\n',
  'tools/rates.py': 'TOKEN = "abcdefghijklmnop1234"\n',
  'tools/pay.sh': 'true\n',
  'rules/book.xlsx': 'PK\0\0',
  'src/app.ts': 'x\n',
  'contracts/small/C-2.docx': 'PK\0\0',
  'contracts/small/note.txt': 'See https://acme.example/home/news\n',
});
fs.symlinkSync(path.join(tmp, 'gitconfig'), path.join(project, 'contracts/small/link.txt'));
git(project);
const before = execFileSync('git', ['status', '--short'], { cwd: project, env, encoding: 'utf8' });

// ---------- What it takes ----------
let s = silo(tmp, 'plugin', 'new', 'kit', '--from', project, '--json');
const made = s.code === 0 ? s.json() : { files: [], took: [], left: [], look: [], check: { findings: [] } };
const read = (f) => fs.readFileSync(path.join(tmp, 'kit', f), 'utf8');
check('1: flows, agents, skills, commands, cases with their files, scripts with what they use, settings and hooks', s.code === 0 && same(made.files.sort(), [
  '.claude-plugin/plugin.json', 'README.md', 'agents/reader.md', 'cases/contracts/small/C-2.docx', 'cases/contracts/small/note.txt', 'cases/letter.md', 'cases/letters/a.txt', 'cases/short.sh', 'cases/small.md', 'commands/pay/now.md',
  'flows/sum.md', 'flows/week.md', 'hooks/guard.sh', 'hooks/hooks.json', 'scripts/lib.sh', 'scripts/look.sh', 'settings.json', 'skills/look/SKILL.md', 'skills/look/scripts/own.py',
  'tools/common.py', 'tools/lib/x.py', 'tools/limits.json', 'tools/pay.sh', 'tools/totals.py',
].sort()) && made.files.every((f) => fs.existsSync(path.join(tmp, 'kit', f))), s.code === 0 ? made.files : s);
if (s.code !== 0) done(), process.exit(1);
check('1: … each with why it is there', made.took.find((t) => t.file === 'tools/totals.py').why === 'flows/sum.md runs it' && made.took.find((t) => t.file === 'tools/common.py').why === 'tools/totals.py uses it' && made.took.find((t) => t.file === 'cases/letters/a.txt').why === 'the case letter', made.took);
check('2: the paths lead there from any project', read('flows/week.md').includes('- run: python3 "${CLAUDE_PLUGIN_ROOT}/tools/totals.py" "{today}" > out.txt; cat out.txt') && read('flows/week.md').includes('Run `sh "${CLAUDE_PLUGIN_ROOT}/scripts/look.sh" {folder}` and compare with src/app.ts.') && read('commands/pay/now.md') === 'Pay $1 with `sh "${CLAUDE_PLUGIN_ROOT}/tools/pay.sh" $1`.\n' && read('skills/look/SKILL.md').endsWith('Run scripts/own.py.\n'), read('flows/week.md'));
const hook = JSON.parse(read('hooks/hooks.json')).hooks.PreToolUse[0].hooks[0].command;
const set = JSON.parse(read('settings.json'));
check('2: … of a hook and of a rule too, and one that began with the project\'s place on this Mac', hook === 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/guard.sh"' && same(set.permissions, { allow: ['Bash(python3 ${CLAUDE_PLUGIN_ROOT}/tools/totals.py:*)'], deny: ['Bash(rm -rf *)'] }) && read('flows/sum.md').includes('- run: python3 "${CLAUDE_PLUGIN_ROOT}/tools/totals.py" inbox'), [hook, set]);
check('2: the folder a case is asked about is beside it now, and named under files', read('cases/small.md') === '---\nfiles: contracts/small\nflow: sum\nanswers:\n  folder: contracts/small\nexpect:\n  Totals: approved\n---\n' && read('cases/letter.md').includes('files:\n  - letters/a.txt\n'), read('cases/small.md'));

// ---------- What stays behind ----------
const why = (what) => made.left.find((l) => l.what === what)?.why ?? '';
check('3: no key: a file of that name, one with a key in it, a setting, a variable', /holds keys/.test(why('.silo-harness/skills/look/.env')) && /seems to hold a key.*\(line 1\), and agents\/reader\.md runs it/.test(why('tools/rates.py')) && /key stays with you/.test(why('.silo-harness/settings.json, portkey.apiKey')) && /key variable/.test(why('.silo-harness/settings.json, env.ACME_TOKEN')) && same(set.env, { CI: '1' }) && set.portkey.apiKey === undefined && /a bearer token \(line 5\)/.test(why('.silo-harness/agents/caller.md')), made.left);
check('3: no place on this Mac: a flow, a rule, a link that leads out', /names a folder of this Mac \(line 10\)/.test(why('.silo-harness/flows/anna.md')) && /names a folder of this Mac/.test(why('.silo-harness/settings.json, permissions.deny Read(/Users/anna/private/**)')) && /leads out of the project/.test(why('contracts/small/link.txt')), made.left);
const all = made.files.map((f) => read(f)).join('\n');
check('3: … so nothing of the kind is in the plugin, nor whose project it was', !/anna|purchasing|sk-abc|abcdefghijklmnop/i.test(all) && !all.includes(tmp), all.split('\n').filter((l) => /anna|purchasing|sk-abc|abcdefghijklmnop/i.test(l) || l.includes(tmp)));
check('3: a file that is only named stays the project\'s, with who names it', /^flows\/sum\.md, flows\/week\.md and agents\/reader\.md name it, .* only in a project that has it/.test(why('rules/book.xlsx')) && /flows\/week\.md names it/.test(why('src/app.ts')), made.left);
check('3: instructions, servers, what a plugin may not set, and what nothing names', /about this project/.test(why('AGENTS.md')) && /may hold a key/.test(why('.mcp.json')) && /yours to say/.test(why('.silo-harness/settings.json, workingDirectory')) && /no such setting/.test(why('.silo-harness/settings.json, nope')) && /no case names it/.test(why('.silo-harness/cases/old.txt')) && made.files.every((f) => !/unused|other/.test(f)), made.left);
check('3: what to look at before it is given away: real files, one nobody could look into, a script that finds its file only in the project', made.look.length === 3 && /tools\/totals\.py opens tools\/limits\.json by its path in the project/.test(made.look[0]) && /The cases bring 4 files/.test(made.look[1]) && /look into cases\/contracts\/small\/C-2\.docx/.test(made.look[2]), made.look);
check('3: the project is as it was', execFileSync('git', ['status', '--short'], { cwd: project, env, encoding: 'utf8' }) === before);

// ---------- In the terminal, and used by somebody else ----------
fs.rmSync(path.join(tmp, 'kit'), { recursive: true });
s = silo(tmp, 'plugin', 'new', 'kit', '--from', project);
check('4: it lists what it took and what it left, and ends with what plugin check says', s.code === 0 && /It took:\n {2}agents\/reader\.md +1 line put right\n/.test(s.out) && /\nLeft behind in ~\/work\/purchasing:\n/.test(s.out) && /\nBefore you give it away:\n/.test(s.out) && /plugin check kit says:\n\nWorth a look:\n[^]*\nkit 0\.1\.0 would install: 1 hook, 1 skill, 1 command, 1 agent, 2 flows, 2 cases, \d settings\.\n/.test(s.out) && same(made.check.findings.filter((f) => f.wrong || /leads? into the project|does not come/.test(f.text)), []), s);
const theirs = tree(path.join(tmp, 'theirs'), { 'README.md': 'x' });
git(theirs);
s = silo(theirs, 'plugin', 'install', path.join(tmp, 'kit'), '--yes', '--agree', 'permissions.allow');
check('4: it installs', s.code === 0, s);
s = silo(theirs, 'run', '--flow', 'kit:sum', '--answer', 'folder=inbox', '--yes');
check('4: … and its flow finds its script in a project that has none', s.code === 0 && /done +Totals .*sum ok/.test(s.err), s);

// ---------- Nothing to take ----------
s = silo(tmp, 'plugin', 'new', 'none', '--from', theirs);
check('5: a project with nothing in it, no project, the home folder: said, and nothing is written', s.code === 1 && /nothing for a plugin to bring/.test(s.err) && /no folder/.test(silo(tmp, 'plugin', 'new', 'none', '--from', 'nowhere').err) && /your home folder/.test(silo(tmp, 'plugin', 'new', 'none', '--from', home).err) && !fs.existsSync(path.join(tmp, 'none')), s);
check('5: a folder that has something in it is left alone', /not empty/.test(silo(tmp, 'plugin', 'new', 'kit', '--from', project).err));

fs.rmSync(tmp, { recursive: true, force: true });
done();
