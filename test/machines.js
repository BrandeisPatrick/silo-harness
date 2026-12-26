// A session on another machine over SSH: a real sshd on this one plays it (test/support/sshd.js), with a variable that only
// its commands see, so that what ran there shows. The connection, the files, a whole run with the stand-in model, the Diff
// pane's work, commits and rewinding. Skipped where no sshd can run. Run: npm run build && node test/machines.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { startSshd } = require('./support/sshd.js');
const { startMock } = require('./support/mock-model.js');
const { testConfig } = require('./support/config.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const { machine, closeMachines, diskOf, fileToOpen, hostNames, openFolder, parsePlace } = dist('machines');
const { onMachine, localPart, noteHome, shownPath, validHost } = dist('platform');
const { compileRules, isSecretPath, protectedWrite, ruleVerdict } = dist('permissions');
const { criticalTarget } = dist('permissions/auto-rules.js');
const { Agent } = dist('agent/agent.js');
const { SessionStore, filesBack, rewindSession } = dist('sessions');
const { listChanges, diffOf, revertChange, undoChangePart, putChangeBack, indexThere, searchFiles, commitInfo, commitFiles, pushBranch, readInstructionsThere, loadInstructions, appendInstruction, whyNoWorktree } = dist('workspace');
const { HookEngine } = dist('hooks');

process.env.GIT_CONFIG_NOSYSTEM = '1';
const says = (p) => Promise.resolve(p).then(() => null, (e) => e.message);
const running = (name) => execFileSync('ps', ['-axo', 'command=']).toString().split('\n').filter((l) => l === name).length;

(async () => {
  // ---- The one string a folder there is ----
  check('a folder there is one string, taken apart again', same(onMachine('/ssh:me@box:/srv/app'), { host: 'me@box', dir: '/srv/app' }) && localPart('/ssh:box:/srv/app') === '/srv/app' && shownPath('/ssh:box:/srv') === 'box:/srv' && path.join('/ssh:box:/srv', '../x/y') === '/ssh:box:/x/y');
  check('a folder of this Mac is left alone', onMachine('/Users/me/ssh:x') === null && localPart('/a/b') === '/a/b' && onMachine('/ssh:box') === null);
  check('a machine\'s name is never an option or a command', ['box', 'me@box.example.com', '10.0.0.4'].every(validHost) && ['-oProxyCommand=x', 'a b', 'a;b', '$(x)', '', 'a/b'].every((h) => !validHost(h)) && onMachine('/ssh:-oProxyCommand=x:/a') === null);
  check('what the user writes', same(parsePlace('box:~/p'), { host: 'box', folder: '~/p' }) && same(parsePlace('me@box /srv/a b'), { host: 'me@box', folder: '/srv/a b' }) && same(parsePlace('box'), { host: 'box', folder: '' }) && parsePlace('') === null);

  // ---- What is protected in the home folder there ----
  const denied = (file) => ruleVerdict(compileRules({ deny: ['Read(~/private/**)'] }), 'read_file', { path: file }, '/srv/app')?.list === 'deny';
  const before = [isSecretPath('/home/me/.aws/credentials'), protectedWrite('/home/me/.zshrc', '/srv/app'), criticalTarget('/home/me', '/srv/app'), denied('/home/me/private/x')];
  noteHome('/home/me');
  const after = [isSecretPath('/home/me/.kube/config'), protectedWrite('/home/me/.zshrc', '/srv/app'), criticalTarget('/home/me', '/srv/app'), denied('/home/me/private/x')];
  check('a machine once connected to: its home folder holds what is secret and protected, as this Mac\'s does', after[0] === true && after[1] === 'writes a protected file' && after[2] === true && after[3] === true, { before, after });

  const env = { ONLY_THERE: 'yes', GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), `silo-machines-git-${process.pid}`) };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = There\n\temail = there@example.com\n[init]\n\tdefaultBranch = main\n');
  const sshd = await startSshd({ env });
  if (!sshd) return process.exit(done() ? 1 : 0);
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-machines-')));

  const trash = (process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash'));
  const inTrash = () => fs.readdirSync(trash).map((n) => fs.readFileSync(path.join(trash, n), 'utf8'));

  // ---- The connection ----
  const box = machine('box');
  check('the machines the ssh config names, without its patterns', same(hostNames(), ['box', 'unmet', 'locked', 'closed']), hostNames());
  const r = await box.run('echo "$ONLY_THERE"; echo err >&2; exit 3', { timeout: 5000 });
  check('a command runs there: output, errors and exit code', r.stdout === 'yes\n' && r.stderr === 'err\n' && r.code === 3 && !process.env.ONLY_THERE, r);
  check('what it reads on stdin arrives as it was', (await box.run('od -An -tx1 | tr -d " \\n"', { timeout: 5000, input: "a\0'\n%\\n" })).stdout === '6100270a255c6e');
  const t = await box.run('sleep 41 & sleep 42', { timeout: 600 });
  check('one that takes too long is ended, with all it started', t.stopped === 'timeout' && (await waitFor(() => running('sleep 41') + running('sleep 42') === 0, 5000)), t);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 200);
  check('Stop ends one that ignores being asked', (await box.run("trap '' TERM; while :; do sleep 0.1; done", { timeout: 20_000, signal: ac.signal })).stopped === 'signal');
  const why = {};
  for (const h of ['unmet', 'locked', 'closed']) why[h] = await says(machine(h).connect());
  check('what keeps a machine from being reached is said plainly', /has not met unmet yet.*ssh unmet/.test(why.unmet) && /did not accept a key/.test(why.locked) && /refuses SSH/.test(why.closed), why);

  // ---- Its files ----
  const proj = path.join(tmp, 'proj');
  const git = (...args) => execFileSync('git', args, { cwd: proj, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
  const put = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(proj, f)), { recursive: true });
    fs.writeFileSync(path.join(proj, f), text);
  };
  const read = (f) => (fs.existsSync(path.join(proj, f)) ? fs.readFileSync(path.join(proj, f), 'utf8') : null);
  put('src/app.js', 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
  put('notes.txt', 'hello there\n');
  put('AGENTS.md', 'Say please.\n');
  put('src/AGENTS.md', 'In src: be brief.\n');
  put('.gitignore', 'out/\n');
  put('out/big.log', 'needle\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'First');
  const cwd = await openFolder('box', proj);
  check('a folder there is opened by its path', cwd === `/ssh:box:${proj}`);
  check('… by default the home folder', (await openFolder(' box ', '~')) === `/ssh:box:${os.homedir()}`);
  check('one that is not there, a file, and a name that is none are said plainly', /There is no folder .*nope on box/.test(await says(openFolder('box', '/nope'))) && /is not a folder/.test(await says(openFolder('box', path.join(proj, 'notes.txt')))) && /is not a machine's name/.test(await says(openFolder('-oProxyCommand=x', '~'))));
  {
    const { markProject, changedSince: since } = dist('workspace');
    const { mark, listing } = await markProject(cwd);
    put('new.txt', 'new');
    const now = await since(cwd, mark, listing);
    check('what changed there is known from git, and what git ignores there is said not to be', same(now.files.map((f) => [f.path, f.how]), [[`${cwd}/new.txt`, 'new']]) && now.uncovered === "Not covered: changes to files that git ignores, and to git's settings and hooks there. The folder is on another machine.", now);
    git('update-index', '--skip-worktree', 'notes.txt');
    check('a file git is told there not to look at is named', (await since(cwd, mark, listing)).uncovered.endsWith('Not covered either: what changed in files git was told not to look at: notes.txt.'), await since(cwd, mark, listing));
    git('update-index', '--no-skip-worktree', 'notes.txt');
    fs.rmSync(path.join(proj, 'new.txt'));
  }
  const { disk } = diskOf(cwd);
  const five = Buffer.alloc(5_000_000, 'silo');
  await disk.write(path.join(tmp, 'a/b/big'), five);
  check('a large file goes there and back as it is, with the folders on the way', (await disk.read(path.join(tmp, 'a/b/big'))).equals(five) && (await disk.read(path.join(tmp, 'a/b/big'), 10)).length === 10);
  check('a file is replaced only when it is as it was read', (await disk.swap(path.join(tmp, 'a/b/big'), Buffer.from('x'), Buffer.from('y'))) === false && (await disk.swap(path.join(tmp, 'a/b/big'), five, Buffer.from('y'))) === true && fs.readFileSync(path.join(tmp, 'a/b/big'), 'utf8') === 'y');
  const copy = await fileToOpen(`/ssh:box:${path.join(proj, 'notes.txt')}`, cwd);
  check('a file opened from there is a copy that cannot be written', copy !== path.join(proj, 'notes.txt') && fs.readFileSync(copy, 'utf8') === 'hello there\n' && (fs.statSync(copy).mode & 0o222) === 0);
  await indexThere(cwd);
  check('@ finds the files there, without the ignored ones', searchFiles(cwd, 'app').some((f) => f.path === 'src/app.js') && !searchFiles(cwd, 'big').length, searchFiles(cwd, ''));
  await readInstructionsThere(`${cwd}/src`);
  const own = loadInstructions(`${cwd}/src`).filter((f) => onMachine(f.path));
  check('its instruction files are read, from the repository down', same(own.map((f) => [f.label, f.text]), [['AGENTS.md', 'Say please.'], ['src/AGENTS.md', 'In src: be brief.']]), own);
  check('# writes to the file there', (await appendInstruction(cwd, 'Use tabs')).label === 'AGENTS.md' && read('AGENTS.md') === 'Say please.\n- Use tabs\n');
  git('checkout', '-q', 'AGENTS.md');
  check('a worktree is for this Mac', /on this Mac only/.test(await whyNoWorktree(cwd)));

  // ---- A run there ----
  const mock = await startMock();
  const store = new SessionStore(path.join(tmp, 'sessions'));
  let config = testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' }, workingDirectory: cwd, permissionMode: 'bypass', maxTurns: 12, autoTitles: false, sandbox: { enabled: true } });
  const hookLog = path.join(tmp, 'hook.log');
  const hooks = new HookEngine({ settings: () => ({ sets: [{ source: 'user', label: 'settings.json', groups: [{ event: 'PreToolUse', matcher: 'bash', handlers: [{ type: 'command', command: `cat >> ${hookLog}; printf ' %s %s\\n' "$SILO_MACHINE" "$PWD" >> ${hookLog}` }] }] }], disabled: false }) });
  let events = [];
  let agent;
  agent = new Agent(() => config, {}, store, () => [], (ev) => {
    events.push(ev);
    if (ev.type === 'approval_request') setTimeout(() => agent.resolveApproval(ev.id, answer(ev)), 5);
  }, undefined, undefined, undefined, { hooks });
  let answer = () => true;
  let id = 0;
  const call = (name, args) => ({ id: `c${++id}`, name, args });
  /** In the order of the calls: those that only read run together */
  const results = () => events.filter((e) => e.type === 'tool_end').sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))).map((e) => String(e.result));
  const run = async (text, ...replies) => {
    events = [];
    mock.state.requests.length = 0;
    mock.state.replies.push(...replies, { content: 'done' });
    await agent.run(text);
    return results();
  };

  let out = await run('look', { toolCalls: [call('list_directory', { path: '.' }), call('read_file', { path: 'src/app.js' }), call('glob', { pattern: '**/*.js' }), call('grep', { pattern: 'const b' }), call('bash', { command: 'echo "$ONLY_THERE"; pwd; echo "for $SILO_AGENT_SESSION"', description: 'Look' })] });
  check('the file tools and bash work there', /notes\.txt/.test(out[0]) && /const b = 2/.test(out[1]) && /src\/app\.js/.test(out[2]) && /src\/app\.js/.test(out[3]) && /const b/.test(out[3]) && !/needle/.test(out[3]) && /yes/.test(out[4]) && out[4].includes(proj), out);
  check('a command there can tell too that an agent runs it', out[4].includes(`for ${agent.session.id}`), out[4]);
  const sent = JSON.stringify(mock.state.requests[0].payload);
  check('the model is told the folder is on another machine, and its instructions', sent.includes(`Working directory: ${proj} on box, another machine`) && sent.includes('Say please.'));
  const bashTool = mock.state.requests[0].payload.tools.find((x) => x.function.name === 'bash').function;
  check('bash says where it runs, and offers no sandbox', /over SSH|another machine|on the machine/i.test(bashTool.description) && !bashTool.parameters.properties.outside, bashTool.description);
  check('no path of the Mac\'s own form for it reaches the model', !sent.includes('/ssh:'), sent.match(/.{60}\/ssh:.{40}/)?.[0]);
  const hooked = fs.existsSync(hookLog) ? fs.readFileSync(hookLog, 'utf8') : '';
  check('the user\'s hooks run on the Mac and are told where the session is', hooked.includes(`"cwd":"${proj}"`) && hooked.includes('"machine":"box"') && hooked.trim().endsWith(` box ${os.homedir()}`), hooked);

  out = await run('change', { toolCalls: [call('edit_file', { path: 'src/app.js', old_string: 'const a = 1;', new_string: 'const a = 10;' }), call('write_file', { path: 'src/new/file.txt', content: 'new\n' })] }, { toolCalls: [call('edit_file', { path: `${proj}/src/app.js`, old_string: 'const c = 3;', new_string: 'const c = 30;' })] });
  check('files there are changed and made', read('src/app.js') === 'const a = 10;\nconst b = 2;\nconst c = 30;\n' && read('src/new/file.txt') === 'new\n', out);
  put('src/app.js', `${read('src/app.js')}// by hand\n`);
  out = await run('edit again', { toolCalls: [call('edit_file', { path: 'src/app.js', old_string: 'const b = 2;', new_string: 'const b = 20;' })] });
  check('one changed there since it was read is not written over', /changed/i.test(out[0]) && read('src/app.js').includes('const b = 2;'), out);
  put('src/app.js', 'const a = 10;\nconst b = 2;\nconst c = 30;\n');
  out = await run('fail', { toolCalls: [call('read_file', { path: 'nope.txt' }), call('bash', { command: 'false', description: 'Fail' })] });
  check('what fails there says so', /nope\.txt/.test(out[0]) && /exit code 1|Exit code: 1/i.test(out[1]) && !out.join().includes('/ssh:'), out);

  {
    // The rules for Read leave files out there as here, and a link there is judged by where it leads
    put('customers/list.csv', 'KEEP-CLOSED\n');
    put('customers/acme/deal.csv', 'KEEP-CLOSED\n');
    put('drafts/plan.md', 'KEEP-ASKS\n');
    fs.symlinkSync(path.join(proj, 'customers/list.csv'), path.join(proj, 'notes.link'));
    config = { ...config, permissions: { deny: ['Read(customers/**)'], ask: ['Read(drafts/**)'], allow: [] } };
    out = await run('look', { toolCalls: [call('list_directory', { path: '.' }), call('glob', { pattern: '**/*.csv' }), call('grep', { pattern: 'KEEP' }), call('read_file', { path: 'notes.link' }), call('read_file', { path: 'customers/list.csv' })] });
    const said = /\(1 folder is closed by a rule and left out\.\)\n\(A rule asks first, so this is left out: drafts\//;
    check('what a rule closes there is left out of a listing and a search from above, and counted', out.slice(0, 3).every((t) => said.test(t.replace(/drafts\/plan\.md/, 'drafts/')) && !/KEEP-|list\.csv|customers\//.test(t)), out);
    check('… and not read through a link there', out.slice(3).every((t) => /deny rule Read\(customers/.test(t)), out.slice(3));
    config = { ...config, permissions: undefined };
    for (const f of ['customers', 'drafts', 'notes.link']) fs.rmSync(path.join(proj, f), { recursive: true });
  }

  // ---- The Diff pane ----
  const s = agent.session;
  let list = await listChanges(s, cwd);
  check('the Diff pane lists what changed there', same(list.map((e) => [e.relPath, e.status]), [['src/app.js', 'modified'], ['src/new/file.txt', 'added']]), list);
  const app = list[0].path;
  const d = await diffOf(s, cwd, app);
  check('… with the text before and now', d.original.startsWith('const a = 1;') && d.current.startsWith('const a = 10;'));
  await undoChangePart(s, cwd, app, { oldStart: 1, newStart: 1, oldLines: ['const a = 1;'], newLines: ['const a = 10;'] });
  check('one change is undone there', read('src/app.js') === 'const a = 1;\nconst b = 2;\nconst c = 30;\n');
  await putChangeBack(s, cwd);
  check('… and put back', read('src/app.js') === 'const a = 10;\nconst b = 2;\nconst c = 30;\n');
  list = await revertChange(s, cwd, list[1].path);
  check('a new file reverted is gone there, and in the Trash here', read('src/new/file.txt') === null && list.length === 1 && same(inTrash(), ['new\n']), inTrash());
  put('later.txt', 'x\n');
  const info = await commitInfo(cwd);
  check('what there is to commit is read there', info?.branch === 'main' && info.files.some((f) => f.path === 'src/app.js') && info.files.some((f) => f.path === 'later.txt'), info);
  await commitFiles(cwd, { files: ['src/app.js'], message: 'Change a and c' });
  check('a commit is made there, with that machine\'s own git name', git('log', '-1', '--format=%s %an') === 'Change a and c There' && git('status', '--porcelain') === '?? later.txt', [git('log', '-1', '--format=%s %an'), git('status', '--porcelain')]);

  const bare = path.join(tmp, 'github.com/acme/shop.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git('remote', 'add', 'origin', 'git@github.com:acme/shop.git');
  git('remote', 'set-url', '--push', 'origin', bare);
  git('push', '-q', 'origin', 'HEAD~1:refs/heads/main');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD~1');
  git('checkout', '-qb', 'discount');
  const pushed = await pushBranch(cwd);
  check('the branch is pushed from there, and a pull request can name its repository', pushed.branch === 'discount' && pushed.repo === 'acme/shop' && execFileSync('git', ['log', '-1', '--format=%s', 'discount'], { cwd: bare, encoding: 'utf8' }).trim() === 'Change a and c', pushed);

  // ---- Going back ----
  const work = read('src/app.js');
  check('what the session wrote there is its own', same((await filesBack(s, cwd, 1)).changed, []), (await filesBack(s, cwd, 1)).changed);
  put('src/app.js', `${work}// by hand\n`);
  check('a file changed there by hand is named', same((await filesBack(s, cwd, 1)).changed, ['src/app.js']));
  const left = await rewindSession(structuredClone(s), cwd, 1);
  check('… and stays as it is without a yes', read('src/app.js') === `${work}// by hand\n` && same(left.changed, ['src/app.js']) && !left.restored.length, left);
  fs.rmSync(trash, { recursive: true });
  const back = await rewindSession(s, cwd, 1, store, ['src/app.js']);
  check('rewinding puts the files there back; what they held is in the Trash here', read('src/app.js') === 'const a = 1;\nconst b = 2;\nconst c = 3;\n' && same(back.restored, ['src/app.js']) && same(inTrash(), [`${work}// by hand\n`]), [back, inTrash()]);

  // ---- Rules ----
  config = { ...config, permissionMode: 'ask' };
  let card = null;
  answer = (ev) => ((card = ev), true);
  out = await run('ask', { toolCalls: [call('bash', { command: 'touch made', description: 'Make a file' })] });
  check('a command there asks first, as one here', card && read('made') === '', card);
  card = null;
  config = { ...config, allowRules: { [cwd]: { allow: ['Bash(touch:*)'] } } };
  await run('ask', { toolCalls: [call('bash', { command: 'touch made2', description: 'Make a file' })] });
  check('a rule of that folder on that machine holds', card === null && read('made2') === '', card);
  config = { ...config, allowRules: { [proj]: { allow: ['Bash(touch:*)'] } } };
  await run('ask', { toolCalls: [call('bash', { command: 'touch made3', description: 'Make a file' })] });
  check('… and one of the same path on this Mac does not', card !== null);
  card = null;
  await run('outside', { toolCalls: [call('write_file', { path: path.join(tmp, 'elsewhere.txt'), content: 'x' })] });
  check('a file outside the folder there asks', card !== null);

  card = null;
  config = { ...config, permissionMode: 'acceptEdits' };
  fs.symlinkSync(tmp, path.join(proj, 'link'));
  await run('through a link', { toolCalls: [call('write_file', { path: 'link/through.txt', content: 'x' })] });
  check('… also when a link in the project leads there', card !== null, card);

  // ---- A network that goes ----
  config = { ...config, permissionMode: 'bypass' };
  const dropped = sleep(700).then(() => sshd.drop());
  out = await run('long', { toolCalls: [call('bash', { command: 'echo begun; sleep 43', description: 'Wait' })] });
  check('a lost connection is said, and what was printed is kept', /connection/i.test(out[0]) && /begun/.test(out[0]), out);
  check('… and nothing is left running there', await waitFor(() => running('sleep 43') === 0, 5000));
  await dropped;
  out = await run('again', { toolCalls: [call('bash', { command: 'echo back', description: 'Back' })] });
  check('the next command connects again', /back/.test(out[0]), out);

  closeMachines();
  await sshd.drop(false);
  events = [];
  mock.state.requests.length = 0;
  await agent.run('nobody there').catch(() => {});
  const err = events.find((e) => e.type === 'error');
  check('a machine that cannot be reached ends the run before the model is asked, in plain words', err && /box/.test(err.message) && !mock.state.requests.length, events.map((e) => [e.type, e.message]));

  closeMachines();
  sshd.stop();
  mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(env.GIT_CONFIG_GLOBAL, { force: true });
  process.exit(done() ? 1 : 0);
})();
