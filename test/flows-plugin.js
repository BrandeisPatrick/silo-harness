// A flow of yours with the name of a plugin's (docs/flows.md): whose runs is said, and either is there by whose it is.
// Where an organisation allows the plugin only as it was signed, the plugin's runs, with its own agents and their skills:
// a file beside it takes no signature out. With silo run, as a script starts it, and in /flow, the list and Settings.
// Run: npm run build && node test/flows-plugin.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { call, flowApp, gives, dist, projectDir } = require('./support/flow-app.js');
const { tmp, silo, config, cwd, env, write, run, flow, mine, suite } = require('./support/flow-cli.js');
const { check, same } = require('./support/check.js');
const managed = require('./support/managed.js');
const { signPlugin } = dist('plugins/index.js');

const agent = (name, does, more = '') => `---\nname: ${name}\ndescription: Reads.\n${more}---\n${does}\n`;

suite(async ({ state, script, settings }) => {
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [silo, ...args], { cwd, env, encoding: 'utf8', input: '' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const kit = (dir, name, files, more = {}) => (Object.entries({ '.claude-plugin/plugin.json': JSON.stringify({ name, version: '1.0.0', description: 'A kit.', ...more }), ...files }).forEach(([f, t]) => write(path.join(dir, f), t)), dir);
  const SIGNED = flow('claim', '## Draft\n- agent: reader\nWrite the letter.\n\n## Sign\n- person: head of claims\nIs it right?\n\n## Send\nSend it.');
  const claims = kit(path.join(tmp, 'src', 'claims-kit'), 'claims-kit', {
    'flows/claim.md': SIGNED,
    'flows/other.md': flow('other', '## Draft\nWrite the letter.'),
    'agents/reader.md': agent('reader', 'THE KIT READS', 'skills: letter\n'),
    'skills/letter/SKILL.md': '---\nname: letter\ndescription: How a letter reads.\n---\nBe kind.\n',
    'cases/first.md': '---\ncontains: letter\n---\nWrite one.\n',
  });
  script.Draft = gives('The letter');
  script.Send = gives('Sent');
  settings();
  const asked = () => JSON.stringify(state.requests.map((q) => q.payload));
  let r = cli('plugin', 'install', claims, '--yes');
  check('the kit is installed', r.code === 0, r);

  // ---------- Alone, by its own name and by the plugin's ----------
  r = await run('--flow', 'claim', '--yes');
  check("the plugin's flow runs by its name, up to the signature", r.code === 4 && /claim \(claims-kit 1\.0\.0\), /.test(r.err) && !/instead/.test(r.err), r);
  check('… and its agent has the skill of the plugin that it names', /THE KIT READS/.test(asked()) && /Be kind/.test(asked()) && !/not available/.test(r.err), r.err);
  r = await run('--flow', 'claims-kit:claim', '--yes');
  check('… and by the plugin\'s and its own', r.code === 4 && r.out === 'The letter\n', r);
  r = await run('--flow', 'claims-kit:clam', '--yes');
  check('a name that is not there is said', r.code === 2 && /There is no flow "claims-kit:clam"/.test(r.err), r);

  // ---------- Yours of the same name ----------
  const own = mine('claim', '## Draft\n- agent: reader\nWrite the letter.');
  write(path.join(config, 'agents', 'reader.md'), agent('reader', 'MINE READS'));
  write(path.join(config, 'skills/letter/SKILL.md'), '---\nname: letter\ndescription: Mine.\n---\nBe short.\n');
  write(path.join(cwd, '.silo-harness/cases/first.md'), '---\ncontains: x\n---\nMine.\n');
  r = await run('--flow', 'claim');
  check('yours runs, and the first line says whose it is', r.code === 0 && r.err.startsWith('claim: yours, instead of the one of claims-kit\n'), r);
  r = await run('--flow', 'claim', '--json');
  check('… --json too', JSON.parse(r.out).instead === 'yours, instead of the one of claims-kit', r);
  r = await run('--flow', 'Claims-Kit:claim', '--yes');
  check("plugin:name is the plugin's", r.code === 4 && !/instead/.test(r.err) && /claims-kit:claim \(claims-kit 1\.0\.0\), /.test(r.err), r);
  r = await run('--agent', 'reader', 'hello');
  check('… and of an agent', r.err.startsWith('reader: yours, instead of the one of claims-kit\n') && !/instead/.test((await run('--agent', 'claims-kit:reader', 'hello')).err), r);
  let l = cli('plugin', 'list');
  check('silo plugin list names what is yours instead', l.out.includes(`Yours instead of its own (its own is claims-kit:claim): the flow claim (${own.replace(env.HOME, '~')}), the case first (${cwd}/.silo-harness/cases/first.md), the agent reader (`) && /the skill letter \(/.test(l.out), l.out);
  const [entry] = JSON.parse(cli('plugin', 'list', '--json').out).plugins;
  check('… and so does --json', same(entry.instead.map((i) => [i.kind, i.name, i.whose, i.behind ?? false]), [['flow', 'claim', 'user', false], ['case', 'first', 'project', false], ['agent', 'reader', 'user', false], ['skill', 'letter', 'user', false]]), entry.instead);
  cli('plugin', 'disable', 'claims-kit');
  check('a plugin that is off has nothing taken from it', !/instead/.test(cli('plugin', 'list').out) && !/instead/.test((await run('--flow', 'claim')).err));
  cli('plugin', 'enable', 'claims-kit');
  write(path.join(cwd, '.silo-harness/flows/claim.md'), flow('claim', '## Draft\nOf the project.'));
  r = await run('--flow', 'claim', '--yes');
  check("the project's goes before yours, and says so", r.code === 0 && r.err.startsWith("claim: this project's, instead of the one of claims-kit\n"), r);
  r = await run('--flow', 'yours:claim');
  check('… and yours is there as yours:claim', r.code === 0 && /yours:claim, /.test(r.err), r);
  settings({ flowsOff: ['claim'] });
  check('turned off by its name, it is off whosever it is', (await Promise.all(['claim', 'claims-kit:claim', 'yours:claim'].map((n) => run('--flow', n)))).every((x) => x.code === 2 && /turned off/.test(x.err)));
  settings({ flowsOff: ['claims-kit:claim'] });
  check("… and the plugin's alone by the plugin's", (await run('--flow', 'claims-kit:claim')).code === 2 && (await run('--flow', 'yours:claim')).code === 0);
  settings();
  cli('plugin', 'remove', 'claims-kit');

  // ---------- Required, and only as it was signed ----------
  const org = managed.place(projectDir);
  Object.assign(env, org.env(env));
  const { key } = await signPlugin(claims, path.join(tmp, 'keys', 'fde.pem'), { newKey: true });
  const rules = (more = {}) => org.write({ plugins: { keys: { 'FDE team': key }, required: [{ source: claims, signedBy: 'FDE team' }] }, policy: { use: { plugin: { allow: [{ signedBy: 'FDE team' }] } } }, ...more });
  rules();
  state.requests.length = 0;
  r = await run('--flow', 'claim', '--yes');
  const said = JSON.stringify(state.requests.map((q) => q.payload));
  check('the signed one runs, and waits for the signature, whatever lies beside it', r.code === 4 && r.err.includes('claim: the one of claims-kit, which your organisation allows only as signed, instead of this project\'s and yours\n') && /waits for a signature on "Sign" \(head of claims\)/.test(r.err), r);
  check('… with the agent it came with, not yours of that name', /THE KIT READS/.test(said) && !/MINE READS/.test(said));
  check('… and the skill of the kit, not yours of that name', /Be kind/.test(said) && !/Be short/.test(said));
  state.requests.length = 0;
  script.Draft = ({ n }) => (n === 1 ? call('skill', { name: 'letter' }) : gives('The letter'));
  r = await run('--flow', 'claim', '--yes');
  script.Draft = gives('The letter');
  check('… also when it asks for it by name', r.code === 4 && !/Be short/.test(asked()), r);
  state.requests.length = 0;
  r = await run('--agent', 'reader', 'hello');
  check('an agent and a skill of yours keep their names outside its flows: they take no signature out', r.err.startsWith('reader: yours, instead of the one of claims-kit\n') && /MINE READS/.test(asked()), r);
  for (const name of ['CLAIM', ' claim ', 'claims-kit:claim']) check(`… also as "${name}"`, (await run('--flow', name, '--yes')).code === 4);
  // (a colon is no part of a name, so such a file starts nothing; nor may it stand before the one it calls itself after)
  const posing = path.join(cwd, '.silo-harness/flows/posing.md');
  fs.writeFileSync(posing, '---\nname: claims-kit:claim\n---\n## Write\nWrite the letter.\n');
  r = await run('--flow', 'claims-kit:claim', '--yes');
  check('… also beside a file that takes its whole name', r.code === 4 && /waits for a signature on "Sign"/.test(r.err), r);
  fs.rmSync(posing);
  r = await run('--flow', 'other', '--yes');
  check('a flow of it with a name of its own is as ever', r.code === 0 && !/instead/.test(r.err), r);
  r = await run('--flow', own);
  check('yours is there by its file, and says it is not that one', r.code === 0 && /yours:claim, /.test(r.err), r);
  r = await run('--flow', 'yours:claim');
  check('… and by whose it is', r.code === 0, r);
  l = cli('plugin', 'list');
  check('the list says which goes first', /Its own goes before yours, as your organisation allows the plugin only as signed \(yours is project:claim\): the flow claim/.test(l.out) && /Yours instead of its own \(its own is claims-kit:reader\): the case first/.test(l.out), l.out);

  // Files of yours over the plugin's own, and an agent of yours put in under the plugin's name
  write(path.join(config, 'plugins/local/claims-kit/flows/claim.md'), flow('claim', '## Draft\nWrite the letter.'));
  write(path.join(config, 'agents', 'other.md'), agent('claims-kit:reader', 'MINE READS'));
  state.requests.length = 0;
  r = await run('--flow', 'claim', '--yes');
  check('a file of yours over it, or an agent under its name, changes nothing', r.code === 4 && !/MINE READS/.test(JSON.stringify(state.requests.map((q) => q.payload))), r);
  fs.rmSync(path.join(config, 'plugins/local'), { recursive: true });

  // Allowed without the signature, or not required: as everywhere
  rules({ policy: {} });
  check('required to be signed, with no list of what is allowed: the same', (await run('--flow', 'claim', '--yes')).code === 4);
  org.write({ plugins: { required: [{ source: claims }] }, policy: { use: { plugin: { allow: [claims] } } } });
  r = await run('--flow', 'claim', '--yes');
  check('allowed for its place: yours goes first', r.err.startsWith("claim: this project's, instead of"), r);
  org.write({ plugins: { keys: { 'FDE team': key } }, policy: { use: { plugin: { allow: [{ signedBy: 'FDE team' }] } } } });
  r = await run('--flow', 'claim', '--yes');
  check('not required, and allowed for who signed it alone: the signed one goes first', r.code === 4 && r.err.startsWith('claim: the one of claims-kit, which your organisation allows only as signed, instead of'), r);
  org.write({ plugins: { keys: { 'FDE team': key } }, policy: { use: { plugin: { allow: [{ signedBy: 'FDE team' }, claims] } } } });
  check('… and allowed for its place as well: yours goes first', (await run('--flow', 'claim', '--yes')).err.startsWith("claim: this project's, instead of"));

  // ---------- In the app ----------
  rules();
  const { forgetPolicy, policy } = dist('config/policy.js');
  managed.place(projectDir, org.dir);
  forgetPolicy();
  policy.refresh?.();
  const t = await flowApp('flows-plugin');
  for (const d of ['plugins', 'flows', 'agents']) fs.cpSync(path.join(config, d), path.join(t.home, d), { recursive: true });
  t.open();
  const front = t.app.runtime.foregroundId();
  const all = (await t.rpc('flows.all', front)).map((f) => [f.name, f.source, f.instead]);
  check('Settings lists both, each by a name of its own', same(all.filter(([n]) => /claim/.test(n)), [['claim', 'plugin', 'the one of claims-kit, which your organisation allows only as signed, instead of yours'], ['yours:claim', 'user', undefined]]), all);
  const slash = (args) => t.rpc('commands.run', 'flow', args);
  const first = await slash('claim');
  check('/flow claim shows what it runs, whose it is first', first.card.startsWith('**"claim" came with the plugin claims-kit. This is what it runs:**') && /- claim: the one of claims-kit, which your organisation allows only as signed, instead of yours/.test(first.card), first);
  t.script.Draft = gives('The letter');
  const started = await slash('yours:claim');
  check('… and yours is started by its mark', /Started the flow "yours:claim"/.test(started.notice), started);
  const text = await t.rpc('flows.text', 'yours:claim', undefined);
  const name = await t.rpc('flows.save', text.replace('Write the letter.', 'Write it.'), { edit: 'yours:claim', was: text }, undefined);
  check('yours can be changed there, and keeps its place', name === 'yours:claim' && /Write it\./.test(fs.readFileSync(path.join(t.home, 'flows/claim.md'), 'utf8')), name);
  const kept = await t.rpc('flows.save', text, { edit: 'claim', was: text }, undefined).then(() => '', (e) => e.message);
  check('… and the plugin\'s is not', /not yours to change/.test(kept), kept);
  const again = await t.rpc('flows.save', text, { scope: 'user' }, undefined).then(() => '', (e) => e.message);
  check('a second one of yours with that name is not made', again === 'There is a flow named claim already.', again);
  await t.close?.();
  org.end();
});
