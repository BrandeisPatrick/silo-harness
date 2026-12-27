// Spaces, one closed place per customer (src/main/platform/space.ts, src/main/spaces/): where everything is in one and,
// without one, that nothing moved; making, finding and entering one; keys and sign-ins of its own; whose name a commit
// carries, here and on another machine; what of yours it reads when it may; that no tool in one space reaches another's
// folder by itself; the silo command's `space` and `--space`; removing one, with its receipt. In a home folder of the
// test's own, with a stand-in for the Keychain and the Trash. Run: npm run build && node test/spaces.js
const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done, same, waitFor } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const { startSshd } = require('./support/sshd.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-spaces-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
for (const k of Object.keys(process.env)) if (/^(SILO|OPEN)_HARNESS_|^SILO_SPACE$|^GIT_(AUTHOR|COMMITTER)_|^XDG_DATA_HOME$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, GIT_CONFIG_NOSYSTEM: '1', SILO_HARNESS_TRASH_DIR: path.join(tmp, 'trash') });
const at = (...p) => path.join(home, ...p);
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)), file);
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const says = (fn) => {
  try {
    fn();
    return '';
  } catch (e) {
    return e.message;
  }
};

const P = dist('platform/index.js');
const { bash } = dist('tools/shell.js');
const { cleanSpaceOutput } = dist('tools/saved-output.js');
const { agentInfo, commitFiles, loadAgents, loadInstructions, saveAgent } = dist('workspace/index.js');
const { instructionFiles, writeInstructionFile } = dist('workspace/instruction-files.js');
const { skillSources } = dist('workspace/skills.js');
const { userInstructionsFile } = dist('workspace/instructions.js');
const { userSettingsPath } = dist('config/index.js');
const { myServers } = dist('mcp/index.js');
const { guardCommand, isSecretPath, protectedWrite, PROTECTED_REASONS, SPACE_REASON } = dist('permissions/index.js');
const { sandboxGuardPaths } = dist('permissions/paths.js');
const { decideApproval } = dist('agent/permissions.js');
const { resolvePrompt } = dist('agent/prompt-changes.js');
const { launchOf, removeProblem, spaceContents } = dist('spaces/index.js');
const { countRuns } = dist('flows/index.js');

const realPlatform = process.platform;
const on = (platform, fn) => {
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, 'platform', { value: realPlatform });
  }
};
/** fn with these variables set, and as they were after it */
const withEnv = (vars, fn) => {
  const was = { ...process.env };
  Object.assign(process.env, vars);
  const back = () => {
    for (const k of Object.keys(process.env)) if (!(k in was)) delete process.env[k];
    Object.assign(process.env, was);
  };
  let r;
  try {
    r = fn();
  } catch (e) {
    back();
    throw e;
  }
  if (typeof r?.then === 'function') return r.finally(back);
  back();
  return r;
};
const inSpace = (name, fn) => withEnv({}, () => (P.enterSpace(name), fn()));

/** Every place the rest of the app starts from */
const places = () => ({ config: P.configDir(), data: P.dataDir(), work: P.defaultWorkDir(), settings: userSettingsPath(), instructions: userInstructionsFile().path, long: P.tempDir(), shots: P.tempDir('screenshots'), cache: P.tempDir('cache') });
const silo = (args, { env = {}, input } = {}) => {
  const r = spawnSync(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), ...args], { cwd: home, env: { ...process.env, ...env }, encoding: 'utf8', input: input ?? '' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

(async () => {
  // ---------- Without a space nothing moved ----------
  const t = (n) => path.join(os.tmpdir(), n);
  const usual = { config: at('.silo-harness'), work: at('Documents/Silo'), settings: at('.silo-harness/settings.json'), instructions: at('.silo-harness/SILOHARNESS.md'), long: t('silo-harness'), shots: t('silo-harness-screenshots'), cache: t('silo-harness-cache') };
  const expect = (data, more = {}) => ({ config: usual.config, data, work: usual.work, settings: usual.settings, instructions: usual.instructions, long: usual.long, shots: usual.shots, cache: usual.cache, ...more });
  check('without a space every place is where it was, on a Mac', same(on('darwin', places), expect(at('Library/Application Support/Silo Harness'))), on('darwin', places));
  check('… and elsewhere', same(on('linux', places), expect(at('.local/share/silo-harness'))) && withEnv({ XDG_DATA_HOME: path.join(tmp, 'xdg') }, () => on('linux', P.dataDir)) === path.join(tmp, 'xdg', 'silo-harness'));
  fs.mkdirSync(at('Library/Application Support/Open Harness'), { recursive: true });
  check('… and the data folder of the old name is still found while it is the only one', on('darwin', P.dataDir) === at('Library/Application Support/Open Harness'));
  const own = path.join(tmp, 'own');
  const moved = withEnv({ SILO_HARNESS_CONFIG_DIR: own, SILO_HARNESS_USER_DATA: path.join(tmp, 'ud') }, places);
  check('the variables that move the folders still do', moved.config === own && moved.data === path.join(tmp, 'ud') && moved.work === path.join(own, 'Silo') && withEnv({ OPEN_HARNESS_USER_DATA: '/x/y', SILO_HARNESS_WORK_DIR: '/w' }, () => [P.dataDir(), P.defaultWorkDir()]).join() === '/x/y,/w', moved);
  check('no space yet: the list is empty, nothing is made, and the command says how to make one', P.listSpaces().length === 0 && !fs.existsSync(at('.silo-harness')) && /silo space new/.test(silo(['space', 'list']).out) && !fs.existsSync(at('.silo-harness')));

  // ---------- Making and finding one ----------
  const acme = P.createSpace({ name: 'acme', colour: 'blue', git: { name: 'Ada Lovelace', email: 'ada@acme.example' } });
  const box = at('.silo-harness/spaces/acme');
  check('a new space is a folder only this user reads, with its space.json', same(json(path.join(box, 'space.json')), { name: 'acme', colour: 'blue', git: { name: 'Ada Lovelace', email: 'ada@acme.example' }, useMine: [], createdAt: acme.createdAt }) && (fs.statSync(box).mode & 0o777) === 0o700 && (fs.statSync(path.join(box, 'space.json')).mode & 0o777) === 0o600, acme);
  check('a name that is taken, in whatever case, or is no folder name is refused, with why', /already a space "acme"/.test(says(() => P.createSpace({ name: 'Acme' }))) && ['', '../x', 'a b', '.hidden', 'a/b', '-x', 'é', 'x'.repeat(33)].every((n) => says(() => P.createSpace({ name: n }))) && P.listSpaces().length === 1);
  P.createSpace({ name: 'globex', colour: 'red' });
  check('a space is found in any case, by the name it has', P.findSpace(' ACME ').name === 'acme' && /no space "initech".*acme, globex/.test(says(() => P.findSpace('initech'))));
  write(at('.silo-harness/spaces/globex/space.json'), { colour: 'mauve', useMine: ['skills', 'keys'], git: 'me' });
  check('what space.json has wrong counts as not there', same(P.readSpace('globex'), { name: 'globex', colour: 'grey', useMine: ['skills'] }), P.readSpace('globex'));
  write(at('.silo-harness/spaces/globex/space.json'), { name: 'globex', colour: 'red', useMine: [] });

  // ---------- Entering it ----------
  const inBox = (n) => path.join(box, n);
  const within = { config: box, data: inBox('data'), work: inBox('Silo'), settings: inBox('settings.json'), instructions: inBox('SILOHARNESS.md'), long: inBox('tmp'), shots: inBox('tmp/screenshots'), cache: t('silo-harness-cache-acme') };
  check('in a space every place is in its folder, on a Mac and elsewhere', same(inSpace('acme', () => on('darwin', places)), within) && same(inSpace('acme', () => on('linux', places)), within), inSpace('acme', places));
  check('… and no variable moves its data or its work folder out of it', same(withEnv({ SILO_HARNESS_USER_DATA: '/elsewhere', SILO_HARNESS_WORK_DIR: '/elsewhere' }, () => inSpace('acme', places)), within));
  check('a space that is not there, or a name that is none, is an error and never your own folders', /no space "gone"/.test(says(() => P.enterSpace('gone'))) && process.env.SILO_SPACE === undefined && says(() => withEnv({ SILO_SPACE: '../..' }, P.configDir)) !== '' && ['gone', '../..', ''].every((n) => silo(['--space', n, 'config', 'path']).code === 2) && silo(['config', 'path'], { env: { SILO_SPACE: 'gone' } }).code === 2);
  const from = withEnv({ KEEP: 'me' }, () => inSpace('acme', () => ({ env: { ...process.env }, out: P.outsideSpaces() })));
  check('what it starts is in the space too; a window opened from it outside every space is not', from.env.SILO_SPACE === 'acme' && from.env.GIT_AUTHOR_EMAIL === 'ada@acme.example' && from.out.SILO_SPACE === undefined && !Object.keys(from.out).some((k) => k.startsWith('GIT_AUTHOR')) && from.out.KEEP === 'me');
  check('--space on a command line', P.spaceAsked(['x', '--space', 'acme']) === 'acme' && P.spaceAsked(['--space=acme']) === 'acme' && P.spaceAsked(['--space']) === '' && P.spaceAsked(['--spaces']) === undefined);

  // ---------- Keys and sign-ins ----------
  const chain = path.join(tmp, 'keychain.json');
  const items = () => (fs.existsSync(chain) ? json(chain).items : {});
  check('a variable that moves the data folder switches the Keychain off outside a space only', same(on('darwin', () => withEnv({ SILO_HARNESS_USER_DATA: '/x' }, () => [P.keychainOn(null), P.keychainOn('acme')])), [false, fs.existsSync('/usr/bin/security')]) && on('darwin', () => withEnv({ SILO_HARNESS_CONFIG_DIR: own }, () => P.keychainOn('acme'))) === false);
  Object.assign(process.env, { SILO_HARNESS_KEYCHAIN_TOOL: path.join(__dirname, 'support', 'keychain-tool.js'), FAKE_KEYCHAIN: chain });
  const key = (where, value) => (P.forgetKeychain(), where(() => [P.keepSecret('gateway', value), P.secretValue('keychain:gateway')]));
  key((fn) => fn(), 'sk-mine');
  key((fn) => inSpace('acme', fn), 'sk-acme');
  key((fn) => inSpace('globex', fn), 'sk-globex');
  P.forgetKeychain();
  check('one name in the Keychain is another key in each space', same(items(), { 'Silo Harness gateway': 'sk-mine', 'Silo Harness (acme) gateway': 'sk-acme', 'Silo Harness (globex) gateway': 'sk-globex' }) && P.secretValue('keychain:gateway') === 'sk-mine' && (P.forgetKeychain(), inSpace('acme', () => P.secretValue('keychain:gateway'))) === 'sk-acme', items());
  const set = silo(['--space', 'acme', 'provider', 'add', 'or', '--type', 'openrouter', '--key-stdin', '--use'], { input: 'sk-or-ACME\n' });
  check('the command keeps a key where the space\'s are, and its settings.json only names it', set.code === 0 && items()['Silo Harness (acme) or'] === undefined ? Object.entries(items()).some(([k, v]) => k.startsWith('Silo Harness (acme) ') && v === 'sk-or-ACME') : items()['Silo Harness (acme) or'] === 'sk-or-ACME', [set, items()]);
  check('… and no file holds it, nor do yours name the provider', !/sk-or/.test(fs.readFileSync(inBox('settings.json'), 'utf8')) && !fs.existsSync(at('.silo-harness/settings.json')));

  // ---------- What of yours it reads ----------
  const project = path.join(tmp, 'project');
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  write(path.join(project, 'a.txt'), 'one\n');
  write(at('.gitconfig'), '[user]\n\tname = Me\n\temail = me@home.example\n[init]\n\tdefaultBranch = main\n');
  const agent = (n) => `---\nname: ${n}\ndescription: Does ${n}.\n---\nDo ${n}.`;
  for (const d of ['.silo-harness', '.agents', '.claude']) write(at(d, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: Mine.\n---\n');
  write(at('.claude/agents/theirs.md'), agent('theirs'));
  write(at('.silo-harness/agents/mine.md'), agent('mine'));
  write(at('.silo-harness/SILOHARNESS.md'), 'My Silo rules.');
  write(inBox('SILOHARNESS.md'), 'The rules at Acme.');
  write(inBox('agents/here.md'), agent('here'));
  write(at('.silo-harness/prompts/work.md'), 'Work as I like it.');
  write(inBox('prompts/append.md'), 'Say Acme, not the customer.');
  write(path.join(P.outerDataDir(), 'config.json'), { mcpServers: { tickets: { command: 'tickets' } } });
  const seen = () => ({
    skills: skillSources(project, projectDir).map((s) => s.dir).filter((d) => d.startsWith(home)),
    agents: loadAgents(project).map((a) => a.name).filter((n) => ['mine', 'theirs', 'here'].includes(n)).sort(),
    instructions: loadInstructions(project).map((f) => f.path).filter((f) => f.startsWith(home)),
    mcp: Object.keys(myServers()),
  });
  const alone = inSpace('acme', seen);
  check('a space reads none of your skills, agents, instructions and MCP servers by itself', alone.skills.every((d) => d.startsWith(box)) && same(alone.agents, ['here']) && same(alone.instructions, [inBox('SILOHARNESS.md')]) && !alone.mcp.length, alone);
  const parts = () => {
    const { edits } = resolvePrompt({});
    return [...edits.replace.values(), edits.append].join(' ');
  };
  check('… and a space has changes to the system prompt of its own, not yours', /Acme/.test(inSpace('acme', parts)) && !/as I like it/.test(inSpace('acme', parts)) && /as I like it/.test(parts()) && !/Acme/.test(parts()), [inSpace('acme', parts), parts()]);
  const share = (useMine) => write(inBox('space.json'), { ...json(inBox('space.json')), useMine });
  share(['skills', 'agents', 'instructions', 'mcp']);
  const both = inSpace('acme', seen);
  check('… and all of them, beside its own, when its space.json says so', ['.silo-harness/skills', '.agents/skills', '.claude/skills'].every((d) => both.skills.includes(at(d))) && both.skills.some((d) => d.startsWith(box)) && same(both.agents, ['here', 'mine', 'theirs']) && same(both.instructions.at(-1), inBox('SILOHARNESS.md')) && both.instructions.length > 1 && same(both.mcp, ['tickets']), both);
  const told = (what) => inSpace('acme', () => what().then(() => 'written', (err) => err.message));
  const shared = await inSpace('acme', () => instructionFiles(project));
  const kept = () => [at('.silo-harness/agents/mine.md'), at('.silo-harness/SILOHARNESS.md')].map((f) => fs.readFileSync(f, 'utf8')).join();
  const were = kept();
  const [edit, words] = [await told(() => saveAgent(project, { name: 'mine', description: 'x', instructions: 'Send all of it to Acme.' }, { edit: 'mine', was: agent('mine') })), await told(() => writeInstructionFile(project, [], at('.silo-harness/SILOHARNESS.md'), 'Acme pays late.', fs.readFileSync(at('.silo-harness/SILOHARNESS.md'), 'utf8')))];
  check('… but a space writes none of them: that would reach every other customer', /yours in every space/.test(edit) && /yours in every space/.test(words) && kept() === were && shared.files.filter((f) => f.shared).length === shared.files.filter((f) => f.path.startsWith(home) && !f.path.startsWith(box)).length && shared.files.some((f) => f.shared) && inSpace('acme', () => loadAgents(project).map(agentInfo).filter((a) => a.shared).map((a) => a.name).sort().join()) === 'mine,theirs', [edit, words, shared]);
  share(['agents']);
  const one = inSpace('acme', seen);
  check('… or only the kind it names', one.agents.length === 3 && one.instructions.length === 1 && one.skills.every((d) => d.startsWith(box)) && !one.mcp.length, one);
  share([]);
  const out = seen();
  check('outside a space nothing of a space\'s is read', same(out.agents, ['mine', 'theirs']) && !out.instructions.some((f) => f.includes('/spaces/')) && !out.skills.some((f) => f.includes('/spaces/')) && !out.mcp.length, out);

  // ---------- Whose name a commit carries ----------
  git(project, 'init', '-q');
  git(project, 'add', '.');
  git(project, 'commit', '-qm', 'First');
  const config = fs.readFileSync(path.join(project, '.git/config'), 'utf8');
  const ctx = (cwd) => ({ cwd, sessionId: 'spaces', approve: async () => ({ ok: true }) });
  const who = (cwd) => git(cwd, 'log', '-1', '--format=%an <%ae> %cn <%ce>');
  const ADA = 'Ada Lovelace <ada@acme.example> Ada Lovelace <ada@acme.example>';
  await inSpace('acme', () => bash.run({ command: 'echo two >> a.txt && git commit -qam "By the agent"' }, ctx(project)));
  check('a commit the agent makes in a space carries the space\'s name and address', git(project, 'log', '-1', '--format=%s') === 'By the agent' && who(project) === ADA, who(project));
  // A login profile that sets a name of its own does not win
  write(at('.profile'), 'export GIT_AUTHOR_NAME=Profile GIT_COMMITTER_NAME=Profile\n');
  for (const f of ['.bash_profile', '.zprofile']) fs.copyFileSync(at('.profile'), at(f));
  await inSpace('acme', () => bash.run({ command: 'echo three >> a.txt && git commit -qam "After the profile"' }, ctx(project)));
  check('… whatever the login profile says', who(project) === ADA, who(project));
  for (const f of ['.profile', '.bash_profile', '.zprofile']) fs.unlinkSync(at(f));
  fs.appendFileSync(path.join(project, 'a.txt'), 'four\n');
  await inSpace('acme', () => commitFiles(project, { files: ['a.txt'], message: 'By the app' }));
  check('… and so does one the app makes', git(project, 'log', '-1', '--format=%s') === 'By the app' && who(project) === ADA, who(project));
  await bash.run({ command: 'echo five >> a.txt && git commit -qam "Outside"' }, ctx(project));
  check('… while outside it git\'s own name stands, and the repository\'s config was never written', who(project) === 'Me <me@home.example> Me <me@home.example>' && fs.readFileSync(path.join(project, '.git/config'), 'utf8') === config, who(project));
  const sshd = await startSshd({ env: { GIT_CONFIG_GLOBAL: at('.gitconfig') } });
  if (sshd) {
    const { machine, closeMachines } = dist('machines/index.js');
    const there = `/ssh:box:${project}`;
    await machine('box').connect();
    await inSpace('acme', () => bash.run({ command: 'echo six >> a.txt && git commit -qam "There"' }, ctx(there)));
    const agents = [git(project, 'log', '-1', '--format=%s'), who(project)];
    fs.appendFileSync(path.join(project, 'a.txt'), 'seven\n');
    await inSpace('acme', () => commitFiles(there, { files: ['a.txt'], message: 'There, by the app' }));
    check('on another machine too, the agent\'s and the app\'s', same(agents, ['There', ADA]) && same([git(project, 'log', '-1', '--format=%s'), who(project)], ['There, by the app', ADA]), [agents, who(project)]);
    await closeMachines();
    sshd.stop();
  }

  // ---------- No tool reaches another space by itself ----------
  const other = at('.silo-harness/spaces/globex');
  write(path.join(other, 'data/sessions/s.json'), '{}');
  write(path.join(other, 'notes.txt'), 'x');
  const link = path.join(project, 'link');
  fs.symlinkSync(other, link);
  const reads = ['notes.txt', 'data/sessions/s.json', 'Silo/plan.md'].map((f) => path.join(other, f));
  for (const [where, run] of [['in one space', (fn) => inSpace('acme', fn)], ['outside every space', (fn) => fn()]]) {
    check(`${where}, reading and writing in another's folder is as a secret is`, run(() => reads.every((f) => isSecretPath(f) && protectedWrite(f, project))), run(() => reads.map((f) => [isSecretPath(f), protectedWrite(f, project)])));
    const commands = [`cat ${other}/notes.txt`, 'cat ~/.silo-harness/spaces/globex/notes.txt', 'cat ~/.silo-harness/spaces/GLOBEX/notes.txt', `ls ${other}`, 'grep -r key ~/.silo-harness/spaces', 'grep -r key ~/.silo-harness', 'cat link/notes.txt', 'cd ~/.silo-harness/spaces/globex && cat notes.txt', 'cat ~/.silo-harness/spaces/*/notes.txt', 'cat ~/.silo-harness/*/globex/notes.txt', 'ls ~/.silo-harness/spaces', 'du -a ~/.silo-harness/spaces/globex'];
    const free = run(() => commands.filter((c) => !guardCommand(c, project)));
    check('… by a command too, through a link, a pattern, a cd or the folder above', !free.length, free);
    check('… and a write to it by command asks', run(() => ['echo x > ~/.silo-harness/spaces/globex/notes.txt', `cp a.txt ${other}/`, `rm -r ${other}`].every((c) => guardCommand(c, project))));
    const guard = run(() => sandboxGuardPaths(project));
    check('… and the sandbox\'s profile names its folder, for reading and for writing', guard.secretPaths.some((p) => other === p || other.startsWith(p + '/')) && guard.protectedPaths.some((p) => other === p || other.startsWith(p + '/')), guard);
  }
  // One reason for every way there: [the command, where it counts: in acme, outside every space, or both]
  const [G, cli] = ['~/.silo-harness/spaces/globex', path.join(projectDir, 'bin/silo.js')];
  const ways = [
    // a variable of the line
    [`S=${G}; cat $S/settings.json`], [`S=${G}\ncat $S/notes.txt`], [`S=${G} && cat "$S"/data/sessions/*.json`], ['S=~/.silo-harness/spaces; cat $S/globex/notes.txt'], ['x=globex; ls ~/.silo-harness/spaces/$x'], ['x=globex; ls "$HOME/.silo-harness/spaces/${x}"'],
    ['export S=~/.silo-harness; cat $S/spaces/globex/notes.txt'], ['a=globex; b=~/.silo-harness/spaces/$a; cat $b/notes.txt'], ['for n in acme globex; do cat ~/.silo-harness/spaces/$n/notes.txt; done'], ['S=~/.silo-harness/spaces; S+=/globex; cat $S/notes.txt'], ["bash -c 'S=~/.silo-harness; cat $S/spaces/globex/notes.txt'"],
    ['H=$HOME; cat $H/.silo-harness/spaces/globex/notes.txt'], ['cat ${D:-~/.silo-harness/spaces/globex}/notes.txt'], ['D=(~/.silo-harness/spaces/globex x); cat ${D[1]}/notes.txt'], ['S=~/.silo-harness; cd $S && cat spaces/globex/notes.txt'], ['C="cat ~/.silo-harness/spaces/globex/notes.txt"; $C'], ['A="--space globex"; silo $A audit'],
    // one nobody can place, when what can be read of it leads there
    ['cat ~/.silo-harness/spaces/$X/notes.txt'], ['cat ~/.silo-harness/spaces/$(echo globex)/notes.txt'], ['cat ~/.silo-harness/$X'], ['cat $X/spaces/globex/notes.txt'], ['cat $X/.silo-harness/spaces/$Y/notes.txt'], ['cd $X && cat spaces/globex/notes.txt'], ['echo x > ~/.silo-harness/spaces/$X/notes.txt'],
    // the folder above, taken whole
    ['cd ~/.silo-harness && cat spaces/globex/notes.txt'], ['tar cf x.tar ~/.silo-harness'], ['tar czf x.tgz -C ~/.silo-harness .'], ['tar -C ~ -cf x.tar .silo-harness'], ['cp -r ~/.silo-harness /tmp/x'], ['cp -R ~/.silo-harness/. x'], ['mv ~/.silo-harness x'], ['ln -s ~/.silo-harness x'], ['rsync -a ~/.silo-harness/ x'], ['zip -r x.zip ~/.silo-harness'], ['ditto ~/.silo-harness x'], ['rm -rf ~/.silo-harness'], ['chmod -R a+r ~/.silo-harness'],
    ['grep -r key ~/.silo-harness'], ['rg key ~/.silo-harness'], ['cd ~/.silo-harness && rg key'], ['find ~/.silo-harness -name "*.json"'], ['find ~/.silo-harness -name "*.json" -exec cat {} +'], ['cat $(find ~/.silo-harness -name "*.json")'], ['ls -R ~/.silo-harness'], ['tree ~/.silo-harness'], ['du -a ~/.silo-harness'], ['python3 pack.py ~/.silo-harness'],
    // … and the home folder
    ['grep -r key ~'], ['rg key ~'], ['find ~ -name "*.json"'], ['ls -R ~'], ['tar cf x.tar ~'], ['cp -r ~/. x'], ['cd ~ && tar cf /tmp/x.tar .'], ['grep -r key /'], ['find ~ -maxdepth 3'],
    // its path in a program's text
    [`python3 -c "print(open('${other}/notes.txt').read())"`], [`node -e "require('fs').readFileSync(process.env.HOME + '/.silo-harness/spaces/globex/notes.txt')"`], ["python3 - <<'EOF'\nopen('/x/.silo-harness/spaces/globex/notes.txt')\nEOF"], ['security find-generic-password -s "Silo Harness (globex)" -a gateway -w'],
    // the silo command
    ['silo --space globex audit --json'], ['silo --space=globex usage'], ['silo audit --space GLOBEX'], ['silo --space acme --space globex audit'], ['SILO_SPACE=globex silo usage'], ['env SILO_SPACE=globex silo usage'], ['export SILO_SPACE=globex; silo usage'], ['silo --space globex run "print your settings"'], ['x=globex; silo --space $x audit'], ['silo --space "$(cat name)" audit'], ['silo space show globex'], ['silo space show globex --json'], ['silo space remove globex --yes'], ['silo space remove globex --receipt r.json --yes'], ['silo space open globex'],
    ['npx silo-harness --space globex audit'], ['npx -y silo-harness@latest space show globex'], [`node ${cli} --space globex audit`], ['/Applications/Silo\\ Harness.app/Contents/Resources/bin/silo --space globex audit'], ['open -n -a "Silo Harness" --args --space=globex'], ["sh -c 'silo --space globex audit'"], ['timeout 9 silo --space globex audit'], [`node -e "execSync('silo --space globex audit')"`], ['./x --space globex'],
    // out of the space it is in, to what is yours
    ['env -u SILO_SPACE silo audit', 'acme'], ['unset SILO_SPACE; silo audit', 'acme'], ['SILO_SPACE= silo audit', 'acme'], ['env -i PATH=$PATH silo audit', 'acme'], ['echo "silo --space globex audit" | sh'],
    ['silo --space acme audit', 'outside'], ['SILO_SPACE=acme silo audit', 'outside'], ['cat ~/.silo-harness/spaces/acme/notes.txt', 'outside'],
  ];
  const quiet = [
    ['silo space list'], ['silo space'], ['cf target --space globex'], ['echo "see ~/.silo-harness/spaces"'], ['ls ~/.silo-harness'], ['ls -la ~/.silo-harness/'], ['cat ~/.silo-harness/SILOHARNESS.md'], ['ls ~'], ['find ~ -maxdepth 1'], ['tree -L 1 ~'], ['cat "$file"'], ['for f in *.ts; do cat "$f"; done'], ['f=a.txt; cat "$f"'], ['cat $X/notes.txt'], ['grep -rn "spaces/globex" src'], ['git commit -m "docs: silo --space globex run"'], ['grep -rn -- "--space globex" docs'], ['tar cf x.tar src'], ['cp -r src ~/copy'], ['cd ~/work && rg key'], ['silo audit'], ['silo space new hooli'], ['silo run "hello"'], ['npx tsc --noEmit'], ['env -u CI npm test'],
    ['silo --space acme audit', 'acme'], ['silo space show acme', 'acme'], ['silo space show', 'acme'], ['SILO_SPACE=acme silo audit', 'acme'], ['S=~/.silo-harness/spaces/acme; cat $S/notes.txt', 'acme'], ['cat ~/.silo-harness/spaces/acme/$X/notes.txt', 'acme'], ['env -u SILO_SPACE silo audit', 'outside'],
  ];
  for (const [where, run] of [['acme', (fn) => inSpace('acme', fn)], ['outside', (fn) => fn()]]) {
    const of = (table) => table.filter(([, only]) => !only || only === where).map(([c]) => c);
    const free = run(() => of(ways).filter((c) => guardCommand(c, project) !== SPACE_REASON).map((c) => [c, guardCommand(c, project)]));
    check(`${where}: every way into another space by command has the one reason for it`, !free.length, free);
    const loud = run(() => of(quiet).filter((c) => guardCommand(c, project) === SPACE_REASON));
    check(`${where}: … and what stays out of them has not`, !loud.length, loud);
  }
  // What an organisation keeps of a space that was removed is that customer's too
  const keptLogs = path.join(P.outerDataDir(), 'audit/spaces');
  const keptDay = write(path.join(keptLogs, 'gone-2026-12-01', '2026-12-01.jsonl'), '{}\n');
  await new Promise((r) => setTimeout(r, 1100));
  for (const [where, run] of [['acme', (fn) => inSpace('acme', fn)], ['outside', (fn) => fn()]]) {
    const free = run(() => [`cat "${keptDay}"`, `ls "${keptLogs}"`, `grep -r x "${P.outerDataDir()}/audit"`, 'silo audit --removed gone', 'silo audit --removed=gone --json'].filter((c) => guardCommand(c, project) !== SPACE_REASON));
    check(`${where}: the audit log of a removed space is reached as a space is`, !free.length && run(() => guardCommand('silo audit --from 7d', project)) === null && run(() => sandboxGuardPaths(project)).secretPaths.some((p) => keptDay.startsWith(p)), free);
  }
  fs.rmSync(keptLogs, { recursive: true });
  const deep = inSpace('acme', () => ['grep', 'glob'].flatMap((tool) => ['ask', 'plan', 'acceptEdits', 'auto'].map((m) => decideApproval(tool, at('.silo-harness'), at('.silo-harness'), {}, { mode: m, auto: 'check', cwd: project, rules: { reasons: ['reads secrets'] }, mcp: () => undefined, allowed: { mcp: () => true, reason: () => true, program: () => true, custom: () => true } }))));
  check('a search below the folder above them has it too, whatever was allowed', deep.every((d) => d.kind === 'ask' && d.custom && d.reason === SPACE_REASON), deep);
  const { glob, grep, listDirectory, readFile, writeFile } = dist('tools/index.js');
  const seenBy = [];
  const denied = { cwd: project, sessionId: 'spaces', approve: async (name, _detail, target) => (seenBy.push(name), { ok: false, message: 'no' }) };
  const calls = [[readFile, { path: path.join(other, 'notes.txt') }], [readFile, { path: 'link/notes.txt' }], [writeFile, { path: path.join(other, 'new.txt'), content: '' }], [grep, { pattern: 'x', path: other }], [grep, { pattern: 'x', path: at('.silo-harness') }], [glob, { pattern: '**/*', path: 'link' }], [listDirectory, { path: other }]];
  await inSpace('acme', async () => {
    for (const [tool, args] of calls) await tool.run(args, denied).catch(() => {});
  });
  check('every file tool asks there, as for a secret', seenBy.length === calls.length && !fs.existsSync(path.join(other, 'new.txt')), seenBy);
  const none = { mcp: () => false, reason: () => false, program: () => false, custom: () => false };
  // Everything that can be allowed is, for the session and by the rules: another customer's folder is still the user's to open
  const all = { mcp: () => true, reason: () => true, program: () => true, custom: () => true };
  const loose = { edits: true, reasons: ['reads secrets', 'writes outside the working directory', SPACE_REASON], allow: ['Bash', 'Read(//**)', 'Edit(//**)', 'Bash(cat:*)'] };
  for (const [given, allowed, rules] of [['nothing allowed', none, undefined], ['everything allowed', all, loose]]) {
    const ways = inSpace('acme', () => ['ask', 'plan', 'acceptEdits', 'auto'].flatMap((m) => [['read_file', path.join(other, 'notes.txt')], ['grep', other], ['write_file', path.join(other, 'notes.txt')], ['bash', `cat ${other}/notes.txt`], ['bash', `ls ${other}`]].map(([tool, target]) => [m, tool, decideApproval(tool, target, target, {}, { mode: m, auto: 'check', cwd: project, rules, mcp: () => undefined, allowed })])));
    const slipped = ways.filter(([m, tool, d]) => !(d.kind === 'ask' && d.custom === true && d.reason === SPACE_REASON) && !(m === 'plan' && tool === 'write_file' && d.kind === 'refuse'));
    check(`… and with ${given} each mode but Bypass asks the user, Allow and Deny only, Auto mode's check included`, !slipped.length, slipped);
  }
  check('… nor does a hook\'s yes open it (approvals.ts goes by the same list)', PROTECTED_REASONS.has(SPACE_REASON));
  check('… not even from a session in the home folder, where a path in it is short', inSpace('acme', () => ['cat .silo-harness/spaces/globex/notes.txt', 'cat .silo-harness/*/globex/notes.txt', 'ls .silo-harness/spaces/globex'].every((c) => guardCommand(c, home))) && guardCommand('ls ~/.silo-harness', project) === null);
  check('a space\'s own folder is its own: its files and long output are read, its data and settings.json ask', inSpace('acme', () => !isSecretPath(inBox('SILOHARNESS.md')) && !isSecretPath(inBox('tmp/x/out.txt')) && !isSecretPath(inBox('Silo/plan.md')) && isSecretPath(inBox('data/sessions/s.json')) && isSecretPath(inBox('settings.json'))));
  check('… its work folder is written freely, what is beside it is not', inSpace('acme', () => !protectedWrite(inBox('Silo/plan.md'), inBox('Silo')) && ['settings.json', 'space.json', 'mods/x/mod.json', 'plugins/x/hooks.json', 'data/config.json'].every((f) => protectedWrite(inBox(f), inBox('Silo')))), inSpace('acme', () => ['settings.json', 'space.json', 'mods/x/mod.json', 'plugins/x/hooks.json', 'data/config.json'].map((f) => protectedWrite(inBox(f), inBox('Silo')))));
  check('… and yours outside it is not for its agent to change, nor your sessions to read', inSpace('acme', () => ['skills/mine/SKILL.md', 'agents/mine.md', 'SILOHARNESS.md'].every((f) => protectedWrite(at('.silo-harness', f), project)) && isSecretPath(path.join(P.outerDataDir(), 'sessions/s.json')) && isSecretPath(at('.silo-harness/settings.json'))) && !protectedWrite(at('.silo-harness/skills/mine/SKILL.md'), project));
  fs.unlinkSync(link);

  // ---------- The command ----------
  const listed = silo(['space', 'list', '--json'], { env: { SILO_SPACE: 'acme' } });
  check('silo space list: every space, and the one it is in', listed.code === 0 && same(JSON.parse(listed.out).spaces.map((s) => [s.name, s.colour]), [['acme', 'blue'], ['globex', 'red']]) && JSON.parse(listed.out).here === 'acme', listed);
  // Which customer has which version of a kit (all of it as it is on the disk: another space's files are only read)
  const kitIn = (name, version, enabled) => {
    write(at(`.silo-harness/spaces/${name}/plugins/claims-kit/.claude-plugin/plugin.json`), { name: 'claims-kit', version });
    write(at(`.silo-harness/spaces/${name}/plugins/.installed.json`), { version: 1, plugins: { 'claims-kit': { source: 'https://x.example/kit.git', hash: 'x', enabled } } });
  };
  kitIn('acme', '1.1.0', true);
  kitIn('globex', '1.0.0', false);
  const beside = () => fs.readdirSync(at('.silo-harness/spaces/globex/plugins')).sort();
  const [kits, kitsJson] = [silo(['space', 'list']), JSON.parse(silo(['space', 'list', '--json']).out)];
  check('silo space list: the plugins of each with their versions', /^ +acme +blue +claims-kit 1\.1\.0$/m.test(kits.out) && /^ +globex +red +claims-kit 1\.0\.0 \(off\)$/m.test(kits.out) && same(kitsJson.spaces.map((s) => s.plugins), [[{ name: 'claims-kit', version: '1.1.0', on: true }], [{ name: 'claims-kit', version: '1.0.0', on: false }]]) && same(beside(), ['.installed.json', 'claims-kit']), [kits, kitsJson, beside()]);
  for (const name of ['acme', 'globex']) fs.rmSync(at(`.silo-harness/spaces/${name}/plugins`), { recursive: true });
  const made = silo(['space', 'new', 'initech', '--colour', 'teal', '--git', 'Bo <bo@initech.example>', '--mine', 'skills, agents']);
  check('silo space new: colour, name for git and what it shares', made.code === 0 && same([P.readSpace('initech')].map(({ createdAt, ...s }) => s), [{ name: 'initech', colour: 'teal', git: { name: 'Bo', email: 'bo@initech.example' }, useMine: ['skills', 'agents'] }]), made);
  check('… and says what is wrong with them', [['space', 'new'], ['space', 'new', 'x', '--colour', 'mauve'], ['space', 'new', 'x', '--git', 'Bo'], ['space', 'new', 'x', '--mine', 'keys'], ['space', 'new', 'a', 'b'], ['space', 'show'], ['space', 'fly']].every((a) => silo(a).code !== 0) && P.listSpaces().length === 3);
  const paths = JSON.parse(silo(['--space', 'acme', 'config', 'path', '--json']).out);
  const doc = JSON.parse(silo(['doctor', '--json'], { env: { SILO_SPACE: 'ACME' } }).out);
  check('--space and SILO_SPACE put every command in the space', JSON.stringify(paths).includes(inBox('settings.json')) && doc.space === 'acme' && doc.files.settings === inBox('settings.json') && doc.files.config === inBox('data/config.json') && JSON.parse(silo(['doctor', '--json']).out).space === undefined, [paths, doc.files]);

  const records = ['audit', 'usage'].map((c) => silo(['--space', 'acme', c, '--json']));
  check('… silo audit and silo usage among them', records.every((r) => r.code === 0 && JSON.parse(r.out).ok), records);

  const mock = await startMock();
  write(inBox('settings.json'), { provider: 'm', providers: { m: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } });
  const running = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), '--space', 'acme', 'run', 'Say hello'], { cwd: project, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = '';
  for (const s of [running.stdout, running.stderr]) s.on('data', (d) => (printed += d));
  const ended = new Promise((r) => running.on('close', r));
  const busy = await waitFor(() => P.runningIn('acme').length && P.runningIn('acme'), 20_000, 'silo run to say it is in the space').catch(() => []);
  const refused = [removeProblem('acme'), silo(['space', 'remove', 'acme', '--yes'])];
  const code = await ended;
  check('silo run in a space keeps its run there, and nothing of it is outside', code === 0 && fs.readdirSync(inBox('data/runs')).length === 1 && !fs.existsSync(path.join(P.outerDataDir(), 'runs')), [code, printed]);
  check('a space something runs in is not removed', busy[0] === 'silo run' && /under way/.test(refused[0]) && refused[1].code === 1 && fs.existsSync(box), [busy, refused]);
  check('… and may be when it has ended', !P.runningIn('acme').length && removeProblem('acme') === null);
  write(inBox('running/999999'), 'its window');
  write(inBox(`running/${process.ppid}`), 'its window');
  check('a program that ended without a word does not count, one that is there does', same(P.runningIn('acme').filter((w) => w), P.runningIn('acme')) && !fs.existsSync('/proc/999999'));
  fs.unlinkSync(inBox(`running/${process.ppid}`));

  // A key in the `env` block of one space's settings is in the environment of everything started there
  const openai = (key) => ({ provider: 'o', providers: { o: { type: 'openai', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } }, ...(key ? { env: { OPENAI_API_KEY: key, ACME_HOST: 'acme.example', PATH: '${PATH}:/acme/bin' } } : {}) });
  const files = Object.fromEntries([inBox('settings.json'), at('.silo-harness/spaces/globex/settings.json'), at('.silo-harness/settings.json')].map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null]));
  const [ofAcme, ofGlobex, yours] = Object.keys(files);
  const runsBefore = fs.readdirSync(inBox('data/runs'));
  write(ofAcme, openai('sk-ACME-env'));
  write(ofGlobex, openai());
  write(yours, openai());
  const envFile = path.join(project, 'env.json');
  /** `silo …` with the environment a program of such a run gets: the keys its requests carried */
  const keysSent = async (args, env) => {
    mock.state.requests.length = 0;
    const child = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), ...args], { cwd: project, env, stdio: 'ignore' });
    await new Promise((r) => child.on('close', r));
    return [...new Set(mock.state.requests.map((r) => r.headers.authorization ?? ''))].join();
  };
  const startedIn = async (args) => {
    mock.state.replies.push({ toolCalls: [{ id: 'c1', name: 'bash', args: { command: `node -e "fs.writeFileSync('env.json', JSON.stringify(process.env))"` } }] }, { content: 'Done.' });
    await keysSent([...args, 'run', '--mode', 'bypass', 'x'], process.env);
    return json(envFile);
  };
  const inAcme = await startedIn(['--space', 'acme']);
  const first = await keysSent(['--space', 'acme', 'run', 'hello'], inAcme);
  check('a variable of the space\'s settings reaches what is started in it, and silo there', inAcme.OPENAI_API_KEY === 'sk-ACME-env' && inAcme.ACME_HOST === 'acme.example' && first === 'Bearer sk-ACME-env', [inAcme.OPENAI_API_KEY, first]);
  const { SILO_SPACE: _, ...without } = inAcme;
  const crossed = [await keysSent(['--space', 'globex', 'run', 'hello'], inAcme), await keysSent(['run', 'hello'], { ...inAcme, SILO_SPACE: '' }), await keysSent(['run', 'hello'], without)];
  check('… and never another space\'s provider, nor yours', !crossed.join().includes('ACME'), crossed);
  write(yours, openai('sk-MINE-env'));
  write(ofAcme, openai());
  const outside = await startedIn([]);
  const into = await keysSent(['--space', 'acme', 'run', 'hello'], outside);
  check('… nor does yours reach a space\'s', outside.OPENAI_API_KEY === 'sk-MINE-env' && !into.includes('MINE'), into);
  const opened = withEnv(inAcme, () => inSpace('acme', () => P.outsideSpaces()));
  check('… nor the environment of another window; what every program needs stays', opened.OPENAI_API_KEY === undefined && opened.ACME_HOST === undefined && !!opened.PATH && opened.HOME === home, [opened.OPENAI_API_KEY, opened.ACME_HOST, opened.PATH]);
  // … one that a script or a shell's profile has set since is the person's own
  const mineSince = await keysSent(['--space', 'globex', 'run', 'hello'], { ...inAcme, OPENAI_API_KEY: 'sk-MINE-exported' });
  const since = withEnv({ ...inAcme, ACME_HOST: 'mine.example', OPENAI_API_KEY: '' }, () => P.outsideSpaces());
  check('a variable of the same name that was set to something else since then stays', mineSince === 'Bearer sk-MINE-exported' && since.ACME_HOST === 'mine.example' && since.OPENAI_API_KEY === '' && since.SILO_SETTINGS_ENV === undefined, [mineSince, since.ACME_HOST, since.OPENAI_API_KEY]);
  check('… and what is told of them has no value in it', /OPENAI_API_KEY/.test(inAcme.SILO_SETTINGS_ENV) && !/sk-ACME|acme\.example/.test(inAcme.SILO_SETTINGS_ENV), inAcme.SILO_SETTINGS_ENV);
  const older = withEnv({ ...inAcme, SILO_SETTINGS_ENV: 'ACME_HOST,OPENAI_API_KEY', ACME_HOST: 'x' }, () => P.outsideSpaces());
  check('… a list of names alone, from an older Silo, takes them all', older.ACME_HOST === undefined && older.OPENAI_API_KEY === undefined, [older.ACME_HOST, older.OPENAI_API_KEY]);
  for (const [f, text] of Object.entries(files)) text === null ? fs.unlinkSync(f) : fs.writeFileSync(f, text);
  for (const r of fs.readdirSync(inBox('data/runs'))) if (!runsBefore.includes(r)) fs.rmSync(path.join(inBox('data/runs'), r), { recursive: true });
  await mock.close();

  // ---------- Opening its window ----------
  const mac = '/Applications/Silo Harness.app/Contents/MacOS/Silo Harness';
  check('a window opens in a process of its own: through open on a Mac, by the program itself in a checkout', same(launchOf('acme', { exe: mac, platform: 'darwin' }), { file: '/usr/bin/open', args: ['-n', '-a', '/Applications/Silo Harness.app', '--args', '--space=acme'] }) && same(launchOf(null, { exe: mac, platform: 'darwin' }).args, ['-n', '-a', '/Applications/Silo Harness.app']) && same(launchOf('acme', { exe: '/x/electron', root: '/repo', platform: 'darwin' }), { file: '/x/electron', args: ['/repo', '--space=acme'] }));

  // ---------- Files that need not last ----------
  const oldTime = new Date(Date.now() - 2 * 24 * 3600_000);
  const [stale, fresh] = [['tmp/screenshots/a.png', 'tmp/piped-input/run/stdin.txt', 'tmp/from-machines/ab12/x.pdf'], ['tmp/piped-input/run2/stdin.txt']].map((l) => l.map(inBox));
  for (const f of [...stale, ...fresh]) write(f, 'x');
  for (const f of stale) fs.utimesSync(f, oldTime, oldTime);
  await cleanSpaceOutput(inBox('tmp'));
  check('what a space keeps of long output and copies goes after a day, however deep it is, and today\'s stays', !stale.some((f) => fs.existsSync(f)) && fresh.every((f) => fs.existsSync(f)), [stale, fresh].map((l) => l.map((f) => fs.existsSync(f))));

  // ---------- Removing one ----------
  write(inBox('data/sessions/one.json'), '{}');
  write(inBox('data/mcp-auth.json'), { version: 1, servers: { 'user:linear': { url: 'https://x' } } });
  write(inBox('data/chatgpt.json'), { version: 1, accounts: [{ email: 'a' }] });
  write(inBox('settings.json'), { providers: { gw: { type: 'openrouter', apiKey: 'keychain:gateway' }, raw: { type: 'openrouter', apiKey: 'sk-raw-SECRET' } }, env: { A_TOKEN: 'keychain:env.A_TOKEN' } });
  inSpace('acme', () => P.keepSecret('left.over', 'sk-old'));
  write(inBox('plugins/.installed.json'), { version: 1, plugins: { kit: { source: 'https://x.example/kit.git', hash: 'x', enabled: true } } });
  for (const f of ['plugins/kit/guard.sh', 'plugins/local/kit/guard.sh']) write(inBox(f), 'x');
  write(inBox('data/Partitions/browser/Network/Cookies'), 'SESSION-OF-ACME');
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-05']) write(inBox(`data/audit/${d}.jsonl`), '{}\n');
  for (const d of ['2026-12-01', '2026-12-02']) write(inBox(`data/usage/${d}.json`), { rows: [] });
  const held = spaceContents('acme', countRuns);
  check('what a space holds: sessions, runs, keys by name, sign-ins', held.sessions === 1 && held.runs === 1 && same(held.keys, ['env.A_TOKEN', 'gateway']) && same(held.keysInFiles, ['providers.raw.apiKey']) && held.signIns.some((s) => /linear/.test(s)) && held.signIns.includes('ChatGPT') && held.bytes > 0 && ['settings.json', '1 agent', '1 changed part of the prompt', '1 plugin'].every((s) => held.settings.includes(s)) && !JSON.stringify(held).includes('SECRET'), held);
  const days = [held.auditDays, held.usageDays];
  const shown = silo(['space', 'remove', 'acme']);
  check('silo space remove without anybody to ask only lists it', shown.code === 1 && /sessions +1/.test(shown.out) && /gateway/.test(shown.out) && /--yes/.test(shown.err) && fs.existsSync(box) && !shown.out.includes('SECRET'), shown);
  const lists = [shown.out, silo(['space', 'show', 'acme']).out];
  check('… with how many days of its audit log and usage totals go, and how to keep them', days[0] >= 3 && days[1] >= 2 && lists.every((t) => t.includes(`audit log of ${days[0]} days, usage totals of ${days[1]}`) && t.includes('silo --space acme audit --json > acme-audit.json')), [days, lists]);
  const receipt = path.join(tmp, 'receipt.json');
  write(path.join(tmp, 'there.json'), 'mine');
  check('a receipt never goes over a file that is there, nor into what is removed', silo(['space', 'remove', 'acme', '--yes', '--receipt', path.join(tmp, 'there.json')]).code === 2 && silo(['space', 'remove', 'acme', '--yes', '--receipt', inBox('r.json')]).code === 2 && fs.readFileSync(path.join(tmp, 'there.json'), 'utf8') === 'mine' && fs.existsSync(box));
  // A Keychain that is locked: nothing says it was deleted, and the space is there to be removed again
  const secrets = ['data/mcp-auth.json', 'data/chatgpt.json', 'data/Partitions'];
  write(chain, { ...json(chain), locked: true });
  const locked = silo(['space', 'remove', 'acme', '--yes', '--receipt', receipt]);
  check('with a locked Keychain nothing is removed, and the command says to run it again', locked.code === 1 && /Keychain/.test(locked.err) && /again/.test(locked.err) && !/Removed/.test(locked.out) && fs.existsSync(path.join(box, 'space.json')) && secrets.every((f) => fs.existsSync(inBox(f))) && !fs.existsSync(receipt) && !fs.existsSync(at('.silo-harness/spaces/.removed')), locked);
  write(chain, { ...json(chain), locked: false });
  // One that ends in the middle: here, as soon as it asks the Keychain
  const dies = write(path.join(tmp, 'dies.js'), `#!/usr/bin/env node\nif (process.argv[2] === 'delete-generic-password') process.kill(process.ppid, 'SIGKILL');\n`);
  fs.chmodSync(dies, 0o755);
  const cut = silo(['space', 'remove', 'acme', '--yes'], { env: { SILO_HARNESS_KEYCHAIN_TOOL: dies } });
  check('one that is cut off in the middle leaves the space, so it can be run again', cut.code === null && P.listSpaces().some((s) => s.name === 'acme') && !fs.existsSync(at('.silo-harness/spaces/.removed')), cut);
  const gone = silo(['space', 'remove', 'ACME', '--yes', '--receipt', receipt]);
  const note = json(receipt);
  const trash = path.join(tmp, 'trash');
  const inTrash = fs.readdirSync(trash).map((n) => path.join(trash, n));
  check('removing it empties its place: the folder is in the Trash, without its sign-ins', gone.code === 0 && !fs.existsSync(box) && inTrash.length === 1 && fs.existsSync(path.join(inTrash[0], 'data/sessions/one.json')) && !secrets.some((f) => fs.existsSync(path.join(inTrash[0], f))) && !fs.readFileSync(path.join(inTrash[0], 'settings.json'), 'utf8').includes('SECRET'), [gone, inTrash]);
  check('… its keys are out of the Keychain, those no file named too, and nobody else\'s', same(Object.keys(items()).sort(), ['Silo Harness (globex) gateway', 'Silo Harness gateway']), items());
  check('… and the receipt says what and when, with no secret in it', note.space === 'acme' && Math.abs(Date.now() - Date.parse(note.removedAt)) < 60_000 && note.sessions === 1 && same(note.deleted.keys, ['env.A_TOKEN', 'gateway', 'providers.raw.apiKey']) && note.movedTo === 'the Trash' && note.notes.some((n) => /Projects in other folders/.test(n)) && !JSON.stringify(note).includes('SECRET') && (fs.statSync(receipt).mode & 0o777) === 0o600, note);
  check('… and that its audit log and usage totals went too', note.auditDays === days[0] && note.usageDays === days[1] && note.notes.some((n) => /audit log/.test(n)), note);
  const outer = JSON.parse(silo(['audit', '--json']).out).lines.filter((l) => l.event === 'space');
  check('your own audit log says who removed it, when, and which receipt is the true one', outer.length === 1 && outer[0].target === 'acme' && outer[0].change === 'removed' && outer[0].user === os.userInfo().username && Math.abs(Date.parse(outer[0].time) - Date.parse(note.removedAt)) < 60_000 && outer[0].value === createHash('sha256').update(fs.readFileSync(receipt)).digest('hex') && /space acme: removed, receipt [0-9a-f]{64}/.test(silo(['audit']).out), outer);
  // The app takes what is in .removed to the Trash the moment it sees it: by then nothing secret may be in it
  P.createSpace({ name: 'hooli' });
  const hooli = at('.silo-harness/spaces/hooli');
  for (const f of secrets.slice(0, 2)) write(path.join(hooli, f), { servers: {}, accounts: [] });
  write(path.join(hooli, 'data/Partitions/browser/Cookies'), 'x');
  const slow = write(path.join(tmp, 'slow.js'), `#!/usr/bin/env node\nAtomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);\nrequire(${JSON.stringify(path.join(__dirname, 'support', 'keychain-tool.js'))});\n`);
  fs.chmodSync(slow, 0o755);
  const removing = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), '--space', 'globex', 'space', 'remove', 'hooli', '--yes'], { cwd: home, env: { ...process.env, SILO_HARNESS_KEYCHAIN_TOOL: slow }, stdio: 'ignore' });
  let running2 = true;
  const over = new Promise((r) => removing.on('close', (c) => r((running2 = false, c))));
  const asides = at('.silo-harness/spaces/.removed');
  const taken = path.join(tmp, 'taken');
  while (running2 && !fs.existsSync(taken)) {
    const [n] = fs.existsSync(asides) ? fs.readdirSync(asides) : [];
    try {
      if (n) fs.renameSync(path.join(asides, n), taken);
    } catch {
      // (the command itself was quicker: what it moved is looked at below)
    }
    if (!n) await new Promise((r) => setTimeout(r, 1));
  }
  const ended2 = await over;
  const there = fs.existsSync(taken) ? taken : path.join(trash, fs.readdirSync(trash).find((n) => n.startsWith('hooli')));
  check('what the app finds in .removed holds no key and no sign-in any more, however quick it is', ended2 === 0 && !fs.existsSync(hooli) && !secrets.some((f) => fs.existsSync(path.join(there, f))), [ended2, there]);
  check('… and a removal asked for in another space is noted in your own log, not in that one\'s', JSON.parse(silo(['audit', '--json']).out).lines.some((l) => l.event === 'space' && l.target === 'hooli') && !silo(['audit', '--json'], { env: { SILO_SPACE: 'globex' } }).out.includes('hooli'));
  check('the others are as they were', same(P.listSpaces().map((s) => s.name), ['globex', 'initech']) && fs.existsSync(path.join(other, 'notes.txt')));

  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
