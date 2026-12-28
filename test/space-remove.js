// Removing a space for good (docs/spaces.md, "Removing one"): the audit log that an organisation keeps on stays, beside
// your own; and what a first try deleted is in the receipt of the one that finished.
// Run: npm run build && node test/space-remove.js
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');
const managed = require('./support/managed.js');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-space-remove-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
for (const k of Object.keys(process.env)) if (/^(SILO|OPEN)_|^XDG_DATA_HOME$|^NODE_OPTIONS$|^ELECTRON_RUN_AS_NODE$/.test(k)) delete process.env[k];
process.env.HOME = home;
process.env.SILO_HARNESS_USER_DATA = path.join(tmp, 'data');
process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
process.env.SILO_HARNESS_KEYCHAIN_TOOL = path.join(__dirname, 'support', 'keychain-tool.js');
process.env.FAKE_KEYCHAIN = path.join(tmp, 'keychain.json');

const org = managed.place(root);
const env = org.env(process.env);
const silo = (args, extra = {}) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd: home, env: { ...env, ...extra }, encoding: 'utf8', input: '', timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (f, data, mode) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data), { mode }), f);
const box = (name, ...p) => path.join(home, '.silo-harness/spaces', name, ...p);
const hash = (s) => createHash('sha256').update(s).digest('hex');
/** The log of a space: these days with two lines each, whose chain fits */
const logOf = (name, days, prev = '') => {
  let last = prev;
  for (const day of days) {
    const lines = [1, 2].map((n) => {
      const line = JSON.stringify({ time: `${day}T10:0${n}:00.000Z`, user: 'ada', app: '1', source: 'app', event: 'tool', tool: 'bash', target: `${name} work ${n}`, decision: 'allowed', by: 'mode', prev: last });
      last = hash(line);
      return line;
    });
    write(box(name, 'data/audit', `${day}.jsonl`), `${lines.join('\n')}\n`, 0o600);
  }
  return last;
};
const outer = path.join(tmp, 'data/audit');
const kept = () => (fs.existsSync(path.join(outer, 'spaces')) ? fs.readdirSync(path.join(outer, 'spaces')).filter((n) => !n.startsWith('.')).sort() : []);
const today = () => new Date().toISOString().slice(0, 10);
const trashed = () => (fs.existsSync(path.join(tmp, 'trash')) ? fs.readdirSync(path.join(tmp, 'trash')) : []).map((n) => path.join(tmp, 'trash', n));
let n = 0;
/** Removes it with a receipt */
const remove = (name, extra) => {
  const receipt = path.join(tmp, `receipt${++n}.json`);
  const r = silo(['space', 'remove', name, '--yes', '--receipt', receipt], extra);
  return { ...r, receipt: fs.existsSync(receipt) && fs.statSync(receipt).size ? json(receipt) : null };
};

// ---------- Nobody keeps the log ----------
silo(['space', 'new', 'plain']);
logOf('plain', ['2026-12-01']);
let r = remove('plain');
check('nothing managed: the log goes with its space, and the receipt says so', r.code === 0 && !kept().length && r.receipt.auditLog === undefined && r.receipt.notes.some((t) => /audit log and usage totals went to the Trash/.test(t)) && trashed().some((d) => fs.existsSync(path.join(d, 'data/audit/2026-12-01.jsonl'))), r);

// ---------- An organisation does ----------
org.write({ audit: { off: false } });
silo(['space', 'new', 'acme']);
const end = logOf('acme', ['2026-12-01', '2026-12-02', '2026-12-03']);
const files = () => fs.readdirSync(box('acme', 'data/audit')).sort().map((f) => [f, fs.readFileSync(box('acme', 'data/audit', f), 'utf8')]);
const was = files();
const listed = silo(['space', 'remove', 'acme']);
check('what is shown before a removal says that the log stays, and where', listed.code === 1 && /organisation/.test(listed.out) && listed.out.includes(path.join(outer, 'spaces')) && !/with its audit log/.test(listed.out), listed.out);

// It cannot be moved: nothing goes
write(path.join(outer, 'spaces'), 'in the way');
r = remove('acme');
check('a log that cannot be moved: nothing is removed, and it says why', r.code === 1 && /organisation/.test(r.err) && /othing was removed/.test(r.err) && same(files(), was) && fs.existsSync(box('acme', 'space.json')) && r.receipt === null, r);
fs.rmSync(path.join(outer, 'spaces'));

r = remove('acme');
const folder = path.join(outer, 'spaces', `acme-${today()}`);
const there = () => fs.readdirSync(folder).sort().map((f) => [f, fs.readFileSync(path.join(folder, f), 'utf8')]);
check('the log of a removed space is beside your own, by its name and the day, as it was', r.code === 0 && !fs.existsSync(box('acme')) && same(kept(), [`acme-${today()}`]) && same(there(), was) && (fs.statSync(folder).mode & 0o777) === 0o700 && (fs.statSync(path.join(folder, was[0][0])).mode & 0o777) === 0o600, [r, kept()]);
check('… not in the Trash as well', !trashed().some((d) => /acme/.test(d) && fs.existsSync(path.join(d, 'data/audit'))), trashed());
check('… and the receipt says where, how much and which line is its last', same(r.receipt.auditLog, { days: 3, movedTo: folder, lastLine: end }) && r.receipt.notes.some((t) => /organisation/.test(t) && t.includes('silo audit --removed acme')) && !r.receipt.notes.some((t) => /audit log and usage/.test(t)) && r.out.includes(folder), r);

// ---------- Reading it ----------
r = silo(['audit']);
check('silo audit says that there is one, and how to read it', r.code === 0 && /silo audit --removed acme/.test(r.err) && !r.out.includes('acme work') && /space acme: removed/.test(r.out) && /space acme: log kept/.test(r.out), r);
let j = JSON.parse(silo(['audit', '--json']).out);
check('… as JSON too', same(j.removed, [{ space: 'acme', removed: today(), folder, days: 3 }]) && !j.broken.length, j);
r = silo(['audit', '--removed', 'acme']);
check('silo audit --removed prints it', r.code === 0 && (r.out.match(/acme work/g) ?? []).length === 6, r);
j = JSON.parse(silo(['audit', '--removed', 'ACME', '--from', '2026-12-03', '--json']).out);
check('… with the other options', j.lines.length === 2 && !j.broken.length, j);
r = silo(['audit', '--removed', 'nobody']);
check('… and which there are, for a name that is none', r.code === 2 && /nobody/.test(r.err) && /acme/.test(r.err), r);

const day2 = path.join(folder, '2026-12-02.jsonl');
const before = fs.readFileSync(day2, 'utf8');
fs.writeFileSync(day2, before.replace('work 1', 'play 1'));
r = silo(['audit']);
check('a line changed in it shows in silo audit, with its file', r.code === 1 && r.err.includes(`spaces/acme-${today()}/2026-12-02.jsonl line 2`), r);
check('… and where it is read', silo(['audit', '--removed', 'acme']).code === 1);
fs.writeFileSync(day2, before);
fs.renameSync(path.join(folder, '2026-12-03.jsonl'), path.join(tmp, 'day3'));
r = silo(['audit']);
check('… so do lines cut off its end: your own log has the last one', r.code === 1 && /acme.*end/.test(r.err), r);
fs.renameSync(path.join(tmp, 'day3'), path.join(folder, '2026-12-03.jsonl'));
fs.renameSync(folder, path.join(tmp, 'aside'));
r = silo(['audit']);
check('… and one that is gone', r.code === 1 && /acme.*gone/.test(r.err), r);
fs.renameSync(path.join(tmp, 'aside'), folder);
check('… whole again, it says nothing', silo(['audit']).code === 0);

// ---------- A second space of that name, and a removal that was not finished ----------
silo(['space', 'new', 'acme']);
logOf('acme', ['2026-12-09']);
const chain = process.env.FAKE_KEYCHAIN;
write(box('acme', 'settings.json'), { providers: { gw: { type: 'openrouter', apiKey: 'keychain:gateway' } } });
write(chain, { items: { 'Silo Harness (acme) gateway': 'sk-x' }, calls: [], locked: true });
r = remove('acme');
check('a removal the Keychain stops leaves the space and its log', r.code === 1 && fs.existsSync(box('acme', 'data/audit/2026-12-09.jsonl')) && r.receipt === null, r);
write(chain, { ...json(chain), locked: false });
const end2 = logOf('acme', ['2026-12-10'], hash(fs.readFileSync(box('acme', 'data/audit/2026-12-09.jsonl'), 'utf8').trim().split('\n').at(-1)));
r = remove('acme');
const second = path.join(outer, 'spaces', `acme-${today()}-2`);
check('… and the next has all of it, once: the first acme of that day stays as it was', r.code === 0 && same(kept(), [`acme-${today()}`, `acme-${today()}-2`]) && same(there(), was) && same(fs.readdirSync(second).sort(), ['2026-12-09.jsonl', '2026-12-10.jsonl']) && r.receipt.auditLog.lastLine === end2 && silo(['audit']).code === 0, [r, kept(), silo(['audit'])]);
check('--removed takes the newest of a name, and either by the name of its folder', silo(['audit', '--removed', 'acme']).out.split('\n').length === 5 && silo(['audit', '--removed', `acme-${today()}`]).out.split('\n').length === 7, [silo(['audit', '--removed', 'acme']).out, silo(['audit', '--removed', `acme-${today()}`]).out]);
silo(['space', 'new', 'quiet']);
r = remove('quiet');
check('a space without a log leaves none', r.code === 0 && kept().length === 2 && r.receipt.auditLog === undefined && !r.receipt.notes.some((t) => /audit/.test(t)), r);

// ---------- What a first try deleted ----------
org.clear();
/** A tool of the Keychain that lets go of so many keys and is locked then */
const locks = write(path.join(tmp, 'locks.js'), `#!/usr/bin/env node
const fs = require('fs');
const count = ${JSON.stringify(path.join(tmp, 'count'))};
if (process.argv[2] === 'delete-generic-password') { const k = Number(fs.existsSync(count) ? fs.readFileSync(count, 'utf8') : 0) + 1; fs.writeFileSync(count, String(k)); if (k > 1) process.exit(36); }
require(${JSON.stringify(path.join(__dirname, 'support', 'keychain-tool.js'))});\n`);
fs.chmodSync(locks, 0o755);
/** The Browser pane's profile cannot be deleted, or the command is killed at it */
const stuck = write(path.join(tmp, 'stuck.js'), `const fs = require('fs');
const rm = fs.rmSync;
fs.rmSync = (p, o) => {
  if (!String(p).endsWith('Partitions')) return rm(p, o);
  if (process.env.HOW === 'kill') process.kill(process.pid, 'SIGKILL');
  throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
};`);
const make = (name) => {
  silo(['space', 'new', name]);
  write(box(name, 'settings.json'), { providers: { a: { type: 'openrouter', apiKey: 'keychain:a' }, b: { type: 'openrouter', apiKey: 'keychain:b' } } });
  const was = json(chain);
  write(chain, { ...was, items: { ...was.items, [`Silo Harness (${name}) a`]: 'sk-a', [`Silo Harness (${name}) b`]: 'sk-b' } });
  write(box(name, 'data/mcp-auth.json'), { version: 1, servers: { 'user:linear': { url: 'https://x' } } });
  write(box(name, 'data/chatgpt.json'), { accounts: [{ id: 1 }] });
  write(box(name, 'data/Partitions/browser/Cookies'), 'c');
};
const all = { keys: ['a', 'b'], signIns: ['MCP server linear', 'ChatGPT', 'the sites the Browser pane is signed in to'] };
for (const [name, how, extra] of [['locked', 'the Keychain is locked after one key', { SILO_HARNESS_KEYCHAIN_TOOL: locks }], ['stuck', 'a sign-in cannot be deleted', { NODE_OPTIONS: `--require=${stuck}` }], ['killed', 'the command is killed in the middle', { NODE_OPTIONS: `--require=${stuck}`, HOW: 'kill' }]]) {
  make(name);
  const first = remove(name, extra);
  const between = silo(['space', 'show', name]).out;
  r = remove(name);
  check(`${how}: the receipt of the second try has all that was deleted`, first.code !== 0 && first.receipt === null && r.code === 0 && same(r.receipt.deleted, all), [first, r.receipt?.deleted, r.err]);
  if (name === 'locked') continue;
  check('… and says what went before, and when; so does silo space show', r.receipt.notes.some((t) => /first try/.test(t) && t.includes(today()) && t.includes('MCP server linear')) && !/sign-ins .*linear/.test(between) && /deleted already .*MCP server linear, ChatGPT/.test(between), [r.receipt.notes, between]);
}
// The person changes their mind: signs in again, and removes it for good much later
make('again');
remove('again', { NODE_OPTIONS: `--require=${stuck}` });
write(box('again', 'data/mcp-auth.json'), { version: 1, servers: { 'user:linear': { url: 'https://x' }, 'user:jira': { url: 'https://y' } } });
r = remove('again');
check('a sign-in made after it is in it once', same(r.receipt.deleted.signIns, ['MCP server linear', 'MCP server jira', 'the sites the Browser pane is signed in to', 'ChatGPT']) || same([...r.receipt.deleted.signIns].sort(), ['ChatGPT', 'MCP server jira', 'MCP server linear', 'the sites the Browser pane is signed in to']), r.receipt.deleted);
// The same receipt again, after a command that was cut off left it empty
make('empty');
const same1 = path.join(tmp, 'same.json');
const cut = silo(['space', 'remove', 'empty', '--yes', '--receipt', same1], { NODE_OPTIONS: `--require=${stuck}`, HOW: 'kill' });
r = silo(['space', 'remove', 'empty', '--yes', '--receipt', same1]);
check('a receipt that a removal cut off in the middle left empty is written by the next', cut.code === null && r.code === 0 && json(same1).space === 'empty', [cut, r]);

// ---------- Keys that are in its files ----------
silo(['space', 'new', 'files']);
const text = (o) => JSON.stringify(o, null, 2);
write(box('files', 'settings.json'), text({
  keychain: false,
  theme: 'dark',
  providers: { gw: { type: 'openrouter', apiKey: 'sk-IN-FILE-1', model: 'm' }, ref: { type: 'openrouter', apiKey: '${MY_KEY}', headers: { 'x-api-key': 'IN-FILE-2', 'x-title': 'claims' } }, there: { type: 'openrouter', apiKey: 'keychain:there' } },
  portkey: { virtualKey: 'IN-FILE-3' },
  webSearch: { apiKey: 'IN-FILE-4' },
  network: { proxy: 'http://ada:IN-FILE-5@proxy.example:8080' },
  env: { ACME_TOKEN: 'IN-FILE-6', FLAG: 'on' },
  hooks: { PreToolUse: [{ matcher: 'bash', hooks: [{ type: 'http', url: 'https://x.example', headers: { Authorization: 'Bearer IN-FILE-7' } }] }] },
}));
write(box('files', 'data/config.json'), text({ mcpServers: { db: { command: 'db', args: ['--at', 'postgres://u:IN-FILE-8@db.example/x'], env: { APIKEY: 'IN-FILE-9', MODE: 'read' } } }, maxTurns: 12 }));
write(box('files', 'settings.json.tmp-1-2'), '{"apiKey":"IN-FILE-10"}');
const shown = silo(['space', 'show', 'files']).out;
r = remove('files');
const inTrash = trashed().find((d) => /files/.test(d));
const inside = (f) => fs.readFileSync(path.join(inTrash, f), 'utf8');
const names = ['env.ACME_TOKEN', 'hooks.PreToolUse.0.hooks.0.headers.Authorization', 'mcpServers.db.args.1', 'mcpServers.db.env.APIKEY', 'network.proxy', 'portkey.virtualKey', 'providers.gw.apiKey', 'providers.ref.headers.x-api-key', 'webSearch.apiKey'];
check('keys in its settings files are not in the Trash', r.code === 0 && !/IN-FILE/.test(inside('settings.json') + inside('data/config.json')) && !fs.existsSync(path.join(inTrash, 'settings.json.tmp-1-2')), [r, inside('settings.json'), inside('data/config.json')]);
check('… the rest of the files is as it was', json(path.join(inTrash, 'settings.json')).env.FLAG === 'on' && json(path.join(inTrash, 'settings.json')).providers.ref.apiKey === '${MY_KEY}' && json(path.join(inTrash, 'data/config.json')).maxTurns === 12 && json(path.join(inTrash, 'data/config.json')).mcpServers.db.args[0] === '--at', inside('settings.json'));
check('… the receipt says which, without them', same(r.receipt.deleted.keys, ['there', ...names]) && r.receipt.notes.some((t) => t.includes('taken out') && t.includes('providers.gw.apiKey')) && !/IN-FILE/.test(JSON.stringify(r.receipt) + r.out), r.receipt);
check('… and so does what is listed before', /providers\.gw\.apiKey \(in its files\)/.test(shown) && !/IN-FILE/.test(shown), shown);
// One that cannot be read
silo(['space', 'new', 'torn']);
write(box('torn', 'settings.json'), '{ "providers": { "gw": { "apiKey": "sk-TORN" ');
r = remove('torn');
check('a file that cannot be read: it says that keys in it may still be in the Trash', r.code === 0 && r.receipt.notes.some((t) => /settings\.json could not be read: keys .* may still be in the Trash/.test(t)) && /but for keys in settings\.json/.test(r.out), r);
// One that is a link to a file of yours elsewhere, as people keep their dotfiles: only the link goes
silo(['space', 'new', 'linked']);
const mine = write(path.join(home, 'dotfiles/acme.json'), text({ webSearch: { apiKey: 'MINE' } }));
fs.rmSync(box('linked', 'settings.json'), { force: true });
fs.symlinkSync(mine, box('linked', 'settings.json'));
r = remove('linked');
check('a settings file that is a link to one of yours is not changed', r.code === 0 && json(mine).webSearch.apiKey === 'MINE' && !r.receipt.deleted.keys.length, r);
// One that cannot be written: the space stays
make('fixed');
write(box('fixed', 'data/config.json'), text({ webSearch: { apiKey: 'sk-FIXED' } }));
const fixed = write(path.join(tmp, 'fixed.js'), `const fs = require('fs'); const mv = fs.renameSync; fs.renameSync = (a, b) => { if (String(b).endsWith('config.json')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return mv(a, b); };`);
r = remove('fixed', { NODE_OPTIONS: `--require=${fixed}` });
check('a key that cannot be taken out: the space stays, and it says which file', r.code === 1 && /data\/config\.json/.test(r.err) && /again/.test(r.err) && fs.existsSync(box('fixed', 'space.json')) && !/deleted already .*webSearch/.test(silo(['space', 'show', 'fixed']).out), [r, silo(['space', 'show', 'fixed']).out]);
r = remove('fixed');
check('… and the next try takes it', r.code === 0 && same(r.receipt.deleted.keys, ['a', 'b', 'webSearch.apiKey']) && !/FIXED/.test(fs.readFileSync(path.join(trashed().find((d) => /fixed/.test(d)), 'data/config.json'), 'utf8')), r);

fs.rmSync(tmp, { recursive: true, force: true });
done();
