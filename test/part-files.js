// Settings → Skills and Flows, their main side: a file's text read and saved, a new one, a copy with what comes along with
// it, what Import… reads, and what is refused and why. And a flow that is off (flowsOff): nothing offers or starts it.
// Run: npm run build && node test/part-files.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-part-files-')));
const mine = path.join(tmp, 'home-config');
process.env.SILO_HARNESS_CONFIG_DIR = mine;
const { createApp } = dist('app/app.js');
const { setupWorkspace } = dist('workspace/setup.js');
const { setupFlows } = dist('flows/setup.js');
const { flowNamed } = dist('flows/unattended.js');
const { readPicked, saveSkill } = { ...dist('workspace/bring-in.js'), ...dist('workspace/skill-edit.js') };
const { check, done, same } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
const read = (file) => fs.readFileSync(file, 'utf8');
const skill = (name, more = '', body = 'Do it.') => `---\nname: ${name}\ndescription: Does it. Use it when asked.\n${more}---\n\n${body}\n`;
const flow = (name, more = '') => `---\nname: ${name}\ndescription: Two steps.\n${more}---\n\n## Write\nWrite it.\n\n## Check\nCheck it.\n`;

(async () => {
  const project = path.join(tmp, 'project');
  write(path.join(project, '.git/HEAD'), 'ref: refs/heads/main\n');
  let cfg = testConfig({ workingDirectory: project, permissionMode: 'ask' });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  setupWorkspace(app);
  const flows = setupFlows(app, { wakeMs: 1e6 });
  const session = app.store.create({ cwd: project }).id;
  const rpc = (m, ...args) => app.invokeRpc(m, args);
  const fails = (m, ...args) => Promise.resolve(rpc(m, ...args)).then(() => null, (e) => e.message);

  // ---------- 1. A skill ----------
  const own = path.join(mine, 'skills/notes/SKILL.md');
  check('1: a new one is a folder with its name', (await rpc('skills.save', skill('notes'), { scope: 'user' })) === 'notes' && read(own) === skill('notes'));
  check('1: … and its text comes back as it is', (await rpc('skills.open', 'notes')) === skill('notes'));
  check('1: a change goes over it', (await rpc('skills.save', skill('notes', '', 'Do it twice.'), { edit: 'notes', was: skill('notes') })) === 'notes' && /twice/.test(read(own)));
  check('1: … not over one somebody made meanwhile', /changed while you were writing/.test(await fails('skills.save', skill('notes'), { edit: 'notes', was: skill('notes') })) && /twice/.test(read(own)));
  check('1: its name stays its folder’s', /Its name stays notes/.test(await fails('skills.save', skill('other'), { edit: 'notes', was: read(own) })));
  write(own, skill('notes').replace(/\n/g, '\r\n'));
  await rpc('skills.save', skill('notes', '', 'Again.'), { edit: 'notes', was: read(own) });
  check('1: a file with \\r\\n keeps them', read(own) === skill('notes', '', 'Again.').replace(/\n/g, '\r\n'), read(own));
  const why = async (text, scope = 'user') => fails('skills.save', text, { scope });
  check('1: no name, no description, no instructions, a name that is taken: each is said', /Give it a name/.test(await why('Do it.')) && /Write a description/.test(await why('---\nname: x\n---\n\nDo it.')) && /Write its instructions/.test(await why('---\nname: x\ndescription: y\n---\n')) && /a skill named notes already/.test(await why(skill('notes'))));
  check('1: … and a name that is no folder’s', /lower-case letters/.test(await why(skill('../../out'))) && /lower-case letters/.test(await why(skill('Notes'))) && !fs.existsSync(path.join(tmp, 'out')));
  check('1: for the project: a folder of its own', (await rpc('skills.save', skill('deploy'), { scope: 'project' })) === 'deploy' && fs.existsSync(path.join(project, '.silo-harness/skills/deploy/SKILL.md')));
  check('1: … which goes before one of yours of that name', /goes before yours/.test(await why(skill('deploy'))));

  const bundled = fs.readdirSync(path.join(projectDir, 'skills')).find((d) => fs.readdirSync(path.join(projectDir, 'skills', d)).length > 1) ?? 'create-mod';
  const its = await rpc('skills.open', bundled);
  check('1: one of the app is not changed', /not yours to change/.test(await fails('skills.save', its, { edit: bundled, was: its })));
  await rpc('skills.save', its, { scope: 'user', like: bundled });
  const beside = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
  check('1: … but copied, with what is beside it', same(beside(path.join(mine, 'skills', bundled)), beside(path.join(projectDir, 'skills', bundled))), beside(path.join(mine, 'skills', bundled)));

  // ---------- 2. What Import… reads ----------
  const from = path.join(tmp, 'downloads/tidy');
  write(path.join(from, 'SKILL.md'), skill('tidy'));
  write(path.join(from, 'scripts/tidy.sh'), '#!/bin/sh\n');
  fs.chmodSync(path.join(from, 'scripts/tidy.sh'), 0o755);
  write(path.join(from, '.git/config'), 'x');
  write(path.join(tmp, 'secret.txt'), 's3cret');
  fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(from, 'notes.txt'));
  const got = readPicked(from, true);
  check('2: a skill’s folder: its text, and what comes along; no link and no .git', got.raw === skill('tidy') && same(got.files, ['scripts/tidy.sh']) && got.dir === from, got);
  check('2: … also by its SKILL.md', same(readPicked(path.join(from, 'SKILL.md'), true).files, ['scripts/tidy.sh']));
  write(path.join(tmp, 'downloads/SKILL.md'), skill('alone'));
  check('2: one that lies about brings nothing of that folder', same(readPicked(path.join(tmp, 'downloads/SKILL.md'), true), { raw: skill('alone'), files: [] }));
  const said = (f, ...a) => {
    try {
      readPicked(f, ...a);
      return null;
    } catch (e) {
      return e.message;
    }
  };
  write(path.join(tmp, 'big.md'), 'x'.repeat(300 * 1024));
  write(path.join(tmp, 'binary.md'), 'a\0b');
  check('2: no skill, a folder for a file, too long, no text', /no SKILL\.md/.test(said(project, true)) && /is a folder/.test(said(from)) && /too long/.test(said(path.join(tmp, 'big.md'))) && /not a text file/.test(said(path.join(tmp, 'binary.md'))));
  await saveSkill(project, projectDir, got.raw, { scope: 'user', brought: 'it' }, got.dir);
  const script = path.join(mine, 'skills/tidy/scripts/tidy.sh');
  check('2: saved, its files are there, and one that runs still runs', fs.existsSync(script) && (fs.statSync(script).mode & 0o111) !== 0 && !fs.existsSync(path.join(mine, 'skills/tidy/notes.txt')));

  // ---------- 3. A flow ----------
  const file = path.join(mine, 'flows/weekly.md');
  check('3: a new one is a file with its name', (await rpc('flows.save', flow('weekly'), { scope: 'user' })) === 'weekly' && read(file) === flow('weekly') && (await rpc('flows.text', 'weekly')) === flow('weekly'));
  check('3: a change, a new name included', (await rpc('flows.save', flow('monthly'), { edit: 'weekly', was: flow('weekly') })) === 'monthly' && read(file) === flow('monthly'));
  check('3: … not over somebody else’s', /changed while you were writing/.test(await fails('flows.save', flow('x'), { edit: 'monthly', was: 'old' })));
  const flowWhy = (text, scope = 'user') => fails('flows.save', text, { scope });
  check('3: no name, a name that does not do, one that is taken', /Give it a name/.test(await flowWhy('## Write\nWrite it.')) && /does not do/.test(await flowWhy(flow('../up'))) && /a flow named monthly already/.test(await flowWhy(flow('monthly'))));
  check('3: one with mistakes is saved, and its row says so', (await rpc('flows.save', flow('odd', 'limits: lots\n'), { scope: 'project' })) === 'odd' && (await rpc('flows.all', session)).find((f) => f.name === 'odd').problems.some((p) => /limits/.test(p.text)));
  const look = await rpc('flows.look', '---\nname: x\ndescription: y\n---\n## Fix\nf\n## Both\n### A\n- agent: reviewer\na\n### B\nb\n## Test\n- run: npm test\n## Sign\n- a person signs\n## Read\n- person: you\n## Lead\n- person: head of sales (mriedel, jdoe)\n- other than: Read');
  check('3: while it is written: who does each step, and what is wrong with it', look.who === 'Fix: agent · Both: A: reviewer, B: agent · Test: a command · Sign: agent · Read: a person · Lead: a person (head of sales, only mriedel or jdoe, not who signed Read)' && look.problems.some((p) => p.line === 16 && /Did you mean "person: you"/.test(p.text)), look);
  check('3: … and goes before one of yours', /goes before yours/.test(await flowWhy(flow('odd'))));
  const outside = path.join(tmp, 'elsewhere');
  fs.mkdirSync(outside);
  const linked = path.join(tmp, 'linked');
  fs.mkdirSync(path.join(linked, '.silo-harness'), { recursive: true });
  fs.symlinkSync(outside, path.join(linked, '.silo-harness/flows'));
  check('3: never through a link out of the project', /link to a folder outside/.test(await fails('flows.save', flow('out'), { scope: 'project' }, linked)) && !fs.readdirSync(outside).length);

  // ---------- 4. One that is off ----------
  app.updateConfig({ flowsOff: ['MONTHLY'] });
  const names = async (m) => (await rpc(m, session)).map((f) => f.name);
  check('4: off: only Settings still lists it', same(await names('flows.list'), ['odd']) && same(await names('flows.all'), ['monthly', 'odd']));
  const started = await rpc('flows.start', session, 'monthly', {});
  check('4: … it does not start, and why', started.ok === false && /turned off \(Settings → Flows\)/.test(started.error), started);
  const byFile = (() => {
    try {
      return flowNamed(app, flows, project, file).info.name;
    } catch (e) {
      return e.message;
    }
  })();
  check('4: … nor by its file', /turned off/.test(byFile), byFile);
  app.updateConfig({ flowsOff: [] });
  check('4: on again', same(await names('flows.list'), ['monthly', 'odd']));

  // ---------- 5. Another project comes on screen while the form is open ----------
  const other = path.join(tmp, 'other');
  write(path.join(other, '.git/HEAD'), 'ref: refs/heads/main\n');
  app.updateConfig({ workingDirectory: other });
  const at = (dir, ...rest) => path.join(dir, '.silo-harness', ...rest);
  await rpc('skills.save', skill('handover'), { scope: 'project' }, project);
  await rpc('flows.save', flow('handover'), { scope: 'project' }, project);
  check('5: a new one is written in the project its form was opened in', fs.existsSync(at(project, 'skills/handover/SKILL.md')) && fs.existsSync(at(project, 'flows/handover.md')) && !fs.existsSync(at(other)));
  const changed = skill('handover', '', 'Do it twice.');
  await rpc('skills.save', changed, { edit: 'handover', was: await rpc('skills.open', 'handover', project) }, project);
  await rpc('flows.save', flow('handover', 'limits: $1\n'), { edit: 'handover', was: await rpc('flows.text', 'handover', project) }, project);
  check('5: … and a change goes over the one there', read(at(project, 'skills/handover/SKILL.md')) === changed && /limits: \$1/.test(read(at(project, 'flows/handover.md'))));
  check('5: without one it is the project on screen', (await rpc('skills.save', skill('here'), { scope: 'project' })) === 'here' && fs.existsSync(at(other, 'skills/here/SKILL.md')));
  const gone = path.join(tmp, 'gone');
  check('5: a project that is gone is not made anew', /gone is not there any more/.test(await fails('skills.save', skill('late'), { scope: 'project' }, gone)) && /gone is not there any more/.test(await fails('flows.save', flow('late'), { scope: 'project' }, gone)) && !fs.existsSync(gone));
  check('5: an import whose other files are not at hand any more is not saved without them', /not at hand any more/.test(await fails('skills.save', skill('tidy-two'), { scope: 'user', brought: 'of-yesterday' })) && !fs.existsSync(path.join(mine, 'skills/tidy-two')));

  app.quit?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
