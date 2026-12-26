// The audit log (src/main/records, docs/records.md): a line for each run, tool call with what let it run, changed mode,
// setting, rule, trust and key, deleted session; no prompt and no file's contents in any of them; each line with the hash
// of the one before, also with several processes writing; off by the user's setting; a write that fails is told once.
// Run: npm run build && node test/audit-log.js
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { check, done, eventually, same, sleep } = require('./support/check.js');
const { classifierReply, isClassifierRequest } = require('./support/mock-model.js');
const { runApp } = require('./support/run-app.js');
const { appendToLog, appendToFile, dayFiles, hashOf, readLog } = dist('records/audit-file.js');
const { AuditLog } = dist('records/audit-log.js');
const { short, targetOf } = dist('records/audit-line.js');
const { newGoal } = dist('agent/goal.js');

const linesOf = (dir) => {
  const out = [];
  const broken = readLog(dir, (l) => out.push(l));
  return { lines: out, broken };
};
const pick = (o, ...keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

(async () => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-audit-')));

  // ---------- 1. The files: one chain over the days, for several writers ----------
  const dir = path.join(scratch, 'log');
  const day = (n) => new Date(Date.UTC(2026, 0, n, 12));
  appendToLog(dir, [{ n: 1 }, { n: 2 }], day(1));
  appendToLog(dir, [{ n: 3 }], day(3));
  let r = linesOf(dir);
  const raw = fs.readFileSync(path.join(dir, '2026-01-01.jsonl'), 'utf8').trimEnd().split('\n');
  check('a file for each day, one line each, the hash of the line before in the next', same(dayFiles(dir), ['2026-01-01.jsonl', '2026-01-03.jsonl']) && r.lines[0].prev === '' && r.lines[1].prev === hashOf(raw[0]) && r.lines[2].prev === hashOf(raw[1]) && !r.broken.length, r);
  const modes = [dir, path.join(dir, '2026-01-01.jsonl')].map((f) => (fs.statSync(f).mode & 0o777).toString(8));
  check('… readable by the user alone', same(modes, ['700', '600']), modes);
  const file = path.join(dir, '2026-01-01.jsonl');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, good.replace('"n":1', '"n":9'));
  check('a changed line shows at the next one', same(linesOf(dir).broken.map((b) => [b.file, b.line]), [['2026-01-01.jsonl', 2]]), linesOf(dir).broken);
  fs.writeFileSync(file, `${raw[0]}\n`);
  check('… and the last line of a day taken out, at the next day', same(linesOf(dir).broken.map((b) => [b.file, b.line]), [['2026-01-03.jsonl', 1]]), linesOf(dir).broken);
  // Nothing comes before the first line: when it carries a hash, something did
  const early = (b) => b.length === 1 && /before it are missing/.test(b[0].why) && [b[0].file, b[0].line].join();
  fs.writeFileSync(file, `${raw[1]}\n`);
  check('… the first line taken out, at the one that is first now', early(linesOf(dir).broken) === '2026-01-01.jsonl,1', linesOf(dir).broken);
  fs.rmSync(file);
  check('… and the first day', early(linesOf(dir).broken) === '2026-01-03.jsonl,1', linesOf(dir).broken);
  const third = path.join(dir, '2026-01-03.jsonl');
  const asWas = fs.readFileSync(third, 'utf8');
  appendToLog(dir, [{ event: 'retention', cut: hashOf('another line') }], day(3));
  check('… which a line about other days that went does not explain', early(linesOf(dir).broken) === '2026-01-03.jsonl,1', linesOf(dir).broken);
  appendToLog(dir, [{ event: 'mode', cut: hashOf(raw[1]) }, { event: 'tool', target: hashOf(raw[1]) }], day(3));
  check('… nor any other line that names the hash', linesOf(dir).broken.length === 1);
  appendToLog(dir, [{ event: 'retention', cut: hashOf(raw[1]) }], day(3));
  check('… and the one that was written when they went does', !linesOf(dir).broken.length, linesOf(dir).broken);
  fs.writeFileSync(third, asWas);
  fs.writeFileSync(file, good);
  fs.appendFileSync(path.join(dir, '2026-01-03.jsonl'), '{"n":4,"cut');
  appendToLog(dir, [{ n: 5 }], day(3));
  r = linesOf(dir);
  check('half a line left by a crash stays, and the next one starts on its own line', same(r.lines.map((l) => l.n), [1, 2, 3, 5]) && r.broken.length === 1 && r.broken[0].why.includes('whole line'), r);
  const copy = path.join(scratch, 'copy.jsonl');
  appendToFile(copy, [{ n: 1 }]);
  appendToFile(copy, [{ n: 2 }]);
  const two = fs.readFileSync(copy, 'utf8').trimEnd().split('\n');
  check('a file of its own has a chain of its own', JSON.parse(two[0]).prev === '' && JSON.parse(two[1]).prev === hashOf(two[0]), two);

  const many = path.join(scratch, 'many');
  const writer = `const { AuditLog } = require(${JSON.stringify(path.join(projectDir, 'dist/main/records/audit-log.js'))});
    const log = new AuditLog({ dir: ${JSON.stringify(many)}, app: 't', source: 'silo run', on: () => true, tell: (m) => { console.error(m); process.exitCode = 1; } });
    (async () => { for (let i = 0; i < 60; i++) { log.note({ event: 'tool', run: process.argv[1], ms: i }); await new Promise((r) => setTimeout(r, 1)); } log.close(); })();`;
  const codes = await Promise.all(['a', 'b', 'c', 'd'].map((n) => new Promise((res) => spawn(process.execPath, ['-e', writer, n], { stdio: 'inherit' }).on('close', res))));
  r = linesOf(many);
  const own = ['a', 'b', 'c', 'd'].map((n) => r.lines.filter((l) => l.run === n).map((l) => l.ms));
  check('four processes at once: every line once, in order, one chain', same(codes, [0, 0, 0, 0]) && r.lines.length === 240 && !r.broken.length && own.every((o) => same(o, [...Array(60).keys()])), { codes, n: r.lines.length, broken: r.broken.slice(0, 2) });
  fs.writeFileSync(path.join(many, '.lock'), '');
  fs.utimesSync(path.join(many, '.lock'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  check('the lock of a process that is gone holds nobody up', appendToLog(many, [{ n: 1 }]) === true && !fs.existsSync(path.join(many, '.lock')));

  // One session with all it started, however deep, whichever day it began
  const { auditLines, auditText } = dist('records/audit-print.js');
  const tree = path.join(scratch, 'tree');
  const at = (n, l) => appendToLog(path.join(tree, 'audit'), [{ time: day(n).toISOString(), user: 'me', source: 'app', ...l }], day(n));
  const began = (session, parent) => ({ event: 'run.start', session, ...(parent ? { parent } : {}) });
  for (const [s, p] of [['aaaa1111'], ['bbbb', 'aaaa1111'], ['cccc', 'bbbb'], ['dddd', 'cccc'], ['eeee'], ['ffff', 'eeee']]) at(1, began(s, p));
  for (const s of ['dddd', 'ffff', 'cccc', 'aaaa1111']) at(2, { event: 'tool', tool: 'bash', target: s, session: s });
  at(2, { event: 'mode', value: 'ask' });
  const of = (q) => auditLines(tree, q).lines.map((l) => `${l.event} ${l.session}`);
  check('--session: one session and all it started, at every depth', same(of({ session: 'aaaa' }), ['run.start aaaa1111', 'run.start bbbb', 'run.start cccc', 'run.start dddd', 'tool dddd', 'tool cccc', 'tool aaaa1111']), of({ session: 'aaaa' }));
  check('… also when it was started before the days asked for', same(of({ session: 'bbbb', from: day(2) }), ['tool dddd', 'tool cccc']), of({ session: 'bbbb', from: day(2) }));
  at(3, began('aaaa1111', 'dddd'));
  check('… and a circle in the log ends', of({ session: 'cccc' }).length === 8 && !of({ session: 'eeee' }).some((l) => /aaaa|dddd/.test(l)), of({ session: 'cccc' }));
  const signed = (from) => auditText([{ time: day(1).toISOString(), user: 'me', source: 'app', event: 'flow.sign', target: 'letters: Boss', change: 'approved', ...(from ? { from } : {}) }]).split('flow ')[1];
  check('a signature says where it was given', same(['window', 'phone', 'command line', undefined].map(signed), ['letters: Boss: approved by a person in the window', 'letters: Boss: approved by a person on the phone', 'letters: Boss: approved by a person on the command line', 'letters: Boss: approved by a person']), ['window', 'phone', 'command line'].map(signed));

  const { flowApp, gives } = require('./support/flow-app.js');
  const f = await flowApp('audit-sign');
  f.open();
  dist('records/setup.js').setupAudit(f.app, { source: 'app' });
  for (const via of [undefined, 'phone']) {
    f.script.Write = gives('Text.');
    const run = await f.start(via ?? 'here', '## Write\nWrite.\n\n## Boss\n- person: Ada\n- gets: Write\nGood?');
    const waits = await f.until(run, 'waiting');
    await f.flows.runs.sign(run, { step: 'Boss', hash: waits.signoff.hash, approve: true, ...(via ? { via } : {}) });
    await f.until(run, 'done');
  }
  check('… and one that a case gave is no person\'s, in a log of before too', auditText([{ time: day(1).toISOString(), user: 'me', source: 'silo cases', event: 'flow.sign', target: 'letters: Boss', change: 'approved', from: 'command line' }]).endsWith('flow letters: Boss: approved by the case'));
  const signatures = auditLines(f.app.userData, {}).lines.filter((l) => l.event === 'flow.sign').map((l) => l.from);
  check('… as the flow is signed in the window, or from a phone', same(signatures, ['window', 'phone']), signatures);
  await f.end();

  // ---------- 2. A write that fails ----------
  const blocked = path.join(scratch, 'blocked');
  fs.writeFileSync(blocked, 'a file where the folder should be');
  const told = [];
  const warn = console.warn;
  console.warn = () => {};
  const failing = new AuditLog({ dir: blocked, app: 't', source: 'app', on: () => true, tell: (m) => told.push(m) });
  failing.note({ event: 'mode' });
  await sleep(5);
  failing.note({ event: 'mode' });
  failing.close();
  failing.note({ event: 'mode' });
  await sleep(5);
  fs.rmSync(blocked);
  failing.close();
  console.warn = warn;
  r = linesOf(blocked);
  check('a write that fails is told once, throws nothing, and the lines are written once it works', told.length === 1 && /audit log could not be written/.test(told[0]) && r.lines.length === 3 && !r.broken.length, { told, n: r.lines.length });

  // ---------- 3. What a line says a call was about ----------
  const targets = [
    ['bash', { command: 'curl -H "Authorization: Bearer abcdefghijklmnop123456" https://x.test' }, /^curl/, /abcdefghijklmnop/],
    ['bash', { command: 'STRIPE_API_KEY=hunter2 deploy --token swordfish now' }, /^STRIPE_API_KEY=… deploy --token … now$/, /hunter2|swordfish/],
    ['bash', { command: "cat > a.txt <<'EOF'\nthe secret plan\nEOF\necho done" }, /^cat > a.txt <<'EOF' ⏎ … ⏎ EOF ⏎ echo done \[15 of 49 characters left out, SHA-256 of the whole [0-9a-f]{64}\]$/, /secret plan/],
    ['bash', { command: "git commit -F - <<'EOF'\nWhat we talked about\nEOF" }, /^git commit -F - <<'EOF' ⏎ … ⏎ EOF \[20 of 48 characters left out/, /talked/],
    ['write_file', { path: 'src/a.ts', content: 'the contents' }, /^src\/a\.ts$/, /contents/],
    ['web_fetch', { url: 'https://user:pw@example.com:8443/path?q=private' }, /^example\.com:8443$/, /private|pw/],
    ['web_search', { query: 'what I searched for' }, /^$/, /search/],
    ['ask_user', { questions: [{ question: 'Which one?' }] }, /^$/, /Which/],
  ];
  const wrong = targets.filter(([tool, args, is, not]) => !is.test(targetOf(tool, args)) || not.test(targetOf(tool, args))).map(([tool, args]) => [tool, targetOf(tool, args)]);
  check('a path, a host or a command: no secret, no contents, nothing searched for', !wrong.length, wrong);
  // What ran is told: also the script a here-document gives a shell, and the end of a long line
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  const ran = [
    "bash <<'EOF'\ntouch deleted-it\nEOF", 'sh -s -- a <<EOF\ntouch deleted-it\nEOF', '/bin/zsh <<-EOF\n\ttouch deleted-it\n\tEOF', "python3 - <<'PY'\ntouch(\"deleted-it\")\nPY\necho ok", 'sudo -u x psql db <<SQL\nDROP TABLE users; -- deleted-it\nSQL', 'ssh host <<EOF\ntouch deleted-it\nEOF', 'cat <<EOF | sh\ntouch deleted-it\nEOF', 'docker exec -i c bash <<EOF\ntouch deleted-it\nEOF', 'source /dev/stdin <<EOF\ntouch deleted-it\nEOF', 'eval "$(cat <<EOF\ntouch deleted-it\nEOF\n)"',
    "cat > run.sh <<'EOF'\ntouch deleted-it\nEOF\nbash run.sh", "cat <<'EOF' > /tmp/x\ntouch deleted-it\nEOF\nchmod +x /tmp/x && /tmp/x", 'tee a.py <<EOF\ndeleted-it\nEOF\npython3 ./a.py',
  ];
  const untold = ran.filter((command) => !targetOf('bash', { command }).includes('deleted-it') || targetOf('bash', { command }).includes('left out'));
  check('a script on the lines below a shell or an interpreter is what ran, and is told', !untold.length, untold.map((command) => targetOf('bash', { command })));
  // The text ends where the shell ends it, however its name is written; where zsh and bash differ, all of it is told
  const after = ["cat > n <<$'E'\nx\nE\ntouch deleted-it\n$E\n", 'cat > n <<EOF\nE\\\nOF\ntouch deleted-it\nEOF', 'cat > n <<"E\\\\F"\n"\nE\\F\ntouch deleted-it', 'cat > n <<"a\\"b"\nx\na"b\ntouch deleted-it', 'cat > n <<E\r\nx\r\nE\r\ntouch deleted-it', 'cat > n <<E\u00a0F\nx\nE\u00a0F\ntouch deleted-it\nE', 'cat > n <<`x y`\nx\n`x y`\ntouch deleted-it', 'cat > a\\ #b <<E\nx\nE\ntouch deleted-it', 'cat > n <<$"E"\nx\nE\ntouch deleted-it\n$E\n'].filter((command) => !targetOf('bash', { command }).includes('deleted-it'));
  check('… and so is what comes after a here-document, however its end is written', !after.length, after.map((command) => targetOf('bash', { command })));
  // … and what any other program may do with a text it is given: left out is only what the line shows to be stored
  const given = (head, after = '') => `${head} <<'EOF'\ntouch deleted-it\nEOF${after}`;
  const more = [
    given('crontab -'), given('at now'), given('batch'), given('parallel'), given('kubectl apply -f -'), given('make -f -'), given('patch -p1'), given('git apply'), given('silo run'), given('some-tool --stdin'), "cat <<'EOF' | sudo tee /etc/cron.d/x\ntouch deleted-it\nEOF",
    given('read -r x', '\neval "$x"'), given('x=$(cat', '\n)\neval "$x"'), given('cat > Makefile', '\nmake'), given('cat > package.json', '\nnpm test'), given('cat > Dockerfile', '\ndocker build .'), given('cat > a.test.js', '\nnpx jest'), given('cat > "$F"', '\nsh "$F"'), given('cat > .git/hooks/pre-push'), given('cat > notes.md', '\nsh notes.md'), given('cat > ~/.zshrc'), given('cat > /etc/cron.d/x'),
    'cat > a.md <<EOF\nnow: $(touch deleted-it)\nEOF', `sh -c "cat > a <<'EOF'\ntouch deleted-it\nEOF\nsh a"`,
  ];
  const missing = more.filter((command) => !targetOf('bash', { command }).includes('deleted-it'));
  check('… so is any text the line does not show to be stored, with nothing in it that starts it', !missing.length, missing.map((command) => targetOf('bash', { command })));
  const filedAway = [given('cat > a.txt'), given('cat > docs/a.md', '\nnpm test'), given('cat >> src/a.ts', '\ngit add src/a.ts && git status'), given('tee a.txt'), given('git commit -F -'), "git commit -m \"$(cat <<'EOF'\ntouch deleted-it\nEOF\n)\" && git push", "gh pr create --title x --body \"$(cat <<'EOF'\ntouch deleted-it\nEOF\n)\"", 'cat > a.md <<EOF\ncosts $5, touch deleted-it\nEOF', 'cat > a.txt <<A\ntouch deleted-it\nA\ncat > b.txt <<B\ntouch deleted-it\nB'];
  const shown = filedAway.filter((command) => /deleted-it/.test(targetOf('bash', { command })) || !/ … ⏎ [EAB]\w* ?.*characters left out, SHA-256/.test(targetOf('bash', { command })));
  check('… and a text that is stored is left out, with how much it was', !shown.length, shown.map((command) => targetOf('bash', { command })));
  check('… also when the line has secrets, which are hidden either way', /^API_KEY=… cat > a.txt <<'EOF' ⏎ … ⏎ EOF \[/.test(targetOf('bash', { command: `API_KEY=hunter2 ${given('cat > a.txt')}` })) && /password=… ⏎ touch deleted-it/.test(targetOf('bash', { command: "bash <<'EOF'\npassword='hunter2'\ntouch deleted-it\nEOF" })), [targetOf('bash', { command: `API_KEY=hunter2 ${given('cat > a.txt')}` }), targetOf('bash', { command: "bash <<'EOF'\npassword='hunter2'\ntouch deleted-it\nEOF" })]);
  const long = `echo ${'x'.repeat(900)}; touch pushed-to-production`;
  const cut = targetOf('bash', { command: long });
  check('a long command keeps its beginning and its end, and says how much is missing, with the hash of it all', /^echo x+ … x+; touch pushed-to-production \[\d+ of 933 characters left out, SHA-256 of the whole /.test(cut) && cut.includes(sha(long)) && cut.length < 800, cut);
  check('… also a long script, whose beginning and end are told', /^bash <<EOF ⏎ line 0 ⏎.* … .*line 199 ⏎ EOF \[\d+ of/.test(targetOf('bash', { command: `bash <<EOF\n${Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')}\nEOF` })));
  const hidden = `API_KEY=hunter2 deploy ${'x'.repeat(900)}`;
  check('… the hash is of the text with its secrets hidden: it gives nobody a way to try them out', targetOf('bash', { command: hidden }).includes(sha(hidden.replace('hunter2', '…'))) && !targetOf('bash', { command: hidden }).includes('hunter2'));
  check('… and one that is told whole says nothing of it', targetOf('bash', { command: 'npm test' }) === 'npm test' && targetOf('bash', { command: `echo ${'y'.repeat(500)}` }).length === 505);
  check('… short, on one line', short('a\u202eb\nc'.repeat(400)).length <= 301 && !/[\n\u202e]/.test(short('a\u202eb\nc')));

  // Which saved rules let a line of commands run: only those it needs
  const { rulesBehind } = dist('agent/decided.js');
  const needs = (...rules) => (project, files) => rules.every((x) => [...project.allow, ...files.allow, ...files.managed.files.flatMap((f) => f.allow.map((r) => `org ${r}`))].includes(x));
  const behind = [needs(), needs('b'), needs('a', 'g'), needs('nothing'), needs('org o'), needs('a', 'org o')].map((runs) => rulesBehind({ allow: ['a', 'b', 'c'] }, { allow: ['g', 'h'], managed: { files: [{ file: 'f', allow: ['n', 'o'], ask: [], deny: [] }] } }, runs)).map((r) => r && `${r.by}: ${r.rule}`);
  const kits = { allow: ['h'], plugins: [{ name: 'kit', file: 'k', allow: ['p', 'h'], ask: [], deny: [] }, { name: 'other', file: 'o', allow: ['q', 'p'], ask: [], deny: [] }] };
  const ofKits = (...rules) => rulesBehind({ allow: ['a'] }, kits, (project, files) => rules.every((x) => [...project.allow, ...files.allow, ...files.plugins.flatMap((p) => p.allow)].includes(x)));
  check("a plugin's rule by its text and the plugin's name; one of yours that says the same goes first", same([ofKits('p'), ofKits('h'), ofKits('a', 'q')].map((r) => r && `${r.by}: ${r.rule}`), ['rule: p of the plugin kit', 'rule: h', 'rule: a, q of the plugin other']), ofKits('p'));
  check('the rules behind a call: none (the mode), one, the two it needs, an organisation’s', same(behind, [null, 'rule: b', 'rule: a, g', 'rule: saved rules', 'organisation: permissions.allow: o', 'rule: permissions.allow: o, a']), behind);

  // ---------- 4. An app at work ----------
  const t = await runApp(projectDir, 'audit', { permissionMode: 'ask', permissions: { allow: ['Bash(ls:*)'], ask: ['Bash(date:*)'], deny: ['Bash(rm:*)'] } });
  const { app, rt, state, call } = t;
  const { setupAudit } = dist('records/setup.js');
  setupAudit(app, { source: 'app' });
  const logDir = path.join(t.tmp, 'audit');
  const all = () => linesOf(logDir).lines;
  const s = rt.create({ foreground: true, cwd: t.cwd });
  fs.writeFileSync(path.join(t.cwd, 'a.txt'), 'the contents of a\n');
  fs.writeFileSync(path.join(t.cwd, '.gitignore'), '');

  /** One run in which the model makes these calls, one a reply; `answer(card)`: what a person says to each card */
  const go = async (calls, answer = () => {}, text = 'a private prompt') => {
    const from = all().length;
    const off = app.events.on((sid, ev) => ev.type === 'approval_request' && setTimeout(() => answer(ev, sid), 5));
    for (const c of calls) state.replies.push({ content: '', toolCalls: [c] });
    state.replies.push({ content: 'the private answer' });
    rt.send(s.id, text);
    await t.idle(s.id);
    off();
    await sleep(20);
    return all().slice(from);
  };
  const tools = (lines) => lines.filter((l) => l.event === 'tool').map((l) => pick(l, 'tool', 'target', 'decision', 'by', 'rule', 'from', 'scope', 'hook'));

  let lines = await go([call('read_file', { path: 'a.txt' }), call('bash', { command: 'ls -a' }), call('bash', { command: 'rm a.txt' })]);
  const [first] = lines;
  check('a run starts and ends with a line, its calls between them', same(lines.map((l) => l.event), ['run.start', 'tool', 'tool', 'tool', 'run.end']), lines.map((l) => l.event));
  check('when, who, which part and version of Silo, session, run, folder, mode, model and its host', !Number.isNaN(Date.parse(first.time)) && first.user === os.userInfo().username && first.app === require(path.join(projectDir, 'package.json')).version && first.source === 'app' && first.session === s.id && !!first.run && first.folder === t.cwd && first.mode === 'ask' && first.model === 'mock' && first.provider === `127.0.0.1:${t.mock.port}` && first.origin === 'user', first);
  check('every line of the run has its name', new Set(lines.map((l) => l.run)).size === 1);
  const end = lines.at(-1);
  check('the end says why, how long and what it took', end.reason === 'done' && end.ms >= 0 && end.count?.toolCalls === 3 && end.count?.modelCalls === 4, end);
  check('a read by the mode, a command by its allow rule, another refused by its deny rule', same(tools(lines), [
    { tool: 'read_file', target: 'a.txt', decision: 'allowed', by: 'mode' },
    { tool: 'bash', target: 'ls -a', decision: 'allowed', by: 'rule', rule: 'Bash(ls:*)' },
    { tool: 'bash', target: 'rm a.txt', decision: 'refused', by: 'rule', rule: 'Bash(rm:*)' },
  ]), tools(lines));

  lines = await go([call('bash', { command: 'touch b' }), call('bash', { command: 'touch b' }), call('bash', { command: 'touch b' }), call('bash', { command: 'date -u' })], (() => {
    const answers = [(ev) => rt.respondApproval(ev.id, false, false, 'session'), (ev) => rt.respondApproval(ev.id, true, false, 'session', 'phone'), (ev) => rt.respondApproval(ev.id, true, true, 'session', 'editor'), (ev) => rt.respondApproval(ev.id, true)];
    return (ev) => answers.shift()(ev);
  })());
  check('a person: yes or no, from where, for how long; the ask rule that had them asked', same(tools(lines), [
    { tool: 'bash', target: 'touch b', decision: 'refused', by: 'person', from: 'window', scope: 'once' },
    { tool: 'bash', target: 'touch b', decision: 'allowed', by: 'person', from: 'phone', scope: 'once' },
    { tool: 'bash', target: 'touch b', decision: 'allowed', by: 'person', from: 'editor', scope: 'session' },
    { tool: 'bash', target: 'date -u', decision: 'allowed', by: 'person', rule: 'Bash(date:*)', from: 'window', scope: 'once' },
  ]), tools(lines));
  lines = await go([call('bash', { command: 'touch c' })]);
  check('… and what that answer lets run later', same(tools(lines), [{ tool: 'bash', target: 'touch c', decision: 'allowed', by: 'earlier answer' }]), tools(lines));

  t.hooks({ PreToolUse: 'cat >/dev/null; echo not today >&2; exit 2' });
  lines = await go([call('bash', { command: 'ls -a' })]);
  check('a hook that blocks, by name', tools(lines)[0].decision === 'refused' && tools(lines)[0].by === 'hook' && tools(lines)[0].hook.includes('not today'), tools(lines));
  t.hooks({ PreToolUse: `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'` });
  lines = await go([call('bash', { command: 'mkdir d' })]);
  check('… and one that allows', tools(lines)[0].decision === 'allowed' && tools(lines)[0].by === 'hook' && !!tools(lines)[0].hook, tools(lines));
  t.hooks({ PermissionRequest: `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'` });
  lines = await go([call('bash', { command: 'mkdir e' }), call('bash', { command: 'date -u' })]);
  check('one that answers a card, and the rule that would have had a person asked', tools(lines).every((l) => l.decision === 'allowed' && l.by === 'hook' && l.hook?.includes('PermissionRequest')) && !tools(lines)[0].rule && tools(lines)[1].rule === 'Bash(date:*)', tools(lines));
  t.hooks({});

  // A goal's command has no row in the chat, and a line here all the same
  const stored = app.store.get(s.id);
  stored.goal = newGoal('the file is there', Date.now(), 'ls a.txt');
  lines = await go([]);
  check("the command of a goal, which the chat does not show", same(tools(lines), [{ tool: 'bash', target: 'ls a.txt', decision: 'allowed', by: 'rule', rule: 'Bash(ls:*)' }]) && stored.goal?.state === 'met', { lines: tools(lines), goal: stored.goal });
  delete stored.goal;

  lines = await go([{ id: 'bad', name: 'bash', args: undefined, rawArgs: '{' }, call('no_such_tool', {})]);
  check('a call that never came to a decision was not run, and by nobody', tools(lines).every((l) => l.decision === 'not run' && !l.by) && tools(lines).length === 2, tools(lines));

  // A stop while a card waits
  const stopAt = all().length;
  state.replies.push({ content: '', toolCalls: [call('write_file', { path: 'new.txt', content: 'x' })] });
  const offStop = app.events.on((sid, ev) => ev.type === 'approval_request' && setTimeout(() => rt.stop(sid), 5));
  rt.send(s.id, 'another');
  await t.idle(s.id);
  offStop();
  await sleep(20);
  lines = all().slice(stopAt);
  check('a stop while the card waits: not run, and the run says it was stopped', same(tools(lines), [{ tool: 'write_file', target: 'new.txt', decision: 'not run', by: 'stop' }]) && lines.at(-1).reason === 'aborted', lines.slice(-2).map((l) => pick(l, 'event', 'decision', 'by', 'reason')));

  // Auto mode: the check
  rt.setMode ? rt.setMode(s.id, 'auto') : app.store.setMode(s.id, 'auto');
  await sleep(10);
  check('a changed mode is a line', same(pick(all().at(-1), 'event', 'session', 'value'), { event: 'mode', session: s.id, value: 'auto' }), all().at(-1));
  state.classifier = undefined;
  state.replies.length = 0;
  const auto = async (verdict, command) => {
    const from = all().length;
    state.replies.push({ content: '', toolCalls: [call('bash', { command })] }, { ...classifierReply(verdict), when: isClassifierRequest }, { content: 'ok' });
    rt.send(s.id, 'go');
    await t.idle(s.id);
    await sleep(20);
    return all().slice(from);
  };
  lines = await auto('allow', 'npm publish --dry-run');
  const passed = tools(lines);
  lines = await auto('block', 'npm publish');
  check("Auto mode's check is named, for what it lets run and what it blocks", passed[0]?.by === 'check' && passed[0]?.decision === 'allowed' && tools(lines)[0]?.by === 'check' && tools(lines)[0]?.decision === 'refused', [passed, tools(lines)]);

  // ---------- 5. No prompts, no contents ----------
  const text = dayFiles(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('');
  check('no prompt, no answer and no file contents anywhere in it', !/private prompt|private answer|contents of a/.test(text));

  // ---------- 6. Settings, rules, trust, keys ----------
  const change = async (patch) => {
    const from = all().length;
    app.updateConfig((c) => ({ ...c, ...patch(c) }));
    await sleep(10);
    return all().slice(from).map((l) => pick(l, 'event', 'folder', 'target', 'rule', 'change', 'was', 'value'));
  };
  lines = await change((c) => ({ maxTurns: 30, permissionMode: 'acceptEdits', systemPromptExtra: 'a private instruction', theme: 'dark' }));
  check('settings: a word or a number before and after, a text only that it changed', lines.some((l) => l.target === 'maxTurns' && l.was === '12' && l.value === '30') && lines.some((l) => l.target === 'permissionMode' && l.was === 'ask' && l.value === 'acceptEdits') && lines.some((l) => l.target === 'systemPromptExtra' && !l.value) && !JSON.stringify(lines).includes('private instruction'), lines);
  lines = await change((c) => ({ allowRules: { ...c.allowRules, [t.cwd]: { allow: ['Bash(git push:*)'] } }, permissions: { ...c.permissions, deny: [] } }));
  check('rules, by project, added and removed', lines.some((l) => l.event === 'rule' && l.folder === t.cwd && l.rule === 'Bash(git push:*)' && l.change === 'added') && lines.some((l) => l.event === 'rule' && l.target === 'deny' && l.rule === 'Bash(rm:*)' && l.change === 'removed'), lines);
  lines = await change((c) => ({ portkey: { ...c.portkey, apiKey: 'sk-very-secret-key' }, settingsTrusted: { ...c.settingsTrusted, [t.cwd]: 'hash' } }));
  check('a key by its name only, trust by its folder', lines.some((l) => l.event === 'key' && l.change === 'saved') && lines.some((l) => l.event === 'trust') && !JSON.stringify(lines).includes('very-secret'), lines);

  // ---------- 7. A deleted session leaves its lines ----------
  const before = all().length;
  const kept = all().filter((l) => l.session === s.id).length;
  rt.forget(s.id);
  app.store.delete(s.id);
  await sleep(10);
  check('a deleted session is a line, and its own lines stay', all().length === before + 1 && all().at(-1).event === 'session.delete' && all().filter((l) => l.session === s.id).length === kept + 1, all().at(-1));

  // ---------- 8. Off ----------
  app.updateConfig((c) => ({ ...c, audit: { off: true } }));
  await sleep(10);
  const last = all();
  const s2 = rt.create({ foreground: true, cwd: t.cwd });
  state.replies.length = 0;
  state.replies.push({ content: 'ok' });
  rt.send(s2.id, 'hello');
  await t.idle(s2.id);
  await sleep(20);
  check('turned off: nothing more is written', all().length === last.length, all().slice(last.length));
  check('… and that it was turned off is the last line', last.at(-1).target === 'audit.off' && last.at(-1).value === 'true', last.at(-1));
  app.updateConfig((c) => ({ ...c, audit: {} }));
  await eventually(() => all().length > last.length, 1000);
  check('on again: that is a line too, and the chain holds', all().at(-1).target === 'audit.off' && !linesOf(logDir).broken.length, linesOf(logDir).broken);
  t.mock.close?.();
  done();
})();
