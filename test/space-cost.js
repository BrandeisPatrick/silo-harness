// silo space cost: what each space came to in a month, from its usage totals and its audit log.
// Run: npm run build && node test/space-cost.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-space-cost-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
for (const k of Object.keys(process.env)) if (/^(SILO|OPEN)_|^XDG_DATA_HOME$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, SILO_HARNESS_USER_DATA: path.join(tmp, 'data'), TZ: 'America/Los_Angeles' });
const silo = (...args) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd: home, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const box = (name, ...p) => path.join(home, '.silo-harness/spaces', name, 'data', ...p);
const write = (f, text) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, text));
const row = (usd, calls = 1, more = {}) => ({ project: '/p', model: 'm', purpose: 'turn', calls, unpriced: 0, input: 100 * calls, cacheRead: 10, cacheWrite: 5, output: 20, usd, ...more });
const usage = (name, day, ...rows) => write(box(name, 'usage', `${day}.json`), JSON.stringify({ rows }));
const audit = (name, day, ...lines) => write(box(name, 'audit', `${day}.jsonl`), lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join(''));

let r = silo('space', 'cost');
check('no spaces: it says so', r.code === 0 && /no spaces/.test(r.out), r);
for (const n of ['acme', 'globex', 'idle']) silo('space', 'new', n);
usage('acme', '2026-10-31', row(100));
usage('acme', '2026-11-01', row(1.5, 2));
usage('acme', '2026-11-30', row(0.25), row(0, 3, { model: 'free', unpriced: 3 }));
usage('acme', '2026-12-01', row(100));
usage('globex', '2026-11-15', row(4));
write(path.join(tmp, 'data/usage/2026-11-15.json'), JSON.stringify({ rows: [row(1000)] }));
const run = (time, more) => ({ time, event: 'run.start', ...more });
// (1 November is still 31 October in Los Angeles at 05:00 UTC, and 30 November goes on until 08:00 UTC of the next day)
audit('acme', '2026-11-01', run('2026-11-01T05:00:00Z'), run('2026-11-01T20:00:00Z'), run('2026-11-01T20:01:00Z', { parent: 'x' }), { time: '2026-11-01T20:02:00Z', event: 'tool' }, 'torn');
audit('acme', '2026-12-01', run('2026-12-01T07:00:00Z'), run('2026-12-01T09:00:00Z'));

r = silo('space', 'cost', '--month', '2026-11', '--json');
const j = JSON.parse(r.out);
const of = (name) => j.spaces.find((s) => s.name === name);
check('each space, for one month: dollars, tokens, calls and runs, the days where you are', r.code === 0 && j.month === '2026-11' && same(j.spaces.map((s) => s.name), ['acme', 'globex', 'idle']) && same([of('acme').usd, of('acme').calls, of('acme').unpriced, of('acme').input, of('acme').output, of('acme').runs], [1.75, 6, 3, 600, 60, 2]), j);
check('… nothing of yours outside them, and their sum', of('globex').usd === 4 && of('idle').calls === 0 && j.total.usd === 5.75 && j.total.calls === 7 && j.total.runs === 2, j);
check('… runs nobody can tell are not 0', of('globex').runs === null && of('idle').runs === null, j);
r = silo('space', 'cost', '--month', '2026-11');
check('as a table', r.code === 0 && /2026-11/.test(r.out) && /acme +2 +6 .*\$1\.75 \+ 3 without a price/.test(r.out) && /globex +– /.test(r.out) && /all +2 +7 /.test(r.out), r.out);
r = silo('space', 'cost', 'ACME', '--month', '2026-11', '--json');
check('one space', r.code === 0 && same(JSON.parse(r.out).spaces.map((s) => s.name), ['acme']) && JSON.parse(r.out).total.usd === 1.75, r);
r = silo('space', 'cost');
check('without a month it is this one', r.code === 0 && r.out.includes(`${new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ }).slice(0, 7)}`), r);
check('what is no month or no space is said', silo('space', 'cost', '--month', '2026-13').code === 2 && silo('space', 'cost', '--month', 'november').code === 2 && silo('space', 'cost', 'nobody').code === 1 && silo('space', 'show', 'acme', '--month', '2026-11').code === 2, silo('space', 'cost', 'nobody'));
write(box('globex', 'usage/2026-11-16.json'), 'torn');
r = silo('space', 'cost', '--month', '2026-11');
check('a file that cannot be read is named, and the exit code is 1', r.code === 1 && r.err.includes('2026-11-16.json') && /globex/.test(r.out), r);

// ---------- An agent that asks for it ----------
const { guardCommand } = require(path.join(root, 'dist/main/permissions/index.js'));
const { SPACE_REASON } = require(path.join(root, 'dist/main/permissions/index.js'));
const asked = (space, c) => {
  if (space) process.env.SILO_SPACE = space;
  const reason = guardCommand(c, home);
  delete process.env.SILO_SPACE;
  return reason === SPACE_REASON;
};
check('an agent asks before it reads what other customers cost', asked('acme', 'silo space cost') && asked('acme', 'silo space cost globex') && asked(null, 'silo space cost --month 2026-11') && !asked('acme', 'silo space cost acme --month 2026-11'));

fs.rmSync(tmp, { recursive: true, force: true });
done();
