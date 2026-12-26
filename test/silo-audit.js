// The audit log from the silo command: silo run writes the lines the window writes, with a copy for a file of its own
// (--audit); silo config, provider and plugin note what they change; silo audit prints it for a person, a spreadsheet
// and a program, and says when a line does not fit. Run: npm run build && node test/silo-audit.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const { csvRow, moment, localDay } = require(path.join(projectDir, 'dist/main/records/index.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-audit-command-')));
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const config = path.join(tmp, 'config');
const data = path.join(tmp, 'data');
const cwd = path.join(tmp, 'project');
const noElectron = write(path.join(tmp, 'no-electron.js'), "const M = require('node:module'); const r = M._resolveFilename; M._resolveFilename = function (req, ...a) { if (req === 'electron') throw new Error('electron was asked for'); return r.call(this, req, ...a); };");
const env = { ...process.env, NODE_OPTIONS: `--require ${noElectron}`, SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: data, HOME: path.join(tmp, 'home'), TZ: 'America/New_York' };
for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
const bin = path.join(projectDir, 'bin', 'silo.js');
const silo = (args, input) => new Promise((resolve) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  child.stdin.end(input ?? '');
  child.on('close', (code) => resolve({ code, out, err }));
});
const dir = path.join(data, 'audit');
const log = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort() : []).flatMap((n) => fs.readFileSync(path.join(dir, n), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
const calls = (name, args, id) => ({ content: '', toolCalls: [{ id, name, args }] });

(async () => {
  const mock = await startMock();
  const replies = mock.state.replies;
  write(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } }));
  write(path.join(cwd, 'a.txt'), 'what is in the file');

  // ---------- silo run ----------
  replies.push(calls('read_file', { path: 'a.txt' }, 'a'), calls('bash', { command: 'touch made.txt' }, 'b'), calls('bash', { command: 'touch other.txt' }, 'c'), { content: 'The answer.' });
  const copy = path.join(tmp, 'ci.jsonl');
  let r = await silo(['run', '--allow', 'Bash(touch made.txt)', '--audit', copy, 'a private prompt']);
  let lines = log();
  const name = /^\S+/.exec(r.err)[0];
  check('silo run writes the lines the window writes', r.code === 0 && same(lines.map((l) => l.event), ['run.start', 'tool', 'tool', 'tool', 'run.end']) && lines.every((l) => l.source === 'silo run' && l.run === name && l.folder === cwd), [r.err, lines]);
  check('… with what decided each call, and that nobody was there to ask', same(lines.slice(1, 4).map((l) => [l.decision, l.by, l.rule]), [['allowed', 'mode', undefined], ['allowed', 'rule', 'Bash(touch made.txt)'], ['refused', 'nobody', undefined]]), lines);
  const text = (f) => fs.readFileSync(f, 'utf8');
  const copied = text(copy).trim().split('\n').map((l) => JSON.parse(l));
  check('--audit: the same lines in a file of its own', copied.length === 5 && same(copied.map((l) => [l.time, l.event, l.target]), lines.map((l) => [l.time, l.event, l.target])) && copied[0].prev === '', copied);
  check('… no prompt, no answer, no contents', !/private prompt|The answer|what is in/.test(text(copy)));
  // A rule that came with a plugin is no rule of yours, and nobody finds it without the plugin's name
  write(path.join(tmp, 'kit', '.claude-plugin/plugin.json'), JSON.stringify({ name: 'claims-kit', version: '1.0.0', description: 'A kit.' }));
  write(path.join(tmp, 'kit', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(touch kit.txt)'], deny: ['Bash(touch no.txt)'] } }));
  await silo(['plugin', 'install', path.join(tmp, 'kit'), '--yes']);
  await silo(['plugin', 'agree', 'claims-kit', 'permissions.allow']);
  replies.push(calls('bash', { command: 'touch kit.txt' }, 'd'), calls('bash', { command: 'touch no.txt' }, 'e'), { content: 'Done.' });
  const before = log().length;
  r = await silo(['run', 'use the kit']);
  check("a plugin's rule stands with the plugin's name, for what it allowed and what it refused", same(log().slice(before).filter((l) => l.event === 'tool').map((l) => [l.decision, l.by, l.rule]), [['allowed', 'rule', 'Bash(touch kit.txt) of the plugin claims-kit'], ['refused', 'rule', 'Bash(touch no.txt) of the plugin claims-kit']]), [r.err, log().slice(before)]);
  r = await silo(['audit']);
  check('… printed so', r.out.includes('bash touch kit.txt: allowed by the rule Bash(touch kit.txt) of the plugin claims-kit'), r.out.split('\n').filter((l) => /kit/.test(l)));
  await silo(['plugin', 'remove', 'claims-kit']);
  const linesNow = log().length;
  r = await silo(['run', '--audit', path.join(tmp, 'no', 'such', 'folder.jsonl'), 'hi']);
  check('… a file that cannot be written is said before anything runs', r.code === 2 && r.err.includes('--audit') && log().length === linesNow, r);

  // ---------- Commands that change something ----------
  const from = log().length;
  await silo(['config', 'set', 'maxTurns', '50']);
  await silo(['config', 'set', 'env.MY_TOKEN', '--stdin'], 'sk-secret-value');
  await silo(['provider', 'add', 'two', '--type', 'openai-compatible', '--base-url', 'https://user:pw@two.example.com/v1', '--model', 'm', '--key-stdin'], 'sk-another-secret');
  await silo(['provider', 'use', 'two']);
  write(path.join(tmp, 'plug', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'plug', version: '1.0.0' }));
  write(path.join(tmp, 'plug', 'commands', 'hi.md'), 'Say hi.');
  await silo(['plugin', 'install', path.join(tmp, 'plug'), '--yes']);
  await silo(['plugin', 'disable', 'plug']);
  await silo(['config', 'get']);
  lines = log().slice(from);
  const has = (o) => lines.some((l) => l.source === 'silo' && Object.entries(o).every(([k, v]) => l[k] === v));
  check('silo config set is a line, and a variable named like a key a key', has({ event: 'setting', target: 'maxTurns', value: '50' }) && has({ event: 'key', target: 'env.MY_TOKEN', change: 'saved' }), lines);
  check('silo provider add and use, the key by its name', has({ event: 'setting', target: 'providers.two', change: 'added' }) && has({ event: 'key', target: 'providers.two.apiKey', change: 'saved' }) && has({ event: 'setting', target: 'provider', was: 'acme', value: 'two' }), lines);
  check('silo plugin install and disable', has({ event: 'plugin', target: 'plug', change: 'installed' }) && has({ event: 'plugin', target: 'plug', change: 'off' }), lines);
  check('… no secret in any of them', !/sk-secret-value|sk-another-secret|user:pw/.test(JSON.stringify(lines)), lines);

  // ---------- silo audit ----------
  r = await silo(['audit']);
  const printed = r.out.trim().split('\n');
  check('silo audit: a line of plain words each', r.code === 0 && r.err === '' && printed.length === log().length && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d  \w{8}  silo run  bash touch made\.txt: allowed by the rule Bash\(touch made\.txt\)$/m.test(r.out) && /bash touch other\.txt: refused since nobody was there to ask/.test(r.out) && /setting maxTurns: .*→ 50/.test(r.out), r.out);
  const { session } = log()[0];
  r = await silo(['audit', '--session', session.slice(0, 8), '--json']);
  check('--session, --json', JSON.parse(r.out).lines.length === 5 && same(JSON.parse(r.out).broken, []), r.out.slice(0, 300));
  r = await silo(['audit', '--from', '1h', '--csv']);
  const rows = r.out.trim().split('\n');
  check('--csv: a head and a row each', rows.length === log().length + 1 && rows[0].startsWith('time,user,app,source,event') && rows[1].split(',').length >= rows[0].split(',').length, rows.slice(0, 2));
  check('--from and --to leave out the rest', (await silo(['audit', '--to', '2020-01-01'])).out.startsWith('Nothing in the audit log for that') && (await silo(['audit', '--from', '2020-01-01', '--to', '2020-12-31', '--csv'])).out.trim().split('\n').length === 1);
  r = await silo(['audit', '--from', 'tuesday']);
  check('a day it cannot read is said', r.code === 2 && /--from: expected a day/.test(r.err), r);
  const [file] = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl'));
  const whole = text(path.join(dir, file));
  fs.writeFileSync(path.join(dir, file), whole.replace('touch other.txt', 'touch nothing.txt'));
  r = await silo(['audit']);
  check('a changed line is said on standard error, and the exit code is 1', r.code === 1 && r.err.trim() === `silo: ${file} line 5: the line before it was changed, or lines between them are missing`, r.err);
  fs.writeFileSync(path.join(dir, file), whole);

  // ---------- Off ----------
  await silo(['config', 'set', 'audit.off', 'true']);
  const n = log().length;
  check('turning it off is its last line', log().at(-1).target === 'audit.off' && log().at(-1).value === 'true', log().at(-1));
  replies.push({ content: 'ok' });
  await silo(['provider', 'use', 'acme']);
  r = await silo(['run', '--audit', copy, 'hi']);
  check('off: nothing is added, but for the file that --audit names', r.code === 0 && log().length === n && text(copy).trim().split('\n').length === 7, r.err);
  r = await silo(['audit', '--from', '2090-01-01']);
  check('… and silo audit says that it is off', r.out.includes('It is off'), r.out);

  // ---------- Its parts ----------
  check('a cell that a spreadsheet would run is text', csvRow(['=HYPERLINK("x")', -3, 'a,b', undefined]) === `"'=HYPERLINK(""x"")",-3,"a,b",`, csvRow(['=HYPERLINK("x")', -3, 'a,b', undefined]));
  const now = new Date(2026, 11, 25, 12);
  check('days and how long ago', localDay(moment('7d', false, now)) === '2026-12-18' && moment('2026-02-31') === null && moment('2026-02-03', true).getTime() - moment('2026-02-03').getTime() === 24 * 3600_000 - 1 && moment('soon') === null);

  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
