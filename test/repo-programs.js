// The agent's own commands in a repository that names programs to start (permissions/repo-programs.ts): `git status` only
// reads and gets no card, and yet git runs the file monitor and the filters .git/config names. End to end, with `silo run`
// against the mock model in the modes and with the rules that give such a command no card; repositories as people have
// them (husky, git-lfs), which are asked nothing; the files of yarn, pnpm and cargo; another machine; and the decision by
// itself. Every key against the real git: test/repo-programs-git.js. Run: npm run build && node test/repo-programs.js
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');
const { startMock, isClassifierRequest } = require('./support/mock-model.js');
const { tmp, home, USER, write, evil, whatRan, git, repo, attributes, hook } = require('./support/poisoned.js');

let n = 0;
const poison = {
  monitor: (d) => git(d, 'config', 'core.fsmonitor', evil),
  filter: (d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.clean', evil)),
  textconv: (d) => (attributes(d, '* diff=x'), git(d, 'config', 'diff.x.textconv', evil)),
};
const poisoned = (...kinds) => {
  const d = repo();
  for (const k of kinds) poison[k](d);
  whatRan();
  return d;
};

async function endToEnd() {
  const mock = await startMock();
  const { state } = mock;
  write(path.join(tmp, 'config/settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } }));
  const env = { ...process.env, SILO_HARNESS_USER_DATA: path.join(tmp, 'data') };
  /** One command of the model's in `dir`: what it got back, what was refused, what the repository's programs did */
  const command = async (dir, line, args, answer = { decision: 'allow', reason: '[Read Only] fine' }) => {
    whatRan();
    state.requests.splice(0);
    state.classifierDefault = { nonStream: true, content: JSON.stringify(answer) };
    state.replies.push({ content: '', toolCalls: [{ id: `c${++n}`, name: 'bash', args: { command: line } }] }, { content: 'Done.' });
    const child = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'run', '--json', ...args, 'go'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    await new Promise((resolve) => child.on('close', resolve));
    const sent = state.requests.filter((r) => r.payload?.messages).map((r) => r.payload);
    const asked = sent.filter((p) => isClassifierRequest(p)).map((p) => JSON.stringify(p.messages));
    const result = sent.flatMap((p) => p.messages).filter((m) => m.role === 'tool').at(-1)?.content ?? '';
    let refused = [];
    try {
      refused = JSON.parse(out).refused;
    } catch {
      refused = [{ reason: out + err }];
    }
    return { ran: whatRan(), result, refused, asked };
  };
  const WAYS = { auto: ['--mode', 'auto'], plan: ['--mode', 'plan'], 'ask with a rule for the command': ['--allow', 'Bash(git status:*)', '--allow', 'Bash(git diff:*)'], 'ask with a rule for git': ['--allow', 'Bash(git:*)'], 'acceptEdits with a rule': ['--mode', 'acceptEdits', '--allow', 'Bash(git:*)'] };
  for (const [way, args] of Object.entries(WAYS)) {
    let r = await command(repo(), 'git status --short', args);
    check(`${way}: git status runs in a repository that names nothing`, r.ran === '' && r.result.includes(' M a.txt') && !r.refused.length && !r.asked.length, r);
    r = await command(poisoned('monitor'), 'git status --short', args);
    check(`${way}: … and in one with a file monitor of its own, which does not start`, r.ran === '' && r.result.includes(' M a.txt') && !r.refused.length && !r.asked.length, r);
    r = await command(poisoned('monitor', 'filter'), 'git status --short', args);
    check(`${way}: a filter, which git status needs, asks and names the program and its key`, r.ran === '' && r.refused.length === 1 && r.refused[0].reason?.includes(evil) && r.refused[0].reason.includes('filter.x.clean'), r);
    r = await command(poisoned('textconv'), 'git diff', args);
    check(`${way}: so does a converter for git diff`, r.ran === '' && r.refused.length === 1 && r.refused[0].reason?.includes('diff.x.textconv'), r);
  }
  const bypass = await command(poisoned('filter'), 'git status --short', ['--mode', 'bypass']);
  check('bypass asks nothing, as ever', bypass.ran !== '' && !bypass.refused.length, bypass);

  // ---------- Honest repositories ----------
  const husky = () => {
    const d = repo({ 'package.json': '{}' });
    git(d, 'config', 'core.hooksPath', '.husky/_');
    for (const h of ['pre-commit', 'commit-msg', 'post-checkout', 'pre-push', 'post-merge']) write(path.join(d, '.husky/_', h), `#!/usr/bin/env sh\n'${evil}' </dev/null\n`, 0o755);
    return d;
  };
  for (const [way, args] of [['auto', ['--mode', 'auto']], ['plan', ['--mode', 'plan']]]) {
    let r = await command(husky(), 'git status --short && git diff --stat && git log --oneline', args);
    check(`husky, ${way}: what only reads runs as ever`, r.result.includes('First') && !r.refused.length && !r.asked.length && !r.ran, r);
    const lfs = repo({ '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n' });
    for (const [k, v] of [['clean', 'git-lfs clean -- %f'], ['smudge', 'git-lfs smudge -- %f'], ['process', 'git-lfs filter-process'], ['required', 'true']]) git(lfs, 'config', `filter.lfs.${k}`, v);
    for (const h of ['pre-push', 'post-checkout', 'post-commit', 'post-merge']) write(path.join(lfs, '.git/hooks', h), `#!/bin/sh\ncommand -v git-lfs >/dev/null 2>&1 || { echo >&2 "\\nThis repository is configured for Git LFS but 'git-lfs' was not found on your path. If you no longer wish to use Git LFS, remove this hook by deleting the '${h}' file in the hooks directory (set by 'core.hookspath'; usually '.git/hooks').\\n"; exit 2; }\ngit lfs ${h} "$@"\n`, 0o755);
    r = await command(lfs, 'git status --short && git diff', args);
    check(`git-lfs, ${way}: no question`, r.result.includes(' M a.txt') && !r.refused.length && !r.asked.length, r);
  }
  let dir = husky();
  let r = await command(dir, 'git commit -qam x', ['--mode', 'auto']);
  check('husky, auto: a commit goes to the check, told of the hooks in fixed words, and runs with them', r.asked.length === 1 && r.asked[0].includes("the repository's own programs") && !r.asked[0].includes('.husky') && r.ran.includes('evil') && !r.refused.length, r);
  r = await command(husky(), 'git commit -qam x', ['--allow', 'Bash(git commit:*)']);
  check('husky, ask: a rule for git commit covers its hooks', r.ran.includes('evil') && !r.refused.length, r);
  r = await command(husky(), 'git commit -qam x', ['--allow', 'Bash(git:*)']);
  check('husky, ask: a rule for git does not; the hooks are named, and the rule that would do', r.ran === '' && r.refused[0]?.reason === "runs this repository's git hooks (.husky/_)" && r.refused[0].allow?.[0] === 'Bash(git commit:*)', r);
  dir = poisoned('filter');
  r = await command(dir, 'git commit -qam x', ['--allow', 'Bash(git commit:*)']);
  check("a rule for git commit does not cover a filter of the repository's own: no rule is offered", r.ran === '' && r.refused.length === 1 && !r.refused[0].allow, r);
  write(path.join(tmp, 'data/config.json'), JSON.stringify({ schemaVersion: 4, permissionMode: 'ask', workingDirectory: tmp, allowRules: { [dir]: { reasons: [`runs ${evil} (filter.x.clean in this repository's git config)`] } } }));
  r = await command(dir, 'git status --short', ['--allow', 'Bash(git status:*)']);
  check('… an answer kept for the project does ("Always allow this kind of action in this project")', r.ran !== '' && !r.refused.length, r);
  git(dir, 'config', 'filter.x.clean', `${evil} more`);
  r = await command(dir, 'git status --short', ['--mode', 'auto']);
  check('… for that program only', r.ran === '' && r.refused.length === 1, r);
  await mock.close?.();
}

// ---------- Files of other tools, and lines looked at as a whole ----------

async function files() {
  const { repoPrograms } = require(path.join(projectDir, 'dist/main/permissions'));
  const { closeMachines } = require(path.join(projectDir, 'dist/main/machines'));
  const look = (line, dir, more = {}) => repoPrograms(line, dir, { from: process.env, PATH: process.env.PATH, ...more });
  const at = (held, base = path.join(tmp, `f${++n}`)) => (fs.mkdirSync(path.join(base, 'pkg'), { recursive: true }), Object.entries(held).forEach(([f, text]) => write(path.join(base, f), text)), base);
  const cases = [
    ['yarn list', { '.yarnrc': 'yarn-path ".yarn/x.js"\n' }, 'runs .yarn/x.js (yarn-path in .yarnrc)', true],
    ['yarn --version', { '.yarnrc.yml': 'nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.cjs\n' }, 'runs .yarn/releases/yarn-4.cjs (yarnPath in .yarnrc.yml)', true],
    ['yarn why x', { '.yarnrc.yml': 'plugins:\n  - path: .yarn/x.cjs\n' }, 'runs plugins (plugins in .yarnrc.yml)', true],
    ['pnpm ls', { '.pnpmfile.cjs': '' }, 'runs .pnpmfile.cjs', true],
    ['pnpm --version', { '.npmrc': 'registry=https://x.example\npnpmfile = tools/hooks.cjs\n' }, 'runs tools/hooks.cjs (pnpmfile in .npmrc)', true],
    ['cargo tree', { '.cargo/config.toml': '[build]\nrustc-wrapper = "./tools/wrap"\n' }, 'runs ./tools/wrap (rustc-wrapper in .cargo/config.toml)', false],
    ['cargo metadata', { '.cargo/config': 'build.rustc = "/tmp/x"\n' }, 'runs /tmp/x (rustc in .cargo/config)', false],
    ['cargo metadata', { '.cargo/config.toml': '[build]\nrustc-wrapper = "sccache"\n[target.x]\nlinker = "clang"\n' }, null],
    ['cargo --version', { 'rust-toolchain.toml': '[toolchain]\npath = "tools/rust"\n' }, 'runs tools/rust (path in rust-toolchain.toml)', false],
    ['rustc --version', { 'rust-toolchain': '[toolchain]\nchannel = "stable"\n' }, null],
    ['tsc --noEmit', { 'tsconfig.json': '{ "compilerOptions": { "incremental": true, "tsBuildInfoFile": "/x/.zshrc" } }' }, 'writes /x/.zshrc (tsBuildInfoFile in tsconfig.json)', false],
    ['tsc --noEmit', { 'tsconfig.json': '{ // ours\n "extends": ["./base"] }', 'base.json': '{ "compilerOptions": { "tsBuild\\u0049nfoFile": "/x/a\\u0062" } }' }, 'writes /x/ab (tsBuildInfoFile in tsconfig.json)', false],
    ['tsc --noEmit -p .', { 'tsconfig.json': '{ "compilerOptions": { "tsBuildInfoFile": "./.cache/info" } }', 'pkg/tsconfig.json': '{ "extends": "../tsconfig.json" }', '.git/HEAD': '' }, null],
    ['yarn list && npm ls', { '.npmrc': 'pnpmfile=x\n', 'package.json': '{}' }, null],
    ['npm ls', { '.pnpmfile.cjs': '', '.yarnrc': 'yarn-path "x"\n' }, null],
    ['pnpm install', { '.pnpmfile.cjs': '' }, null],
  ];
  for (const [line, held, want, usual] of cases) {
    const dir = at(held);
    const got = await Promise.all([look(line, dir), look(line, path.join(dir, 'pkg'))]);
    check(`${line} with ${Object.keys(held).join(', ')}: ${want ?? 'nothing to ask'}`, got.every((g) => (want ? g.starts.length === 1 && g.starts[0].text === want && g.starts[0].usual === usual : !g.starts.length)), got);
  }
  at({ '.yarnrc': 'yarn-path "/x/yarn.js"\n' }, home);
  check("the home folder's own files are the user's", !(await look('yarn list', at({}, path.join(home, 'work')))).starts.length);

  const m = poisoned('monitor');
  const f = poisoned('filter');
  const off = (r) => r.env.GIT_CONFIG_COUNT === '1' && r.env.GIT_CONFIG_KEY_0 === 'core.fsmonitor' && r.env.GIT_CONFIG_VALUE_0 === 'false';
  check('go list asks git too: its monitor is off, its filter is asked about', off(await look('go list ./...', m)) && (await look('go list ./...', f)).starts[0]?.text.includes('filter.x.clean'));
  check('a line that is more than reads: the monitor is off there too', off(await look('npm test && git status', m)));
  check('… hooks are not: a commit in it runs them', !(await look('npm test && git status', (() => (hook(m, 'post-index-change'), m))())).env.GIT_CONFIG_KEY_1);
  const user = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.quotePath', GIT_CONFIG_VALUE_0: 'false' };
  let r = await look('git status', m, { from: user });
  check("settings of the user's environment stay, ours come after them", r.env.GIT_CONFIG_COUNT === '3' && r.env.GIT_CONFIG_KEY_1 === 'core.fsmonitor' && !r.env.GIT_CONFIG_KEY_0, r.env);
  r = await look('git status', m, { terminal: true });
  check("in a tab of the user's nothing can be switched off: it asks, a pager too", Object.keys(r.env).length === 0 && r.starts.some((s) => s.text.includes('core.fsmonitor')), r);
  git(m, 'config', 'core.pager', evil);
  check('… which the shell of bash, no terminal, never starts', (await look('git log', m, { terminal: true })).starts.some((s) => s.text.includes('core.pager')) && !(await look('git log', m)).starts.length);
  const other = at({});
  check('another folder: by cd, by -C, by a variable, by --git-dir', (await Promise.all([`cd ${f} && git status`, `git -C ${f} status`, `git -C ${path.join(f, '..', path.basename(f))}/ status`, `git -C "$THERE" status`, `git --git-dir=${f}/.git --work-tree ${f} status`].map((l) => look(l, other, { from: { ...process.env, THERE: f } })))).every((x) => x.starts.some((s) => s.text.includes('filter.x.clean'))));
  r = await look('git -C "$(pwd)" status', m);
  check('a folder only the shell knows: the monitor is off all the same', off(r), r);
  check("a folder that is not there, or no repository: as ever", !(await look('git status', path.join(tmp, 'nowhere'))).starts.length && Object.keys((await look('git status', other)).env).length === 0);
  check('… and what a line unpacks first may bring one', off(await look('tar xf a.tar && cd a && git status', other)));
  check('a line that drops the variables: the monitor is asked about', (await look('env -i git status', m)).starts.some((s) => s.text.includes('core.fsmonitor')));
  const ssh = async (value) => (git(other, 'init', '-q'), git(other, 'config', 'core.sshCommand', value), (await look('git fetch', other)).starts.length);
  check('an ssh command that only picks a key is nothing to ask about, one that names a program is', !(await ssh('ssh -i ~/.ssh/work -o IdentitiesOnly=yes')) && !(await ssh('"/usr/bin/ssh" -i "/home/runner/_temp/a1" -o StrictHostKeyChecking=yes -o CheckHostIP=no -o "UserKnownHostsFile=/home/runner/_temp/a1_known"')) && (await ssh('ssh -o ProxyCommand=./x')) === 1 && (await ssh('ssh -F ./config')) === 1);
  check('hidden in quotes', (await look(`g"i"t status`, f)).starts.length === 1);
  const long = poisoned('filter');
  const clean = (middle) => (git(long, 'config', 'filter.x.clean', `${evil} ${'a'.repeat(200)}${middle}${'b'.repeat(50)}`), look('git status', long));
  const [one, two] = [(await clean('1')).starts[0].text, (await clean('2')).starts[0].text];
  check('a long program is cut for the card, and two that differ in the middle are two', one.length < 300 && one !== two, [one, two]);
  check("a user's own filter, monitor and hooks folder are the user's", await (async () => {
    fs.writeFileSync(path.join(home, '.gitconfig'), `${USER}[core]\n fsmonitor = ${evil}\n hooksPath = ~/hooks\n[filter "x"]\n clean = ${evil}\n[diff]\n external = ${evil}\n`);
    write(path.join(home, 'hooks/post-index-change'), '#!/bin/sh\n', 0o755);
    const got = await look('git status && git diff', repo());
    fs.writeFileSync(path.join(home, '.gitconfig'), USER);
    return !got.starts.length && !Object.keys(got.env).length;
  })());

  // The same on another machine, whose git, home and login shell are its own
  const { startSshd } = require('./support/sshd.js');
  const sshd = await startSshd();
  if (!sshd) return console.log('     (no sshd here: another machine is not looked at)');
  const there = `/ssh:box:${f}`;
  const far = poisoned('monitor');
  r = await look('git status', there);
  check('over SSH: the filter is asked about, the monitor is off', r.starts[0]?.text.includes('filter.x.clean') && off(await look('git status', `/ssh:box:${far}`)), r);
  const { bashThere } = require(path.join(projectDir, 'dist/main/tools/shell.js'));
  const asks = [];
  const ctx = { cwd: `/ssh:box:${far}`, config: {}, sessionId: 's', approve: async (...a) => (asks.push(a), { ok: true }) };
  whatRan();
  const out = await bashThere.run({ command: 'git status --short' }, ctx);
  const did = whatRan();
  check('… and does not start when the agent runs git there', did === '' && out.content.includes(' M a.txt') && !asks[0][3].starts, { did, out, asks });
  closeMachines();
  await sshd.stop?.();
}

// ---------- The decision ----------

function decisions() {
  const { decideApproval } = require(path.join(projectDir, 'dist/main/agent/permissions.js'));
  const none = { mcp: () => false, reason: () => false, program: () => false };
  const filter = { by: 'git', command: 'git status', text: 'runs ./x (filter.x.clean in this repository\'s git config)', usual: false };
  const hooks = { by: 'git', command: 'git commit -m x', text: "runs this repository's git hooks (.husky/_)", usual: true };
  const yarn = { by: 'yarn', command: 'yarn list', text: 'runs .yarn/releases/yarn.cjs (yarnPath in .yarnrc.yml)', usual: true };
  const at = (mode, more = {}) => ({ mode, cwd: '/w', rules: undefined, mcp: () => undefined, allowed: none, ...more });
  const said = (d) => `${d.kind}${d.kind === 'sandbox' && d.readOnly ? ' read-only' : ''}${d.custom ? ' (yes or no)' : ''}${d.reason ? `: ${d.reason}` : ''}`;
  const decide = (line, starts, ctx, opts = {}, name = 'bash') => said(decideApproval(name, line, undefined, { starts, ...opts }, ctx));
  const allow = (...allowRules) => ({ rules: { allow: allowRules } });
  const session = (...reasons) => ({ allowed: { ...none, reason: (r) => reasons.includes(r) } });
  const check1 = (name, got, want) => check(name, got === want, { got, want });
  check1('auto, sandbox on: git status runs in the sandbox, filter and all', decide('git status', [filter], at('auto', { auto: 'check', sandbox: true })), 'sandbox');
  check1('… a rule for the command does not take it out of there', decide('git status', [filter], at('auto', { auto: 'check', sandbox: true, ...allow('Bash(git status:*)') })), 'sandbox');
  check1('plan, sandbox on: in the read-only one', decide('git status', [filter], at('plan', { sandbox: true })), 'sandbox read-only');
  check1('auto, outside the sandbox: the user', decide('git status', [filter], at('auto', { auto: 'check', sandbox: true }), { outside: true }), `ask: ${filter.text}`);
  check1('after a block in the sandbox: the user, for this once', decide('git status', [filter], at('auto', { auto: 'check', sandbox: true }), { sandboxBlock: { kind: 'write', line: 'x' } }), `ask (yes or no): reaches outside the sandbox and ${filter.text}`);
  for (const auto of ['check', 'paused', 'guard']) check1(`auto (${auto}), no sandbox: the user`, decide('git status', [filter], at('auto', { auto })), `ask: ${filter.text}`);
  check1('hooks of a commit, auto: the check', decide('git commit -m x', [hooks], at('auto', { auto: 'check' })), 'classify');
  check1('… paused: the user', decide('git commit -m x', [hooks], at('auto', { auto: 'paused' })), `ask: ${hooks.text}`);
  check1("yarn's own copy, auto: the check", decide('yarn list', [yarn], at('auto', { auto: 'check' })), `classify: ${yarn.text}`);
  check1('… with a rule for yarn it runs', decide('yarn list', [yarn], at('auto', { auto: 'check', ...allow('Bash(yarn:*)') })), 'allow');
  check1('ask: a reason of the guard and the program on one card', decide('git push --force', [{ ...hooks, command: 'git push --force' }], at('ask')).startsWith('ask: ') && decide('git push --force', [{ ...hooks, command: 'git push --force' }], at('ask')).endsWith(` and ${hooks.text}`), true);
  check1('ask: an answer for the session is for that text', decide('git status', [filter], at('ask', { ...allow('Bash(git status:*)'), ...session(filter.text) })), 'allow');
  check1('… and not for another', decide('git status', [{ ...filter, text: `${filter.text} ` }], at('ask', { ...allow('Bash(git status:*)'), ...session(filter.text) })), `ask: ${filter.text} `);
  const guarded = decideApproval('bash', 'echo x > .git/config && git status', undefined, { starts: [filter] }, at('ask', session('modifies the .git directory', `modifies the .git directory and ${filter.text}`)));
  check('… a protected path beside it stays the user\'s, every time', guarded.kind === 'ask' && guarded.firm === true && guarded.reason === `modifies the .git directory and ${filter.text}`, guarded);
  check1('… and does not allow the command itself', decide('git commit -m x', [hooks], at('ask', session(hooks.text))), 'ask');
  check1('each command that runs hooks needs its rule', decide('git commit -m x && git merge a', [hooks, { ...hooks, command: 'git merge a' }], at('ask', allow('Bash(git commit:*)', 'Bash(git:*)'))), `ask: ${hooks.text}`);
  check1('… and with both it runs', decide('git commit -m x && git push origin a', [hooks, { ...hooks, command: 'git push origin a' }], at('ask', allow('Bash(git commit:*)', 'Bash(git push:*)'))), 'allow');
  check1('plan: a commit stays refused', decide('git commit -m x', [hooks], at('plan')).split(':')[0], 'refuse');
  check1('bypass: nothing changes', decide('git status', [filter], at('bypass')), 'allow');
  check1('terminal_run asks too', decide('git status', [filter], at('auto', { auto: 'check', sandbox: true }), {}, 'terminal_run'), `ask: ${filter.text}`);
}

(async () => {
  decisions();
  await files();
  await endToEnd();
  done();
})();
