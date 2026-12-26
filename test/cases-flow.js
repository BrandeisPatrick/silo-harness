// Cases of a flow (docs/cases.md): what a group of steps side by side came to, a step that is one of them, and what
// happens at the step a person signs. Child processes without electron against the mock model.
// Run: npm run build && node test/cases-flow.js
const path = require('node:path');
const { casesApp, call, projectDir } = require('./support/cases-app.js');
const { check, done, same } = require('./support/check.js');
const { outcomesOf } = require(path.join(projectDir, 'dist/main/flows/index.js'));

const FRAME = /\[Flow "[^"]+", step "([^"]+)"/g;
const tries = (r, name) => r.json?.columns[0]?.outcomes.find((o) => o.case === name)?.tries ?? [];
const gives = (result, more = {}) => call('finish_step', { outcome: 'done', result, ...more });

(async () => {
  const a = await casesApp('silo-cases-flow');
  let r;
  /** What each step of a flow says, by its name: a reply, or a function of how often it was asked in this conversation */
  const script = {};
  a.o.say = (asked, n) => {
    const step = [...asked.matchAll(FRAME)].pop()?.[1];
    const said = script[step];
    return typeof said === 'function' ? said(n) : said ?? gives(`${step} is done.`);
  };

  // ---------- Steps side by side ----------
  a.file('.silo-harness/flows/letter.md', `---
name: letter
description: Writes a letter.
asks:
  about: What about?
---
## Write
Write about {about}.

## Second look
- if not approved: back to Write, at most 1 time

### Tone
Is it friendly?

### Facts
Is it true?

## Tests
- run: echo 3 passed
`);
  const expects = (...lines) => `flow: letter\nexpect:\n${lines.map((l) => `  ${l}`).join('\n')}`;
  script.Tone = gives('Friendly.', { approved: true });
  script.Facts = gives('All true.', { approved: true });
  a.case('both', expects('Second look: approved', 'Tone: approved', 'Facts: approved', 'Tests: approved'), 'The water damage');
  r = await a.cases('--yes', '--allow', 'Bash(echo:*)');
  check('a group is what the flow takes it for: approved when all of it approved, and each of its steps can be named', r.code === 0 && tries(r, 'both')[0]?.state === 'passed' && tries(r, 'both')[0].checks.length === 4, tries(r, 'both')[0] ?? r);
  script.Facts = gives('No.', { approved: false, problems: ['The sum is wrong.'] });
  a.noCases();
  a.case('one', expects('Second look: approved'), 'The water damage');
  r = await a.cases('--yes');
  const [t] = tries(r, 'one');
  check('one that does not approve: the group did not, and the case fails', t?.state === 'failed' && /"Second look" could not go on/.test(t.why), t ?? r);
  const run = path.dirname(path.join(a.data, 'runs', 'cases', r.json.id, t.kept));
  const gave = Object.fromEntries(outcomesOf(path.dirname(run), path.basename(run)).map((s) => [s.step, s.approved]));
  check('… and so its script reads it', same(gave, { Write: undefined, 'Second look': false, Tone: true, Facts: false, Tests: undefined }), gave);
  a.noCases();
  a.case('odd', expects('Second look: fine', 'Tone: friendly'), 'The water damage');
  r = await a.silo('cases', '--yes');
  check('anything else can never come of them: a mistake with its line', r.code === 3 && /odd\.md:4: The step "Second look" gives approved or not approved\./.test(r.out) && /odd\.md:5: The step "Tone" gives approved or not approved\./.test(r.out), r.out);

  a.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
