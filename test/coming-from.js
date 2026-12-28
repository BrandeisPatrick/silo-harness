// docs/coming-from.md says what the habits of Claude Code and Codex do here. What it says of the command and of the
// rules is held against both: each option it names is one of silo's, each rule form is read as it says.
// (The slash commands have their own test, beside their table.)
// Run: npm run build && node test/coming-from.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { check, done } = require('./support/check.js');
const root = path.join(__dirname, '..');
const { fromClaude, parseRule } = require(path.join(root, 'dist/main/permissions/index.js'));

const page = fs.readFileSync(path.join(root, 'docs/coming-from.md'), 'utf8');
/** The rows of the first table under a heading: their cells */
const rows = (heading) => {
  const section = page.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
  return section.split('\n').filter((l) => l.startsWith('|')).slice(2).map((l) => l.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim()));
};
const code = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const help = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args, '--help'], { encoding: 'utf8' }).stdout;

// ---------- In the terminal ----------
const all = `${help()}\n${help('run')}`;
const terminal = rows('In the terminal');
const options = terminal.flatMap(([, here]) => code(here)).flatMap((c) => c.match(/--[a-z-]+/g) ?? []);
check('every option in the table of the terminal is one of silo\'s', options.length >= 8 && options.every((o) => all.includes(`${o} `)), options.filter((o) => !all.includes(`${o} `)));
const modes = code(terminal.find(([there]) => there.includes('--permission-mode'))[1]).slice(1);
check('… and the modes are all there are', modes.join() === require(path.join(root, 'dist/main/run.js')).RUN_MODES.join(), modes);
const commands = terminal.flatMap(([, here]) => code(here)).flatMap((c) => /^silo ([a-z]+)/.exec(c)?.[1] ?? []);
check('… and so is every command', commands.every((c) => help().includes(`\n  ${c} `)), commands);

// ---------- Rules ----------
const read = (text) => {
  const r = fromClaude(text);
  return 'error' in r ? null : 'error' in parseRule(r.text) ? null : r.text;
};
const forms = rows('Permission rules');
const [notOne] = forms.splice(forms.findIndex(([form]) => form.includes('!keep')), 1);
const same = (heldAs, form) => read(form) === heldAs;
for (const [form, here] of forms) {
  const written = code(form);
  const held = /^Held as/.test(here) ? code(here) : written;
  check(`${written.join(', ')}: ${/^Held as/.test(here) ? 'held as it says' : 'read as it stands'}`, written.length > 0 && written.every((w, i) => same(held[i] ?? held[0], w)), written.map(read));
}
check('what it calls no rule is none', code(notOne[0]).length === 2 && code(notOne[0]).every((w) => read(w) === null), code(notOne[0]).map(read));

done();
