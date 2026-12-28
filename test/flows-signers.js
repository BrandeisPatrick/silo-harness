// Who may sign what (docs/flows.md, "Who may sign"): the accounts an organisation, the person's settings or the flow
// itself name for a step, a step that wants another person than an earlier one had, and what is said when one account
// signed twice. With what somebody might try to get round it.
// Run: npm run build && node test/flows-signers.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { flowApp, gives, projectDir, dist } = require('./support/flow-app.js');
const { check, same, done, waitFor } = require('./support/check.js');
const managed = require('./support/managed.js');
const { startMock } = require('./support/mock-model.js');
const { parseFlow, whatDecides } = { ...dist('flows/parse.js'), ...dist('flows/change.js') };
const { checkSetting } = dist('config/index.js');
const { yoursAlone } = dist('config/project-scope.js');
const { localUser } = dist('flows/signature.js');

const parse = (body) => parseFlow(`---\nname: pay\ndescription: Pays.\n---\n${body}`, { file: '/pay.md', source: 'project' });
const TWO = (a, b, more = '') => `## Count\nCount.\n\n## Finance signs\n- person: ${a}\n- gets: Count\nRight?\n\n## Purchasing signs\n- person: ${b}\n- gets: Count\n${more}Right?\n\n## Pay\nPay.\n`;

(async () => {
  // ---------- What a file can say ----------
  {
    const step = (person, more = '') => parse(TWO('finance', person, more)).steps[2];
    const problems = (person, more) => parse(TWO('finance', person, more)).problems;
    check('accounts stand in brackets after who signs', same([step('finance director (mriedel, jdoe)').person, step('finance director (mriedel, jdoe)').signers], ['finance director', ['mriedel', 'jdoe']]));
    check('without brackets everything is as it was', step('head of sales').person === 'head of sales' && step('head of sales').signers === undefined);
    const odd = parse(TWO('finance', 'head of sales (when Bob is away)'));
    check('brackets that hold no account names hold nobody to anything, and that is said', odd.steps[2].signers === undefined && odd.steps[2].person === 'head of sales (when Bob is away)' && odd.problems.length === 1 && odd.problems[0].warning && /account/.test(odd.problems[0].text), odd.problems);
    check('other than: an earlier signature', same(step('you', '- other than: finance signs\n').otherThan, ['Finance signs']) && !problems('you', '- other than: Finance signs\n').length, problems('you', '- other than: Finance signs\n'));
    check('… a step that is not there, one that nobody signs, and a step that no person does', [problems('you', '- other than: Finanz signs\n'), problems('you', '- other than: Count\n'), parse('## A\n- person: you\nA?\n\n## B\n- other than: A\nB.').problems].every((p) => p.length === 1 && !p[0].warning), [problems('you', '- other than: Finanz signs\n'), problems('you', '- other than: Count\n'), parse('## A\n- person: you\nA?\n\n## B\n- other than: A\nB.').problems]);
    const [was, now] = [parse(TWO('finance (mriedel)', 'you', '- other than: Finance signs\n')), parse(TWO('finance (mallory)', 'you'))];
    const said = whatDecides(was, now);
    check('a changed flow says that others may sign now', said.some((l) => /mallory/.test(l) && /mriedel/.test(l)) && said.some((l) => /Purchasing signs/.test(l) && /Finance signs/.test(l)), said);
  }

  // ---------- Where it can be set ----------
  check('a setting: who may sign as what', checkSetting('flows.signers', { 'finance director': ['mriedel'], '*': [] }) === null && checkSetting('flows.signers', { a: 'b' }) !== null && checkSetting('flows.signers', { a: ['m riedel'] }) !== null && checkSetting('flows.signers', { 'a (b)': ['c'] }) !== null && checkSetting('flows.signers', ['a']) !== null);
  check("a project's file may not set it", /may not set flows/.test(yoursAlone('flows') ?? ''), yoursAlone('flows'));

  let user = 'patrick';
  const org = managed.place(projectDir);
  const t = await flowApp('flows-signers', { who: () => user });
  t.open();
  const audit = [];
  t.app.provide('audit', { note: (n) => audit.push(n), noteNow: (n) => audit.push(n) });
  t.script.Count = gives('12 orders.');
  t.script.Pay = gives('Paid.');
  const again = async (id, step) => (await waitFor(() => t.run(id).signoff?.step === step, 15000, `"${step}" waits`), t.run(id).signoff);
  const settings = (signers) => t.app.updateConfig({ flows: signers ? { signers } : undefined });
  const begin = async (name, text) => {
    const id = await t.start(name, text);
    await again(id, 'Finance signs');
    return id;
  };

  // ---------- Nothing is said ----------
  {
    const id = await begin('open', TWO('finance director', 'head of purchasing'));
    check('nobody said who may sign: whoever sits here does, as before', t.run(id).signoff.mayNot === undefined && t.run(id).signoff.twice === undefined && (await t.sign(id, true)).ok);
    const next = await again(id, 'Purchasing signs');
    check('the second signature of the same account is told of as that, before it is given', next.twice === 'The same account signed "Finance signs".', next.twice);
    check('… and it can be given', (await t.sign(id, true)).ok);
    await t.until(id, 'done');
    const r = dist('flows/index.js').readRecord(t.runs.folderOf(id), { now: 1, by: 'x' });
    const md = dist('flows/index.js').recordAs(r, 'markdown');
    check('the record has both', same(r.signatures.map((s) => s.sameAs), [undefined, ['Finance signs']]) && md.includes('The same account signed "Finance signs"') && /Nobody had said which accounts may sign as finance director/.test(md), md.slice(md.indexOf('## Signatures'), md.indexOf('## Signatures') + 1800));
    const you = await begin('you', TWO('you', 'you'));
    await t.sign(you, true);
    check('who signs twice as themselves is not told that they are the same', (await again(you, 'Purchasing signs')).twice === undefined);
    t.runs.stop(you);
  }

  // ---------- The flow names them ----------
  {
    const id = await begin('named', TWO('finance director (mriedel, jdoe)', 'you', '- other than: Finance signs\n'));
    const { mayNot, person } = t.run(id).signoff;
    check('somebody else reads who has to sign, and as whom they sit here', person === 'finance director' && /^mriedel or jdoe has to sign this/.test(mayNot) && /patrick/.test(mayNot), mayNot);
    const no = await t.sign(id, true);
    check('… and signs nothing', !no.ok && /mriedel or jdoe/.test(no.error) && !t.journal(id).some((e) => e.t === 'signed'), no);
    user = 'MRiedel';
    check('one of them does, whatever the case of the name', t.run(id).signoff.mayNot === undefined && (await t.sign(id, true)).ok);
    const next = await again(id, 'Purchasing signs');
    check('the same account may not sign where another one has to', /You signed "Finance signs"/.test(next.mayNot) && !(await t.sign(id, true)).ok, next);
    user = 'root';
    check('nor does root, who is nobody', /root/.test(t.run(id).signoff.mayNot ?? '') && !(await t.sign(id, true)).ok, t.run(id).signoff.mayNot);
    user = 'jdoe (user namespace)';
    check('nor a name one can give oneself', !(await t.sign(id, true)).ok);
    user = 'patrick';
    check('another one does', (await t.sign(id, true)).ok);
    await t.until(id, 'done');
    const r = dist('flows/index.js').readRecord(t.runs.folderOf(id), { now: 1, by: 'x' });
    const md = dist('flows/index.js').recordAs(r, 'markdown');
    check('the record says who might have signed, and who said so', same(r.signatures[0].may, { who: ['mriedel', 'jdoe'], by: 'flow' }) && md.includes('May sign: mriedel, jdoe, as the flow says') && md.includes('Not by who signed "Finance signs"'), md.slice(md.indexOf('## Signatures'), md.indexOf('## Signatures') + 1800));
    const back = await begin('back', TWO('finance director (mriedel)', 'you').replace('- gets: Count\nRight?', '- gets: Count\n- if not approved: back to Count\nRight?'));
    check('who may not sign can still say what is wrong', (await t.sign(back, false, 'Three are missing.')).ok && t.journal(back).some((e) => e.t === 'signed' && !e.approve));
    t.runs.stop(back);
  }

  // ---------- The settings, and an organisation's ----------
  {
    const id = await begin('set', TWO('Finance  Director', 'you (patrick)'));
    settings({ 'finance director': ['mriedel'] });
    check('your own settings hold, however the role is written', /^mriedel has to sign this/.test(t.run(id).signoff.mayNot) && /your settings/.test(t.run(id).signoff.mayNot), t.run(id).signoff.mayNot);
    org.write({ flows: { signers: { 'finance director': ['jdoe'] } } });
    check("your organisation's word goes first", /^jdoe has to sign this, as your organisation set it/.test(t.run(id).signoff.mayNot), t.run(id).signoff.mayNot);
    settings({ 'finance director': ['patrick'] });
    check('… whatever yours say', /^jdoe/.test(t.run(id).signoff.mayNot) && !(await t.sign(id, true)).ok);
    user = 'jdoe';
    check('… and who it names signs', (await t.sign(id, true)).ok);
    const next = await again(id, 'Purchasing signs');
    check('of what it does not speak the flow does', /^patrick has to sign this, as the flow says/.test(next.mayNot), next.mayNot);
    org.write({ flows: { signers: { '*': ['jdoe'] } } });
    check('* is for whatever a flow calls it', t.run(id).signoff.mayNot === undefined, t.run(id).signoff.mayNot);
    org.write({ flows: { signers: { YOU: ['patrick', 'jdoe'], '*': [] } } });
    check('a flow can make the list shorter', /^patrick has to sign this/.test(t.run(id).signoff.mayNot), t.run(id).signoff.mayNot);
    t.runs.stop(id);

    user = 'patrick';
    const ways = ['finance director (patrick)', 'finance director (see below)', ' FINANCE DIRECTOR', 'finance\u00a0director', 'finance\u200b director', 'finance director (', 'ｆinance director'];
    org.write({ flows: { signers: { 'finance director': ['jdoe'] } } });
    for (const [i, person] of ways.entries()) {
      const x = await begin(`way${i}`, TWO(person, 'you'));
      check(`written as ${JSON.stringify(person)} it is still the finance director`, /^jdoe has to sign this, as your organisation/.test(t.run(x).signoff.mayNot ?? ''), t.run(x).signoff);
      t.runs.stop(x);
    }
    const x = await begin('other', TWO('finance directress', 'you'));
    check('another word is another one', t.run(x).signoff.mayNot === undefined);
    org.write({ flows: { signers: { 'finance director': ['jdoe'], '*': [] } } });
    check('… unless * says that nobody signs as anything else', /Nobody may sign as finance directress/.test(t.run(x).signoff.mayNot), t.run(x).signoff.mayNot);
    org.write({ flows: { signers: { 'finance director': 'jdoe' } } });
    check('an organisation\'s list that cannot be read closes', /Nobody may sign/.test(t.run(x).signoff.mayNot ?? ''), t.run(x).signoff.mayNot);
    org.write({ flows: { signers: { 'finance director': ['jdoe'] } } });
    org.part('10-more', { flows: { signers: { 'Head of Purchasing': ['mriedel'] } } });
    t.runs.stop(x);
    const y = await begin('files', TWO('head of purchasing', 'finance director'));
    check('several of its files add up', /^mriedel has to sign this/.test(t.run(y).signoff.mayNot), t.run(y).signoff.mayNot);
    const { step, hash } = t.run(y).signoff;
    check('who may not sign leaves no file out of it either', !(await t.rpc('flows.leaveOut', y, { step, hash, files: ['x.log'] })).ok);
    const { step: s2, hash: h2 } = t.run(y).signoff;
    check('a case signs in its copy, whoever may: the journal says that it was one', (await t.runs.sign(y, { step: s2, hash: h2, approve: true, via: 'case' })).ok && t.journal(y).some((e) => e.t === 'signed' && e.via === 'case'));
    await again(y, 'Purchasing signs');
    audit.length = 0;
    await t.sign(y, true);
    check('and the audit log has the try', audit.length === 1 && audit[0].event === 'flow.sign' && audit[0].change === 'refused', audit);
    t.runs.stop(y);
    org.clear();
    settings(null);
  }
  await t.end();

  // ---------- In a terminal ----------
  {
    const mock = await startMock();
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'signers-cli-')));
    const [home, data, project] = ['home', 'data', 'project'].map((n) => (fs.mkdirSync(path.join(tmp, n), { recursive: true }), path.join(tmp, n)));
    const conf = path.join(home, '.silo-harness');
    fs.mkdirSync(path.join(conf, 'flows'), { recursive: true });
    fs.writeFileSync(path.join(conf, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'm' } } }));
    fs.writeFileSync(path.join(conf, 'flows', 'pay.md'), '---\nname: pay\ndescription: Pays.\n---\n## Finance signs\n- person: finance director\nRight?\n\n## Pay\n- run: echo paid\n');
    org.write({ flows: { signers: { 'finance director': ['jdoe'] } } });
    const env = { ...org.env(), HOME: home, SILO_HARNESS_USER_DATA: data };
    for (const k of ['SILO_HARNESS_CONFIG_DIR', 'SILO_AGENT_SESSION', 'ELECTRON_RUN_AS_NODE']) delete env[k];
    // (the project says something else, which counts for nothing)
    fs.mkdirSync(path.join(project, '.silo-harness'));
    fs.writeFileSync(path.join(project, '.silo-harness', 'settings.json'), JSON.stringify({ flows: { signers: { 'finance director': [localUser()] } } }));
    const silo = (args, more = {}) => spawnSync(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'run', ...args], { cwd: project, env: { ...env, ...more }, encoding: 'utf8', timeout: 60000, input: '' });
    const first = silo(['--flow', 'pay']);
    const id = /(\d{8}-\d{6}-[0-9a-f]{6})/.exec(first.stderr)?.[1];
    check('the command says who has to sign, and offers no --approve', first.status === 4 && /jdoe has to sign this, as your organisation set it/.test(first.stderr) && !/--approve/.test(first.stderr) && /--send-back/.test(first.stderr), first);
    const journal = () => fs.readFileSync(path.join(data, 'runs', 'flows', id, 'journal.jsonl'), 'utf8');
    const tries = [
      ['as they are', {}],
      ['with another user name', { USER: 'jdoe', LOGNAME: 'jdoe', USERNAME: 'jdoe', SUDO_USER: 'jdoe' }],
      ['with another HOME', { HOME: path.join(tmp, 'jdoe') }],
      ['with other settings', { SILO_HARNESS_CONFIG_DIR: path.join(tmp, 'other') }],
    ];
    fs.mkdirSync(path.join(tmp, 'other'));
    fs.writeFileSync(path.join(tmp, 'other', 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'm' } }, flows: { signers: { 'finance director': [localUser()] } } }));
    fs.mkdirSync(path.join(tmp, 'jdoe'));
    for (const [how, more] of tries) {
      const r = silo(['--resume', id, '--approve'], more);
      check(`${how} it stays unsigned`, r.status !== 0 && /jdoe/.test(r.stderr) && !journal().includes('"t":"signed"'), r);
    }
    if (process.platform === 'linux' && process.getuid() === 0 && spawnSync('unshare', ['-U', '--map-user=1', 'true']).status === 0) {
      const as = spawnSync('unshare', ['-U', '--map-user=1', process.execPath, '-e', `console.log(require(${JSON.stringify(path.join(projectDir, 'dist/main/flows/signature.js'))}).localUser())`], { encoding: 'utf8' }).stdout.trim();
      check('a name somebody gave themselves in a user namespace is marked as that', / \(user namespace\)$/.test(as), as);
    }
    const json = JSON.parse(silo(['--resume', id, '--json']).stdout);
    check('as JSON a script reads it too', /jdoe/.test(json.waits?.mayNot ?? ''), json.waits);
    org.write({ flows: { signers: { 'finance director': [localUser()] } } });
    const last = silo(['--resume', id, '--approve', '--allow', 'Bash(echo:*)']);
    check('and who may, does', last.status === 0 && journal().includes('"t":"signed"'), last);
    mock.close?.();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  org.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
