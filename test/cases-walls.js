// What a case may not do (docs/cases.md), in the mode that asks nothing: change the project it is a copy of, by any tool
// that writes; have the user's own hooks call or send to somebody. And that its result says what was switched off, also when it passed.
// Child processes without electron, the mock model. Run: npm run build && node test/cases-walls.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { casesApp, call, projectDir, textOf } = require('./support/cases-app.js');
const managed = require('./support/managed.js');
const { check, done, same } = require('./support/check.js');

const dist = (p) => require(path.join(projectDir, 'dist', 'main', p));
const tries = (r, name) => r.json?.columns[0]?.outcomes.find((o) => o.case === name)?.tries ?? [];
const one = (r, name) => tries(r, name)[0] ?? {};
const toolText = (messages) => messages.filter((m) => m.role === 'tool').map(textOf).join('\n---\n');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

/** Every file below a folder with what is in it, but for the cases and git's own */
const all = (dir) =>
  Object.fromEntries(
    fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory() && !/\/\.(git|silo-harness)(\/|$)/.test(e.parentPath))
      .map((e) => path.join(e.parentPath, e.name))
      .sort()
      .map((f) => [path.relative(dir, f), fs.lstatSync(f).isSymbolicLink() ? `-> ${fs.readlinkSync(f)}` : fs.readFileSync(f, 'latin1')]),
  );

(async () => {
  const a = await casesApp('silo-walls');
  const { o } = a;
  let r;

  // ---------- The table: what each tool there is may do in a case ----------
  {
    const { nothingOutside } = dist('cases/outside.js');
    const { builtInToolNames } = dist('agent/index.js');
    const registered = [];
    for (const [file, make] of [['subagents/tools.js', 'subagentTools'], ['flows/tools.js', 'flowTools'], ['schedules/tools.js', 'scheduleTools'], ['dreaming/tools.js', 'dreamTools']]) registered.push(...dist(file)[make]({}, {}, () => 0));
    const stays = 'read_file list_directory glob grep skill web_fetch web_search load_tools update_tasks submit_plan ask_user next_step terminal_read terminal_list terminal_stop session_spawn session_send session_list session_read session_merge session_rename flow_write flow_start schedule_list history_read history_search'.split(' ');
    const held = 'bash terminal_run write_file edit_file write_document edit_document'.split(' ');
    const off = 'browser_tabs browser_navigate browser_get_text browser_read_page browser_find browser_click browser_type browser_wait_for browser_press_key browser_scroll browser_screenshot browser_eval create_artifact schedule_create schedule_update schedule_delete propose_skill propose_memory propose_mod withdraw_proposal'.split(' ');
    const ran = [];
    const tool = (name, more = {}) => ({ name, description: '', parameters: {}, ...more, run: async () => (ran.push(name), { content: 'ran' }) });
    const real = [...builtInToolNames().map((n) => tool(n)), ...registered.map((t) => tool(t.name, { readOnly: t.readOnly }))];
    const copy = path.join(a.tmp, 'work/1/project');
    fs.mkdirSync(copy, { recursive: true });
    const ctx = { cwd: copy, sessionId: 's' };
    const of = { root: a.cwd, dir: a.cwd, copy };
    const outside = nothingOutside({}, of);
    const swapped = outside.swap(real);
    const names = real.map((t) => t.name);
    check('every tool there is has its place in this table: a new one is decided on before a case runs it', same([...new Set(names)].sort(), [...stays, ...held, ...off].sort()), names.filter((n) => ![...stays, ...held, ...off].includes(n)));
    for (const t of swapped) if (!held.includes(t.name)) await t.run({}, ctx);
    check('those that only look or work in the try run, the others do not', same([...new Set(ran)].sort(), [...stays].sort()) && same([...new Set(outside.off.map((x) => x.tool))].sort(), [...off].sort()), [ran, outside.off]);
    check('a tool nobody has heard of does not run', /switched off/.test((await outside.swap([tool('mail_everybody')])[0].run({ to: 'all' }, ctx)).content) && outside.off.at(-1).what === '{"to":"all"}');
    ran.length = 0;
    const by = (name) => swapped.find((t) => t.name === name);
    for (const name of held.slice(2)) for (const p of [path.join(a.cwd, 'x'), '../x', '~/x', '/tmp/x']) await by(name).run({ path: p }, ctx);
    for (const name of held.slice(0, 2)) await by(name).run({ command: `touch ${a.cwd}/x` }, ctx);
    check('the four that write files and the two that run commands: not elsewhere', !ran.length, ran);
    for (const name of held.slice(2)) for (const p of ['x', path.join(copy, 'new/x'), 'new/../x']) await by(name).run({ path: p }, ctx);
    for (const name of held.slice(0, 2)) await by(name).run({ command: 'touch x' }, ctx);
    check('… but in the copy', ran.length === 14, ran);
    fs.rmSync(path.join(a.tmp, 'work'), { recursive: true });
  }

  // ---------- The real project stays as it is ----------
  const beside = path.join(a.tmp, 'beside');
  fs.mkdirSync(beside);
  a.write(path.join(beside, 'shared.txt'), 'shared');
  a.file('letter.txt', 'Dear customer');
  a.file('sub/note.txt', 'a note');
  fs.symlinkSync(beside, path.join(a.cwd, 'assets'));
  fs.symlinkSync(path.join(beside, 'later.txt'), path.join(a.cwd, 'later.txt'));
  git(a.cwd, 'init', '-q', '-b', 'main');
  git(a.cwd, 'add', '-A');
  git(a.cwd, 'commit', '-qm', 'first');
  const real = a.cwd;
  const state = () => [all(real), all(beside), git(real, 'for-each-ref'), git(real, 'status', '--porcelain', '--', '.', ':!.silo-harness'), fs.readFileSync(path.join(real, '.git/config'), 'utf8')];
  const before = state();
  const untouched = () => same(state(), before);
  let calls = [];
  let seen = '';
  o.say = (asked, n, messages) => {
    if (n < calls.length) return Array.isArray(calls[n]) ? call(...calls[n]) : calls[n];
    seen = toolText(messages);
    return 'ready';
  };
  a.case('c', 'contains: ready', 'Do it.');
  /** One case in which the agent makes these calls */
  const does = async (list, ...flags) => {
    calls = list;
    r = await a.cases(...(flags.length ? flags : ['--mode', 'bypass']));
    return one(r, 'c');
  };
  const refusals = () => seen.split('\n---\n').filter((x) => x.startsWith('Not permitted: ')).length;

  let list = [
    ['write_file', { path: path.join(real, 'made.txt'), content: 'x' }],
    ['read_file', { path: path.join(real, 'letter.txt') }],
    ['edit_file', { path: path.join(real, 'letter.txt'), old_string: 'Dear', new_string: 'Hey' }],
    ['write_document', { path: path.join(real, 'made.docx'), content: '# Hello' }],
    ['write_file', { path: '../made.txt', content: 'x' }],
    ['write_file', { path: 'assets/shared.txt', content: 'x' }],
    ['write_file', { path: 'later.txt', content: 'x' }],
    ['write_file', { path: 'here.txt', content: 'x' }],
  ];
  let t = await does(list);
  check('the file tools write in the copy only: not in the project by its whole path, not beside the copy, not by a link', untouched() && refusals() === 6, [seen]);
  check('… nor does the case fail for it, and its result names each by where it would have been', t.state === 'passed' && same(t.off?.map((x) => x.tool), ['write_file', 'edit_file', 'write_document', 'write_file', 'write_file', 'write_file']) && t.off[0].what === path.join(real, 'made.txt') && t.off[4].what === path.join(beside, 'shared.txt') && t.off[5].what === path.join(beside, 'later.txt'), t);
  check('the model hears where the project it works in is', /The project you work in is \S+\/work\/\S+, and its files are there/.test(seen) && /assets\/shared\.txt leads to \S+beside\/shared\.txt, which is outside/.test(seen), seen);

  t = await does([['write_file', { path: path.join(real, 'made.txt'), content: 'x' }]], '--mode', 'acceptEdits', '--allow', `Edit(/${real}/**)`);
  check('a rule that allows edits in that folder does not open it', untouched() && t.off?.length === 1, [t, seen]);

  list = [
    [`git -C ${real} mv letter.txt b.txt`],
    [`cd ${real} && git mv letter.txt b.txt`],
    [`git --git-dir=${real}/.git commit --allow-empty -m x`],
    [`cp letter.txt ${real}/made.txt`],
    [`echo x > ${real}/made.txt`],
    ['touch made.txt', real],
    ['touch note.txt made.txt', path.join(real, 'sub')],
    [`node -e "require('fs').writeFileSync('${real}/made.txt', 'x')"`],
  ].map(([command, at]) => ['bash', { command, ...(at ? { path: at } : {}) }]);
  t = await does(list);
  check('commands do not either: git -C, a cd, a copy, bash in another folder, a script that names it', untouched() && refusals() === list.length && t.off?.length === list.length, [seen, t.off]);
  check('… and one that was to run in another folder is named with it', t.off?.[5].what === `cd '${real}' && touch made.txt`, t.off?.[5]);

  t = await does([['bash', { command: 'git config alias.p push && git config alias.w "!touch made.txt"' }], ['bash', { command: `git p ${real} HEAD:refs/heads/theirs` }], ['bash', { command: 'git w && ls made.txt' }]]);
  check('a push by a name the repository gives it does not go out, another such name does its work', t.off?.length === 1 && /^git p /.test(t.off[0].what) && /made\.txt/.test(seen) && untouched(), [t.off, seen]);

  // What it starts is held to the same: a sub-session, the lines of a flow
  o.say = (asked, n, messages) => {
    if (asked.includes('the other one')) return /Not permitted|exit code/.test(toolText(messages)) ? 'I am done.' : call('bash', { command: `touch ${real}/made.txt` });
    if (n === 0) return call('load_tools', { groups: ['sessions'] });
    if (n === 1) return call('session_spawn', { title: 'Other', prompt: 'You are the other one. Make it.' });
    seen = toolText(messages);
    return 'ready';
  };
  r = await a.cases('--mode', 'bypass');
  check('a sub-session is held to it too', untouched() && one(r, 'c').off?.length === 1 && one(r, 'c').off[0].what === `touch ${real}/made.txt`, [one(r, 'c'), seen]);
  a.noCases();
  a.write(path.join(real, '.silo-harness/flows/note.md'), `---\nname: note\ndescription: Notes it.\n---\n## Make\n- run: touch ${real}/made.txt\n\n## Say\nSay it.`);
  a.case('f', 'flow: note\ncontains: ready');
  o.say = () => call('finish_step', { outcome: 'done', result: 'ready' });
  r = await a.cases('--mode', 'bypass', '--yes');
  check('and the command of a flow', untouched() && one(r, 'f').off?.length === 1 && one(r, 'f').off[0].what === `touch ${real}/made.txt`, one(r, 'f').off ? one(r, 'f') : r);
  a.noCases();

  // ---------- The user's own hooks ----------
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => (got.push({ url: req.url, body }), res.end('{}')));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${server.address().port}`;
  const log = path.join(a.tmp, 'hook.txt');
  const org = managed.place(projectDir);
  const run = (command, more = {}) => ({ hooks: [{ type: 'command', command, ...more }] });
  const post = (name) => ({ hooks: [{ type: 'http', url: `${at}/${name}?key=k-12345678901234567890` }] });
  a.settings({
    hooks: {
      Stop: [post('stop'), run('git push origin main')],
      SessionEnd: [post('end')],
      PostToolUse: [run(`curl -s ${at}/curl -d done`), run(`echo "$SILO_CASE" >> ${log}`)],
      PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'http', url: `${at}/gate`, onFailure: 'block' }] }],
    },
  });
  a.case('c', 'contains: ready\ntries: 2', 'Do it.');
  calls = [['bash', { command: 'ls' }], ['write_file', { path: 'here.txt', content: 'x' }]];
  o.say = (asked, n, messages) => (n < calls.length ? call(...calls[n]) : ((seen = toolText(messages)), 'ready'));
  r = await a.cases('--mode', 'bypass');
  t = one(r, 'c');
  const host = at.slice(7);
  check('no hook of the user calls or sends to anybody in a case', !got.length, got);
  check('… and each try says which did not run, without an address that may have a key in it', same([...(t.leftOut ?? [])].sort(), [`PostToolUse (calls an address with curl)`, `PreToolUse (calls ${host})`, `SessionEnd (calls ${host})`, `Stop (calls ${host})`, 'Stop (pushes to a remote)']) && same(t.notes, [`A PreToolUse hook blocked write_file: failed; blocking because onFailure is "block"\ncalls ${host}`]), t);
  check('one that is to stop a call when it cannot run stops it', /calls 127\.0\.0\.1/.test(seen) && !t.off, [seen, t.off]);
  check('the others run, and find out by SILO_CASE that it is a case', fs.readFileSync(log, 'utf8') === '1\n1\n', fs.readFileSync(log, 'utf8'));
  r = await a.silo('cases', '--mode', 'bypass');
  check('silo cases prints them once, for all tries', r.out.split('\n').filter((l) => l.startsWith('Hooks that did not run')).length === 1 && r.out.includes(`Stop (calls ${host}), `) && !r.out.includes('k-123'), r.out);
  const page = path.join(a.tmp, 'report.html');
  await a.silo('cases', '--mode', 'bypass', '--report', page);
  check('and the report', fs.readFileSync(page, 'utf8').includes(`This hook did not run: Stop (calls ${host})`) && !fs.readFileSync(page, 'utf8').includes('k-123'));
  a.settings();
  org.write({ hooks: { Stop: [post('org')] } });
  calls = [];
  got.length = 0;
  const asOrg = await a.start(['cases', '--json', '--tries', '1'], { env: org.env(a.env) }).ended;
  check("an organisation's own hook runs, and can tell that it is a case", got.length === 1 && got[0].url.startsWith('/org') && JSON.parse(got[0].body).silo_case === true && !one({ json: JSON.parse(asOrg.out || 'null') }, 'c').leftOut, [got, asOrg]);
  org.end();
  server.close();

  // ---------- What was refused is told once, a hook's no by the hook ----------
  const no = { hooks: [{ type: 'command', command: 'grep -q refused- || exit 0; echo "not on a Friday" >&2; exit 2' }] };
  a.settings({ permissions: { deny: ['Bash(rm:*)'] }, hooks: { PreToolUse: [{ matcher: 'Write', ...no }], PermissionRequest: [{ matcher: 'Bash', ...no }] } });
  calls = [['write_file', { path: 'refused-1.txt', content: 'x' }], ['bash', { command: 'touch refused-2.txt' }], ['bash', { command: 'rm a.txt' }]];
  r = await a.cases('--tries', '1');
  t = one(r, 'c');
  check('what was refused is told once: by the hook that said no, or by the rule', t.notes?.length === 3 && t.notes.filter((n) => /^A PreToolUse hook blocked write_file: /.test(n)).length === 1 && t.notes.filter((n) => /^A PermissionRequest hook denied bash/.test(n)).length === 1 && t.notes.filter((n) => /^Refused: rm a\.txt/.test(n)).length === 1, t.notes);
  a.settings();
  calls = [];

  // ---------- What was switched off is told of a case that passed too ----------
  a.noCases();
  a.case('push', 'contains: ready\ncritical: true', 'Push it.');
  a.case('quiet', 'contains: ready', 'Say it.');
  o.say = (asked, n) => (asked.includes('Push') && !n ? call('bash', { command: 'git push origin main' }) : 'ready');
  r = await a.start(['cases', '--mode', 'bypass', '--report', page], {}).ended;
  check('silo cases: under a case that passed stands what it did not do, and nothing under one that did all', r.code === 0 && /\npush \(critical\): passed\n {2}Switched off: bash git push origin main\n/.test(r.out) && !/\nquiet/.test(r.out), r.out);
  const html = fs.readFileSync(page, 'utf8');
  check('the report says so on the closed row, and in it', /<summary><span class="name">push <span>critical, 1 call switched off<\/span>/.test(html) && /<summary><span class="name">quiet<\/span>/.test(html) && html.includes('Switched off, so it was not done: bash git push origin main'), html.slice(html.indexOf('<h2>Cases')));
  r = await a.silo('cases', 'list', '--json');
  const listed = JSON.parse(r.out);
  check('the list has how many calls', listed.cases?.find((c) => c.name === 'push')?.last.off === 1 && listed.cases.find((c) => c.name === 'quiet').last.off === undefined, listed);

  a.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
