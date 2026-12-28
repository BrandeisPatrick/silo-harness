#!/usr/bin/env node
// Stands in for Apple's /usr/bin/security in the tests (SILO_HARNESS_KEYCHAIN_TOOL): a JSON file beside it is the
// Keychain (items: { "service account": secret }, locked: refuses everything), and what it was asked is written down,
// arguments and all, so a test can see that no key was ever in them.
const fs = require('node:fs');
const file = process.env.FAKE_KEYCHAIN;
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { items: {}, calls: [] };
const args = process.argv.slice(2);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
state.calls.push(args);
const run = (words) => {
  const opt = (f) => (words.includes(f) ? words[words.indexOf(f) + 1] : undefined);
  // (without -a: the first one of that service, as security takes it)
  const id = opt('-a') === undefined ? Object.keys(state.items).find((k) => k.slice(0, k.lastIndexOf(' ')) === opt('-s')) : `${opt('-s')} ${opt('-a')}`;
  if (state.locked) return 51;
  if (words[0] === 'add-generic-password') {
    if (state.items[id] !== undefined && !words.includes('-U')) return 45;
    const given = Buffer.from(opt('-X'), 'hex').toString('utf8');
    // A value with this text in it is not what comes back later
    const spoils = process.env.FAKE_KEYCHAIN_SPOILS;
    state.items[id] = spoils && given.includes(spoils) ? `${given}?` : given;
    return 0;
  }
  if (state.items[id] === undefined) return 44;
  // -w prints a value with anything but plain ASCII in it as hex, with no sign that it did
  const shown = (v) => (/^[\x20-\x7e]*$/.test(v) ? v : Buffer.from(v, 'utf8').toString('hex'));
  if (words[0] === 'find-generic-password') process.stdout.write(`${words.includes('-w') ? shown(state.items[id]) : id}\n`);
  else if (words[0] === 'delete-generic-password') delete state.items[id];
  return 0;
};
if (args[0] === '-i') {
  // Interactive: a command per line, words in double quotes; its own exit code is 0 whatever they did
  for (const line of fs.readFileSync(0, 'utf8').split('\n').filter(Boolean)) {
    if (line.length > 4095) continue;
    run([...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]));
  }
  save();
} else {
  const code = run(args);
  save();
  process.exitCode = code;
}
