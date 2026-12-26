// Removing a space for good (docs/spaces.md, "Removing one"): what a first try deleted is in the receipt of the one that
// finished.
// Run: npm run build && node test/space-remove.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');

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

const silo = (args, extra = {}) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd: home, env: { ...process.env, ...extra }, encoding: 'utf8', input: '', timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (f, data, mode) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data), { mode }), f);
const box = (name, ...p) => path.join(home, '.silo-harness/spaces', name, ...p);
const today = () => new Date().toISOString().slice(0, 10);
let n = 0;
/** Removes it with a receipt */
const remove = (name, extra) => {
  const receipt = path.join(tmp, `receipt${++n}.json`);
  const r = silo(['space', 'remove', name, '--yes', '--receipt', receipt], extra);
  return { ...r, receipt: fs.existsSync(receipt) && fs.statSync(receipt).size ? json(receipt) : null };
};

write(process.env.FAKE_KEYCHAIN, { items: {}, calls: [] });
const chain = process.env.FAKE_KEYCHAIN;
let r;

// ---------- What a first try deleted ----------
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

fs.rmSync(tmp, { recursive: true, force: true });
done();
