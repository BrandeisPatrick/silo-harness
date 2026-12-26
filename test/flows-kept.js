// Which runs of flows stay and which go (docs/records.md, "How long things are kept"): by number only one that is over and
// that nobody signed goes, with the days you set a signed one too, and each that goes is a line of the audit log.
// Run: npm run build && node test/flows-kept.js
const fs = require('node:fs');
const path = require('node:path');
const { gives } = require('./support/flow-app.js');
const { data, cwd, start, run, mine, runName, suite } = require('./support/flow-cli.js');
const { check, same } = require('./support/check.js');

const root = path.join(data, 'runs', 'flows');
const has = (id) => fs.existsSync(path.join(root, id));
const log = () => fs.readdirSync(path.join(data, 'audit')).filter((n) => n.endsWith('.jsonl')).sort().flatMap((n) => fs.readFileSync(path.join(data, 'audit', n), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
/** The same run once more, under another name and as if it had been then */
const again = (id, name, days = 0) => {
  const dir = path.join(root, name);
  fs.cpSync(path.join(root, id), dir, { recursive: true });
  const f = path.join(dir, 'journal.jsonl');
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  fs.writeFileSync(f, lines.map((l) => `${JSON.stringify({ ...l, at: l.at - days * 86400000, ...(l.t === 'start' ? { id: name } : {}) })}\n`).join(''));
  return name;
};
const name = (year, n) => `${year}0101-000000-${n.toString(16).padStart(6, '0')}`;

suite(async ({ script, settings }) => {
  mine('claim', '## Look\nLook at claim {number}.\n\n## Sign\n- person: legal\n- gets: Look\nRight?\n', 'asks:\n  number: Which claim?\n');
  mine('note', '## Write\nWrite.');
  script.Look = gives('It is covered.');
  script.Write = gives('written');
  const signed = runName(await run('--flow', 'claim', '--answer', 'number=1042'));
  await run('--resume', signed, '--approve');
  const waits = runName(await run('--flow', 'claim', '--answer', 'number=1043'));
  const done = runName(await run('--flow', 'note'));
  const keep = [again(signed, name(2020, 1)), again(waits, name(2020, 2))];
  const goes = [again(done, name(2020, 3)), again(done, name(2020, 4))];
  for (let i = 0; i < 46; i++) again(done, name(2022, i));

  // ---------- By number ----------
  let r = await run('--flow', 'note');
  check('past the newest 50, what is over and nobody signed goes', r.code === 0 && goes.every((id) => !has(id)), fs.readdirSync(root).length);
  check('… a signed one and one that waits stay, however old', keep.every(has), keep.map(has));
  let lines = log().filter((l) => l.event === 'retention');
  check('… and each that went is a line of the audit log', same(lines.map((l) => [l.run, l.target, l.change, l.folder]).sort(), goes.map((id) => [id, 'note', 'not signed', cwd]).sort()), lines);
  r = await start(['--from', '1d'], 'audit').ended;
  check('… which silo audit prints', r.code === 0 && r.out.includes(`flow note: the run ${goes[0]} removed, not signed, past the newest 50`), r.out.split('\n').filter((l) => /removed/.test(l)));

  // ---------- By days ----------
  settings({ retention: { runsDays: 30 } });
  const old = [again(signed, name(2019, 1), 100), again(done, name(2019, 2), 100)];
  const waitsStill = again(waits, name(2019, 3), 100);
  const lately = again(signed, name(2019, 4), 3);
  await run('--flow', 'note');
  check('with runsDays a signed one that is that old goes as well', old.every((id) => !has(id)));
  check('… one that waits, and one that was over lately, stay', has(waitsStill) && has(lately));
  lines = log().filter((l) => l.event === 'retention' && l.run).slice(2);
  check('… and the log says which, and that it was signed', same(lines.map((l) => [l.run, l.target, l.change, l.reason]).sort(), [[old[0], 'claim · 1042', 'signed', 'older than 30 days'], [old[1], 'note', 'not signed', 'older than 30 days']]), lines);
  check('… beside the line with how many', same(log().filter((l) => l.event === 'retention' && l.count).map((l) => l.count), [{ runs: 2 }]));
  r = await start(['--from', '1d'], 'audit').ended;
  check('the log is whole', r.code === 0 && !r.err, r.err);
});
