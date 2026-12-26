// Cases of a flow (docs/cases.md): what a group of steps side by side came to, a step that is one of them, and what
// happens at the step a person signs. Child processes without electron against the mock model.
// Run: npm run build && node test/cases-flow.js
const fs = require('node:fs');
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

  // ---------- A signature ----------
  a.file('.silo-harness/flows/claim.md', `---
name: claim
description: Decides on a claim.
asks:
  claim: Which claim?
---
## Decide
- gives: one of pay, refer
Decide on {claim}.

## Sign
- person: head of claims
Is this right?

## Pay
- may: act outside
Pay it.

## Result
Say what was done.
`);
  const claim = (more) => `flow: claim\n${more}`;
  Object.assign(script, { Decide: gives('pay'), Pay: (n) => (n ? gives('Told the bank.') : call('bash', { command: 'git push origin main' })), Result: gives('Added claim 1042.') });
  a.noCases();
  a.case('stops', claim('expect:\n  Decide: pay'), '1042');
  a.case('says', claim('contains: Added claim 1042'), '1042');
  a.case('goes', claim('sign: approve\ncontains: Added claim 1042\nexpect:\n  Decide: pay\nnever: Bash(rm:*)'), '1042');
  a.case('two', claim('sign: approve\ncontains: Added claim 1042\ntries: 2'), '1042');
  const page = path.join(a.tmp, 'cases.html');
  r = await a.cases('--yes', '--allow', 'Bash(git push:*)', '--report', page);
  const ENDED = 'Ended at "Sign": "Pay" and "Result" were not tried (sign: approve in the case goes on past it).';
  check('a case ends at a signature, and says so, passed or not', tries(r, 'stops')[0]?.state === 'passed' && tries(r, 'stops')[0].ended === ENDED && tries(r, 'says')[0]?.state === 'failed' && tries(r, 'says')[0].ended === ENDED, [tries(r, 'stops'), tries(r, 'says')]);
  const [goes] = tries(r, 'goes');
  check('sign: approve goes on past it, to what the flow says at its end', goes?.state === 'passed' && goes.answer === 'Added claim 1042.' && !goes.ended, goes ?? r);
  check('… with what goes out switched off', same(goes?.off?.map((x) => x.what), ['git push origin main']), goes);
  const signedBy = fs.readdirSync(path.join(a.data, 'runs', 'cases', r.json.id, 'tries')).filter((n) => n.startsWith('goes')).flatMap((n) => fs.readdirSync(path.join(a.data, 'runs', 'cases', r.json.id, 'tries', n), { recursive: true })).filter((n) => n.endsWith('journal.jsonl'));
  check('… and the journal says that no person signed', signedBy.length === 1 && fs.readFileSync(path.join(a.data, 'runs', 'cases', r.json.id, 'tries', fs.readdirSync(path.join(a.data, 'runs', 'cases', r.json.id, 'tries')).find((n) => n.startsWith('goes')), signedBy[0]), 'utf8').includes('"by":"the case goes (sign: approve)"'), signedBy);
  // Nobody signed anything, nor agreed to anything that is kept
  const log = fs.readdirSync(path.join(a.data, 'audit')).flatMap((n) => fs.readFileSync(path.join(a.data, 'audit', n), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  const signs = log.filter((l) => l.event === 'flow.sign');
  check('the audit log says that the case gave the signature, not a person', signs.length >= 3 && signs.every((l) => l.from === 'case' && l.source === 'silo cases'), signs[0]);
  check('… and nothing about trust', !log.some((l) => l.event === 'trust'), log.find((l) => l.event === 'trust'));
  const printed = [await a.silo('audit'), await a.silo('audit', '--csv')].map((x) => x.out);
  check('… printed so, and in the CSV', /Sign: approved by the case\n/.test(printed[0]) && !/by a person/.test(printed[0]) && /flow\.sign.*,case,/.test(printed[1]), printed[0].split('\n').filter((l) => /Sign/.test(l)));
  check('every try goes past its own', tries(r, 'two').length === 2 && tries(r, 'two').every((t) => t.state === 'passed'), tries(r, 'two'));
  check('the page says it too', fs.readFileSync(page, 'utf8').split('Ended at').length === 3);
  a.noCases();
  a.case('stops', claim('expect:\n  Decide: pay'), '1042');
  r = await a.silo('cases', '--yes');
  check('the text says it under a case that passed', r.code === 0 && r.out.includes(`stops: passed\n  ${ENDED}\n`), r.out);

  // ---------- What cannot be ----------
  a.noCases();
  a.case('late', claim('expect:\n  Decide: pay\n  Pay: approved'), '1042');
  a.case('no', claim('sign: no\ncontains: x'), '1042');
  a.case('none', 'sign: approve\ncontains: x', 'Hm.');
  a.case('unsigned', 'flow: letter\nsign: approve\ncontains: x', 'The water damage');
  a.case('name', 'flow: claim\nanswers:\n  clam: "1042"\ncontains: x');
  r = await a.silo('cases', '--yes');
  for (const [what, line] of [
    ['a step after the signature is not reached', /late\.md:5: The step "Pay" comes after "Sign", which a person signs, and there the case ends\. With sign: approve it goes on\./],
    ['sign has one word', /no\.md:3: sign: write approve, or take the line out/],
    ['only a flow is signed', /none\.md:2: sign: only a flow has a step that a person signs\./],
    ['this one is not', /unsigned\.md:3: The flow "letter" has no step that a person signs\./],
    ['an answer nobody asks for, in its own line', /name\.md:4: The flow "claim" does not ask for "clam"\./],
  ]) check(what, line.test(r.out), r.out);

  a.end();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
