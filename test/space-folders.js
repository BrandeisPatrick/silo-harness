// The folders a space has worked in, which are that customer's (src/main/platform/space-folders.ts): another space asks
// before it reads, searches or writes there, and so does what runs outside every space; one that two have worked in is
// both's; what is one's own, or nobody's, stays quiet; and it costs a call nothing. In a home folder of the test's own.
// Run: npm run build && node test/space-folders.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done, same, sleep } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-folders-')));
const home = path.join(tmp, 'home');
for (const k of Object.keys(process.env)) if (/^(SILO|OPEN)_HARNESS_|^SILO_SPACE$|^GIT_(AUTHOR|COMMITTER)_|^XDG_DATA_HOME$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, GIT_CONFIG_NOSYSTEM: '1' });
const at = (...p) => path.join(home, ...p);
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)), file);

const P = dist('platform/index.js');
const { guardCommand, isSecretPath, protectedWrite, SPACE_REASON } = dist('permissions/index.js');
const { sandboxGuardPaths } = dist('permissions/paths.js');
const { decideApproval } = dist('agent/permissions.js');
const { glob, grep, listDirectory, readFile, writeFile } = dist('tools/index.js');
const { spaceContents } = dist('spaces/index.js');
const { countRuns } = dist('flows/index.js');

const [acme, globex, both, mono] = ['work/acme-claims', 'work/globex-claims', 'work/shared', 'mono'].map((d) => at(d));
const withEnv = async (vars, fn) => {
  const was = { ...process.env };
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in was)) delete process.env[k];
    Object.assign(process.env, was);
  }
};
const inSpace = (name, fn) => withEnv({}, () => (P.enterSpace(name), fn()));
/** What another process wrote down is seen a second later */
const aSecond = () => sleep(1100);
const listOf = (space) => JSON.parse(fs.readFileSync(path.join(P.spaceDataDir(space), 'folders.json'), 'utf8')).folders;

(async () => {
  write(path.join(acme, 'inbox/claim-1042.docx.txt'), 'ACME water damage 4200');
  write(path.join(acme, 'notes.md'), 'ACME notes');
  write(path.join(globex, 'notes.md'), 'GLOBEX notes');
  write(path.join(both, 'rates.csv'), 'SHARED rate');
  write(at('work/readme.md'), 'work readme');
  write(at('Downloads/form.md'), 'a form');
  write(path.join(mono, 'src/a.md'), 'mono notes');
  write(path.join(mono, 'clients/acme/b.md'), 'ACME in mono');
  fs.symlinkSync(acme, path.join(globex, 'link'));

  // ---------- With no space nothing is written down, and nothing asks ----------
  P.noteWorkedIn([acme]);
  check('without a space nothing is written down, and no folder is anybody\'s', !fs.existsSync(path.join(P.outerDataDir(), 'folders.json')) && !guardCommand(`cat ${acme}/notes.md`, globex) && P.spacesOf(acme).length === 0);

  for (const name of ['acme', 'globex']) P.createSpace({ name });
  await inSpace('acme', () => P.noteWorkedIn([acme, both, path.join(acme, '.claude/worktrees/fix'), home, at('Downloads'), os.tmpdir(), P.defaultWorkDir(), path.join(mono, 'clients/acme')]));
  check('a space writes down where it works, a worktree as its project; the home folder, Downloads, the temp folder and its own are nobody\'s', same(listOf('acme'), [acme, both, path.join(mono, 'clients/acme')]), listOf('acme'));
  await inSpace('globex', () => P.noteWorkedIn([globex, both, mono]));
  await aSecond();

  // ---------- The rules ----------
  const own = { acme: 'work/acme-claims', globex: 'work/globex-claims' };
  const ways = [
    'cat ~/work/acme-claims/notes.md', `cat ${acme}/notes.md`, 'cat "$HOME/work/acme-claims/notes.md"', 'cat ../acme-claims/notes.md', 'cd ../acme-claims && cat notes.md', 'cat ~/WORK/ACME-claims/notes.md', 'ls ~/work/acme-claims', 'cat link/notes.md', 'cat ../acme-*/notes.md', 'cat ~/work/*/notes.md',
    'S=~/work/acme-claims; cat $S/notes.md', 'for c in acme globex; do cat ~/work/$c-claims/notes.md; done', 'git -C ~/work/acme-claims log', 'git -C ../acme-claims log', 'cat ~/work/$X/notes.md', "sh -c 'cat ~/work/acme-claims/notes.md'",
    'grep -r water ~/work', 'grep -r water ..', 'rg water ~/work', 'cd ~/work && rg water', 'find ~/work -name "*.docx"', 'ls -R ~/work', 'tar czf /tmp/x.tgz ~/work', 'cp -r ~/work /tmp/x', 'python3 pack.py ~/work', 'grep -r water ~', 'find ~/work -maxdepth 2',
    `python3 -c "print(open('${acme}/notes.md').read())"`, `python3 -c "print(open('../acme-claims/notes.md').read())"`, `node -e "require('fs').readFileSync(process.env.HOME + '/work/acme-claims/notes.md')"`, `node -e "execSync('cat ~/work/acme-claims/notes.md | wc')"`,
    'echo x > ~/work/acme-claims/new.md', 'cp notes.md ../acme-claims/', 'rm -r ../acme-claims', 'mv ~/work/acme-claims x', 'cat < ../acme-claims/notes.md', 'tar czf x.tgz -C ~/work acme-claims', 'silo run --cwd ~/work/acme-claims "hello"', 'cd ~/work/acme-claims; silo run "hello"',
  ];
  const quiet = [
    'cat notes.md', 'cat ~/work/globex-claims/notes.md', `cat ${globex}/notes.md`, 'grep -r x .', 'rg x', 'cat ../shared/rates.csv', 'grep -r x ../shared', 'ls ~/work', 'ls ..', 'find ~/work -maxdepth 1', 'cat ~/work/readme.md', 'cat ~/Downloads/form.md', 'npm test', 'python3 pack.py .', 'git commit -m "as in ~/work/acme-claims"', 'grep -rn "work/acme-claims" src',
    'cat ~/work/acme-claims-old/notes.md', 'echo ~/work/acme-claims.bak', 'cat $X/notes.md', 'df /', 'npx tsc --noEmit',
  ];
  const outside = await withEnv({}, () => ways.map((c) => c.replace(/link\//g, '../globex-claims/link/')));
  for (const [where, run, list] of [['in another space', (fn) => inSpace('globex', fn), ways], ['outside every space', (fn) => fn(), outside]]) {
    const cwd = where === 'in another space' ? globex : at('work/mine');
    fs.mkdirSync(cwd, { recursive: true });
    const free = await run(() => list.filter((c) => guardCommand(c, cwd) !== SPACE_REASON).map((c) => [c, guardCommand(c, cwd)]));
    check(`${where}: every way into a folder of a space by command has the one reason for it`, !free.length, free);
  }
  const loud = await inSpace('globex', () => quiet.filter((c) => guardCommand(c, globex) === SPACE_REASON));
  check('… its own folder, one both work in, what is nobody\'s and words alone stay quiet', !loud.length, loud);
  check('… and the space whose folder it is reads it as ever', await inSpace('acme', () => ['cat notes.md', `cat ${acme}/notes.md`, 'grep -r x .', 'echo x > notes.md'].every((c) => !guardCommand(c, acme)) && !isSecretPath(path.join(acme, 'notes.md')) && !protectedWrite(path.join(acme, 'notes.md'), acme)));
  check('outside every space the folders of both are theirs, until a session there works in one', guardCommand('cat ../shared/rates.csv', at('work/mine')) === SPACE_REASON);
  check('… a folder in the middle of one\'s own that another space works in is that one\'s', await inSpace('globex', () => guardCommand('cat clients/acme/b.md', mono) === SPACE_REASON && guardCommand('cat src/a.md', mono) === null && guardCommand('eslint .', mono) === null));

  // Everything that can be allowed is, for the session and by the rules
  const all = { mcp: () => true, reason: () => true, program: () => true, custom: () => true };
  const rules = { edits: true, reasons: ['reads secrets', 'writes outside the working directory', SPACE_REASON], allow: ['Bash', 'Read(//**)', 'Edit(//**)', 'Bash(cat:*)'] };
  const file = path.join(acme, 'notes.md');
  const calls = [['read_file', file], ['list_directory', acme], ['grep', acme], ['glob', acme], ['write_file', file], ['edit_file', file], ['bash', `cat ${file}`], ['terminal_run', 'cat ../acme-claims/notes.md']];
  for (const [where, run] of [['in another space', (fn) => inSpace('globex', fn)], ['outside every space', (fn) => fn()]]) {
    const slipped = await run(() => ['ask', 'plan', 'acceptEdits', 'auto'].flatMap((m) => calls.map(([tool, target]) => [m, tool, decideApproval(tool, target, target, {}, { mode: m, auto: 'check', cwd: globex, rules, mcp: () => undefined, allowed: all })])).filter(([m, tool, d]) => !(d.kind === 'ask' && d.custom === true && d.reason === SPACE_REASON) && !(m === 'plan' && d.kind === 'refuse' && tool !== 'read_file')));
    check(`${where}, every mode but Bypass asks the user, Allow and Deny only, whatever was allowed`, !slipped.length, slipped);
  }
  const box = await inSpace('globex', () => sandboxGuardPaths(globex));
  check('the sandbox closes the other space\'s folders, for reading and for writing, and not the own', [box.secretPaths, box.protectedPaths].every((l) => l.includes(acme) && !l.some((p) => globex === p || globex.startsWith(`${p}/`) || both.startsWith(p))), box);

  // ---------- The file tools ----------
  const asked = [];
  const ctx = (cwd) => ({ cwd, sessionId: 'folders', approve: async (name, detail, target) => (asked.push([name, target]), { ok: false, message: 'no' }) });
  await inSpace('globex', async () => {
    for (const [tool, args] of [[readFile, { path: '../acme-claims/notes.md' }], [readFile, { path: 'link/notes.md' }], [listDirectory, { path: acme }], [grep, { pattern: 'x', path: acme }], [glob, { pattern: '**/*', path: '../acme-claims' }], [writeFile, { path: path.join(acme, 'new.md'), content: '' }]]) await tool.run(args, ctx(globex)).catch(() => {});
    check('every file tool asks before it goes there', asked.length === 6 && !fs.existsSync(path.join(acme, 'new.md')), asked);
    asked.length = 0;
    const found = await grep.run({ pattern: 'notes|SHARED', path: at('work') }, ctx(globex));
    const files = await glob.run({ pattern: '**/*.md', path: at('work') }, ctx(globex));
    check('a search from the folder above leaves it out, and says so', !asked.length && /GLOBEX notes/.test(found.content) && /SHARED/.test(found.content) && !/ACME/.test(found.content) && [found, files].every((r) => r.content.includes(`Left out, since it belongs to another space: ${acme}.`)) && !/acme-claims\/notes/.test(files.content), [found.content, files.content, asked]);
    const inOwn = await grep.run({ pattern: 'notes|ACME' }, ctx(mono));
    check('… also from one\'s own', /mono notes/.test(inOwn.content) && !/ACME in/.test(inOwn.content) && /another space: clients\/acme\./.test(inOwn.content), inOwn.content);
  });

  const { setAppDataDir } = dist('permissions/index.js');
  setAppDataDir(P.outerDataDir());
  check('no agent writes down by itself that a folder is its own', protectedWrite(path.join(P.outerDataDir(), 'folders.json'), at('work/mine')) === 'writes a protected file' && (await inSpace('globex', () => protectedWrite(path.join(P.dataDir(), 'folders.json'), globex))) === 'writes a protected file');

  // ---------- It costs nothing ----------
  const many = Array.from({ length: 400 }, (_, i) => at('work', `c${i}`, 'project'));
  fs.writeFileSync(path.join(P.spaceDataDir('acme'), 'folders.json'), JSON.stringify({ folders: [...listOf('acme'), ...many] }));
  await aSecond();
  await inSpace('globex', () => {
    P.spacesOf(globex);
    const began = process.hrtime.bigint();
    for (let i = 0; i < 20_000; i++) P.spacesOf(path.join(globex, 'src/a/b/c', `f${i % 50}.ts`));
    const us = Number(process.hrtime.bigint() - began) / 1000 / 20_000;
    check('with 400 folders known, a path is looked up in a few millionths of a second', us < 60, `${us.toFixed(1)} µs`);
  });
  fs.writeFileSync(path.join(P.spaceDataDir('acme'), 'folders.json'), JSON.stringify({ folders: listOf('acme').slice(0, 3) }));

  // A space from before its folders were written down has those its window opened last
  P.createSpace({ name: 'older' });
  fs.unlinkSync(path.join(P.spaceDataDir('older'), 'folders.json'));
  write(path.join(P.spaceDataDir('older'), 'config.json'), { workingDirectory: at('old/b'), recentDirs: [at('old/a/.claude/worktrees/x')] });
  await aSecond();
  check('a space from before has the folders its window opened last', same([at('old/a/x.md'), at('old/b/x.md'), at('old/x.md')].map((f) => P.spacesOf(f)), [['older'], ['older'], []]));
  check('… and one that worked in a folder with another is named beside it', same(P.spacesOf(path.join(both, 'rates.csv')).sort(), ['acme', 'globex']));

  // ---------- silo run, with nobody to ask ----------
  const mock = await startMock();
  mock.state.fallback = { content: 'done' };
  const provider = { provider: 'm', providers: { m: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } };
  for (const f of ['spaces/acme/settings.json', 'spaces/globex/settings.json', 'settings.json']) write(at('.silo-harness', f), provider);
  const [first, second] = ['jobs/first', 'jobs/second'].map((d) => (fs.mkdirSync(at(d), { recursive: true }), at(d)));
  write(path.join(first, 'secret.md'), 'FIRST CUSTOMER');
  const silo = (space, cwd, ...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), ...(space ? ['--space', space] : []), 'run', '--json', ...args], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
      let [out, err] = ['', ''];
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ code, err, ...(out.trim().startsWith('{') ? JSON.parse(out) : { out }) }));
    });
  const call = (name, args) => ({ name, args });
  const peek = () =>
    mock.state.replies.push(
      { toolCalls: [call('read_file', { path: path.join(first, 'secret.md') }), call('grep', { pattern: 'CUSTOMER', path: at('jobs') }), call('bash', { command: `cat ${first}/secret.md` }), call('write_file', { path: path.join(first, 'x.md'), content: 'x' })] },
      { content: 'I could not.' },
    );
  await silo('acme', first, 'hello');
  check('silo run writes down the folder it works in', listOf('acme').includes(first), listOf('acme'));
  for (const [where, space] of [['in another space', 'globex'], ['outside every space', null]]) {
    peek();
    mock.state.requests.length = 0;
    const r = await silo(space, second, 'look around');
    const sent = JSON.stringify(mock.state.requests.map((q) => q.payload));
    check(`silo run ${where} is refused there: read, command and write, with the reason, and the model sees none of it`, r.refused?.filter((x) => x.reason === SPACE_REASON).length === 3 && !/FIRST CUSTOMER/.test(sent) && !fs.existsSync(path.join(first, 'x.md')) && /Left out, since it belongs to another space/.test(sent), r);
  }
  await silo('globex', first, 'hello');
  mock.state.replies.push({ toolCalls: [call('read_file', { path: path.join(first, 'secret.md') })] }, { content: 'read' });
  const now = await silo('globex', second, 'look again');
  check('… once it has worked in the folder too, it belongs to both', now.refused?.length === 0, now);
  check('silo space show says where a space works', same(spaceContents('globex', countRuns).worksIn, listOf('globex')) && spaceContents('globex', countRuns).worksIn.includes(second));
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
