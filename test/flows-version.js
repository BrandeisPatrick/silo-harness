// Which version of a plugin a run goes by (docs/flows.md, "The record of a run"): it stands in the first line, the list,
// the record and the audit log. A run that waits while another version is installed, or while its flow's file has
// changed, says so at the signature, and nobody signs without having seen that.
// Run: npm run build && node test/flows-version.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { gives } = require('./support/flow-app.js');
const { tmp, silo, cwd, data, env, write, run, record, flow, mine, runName, suite } = require('./support/flow-cli.js');
const { check, same } = require('./support/check.js');

suite(async ({ script, settings }) => {
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [silo, ...args], { cwd, env, encoding: 'utf8', input: '' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const src = path.join(tmp, 'src', 'contracts-kit');
  const version = (v, more = '') => {
    write(path.join(src, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'contracts-kit', version: v, description: 'A kit.' }));
    write(path.join(src, 'flows/contract.md'), flow('contract', `## Read\n- agent: reader\nRead it.${more}\n\n## Sign\n- person: legal\nIs it right?\n\n## Send\n- agent: reader\nSend it.`));
    write(path.join(src, 'agents/reader.md'), `---\nname: reader\ndescription: Reads.\n---\nYou read, version ${v}.\n`);
  };
  const listed = () => JSON.parse(cli('flow', 'list', '--json').out).runs;
  const audit = (event) => cli('audit', '--json').out && JSON.parse(cli('audit', '--json').out).lines.filter((l) => l.event === event);
  script.Read = gives('One clause is missing.');
  script.Send = gives('Sent');
  settings({ audit: { log: true } });
  version('0.1.1');
  let r = cli('plugin', 'install', src, '--yes');
  check('the kit is installed', r.code === 0, r);
  version('0.1.2', ' All of it.');
  r = cli('plugin', 'update', 'contracts-kit', '--yes');
  check('… and updated', r.code === 0 && /0\.1\.2/.test(r.out + r.err), r);

  // ---------- Where the version stands ----------
  r = await run('--flow', 'contract', '--yes', '--json');
  const started = JSON.parse(r.out);
  check('the result names the plugin and its version', started.plugin === 'contracts-kit 0.1.2' && started.state === 'waiting', started);
  const id = started.run;
  const second = await run('--flow', 'contract', '--yes');
  check('… and so does the first line', /contract \(contracts-kit 0\.1\.2\), /.test(second.err), second.err);
  check('silo flow list has it', listed().every((x) => x.plugin === 'contracts-kit 0.1.2') && /PLUGIN/.test(cli('flow', 'list').out) && /contracts-kit 0\.1\.2/.test(cli('flow', 'list').out), cli('flow', 'list').out);
  let rec = JSON.parse((await record(id, '--json')).out).record;
  check('the record has it, and exactly which one', rec.plugin?.name === 'contracts-kit' && rec.plugin.version === '0.1.2' && /^[0-9a-f]{40,}$/.test(rec.plugin.hash), rec.plugin);
  check('… as text too', /\| Plugin \| contracts-kit 0\.1\.2, /.test((await record(id)).out), (await record(id)).out.slice(0, 900));
  check('nothing is said while the same version is installed', !started.waits.flowNow && !/goes by/.test(second.err), started.waits);

  // ---------- Another version is installed while it waits ----------
  r = cli('plugin', 'rollback', 'contracts-kit');
  check('the version before is put back', r.code === 0 && /0\.1\.1/.test(r.out), r);
  const line = audit('plugin').at(-1);
  check('the audit log calls it that, with both versions', line.change === 'rolled back' && line.was === '0.1.2' && line.value.startsWith('0.1.1'), line);
  check('… in words', /plugin contracts-kit: rolled back from 0\.1\.2 to 0\.1\.1/.test(cli('audit').out), cli('audit').out);
  check('an update has both too', audit('plugin').some((l) => l.change === 'updated' && l.was === '0.1.1' && l.value.startsWith('0.1.2')), audit('plugin'));
  const SAYS = 'This run goes by contracts-kit 0.1.2; installed is 0.1.1.';
  r = await run('--resume', id, '--approve');
  check('nobody signs without having seen it: they are asked again', r.code === 4 && r.err.includes('contracts-kit changed since this was shown. Look at it again, then sign.') && r.err.includes(SAYS), r);
  r = await run('--resume', id);
  check('… and the line stands with what is to be signed', r.code === 4 && r.err.includes(SAYS), r);
  r = await run('--resume', id, '--approve');
  check('then the signature counts, and the run goes on', r.code === 0 && r.out === 'Sent\n', r);
  rec = JSON.parse((await record(id, '--json')).out).record;
  check('the record says it beside the signature', rec.signatures.length === 1 && rec.signatures[0].flowNow === SAYS && rec.signatures[0].answer === 'approved', rec.signatures);
  const part = (name) => rec.steps.find((s) => s.step === name).parts[0];
  check('… and at the step whose agent came from the other version', part('Send').installed === 'contracts-kit 0.1.1' && part('Read').installed === undefined, [part('Read'), part('Send')]);
  check('… as text too', (await record(id)).out.includes(SAYS) && /Installed by then: contracts-kit 0\.1\.1/.test((await record(id)).out), (await record(id)).out);
  const signed = audit('flow.sign').at(-1);
  check('the audit line of the signature names the version the run goes by', signed.plugin === 'contracts-kit 0.1.2', signed);
  check('… in words', /flow contract: Sign of contracts-kit 0\.1\.2: approved by a person/.test(cli('audit').out), cli('audit').out);
  check('… and in the CSV', /(^|,)plugin(,|\n)/.test(cli('audit', '--csv').out.split('\n')[0]) && /contracts-kit 0\.1\.2/.test(cli('audit', '--csv').out));
  check('the start of a step names it too', audit('run.start').filter((l) => l.origin === 'flow').every((l) => l.plugin === 'contracts-kit 0.1.2') && audit('run.start').length > 0, audit('run.start'));

  // ---------- Going on with the flow of another version ----------
  const kit = (v, question) => {
    version(v);
    write(path.join(src, 'check.sh'), `echo checked by ${v}\n`);
    write(path.join(src, 'flows/contract.md'), flow('contract', `## Read\nRead it.\n\n## Check\n- run: sh "\${CLAUDE_PLUGIN_ROOT}/check.sh"\n\n## Sign\n- person: legal\n${question}`));
    return cli('plugin', fs.existsSync(path.join(env.SILO_HARNESS_CONFIG_DIR, 'plugins', 'contracts-kit')) ? 'update' : 'install', 'contracts-kit', '--yes');
  };
  r = kit('0.2.0', 'Is it right?');
  check('another version, with a script', r.code === 0 && /0\.2\.0/.test(r.out + r.err), r);
  const was = JSON.parse((await run('--flow', 'contract', '--yes', '--mode', 'bypass', '--json')).out);
  check('its script runs', was.state === 'waiting' && /checked by 0\.2\.0/.test((await record(was.run)).out), was);
  kit('0.2.1', 'Is it right, and all of it?');
  r = await run('--flow', 'contract', '--yes', '--mode', 'bypass', '--keep', was.run);
  // (the run before is named first)
  const next = /^([\d-]+-[0-9a-f]{6}) {2}/m.exec(r.err)?.[1];
  check('before it starts it says which version each goes by', r.code === 4 && r.err.includes('The run before went by contracts-kit 0.2.0, and this one goes by contracts-kit 0.2.1'), r.err);
  check('… keeps what is the same, and runs the script of the new version', r.err.includes(`Kept from the run ${was.run}: Read`) && r.err.includes('Check: it names a file of its plugin, which has another version now'), r.err);
  rec = JSON.parse((await record(next, '--json')).out).record;
  check('the record has both versions, exactly', rec.plugin.version === '0.2.1' && rec.goesOnFrom.run === was.run && rec.goesOnFrom.plugin.name === 'contracts-kit' && rec.goesOnFrom.plugin.version === '0.2.0' && /^[0-9a-f]{40,}$/.test(rec.goesOnFrom.plugin.hash), rec.goesOnFrom);
  check('… and says it of the step that was kept', part('Read').installed === 'contracts-kit 0.2.0' && part('Read').keptFrom === was.run && part('Check').installed === undefined && /0\.2\.1/.test(part('Check').result), [part('Read'), part('Check')]);
  check('… as text too', /\| Goes on from \| the run [\w-]+ of .*, whose flow was changed since\. That one went by contracts-kit 0\.2\.0, /.test((await record(next)).out), (await record(next)).out.slice(0, 1500));

  const other = runName(second);
  cli('plugin', 'disable', 'contracts-kit');
  check('a plugin that is off is said to be', (await run('--resume', other)).err.includes('This run goes by contracts-kit 0.1.2, which is off now.'), (await run('--resume', other)).err);
  cli('plugin', 'remove', 'contracts-kit');
  check('… and one that is gone', (await run('--resume', other)).err.includes('This run goes by contracts-kit 0.1.2, which is not installed any more.'));

  // ---------- The project's flow changed ----------
  const file = path.join(cwd, '.silo-harness/flows/letter.md');
  const LETTER = flow('letter', '## Read\nWrite it.\n\n## Sign\n- person: legal\nIs it right?');
  write(file, LETTER);
  r = await run('--flow', 'letter', '--yes');
  const letter = runName(r);
  check('a flow of the project says nothing of a plugin', r.code === 4 && !/kit/.test(r.err) && !('plugin' in listed()[0]), r.err);
  write(file, LETTER.replace('- person: legal\nIs it right?', 'Look at it.'));
  r = await run('--resume', letter, '--approve');
  check('its file changed: it is asked again, with why', r.code === 4 && r.err.includes('.silo-harness/flows/letter.md changed since this was shown.') && r.err.includes('This run goes by the flow file as it was when it began; the file has changed since.'), r.err);
  write(file, LETTER);
  r = await run('--resume', letter, '--approve');
  check('put back, that is new as well, and nothing is said any more', r.code === 4 && r.err.includes('.silo-harness/flows/letter.md changed since this was shown.') && !/goes by/.test(r.err), r.err);
  check('… and then signed', (await run('--resume', letter, '--approve')).code === 0);

  // ---------- One of yours, which lies outside the project ----------
  const own = mine('own', '## Read\nWrite it.\n\n## Sign\n- person: legal\nIs it right?');
  const ownRun = runName(await run('--flow', 'own'));
  fs.rmSync(own);
  r = await run('--resume', ownRun, '--approve');
  check('a file that is gone is said, and what is new is the file', r.code === 4 && r.err.includes('Its flow file changed since this was shown.') && r.err.includes('This run goes by the flow file as it was when it began; the file is not there any more.'), r.err);
  check('… and then signed', (await run('--resume', ownRun, '--approve')).code === 0);

  // ---------- A run from before any of this ----------
  mine('old', '## Read\nWrite it.\n\n## Sign\n- person: legal\nIs it right?');
  r = await run('--flow', 'old');
  const old = runName(r);
  const journal = path.join(data, 'runs', 'flows', old, 'journal.jsonl');
  const lines = fs.readFileSync(journal, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  Object.assign(lines[0].flow, { source: 'plugin', plugin: 'gone-kit' });
  fs.writeFileSync(journal, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  check('the record of a run that names no version is written', JSON.parse((await record(old, '--json')).out).record.plugin.name === 'gone-kit' && /\| Plugin \| gone-kit \|/.test((await record(old)).out));
  check('… it is listed by the plugin alone', listed().find((x) => x.id === old).plugin === 'gone-kit');
  r = await run('--resume', old);
  check('… and waits as before', r.code === 4 && r.err.includes('This run goes by gone-kit, which is not installed any more.'), r.err);
  same(1, 1);
});
