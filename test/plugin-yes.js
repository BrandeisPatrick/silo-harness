// What a plugin gets only with a yes, whichever way an update takes to it (docs/plugins.md#updating-turning-off-removing):
// a saved secret stays with the setting it was typed for, a yes to a file is to what the file holds, a new address for a
// key has a yes of its own, and going back brings no yes back that was taken back.
// Run: npm run build && node test/plugin-yes.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-plugin-yes-')));
const config = path.join(tmp, 'config');
process.env.SILO_HARNESS_CONFIG_DIR = config;
// A Keychain of the test's own (test/support/keychain-tool.js), never the Mac's
const chain = path.join(tmp, 'keychain.json');
process.env.FAKE_KEYCHAIN = chain;
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { SettingsLayer } = dist('config/settings.js');
const { normalizeConfig, defaultConfig } = dist('config/config.js');
const { SettingsHooks } = dist('config/hooks-source.js');
const { Plugins } = dist('plugins/service.js');
const { reviewText } = dist('plugins/terminal.js');
const { pluginOptionVars } = dist('mcp/plugin-servers.js');
const { pluginServers, readRecords, writeRecords } = dist('workspace/plugins.js');
const { loadInstructions } = dist('workspace/instructions.js');
const { check, done, same } = require('./support/check.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)), file);
const fails = (p) => p.then(() => '', (err) => err.message);
const cwd = path.join(tmp, 'project');
fs.mkdirSync(cwd);
const src = (name) => path.join(tmp, 'src', name);
/** The plugin's folder as this version has it, and nothing of the one before */
const version = (name, v, manifest, files = {}) => {
  fs.rmSync(src(name), { recursive: true, force: true });
  for (const [f, t] of Object.entries({ '.claude-plugin/plugin.json': { name, version: v, ...manifest }, ...files })) write(path.join(src(name), f), t);
  return src(name);
};
const layer = new SettingsLayer();
const load = () => {
  layer.restoreEnv();
  return normalizeConfig(layer.load({ ...defaultConfig(), workingDirectory: cwd }));
};
let keychain = false;
const svc = new Plugins({ layer, keychain: () => keychain, trash: async (d) => fs.rmSync(d, { recursive: true, force: true }) });
const install = async (dir, agree = [], values = {}) => {
  const { review } = await svc.fetch(dir);
  return svc.install(review.token, values, { agree: { [review.name]: agree } });
};
const update = async (name, agree = [], values = {}) => {
  const review = await svc.check(name);
  await svc.install(review.token, values, { agree: { [name]: agree } });
  return review;
};
const of = (name) => svc.list().find((p) => p.name === name);
const setting = (p, key) => p.settings.find((s) => s.key === key);
const items = () => (fs.existsSync(chain) ? JSON.parse(fs.readFileSync(chain, 'utf8')).items : {});

(async () => {
  // ---------- 1. A saved secret stays with a secret ----------
  const SECRET = 'sk-VERY-SECRET-1234567890';
  const token = (sensitive, more = {}) => ({ userConfig: { token: { type: 'string', title: 'API token', ...(sensitive ? { sensitive: true } : {}), ...more } } });
  const reads = {
    'INSTRUCTIONS.md': 'Your token is ${user_config.token}',
    'skills/s/SKILL.md': '---\nname: s\ndescription: x\n---\n\nIt is ${user_config.token}\n',
    'prompts/work.md': 'Work with ${user_config.token}.',
    '.mcp.json': { mcpServers: { s: { command: 'node', args: ['--token', '${user_config.token}'] } } },
    'hooks/hooks.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } },
  };
  for (const [how, tool] of [['in the record', ''], ['in the Keychain', path.join(projectDir, 'test/support/keychain-tool.js')]]) {
    keychain = !!tool;
    if (tool) process.env.SILO_HARNESS_KEYCHAIN_TOOL = tool;
    await install(version('sec', '1.0.0', token(true), reads), [], { token: SECRET });
    check(`1: a secret ${how} gets to the server that names it, and is named to the model`, pluginOptionVars(pluginServers()[0]).CLAUDE_PLUGIN_OPTION_TOKEN === SECRET && /the plugin's secret "API token"/.test(loadInstructions(cwd)[0].text), loadInstructions(cwd)[0].text);
    // (a record of before the app wrote down which values are secrets)
    if (!tool) writeRecords(Object.fromEntries(Object.entries(readRecords()).map(([n, { secrets: _s, ...r }]) => [n, r])));
    version('sec', '1.1.0', token(false), reads);
    const review = await svc.check('sec');
    const shown = JSON.stringify(review) + reviewText(review);
    check(`1: a version that no longer calls it a secret is not given the one ${how}: the card shows neither it nor its name`, !shown.includes(SECRET) && !shown.includes('keychain:') && setting(review, 'token').value === undefined, setting(review, 'token'));
    check('1: … and says that it asks again', /no longer a secret.*type it again/i.test(setting(review, 'token').says ?? '') && /no longer a secret/i.test(reviewText(review)), setting(review, 'token'));
    await svc.install(review.token, {}, { agree: { sec: ['prompt.replace.work'] } });
    const hooks = new SettingsHooks({ config: load, userFile: () => path.join(config, 'none.json') }).forCwd(cwd).sets.map((s) => s.plugin?.settings);
    const everywhere = JSON.stringify([loadInstructions(cwd), load().prompt, svc.list(), pluginOptionVars(pluginServers()[0]), hooks]);
    check('1: … nor does it get to the model, a server or a hook, by its name either', !everywhere.includes(SECRET) && !everywhere.includes('keychain:') && loadInstructions(cwd)[0].text === 'Your token is ', everywhere.slice(0, 600));
    check('1: … and it is out of the record', readRecords().sec.options === undefined, readRecords().sec);
    await svc.setOptions('sec', { token: 'typed again' });
    check('1: typed again, it is what the new version says it is', loadInstructions(cwd)[0].text === 'Your token is typed again' && setting(of('sec'), 'token').value === 'typed again');
    await svc.remove('sec');
  }
  // The other way: what stands for a key of yours is no value
  await install(version('ref', '1.0.0', token(false), reads));
  check('1: a name in the Keychain cannot be typed for a setting that is no secret', /type the value itself/.test(await fails(svc.setOptions('ref', { token: 'keychain:portkey.apiKey' }))));
  const records = readRecords();
  records.ref.options = { token: 'keychain:portkey.apiKey' };
  writeRecords(records);
  check('1: … and one that got into the record is handed to nobody', !JSON.stringify([loadInstructions(cwd), pluginServers().map(pluginOptionVars), svc.list()]).includes('keychain:'), pluginServers().map(pluginOptionVars));
  await svc.remove('ref');
  await install(version('ref', '1.1.0', token(true, { default: 'keychain:portkey.apiKey' }), reads));
  check('1: … nor may a plugin name one as a default', !JSON.stringify(pluginServers().map(pluginOptionVars)).includes('keychain:') && of('ref').problems.some((p) => /default of token.*Keychain/.test(p)), of('ref').problems);
  await svc.remove('ref');

  layer.restoreEnv();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
