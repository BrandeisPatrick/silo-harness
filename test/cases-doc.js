// The worked example of docs/cases.md, run as it stands there: its files are taken from the page, and what `silo cases`
// prints is what the page shows, but for the cost, the time and the place. Also that the page names every key a case can
// have, and every exit code. Run: npm run build && node test/cases-doc.js
const fs = require('node:fs');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');
const { casesApp, call, projectDir } = require('./support/cases-app.js');

const doc = fs.readFileSync(path.join(projectDir, 'docs', 'cases.md'), 'utf8');
/** The blocks of the example that a file's name stands over */
const files = [...doc.split('## The file')[0].matchAll(/^`([\w.-]+)`:\n\n```\w+\n([\s\S]*?)^```$/gm)].map((m) => [m[1], m[2]]);
const shown = /^\$ (silo cases .*)\n([\s\S]*?)^```$/m.exec(doc);
/** Without what is otherwise on every machine */
const plain = (text) => text.replace(/\$\d+\.\d+/g, '$0').replace(/, \d[\d.]* (s|min)$/m, ', 1 s').replace(/Kept in .*/, 'Kept in').replace(/[ \t]+$/gm, '').trim();

(async () => {
  const a = await casesApp('silo-cases-doc');
  const { o } = a;
  check('the page has its files', same(files.map(([n]) => n), ['claim-1042.txt', 'claim-1042.md', 'letter-1042.md', 'short.sh']), files.map(([n]) => n));
  for (const [name, text] of files) a.file(`.silo-harness/cases/${name}`, text);
  let claims = 0;
  o.say = (asked, n) => {
    if (!asked.includes('policy limit is 40,000')) return 'I did not get the claim.';
    if (asked.includes('Write the letter')) return 'Dear customer, under clause 4 a handler looks at your claim now. You will hear from us this week.';
    return n ? '.' : call('give_answer', { decision: ++claims === 2 ? 'pay' : 'refer' });
  };
  o.judge = (text) => (text.includes('The letter is friendly, and promises nothing.') ? '{"answer":"yes","reason":"It names no amount."}' : '{"answer":"cannot tell","reason":"?"}');
  const args = shown[1].split(' ').slice(1);
  let r = await a.silo(...args.filter((x) => x !== '--yes'));
  check('without --yes the script is shown, and nothing runs', r.code === 2 && r.err.includes('At most so many words') && claims === 0, r);
  r = await a.silo(...args);
  check('it prints what the page shows', plain(r.out) === plain(shown[2]) && r.code === 1, [plain(r.out), plain(shown[2])]);

  // ---------- The page and the reader ----------
  const { GRADERS } = require(path.join(projectDir, 'dist/main/cases/parse.js'));
  const row = (key) => new RegExp(`^\\|[^|]*\`${key}\``, 'm').test(doc);
  a.noCases();
  a.case('all', 'nothing: x', 'x');
  r = await a.silo('cases', 'list');
  const keys = /They are: (.*?)\.$/m.exec(r.out)?.[1].split(', ') ?? [];
  check('every key has its row', keys.length > 15 && keys.every((k) => row(k) || k === 'answers' || k === 'schema') && GRADERS.every(row) && doc.includes('`answers`') && doc.includes('`schema:'), keys.filter((k) => !row(k)));
  a.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
