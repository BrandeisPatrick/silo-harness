// What `silo run` says was refused (docs/reference.md): everything that was, by whom and why. A rule of the user's or of
// the organisation, its list of websites, a hook, Plan mode, and what nobody was there to allow; in a flow too, in
// --json, in --stream and in the text. Run: npm run build && node test/silo-run-refused.js
const fs = require('node:fs');
const path = require('node:path');
const { casesApp, call, projectDir } = require('./support/cases-app.js');
const { check, done, same } = require('./support/check.js');
const managed = require('./support/managed.js');

(async () => {
  const a = await casesApp('silo-refused');
  const org = managed.place(projectDir);
  const run = (args, dir = a.cwd) => a.start(['run', ...args], { env: org.env(a.env), cwd: dir }).ended;
  org.write({ permissions: { deny: ['Read(//**/secret.txt)', 'Bash(curl:*)'] }, policy: { use: { web: { allow: ['docs.acme.test'] } } } });
  a.settings({ permissions: { deny: ['Bash(rm:*)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'grep -q "touch hooked" || exit 0; echo "not on a Friday" >&2; exit 2' }] }] } });
  a.file('secret.txt', 'x');
  a.file('a.txt', 'x');
  const wants = [
    ['read_file', { path: 'secret.txt' }],
    ['bash', { command: 'curl -s https://docs.acme.test/x' }],
    ['web_fetch', { url: 'https://elsewhere.example/page' }],
    ['bash', { command: 'rm a.txt' }],
    ['bash', { command: 'touch hooked' }],
    ['bash', { command: 'touch made' }],
    ['read_file', { path: 'a.txt' }],
    ['bash', { command: 'rm a.txt' }],
  ];
  a.o.say = (_asked, n) => (n < wants.length ? call(...wants[n]) : 'Done what I could.');
  let r = await run(['--json', 'do it']);
  let j = JSON.parse(r.out);
  const short = (refused) => refused.map((x) => [x.action, x.by, x.rule ?? x.hook ?? '']);
  check('everything that was refused is there once, with who refused it: exit 0 as before', r.code === 0 && same(short(j.refused), [
    ['read_file secret.txt', 'organisation', 'permissions.deny: Read(//**/secret.txt)'],
    ['curl -s https://docs.acme.test/x', 'organisation', 'permissions.deny: Bash(curl:*)'],
    ['open https://elsewhere.example/page', 'organisation', 'policy.use.web.allow'],
    ['rm a.txt', 'rule', 'Bash(rm:*)'],
    ['touch hooked', 'hook', j.refused[4]?.hook],
    ['touch made', 'nobody', ''],
  ]), j.refused);
  check('… each but the last with why, in words, and only that one with a rule that would allow it', j.refused.slice(0, 5).every((x) => x.reason && !x.allow) && /not on a Friday/.test(j.refused[4].reason) && same(j.refused[5].allow, ['Bash(touch made:*)']) && !j.refused.some((x) => /Do not retry/.test(x.reason)), j.refused);

  r = await run(['do it']);
  const says = (word, what) => r.err.split('\n').some((l) => l.startsWith(`  ${word}`) && l.includes(what));
  check('the text calls each of them refused, and nothing else', ['secret.txt', 'curl', 'elsewhere.example', 'rm a.txt', 'touch hooked', 'touch made'].every((x) => says('refused', x)) && says('ok', 'read_file a.txt') && !/failed/.test(r.err), r.err);
  check('… and says at the end what nobody was there to allow apart from what may not be', /1 action was refused, since nobody was there to allow it:\n  touch made\nTo allow next time: --allow 'Bash\(touch made:\*\)'\n5 actions were refused:\n  read_file secret\.txt \(your organisation: permissions\.deny: Read\(\/\/\*\*\/secret\.txt\)\)\n/.test(r.err) && /\n  rm a\.txt \(the rule Bash\(rm:\*\)\)\n  touch hooked \(a hook: not on a Friday\)/.test(r.err), r.err);

  r = await run(['--stream', 'do it']);
  const events = r.out.trim().split('\n').map((l) => JSON.parse(l));
  const refused = events.filter((e) => e.type === 'refused');
  check('--stream: each before the end of its call', refused.length === 7 && refused.every((e) => events.indexOf(e) < events.findIndex((x) => x.type === 'tool_end' && x.id === e.id)), refused);

  // ---------- Plan mode, and Auto mode's check ----------
  const from = wants.splice(0);
  wants.push(['bash', { command: 'touch planned' }]);
  r = await run(['--json', '--mode', 'plan', 'do it']);
  j = JSON.parse(r.out);
  check('what Plan mode does not do is there too', same(short(j.refused), [['touch planned', 'mode', '']]), j.refused);
  wants.splice(0, 1, ...from);

  // ---------- A flow ----------
  a.file('.silo-harness/flows/look.md', '---\nname: look\ndescription: Looks.\n---\n## Look\nLook at it.\n');
  a.o.say = (_asked, n) => (n < wants.length ? call(...wants[n]) : call('finish_step', { outcome: 'done', result: 'Looked.' }));
  r = await run(['--json', '--yes', '--flow', 'look']);
  j = JSON.parse(r.out);
  check('a flow says the same', r.code === 0 && same(short(j.refused).map((x) => x[1]).sort(), ['flow', 'hook', 'organisation', 'organisation', 'organisation', 'rule']), [r.err, j.refused]);
  r = await run(['--yes', '--flow', 'look']);
  check('… as text, by its step', /refused {6}Look: rm a\.txt/.test(r.err) && /6 actions were refused:/.test(r.err) && /touch made \(this step of the flow only looks/.test(r.err), r.err);

  org.end();
  a.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
