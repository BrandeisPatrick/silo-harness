// Who may sign a run of the command line in the app (docs/flows.md, "Who may sign"): the page says it before anybody
// signs, as for a run of the app, and an account that may not leaves the run where it is. And what a person let through is
// not approved, in the audit log either.
// Run: npm run build && node test/flows-command-signers.js
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, gives, stuck, projectDir, dist } = require('./support/flow-app.js');
const { check, same, done, waitFor } = require('./support/check.js');
const { localUser } = dist('flows/signature.js');

const TWO = (finance, more = '') => `---\nname: pay\ndescription: Pays.\n---\n## Count\nCount.\n\n## Finance signs\n- person: ${finance}\n- gets: Count\n- if not approved: back to Count\nRight?\n\n## Purchasing signs\n- person: purchasing\n- gets: Count\n${more}Right?\n\n## Pay\nPay.\n`;

(async () => {
  let user = 'patrick';
  const t = (await flowApp('flows-command-signers', { who: () => user })).open();
  const audit = [];
  t.app.provide('audit', { note: (n) => audit.push(n), noteNow: (n) => audit.push(n) });
  const signs = () => audit.filter((n) => n.event === 'flow.sign').map((n) => [n.run, n.change]);
  t.script.Count = gives('12 orders.');
  t.script.Pay = gives('Paid.');
  fs.writeFileSync(path.join(t.home, 'settings.json'), JSON.stringify({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${t.port}/v1`, apiKey: 'k', model: 'mock' }, prices: { mock: { input: 1, output: 1 } } }));
  const data = path.join(t.tmp, 'data');
  const silo = (...args) => new Promise((resolve) => execFile(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), 'run', ...args, '--json'], { cwd: t.project, env: { ...process.env, HOME: path.join(t.tmp, 'home'), SILO_HARNESS_USER_DATA: data } }, (_e, out) => resolve(JSON.parse(out))));
  const theirs = (id) => path.join(data, 'runs', 'flows', id);
  const lines = (id) => fs.readFileSync(path.join(theirs(id), 'journal.jsonl'), 'utf8').trim().split('\n').length;
  /** Nothing of it is the app's, and nothing was written into it */
  const untouched = (id, n) => lines(id) === n && !fs.existsSync(path.join(data, 'flows', id)) && !fs.existsSync(path.join(theirs(id), 'lock'));

  // ---------- The flow names who signs ----------
  {
    t.flow('pay', TWO('finance director (mriedel, jdoe)'));
    const { run: id, state, waits } = await silo('--flow', 'pay');
    check('a command stops at the signature', state === 'waiting' && waits.step === 'Finance signs', [state, waits]);
    const n = lines(id);
    const MAY_NOT = 'mriedel or jdoe has to sign this, as the flow says. You are patrick.';
    const page = (await t.rpc('flows.run', id)).signoff;
    check('the page in the app says who has to sign it, so that it has no Approve', page.mayNot === MAY_NOT, page);
    const no = await t.sign(id, true);
    check('an account that may not sign is refused, and the run stays where it is', !no.ok && no.error === MAY_NOT && untouched(id, n), [no, lines(id), n]);
    check('… and the try is in the audit log', same(signs(), [[id, 'refused']]), signs());
    const out = await t.rpc('flows.leaveOut', id, { step: page.step, hash: page.hash, files: ['a.log'] });
    check('nor does it say what is left out of the signature', !out.ok && out.error === MAY_NOT && untouched(id, n), out);
    user = 'JDoe';
    const now = t.run(id).signoff;
    check('the one who may has nothing in the way', now.mayNot === undefined && now.hash === page.hash, now);
    const yes = await t.sign(id, true);
    await waitFor(() => t.run(id).signoff?.step === 'Purchasing signs', 15000, 'the second signature');
    check('… signs, and the run is the app’s from there on', yes.ok && !fs.existsSync(theirs(id)) && same(signs().at(-1), [id, 'approved']) && t.journal(id).filter((e) => e.t === 'signed').every((e) => e.by === 'JDoe' && same(e.may, { who: ['mriedel', 'jdoe'], by: 'flow' })), yes);
    check('who signs twice as two people reads it, as on any run of the app', t.run(id).signoff.twice === 'The same account signed "Finance signs".', t.run(id).signoff);
    user = 'patrick';
    const other = (await silo('--flow', 'pay')).run;
    const back = await t.sign(other, false, 'Count again.');
    await waitFor(() => t.journal(other).filter((e) => e.t === 'ask').length === 2, 15000, 'it is counted again');
    check('sent back is it by anybody, here as there', back.ok && !fs.existsSync(theirs(other)) && t.toldTo(t.step(other, 'Count').sessions[0].id).some((x) => x.includes('Count again.')), back);
  }

  // ---------- One account, two people ----------
  {
    t.flow('pay', TWO('finance'));
    const { run: id } = await silo('--flow', 'pay');
    await silo('--resume', id, '--approve');
    const n = lines(id);
    user = localUser();
    check('signed on the command line, and the same account has the second one here: the page says so', t.run(id).signoff.step === 'Purchasing signs' && t.run(id).signoff.twice === 'The same account signed "Finance signs".' && untouched(id, n), t.run(id).signoff);
    user = 'patrick';
    check('… and not to another account', t.run(id).signoff.twice === undefined, t.run(id).signoff);
    t.flow('pay', TWO('finance', '- other than: Finance signs\n'));
    const { run: apart } = await silo('--flow', 'pay');
    await silo('--resume', apart, '--approve');
    user = localUser();
    const m = lines(apart);
    const no = await t.sign(apart, true);
    check('where the flow wants somebody else, it takes nothing over either', !no.ok && no.error === t.run(apart).signoff.mayNot && /You signed "Finance signs" as /.test(no.error) && untouched(apart, m), no);
  }

  // ---------- What is let through ----------
  {
    t.script.Try = stuck('No access.');
    const id = await t.start('try', '## Try\nTry it.\n\n## Pay\n- gets: Try\nPay.');
    await t.until(id, 'stuck');
    const back = signs().length;
    await t.sign(id, true);
    await t.until(id, 'done');
    check('the audit log says let through, and not approved', same(signs().slice(back), [[id, 'let through']]), signs().slice(back));
  }

  await t.end();
  done();
})();
