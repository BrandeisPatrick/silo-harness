// For the one who makes a plugin (docs/plugins.md#a-whole-setup-in-one-plugin): silo plugin new writes a folder that
// installs, on top of another plugin too; silo plugin check says what is wrong with one, with file and line; and the
// silo command asks what Settings asks: a yes to each value that needs one, which files of yours to keep, and back.
// Run: npm run build && node test/plugin-make.js
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-make-')));
const config = path.join(tmp, 'config');
const web = path.join(tmp, 'web');
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.SILO_HARNESS_USER_DATA = path.join(tmp, 'data');
// github.com is a folder here, as in test/plugins.js
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_ALLOW_PROTOCOL = 'file:https';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);
const { jsonLines } = require(path.join(projectDir, 'dist/main/plugins/json-lines.js'));
const { check, done, same } = require('./support/check.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)), file);
const tree = (dir, files) => (Object.entries(files).forEach(([f, t]) => write(path.join(dir, f), t)), dir);
const silo = (...args) => {
  const r = spawnSync(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'plugin', ...args], { encoding: 'utf8', cwd: tmp });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};
const read = (...p) => fs.readFileSync(path.join(tmp, ...p), 'utf8');

// ---------- 1. Lines of a JSON file ----------
const lines = jsonLines('{\n  "a": 1,\n  "b.c": {\n    "d": [\n      "x",\n      { "e": null }\n    ]\n  },\n  "a": 2\n}\n');
check('1: the line of a field, of an entry of a list, and of a key with a dot in it', same(['b.c', 'b.c.d', 'b.c.d[1]', 'b.c.d[1].e', 'a'].map(lines.lineOf), [3, 4, 6, 6, 9]), ['b.c', 'b.c.d', 'b.c.d[1]', 'b.c.d[1].e', 'a'].map(lines.lineOf));
check('1: of what is not there, the nearest above it', lines.lineOf('b.c.none') === 3 && lines.lineOf('zzz') === 1);
check('1: a key that is there twice', same(lines.twice, [{ key: 'a', line: 9 }]) && !lines.error);
const wrong = { '{\n"a": 1,\n}': 3, '{\n"a" 1}': 2, '{"a": [1,\n2': 2, '{\n\n// x\n}': 3, "{'a': 1}": 1, '{"a": 01}': 1, '{"a": "x\ny"}': 1, '{} x': 1, '': 1, '{"a": tru}': 1 };
check('1: where a mistake is', Object.entries(wrong).every(([text, line]) => jsonLines(text).error?.line === line), Object.keys(wrong).map((t) => jsonLines(t).error));
check('1: what JSON.parse takes, it takes', ['{"a":[],"b":{},"c":-1.5e3,"d":"\\u00e9\\n"}', ' [1, 2] ', '"x"', 'null'].every((t) => !jsonLines(t).error));

// ---------- 2. A new one ----------
let s = silo('new', 'acme-setup');
check('2: silo plugin new writes a folder, and says what to do next', s.code === 0 && /silo plugin check acme-setup/.test(s.out) && ['.claude-plugin/plugin.json', 'settings.json', 'INSTRUCTIONS.md', 'README.md'].every((f) => fs.existsSync(path.join(tmp, 'acme-setup', f))), s);
s = silo('check', './acme-setup');
check('2: … with nothing wrong in it', s.code === 0 && s.out === 'acme-setup 0.1.0 would install: 1 skill, 1 setting, instructions.\n', s);
s = silo('install', './acme-setup', '--yes');
check('2: … that installs', s.code === 0 && /Installed acme-setup\./.test(s.out) && /It sets these, under your own:\n {2}permissions\.deny {2}Read\(\*\*\/\.env\)/.test(s.out) && /Tells every session:\n {2}- Say what you changed/.test(s.out), s);
check('2: nothing is written over', silo('new', 'acme-setup').code === 1 && /not empty/.test(silo('new', 'acme-setup').err) && /no name/.test(silo('new', '___').err) && /named "local"/.test(silo('new', 'local').err));
tree(path.join(web, 'acme/base'), { '.claude-plugin/plugin.json': { name: 'base', version: '1.4.0' }, 'settings.json': { maxTurns: 20, permissions: { deny: ['Bash(git push *)'], ask: ['Edit(infra/**)'] } } });
for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'x']]) execFileSync('git', args, { cwd: path.join(web, 'acme/base'), stdio: 'pipe' });
s = silo('new', 'customer', '--needs', 'acme/base');
check('2: on top of another: by its name, its version and up, and its link', s.code === 0 && same(JSON.parse(read('customer', '.claude-plugin/plugin.json')).dependencies, [{ name: 'base', version: '^1.4.0', source: 'acme/base' }]), s);
s = silo('install', './customer', '--yes');
check('2: installed without it, it says where to get it', s.code === 0 && /needs the plugin base \^1\.4\.0, which is not installed: install it from acme\/base/.test(silo('list').out), silo('list').out);
check('2: a folder of this Mac is no base for others', /where nobody else can get it/.test(silo('new', 'x1', '--needs', './acme-setup').err) && !fs.existsSync(path.join(tmp, 'x1')));

// ---------- 3. What is wrong with one ----------
silo('install', 'acme/base', '--yes');
const kit = tree(path.join(tmp, 'kit'), {
  '.claude-plugin/plugin.json': '{\n  "name": "kit",\n  "version": "1.0.0",\n  "descripton": "x",\n  "dependencies": [\n    { "name": "base", "version": "^1.0.0" }\n  ],\n  "userConfig": {\n    "gateway": { "type": "string", "requried": true },\n    "other": { "type": "text" }\n  }\n}\n',
  'settings.json': '{\n  "maxTurns": 60,\n  "theme": "pink",\n  "maxTurn": 3,\n  "permissions": {\n    "allow": [\n      "Bash(npm test)",\n      "Bash(git push origin *)",\n      "Edit(infra/**)",\n      "Bash("\n    ]\n  },\n  "prices": {},\n  "hooks": {\n    "PreToolUse": [\n      { "hooks": [{ "type": "nope" }] }\n    ]\n  }\n}\n',
  'flows/ship.md': '---\nname: ship\ndescription: Ships it\n---\n## Look\n- agnet: x\nLook.\n',
  'INSTRUCTIONS.md': `${'x'.repeat(99)}\n`.repeat(400),
  'INSTRUCTION.md': 'x',
  'hooks/hooks.json': '{\n  "hooks": {\n    "Stop": [],\n    "Nope": []\n  }\n}\n',
  '.mcp.json': '{\n  "mcpServers": {\n    "good": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/run.js"] },\n    "bad": { "nothing": 1 }\n  }\n}\n',
  'run.js': 'x',
  'lost.sh': 'x',
  'README.md': 'x',
});
s = silo('check', 'kit', '--json');
const found = s.json();
const at = (file, line, re, bad) => found.findings.some((f) => f.file === file && f.line === line && re.test(f.text) && f.wrong === bad);
check('3: it exits 1, and says that it would install all the same', s.code === 1 && found.ok === false && found.installs === true && /^It would install, but \d+ things in it do not work as written\.$/m.test(silo('check', 'kit').out));
check('3: a field that is no setting, a wrong value, one a plugin may not set: each with its line', at('settings.json', 4, /maxTurn: not a setting .* Did you mean "maxTurns"\?/, true) && at('settings.json', 3, /theme: expected one of/, true) && at('settings.json', 13, /prices: a plugin may not set it/, true) && at('settings.json', 10, /permissions\.allow\[3\]/, true), found.findings);
check('3: hooks, of either file', at('settings.json', 16, /hooks\.PreToolUse/, true) && at('hooks/hooks.json', 4, /Nope/, true), found.findings.filter((f) => /ook/.test(f.text)));
check('3: a flow, a server, a setting it asks for', at('flows/ship.md', 6, /"agnet" is not a setting of a step/, true) && at('.mcp.json', 4, /The server bad/, true) && at('.claude-plugin/plugin.json', 10, /userConfig: other needs a "type"/, true), found.findings);
check('3: instructions over the budget, with the line it is reached on', at('INSTRUCTIONS.md', 328, /is 40 KB: a session is told 32 KB/, true), found.findings.filter((f) => f.file === 'INSTRUCTIONS.md'));
check('3: what nobody reads: a field and a file misspelled, a script no one names', at('.claude-plugin/plugin.json', 4, /"descripton" .*Did you mean "description"/, false) && at('.claude-plugin/plugin.json', 9, /"userConfig\.gateway\.requried" .*Did you mean "required"/, false) && at('INSTRUCTION.md', undefined, /Did you mean "INSTRUCTIONS\.md"/, false) && at('lost.sh', undefined, /Nothing reads it/, false) && !found.findings.some((f) => f.file === 'run.js' || f.file === 'README.md'), found.findings.filter((f) => !f.wrong));
check('3: what loosens the base it builds on', at('settings.json', 2, /maxTurns: .*asked for a yes.* The plugin base it builds on sets this too, and this loosens it/, false) && at('settings.json', 8, /Bash\(git push origin \*\) goes against the deny rule Bash\(git push \*\) of the plugin base/, false) && at('settings.json', 9, /goes against the ask rule Edit\(infra\/\*\*\)/, false) && !found.findings.some((f) => /npm test\) goes against/.test(f.text)), found.findings.filter((f) => /base/.test(f.text)));
write(path.join(kit, 'settings.json'), '{\n  "provider": "nowhere",\n  "models": { "title": "ghost:small", "goal": "anthropic:claude-haiku-4-5" }\n}\n');
write(path.join(kit, 'prompts/finsh.md'), 'x');
write(path.join(kit, 'prompts/permissions.md'), 'x');
const words = silo('check', 'kit', '--json').json().findings;
check('3: a provider that nobody brings, with its line', words.some((f) => f.file === 'settings.json' && f.line === 2 && /nowhere/.test(f.text)) && words.some((f) => f.file === 'settings.json' && f.line === 3 && /ghost/.test(f.text)), words.filter((f) => f.file === 'settings.json'));
check('3: a file in prompts/ that is no part, and one of a part that always stays', words.some((f) => f.file === 'prompts/finsh.md' && /finish/.test(f.text)) && words.some((f) => f.file === 'prompts/permissions.md'), words.filter((f) => /^prompts/.test(f.file)));
fs.rmSync(path.join(kit, 'prompts'), { recursive: true });
write(path.join(kit, 'settings.json'), '{\n  "theme": "dark",\n  "maxTurns": 5,\n}\n');
check('3: a file that is no JSON: where, once', /^settings\.json:4: not valid JSON: a "," with nothing after it$/m.test(silo('check', 'kit').out) && silo('check', 'kit').out.match(/not valid JSON/g).length === 1, silo('check', 'kit').out);
write(path.join(kit, '.claude-plugin/plugin.json'), '{\n  "name": "kit"\n  "version": "1"\n}');
s = silo('check', 'kit');
check('3: … a manifest that is none: it would not install', s.code === 1 && /^\.claude-plugin\/plugin\.json:3: not valid JSON/m.test(s.out) && /It would not install\.$/m.test(s.out), s.out);
fs.mkdirSync(path.join(tmp, 'empty'));
check('3: a folder that is no plugin, and one that is not there', silo('check', 'empty').code === 1 && /There is no plugin/.test(silo('check', 'empty').out) && silo('check', 'none').code === 1 && silo('check').code === 2);
check('3: nothing is installed or left by a check', same(silo('list', '--json').json().plugins.map((p) => p.name), ['acme-setup', 'base', 'customer']) && !fs.readdirSync(path.join(config, 'plugins')).some((n) => n.startsWith('.fetch-')));

// ---------- 4. The same questions in the terminal ----------
const more = tree(path.join(tmp, 'more'), { '.claude-plugin/plugin.json': { name: 'more', version: '1.0.0' }, 'settings.json': { maxTurns: 90, permissionMode: 'acceptEdits', theme: 'dark' }, 'guard.sh': 'one\n' });
s = silo('install', './more', '--yes');
check('4: --yes says yes to the plugin, not to what loosens something', /Not used until you say yes: maxTurns, permissionMode \(silo plugin agree more\)/.test(s.out) && /maxTurns +90 {2}\(now 20\)\n +a request may use more/.test(s.out), s.out);
check('4: a yes by name, and taken back', silo('agree', 'more', 'maxTurns').code === 0 && /maxTurns +90 *\n.*\(you said yes\)/.test(silo('agree', 'more').out) && !/said yes/.test(silo('agree', 'more', 'maxTurns', '--undo').out) && silo('agree', 'more', 'theme').code === 1 && silo('agree', 'none').code === 1, silo('agree', 'more').out);
write(path.join(more, 'guard.sh'), 'two\n');
write(path.join(more, '.claude-plugin/plugin.json'), { name: 'more', version: '1.1.0' });
write(path.join(config, 'plugins', 'more', 'guard.sh'), 'mine\n');
write(path.join(config, 'settings.json'), { theme: 'light' });
check('4: --agree and --take must name something it asks', silo('update', 'more', '--yes', '--agree', 'theme').code === 2 && silo('update', 'more', '--yes', '--take', 'x').code === 2 && silo('list', '--json').json().plugins.find((p) => p.name === 'more').version === '1.0.0');
s = silo('update', 'more', '--yes', '--agree', 'maxTurns');
check('4: an update shows both changes to a file of yours, and keeps it', /guard\.sh {2}the new version changes it too\n +your change:\n[^]*\+mine\n +the new version's:\n[^]*\+two/.test(s.out) && read('config/plugins/more/guard.sh') === 'mine\n', s.out);
s = silo('list');
check('4: the list: version, what of yours stands above it, what waits, what it can go back to', /more +on +1\.1\.0/.test(s.out) && /Yours over its files: guard\.sh \(/.test(s.out) && /Yours over its settings: theme/.test(s.out) && /Not used until you say yes: permissionMode/.test(s.out) && /Kept beside it: 1\.0\.0 \(silo plugin rollback more\)/.test(s.out) && /base +on +1\.4\.0 +github\.com\/acme\/base · [0-9a-f]{7}/.test(s.out), s.out);
s = silo('rollback', 'more');
check('4: back to the version before', s.code === 0 && /more is at 1\.0\.0 again\./.test(s.out) && silo('rollback', 'base').code === 1, s);
s = silo('update', 'more', '--yes', '--take', 'guard.sh');
check('4: taken, theirs is in place', read('config/plugins/more/guard.sh') === 'two\n' && /Your own files that more no longer uses are in \S*more\.edits-/.test(s.out), s.out);

// ---------- 5. The example of docs/plugins.md ----------
const example = path.join(projectDir, 'docs/examples/acme-setup');
silo('remove', 'acme-setup');
s = silo('check', example, '--json');
check('5: nothing in the example is wrong, and all there is to look at is what each user is asked', s.code === 0 && s.json().findings.every((f) => /asked for a yes to it first/.test(f.text)), s.json().findings);
fs.cpSync(example, path.join(tmp, 'docs/ex/acme-setup'), { recursive: true });
s = silo('install', 'docs/ex/acme-setup', '--yes', '--agree', 'providers.acme', '--agree', 'prompt.replace.finish');
check('5: it does not go in without the token it needs', s.code !== 0 && /Acme token/.test(s.err + s.out), s);
process.env.ACME_TOKEN_OF_TEST = 'tok-acme-1a2b3c';
s = silo('install', 'docs/ex/acme-setup', '--yes', '--agree', 'providers.acme', '--agree', 'prompt.replace.finish', '--set-env', 'token=ACME_TOKEN_OF_TEST');
const acme = silo('list', '--json').json().plugins.find((p) => p.name === 'acme-setup');
check('5: with it, it does, from its folder, and says what it holds and what waits', s.code === 0 && !s.out.includes('tok-acme') && /1 hook, 1 MCP server, 1 skill, 1 agent, 1 flow, 7 settings, instructions/.test(silo('list').out) && /Not used until you say yes: models\.title, permissions\.allow/.test(silo('list').out), silo('list').out);
check('5: … with no problem of its own', same(acme.problems, []) && same(acme.notes, []), [acme.problems, acme.notes]);
const { SettingsLayer } = require(path.join(projectDir, 'dist/main/config/settings.js'));
const { defaultConfig } = require(path.join(projectDir, 'dist/main/config/config.js'));
process.env.SILO_HARNESS_CONFIG_DIR = config;
const cfg = new SettingsLayer().load({ ...defaultConfig(), workingDirectory: tmp });
check('5: its provider is there with the token, and its words, rules and limit hold', cfg.providers.acme.baseURL === 'https://models.acme.example/v1' && cfg.providers.acme.apiKey === 'tok-acme-1a2b3c' && cfg.prompt.plugins[0].replace.finish.startsWith('End with three') && cfg.limits.usd === 5 && cfg.permissions.plugins.find((p) => p.name === 'acme-setup').deny.length === 2 && cfg.models?.title === undefined, [cfg.providers, cfg.prompt, cfg.limits]);
const guard = (command) => spawnSync(process.execPath, [path.join(example, 'hooks/no-live-database.js')], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' });
check('5: its hook refuses the live database, and nothing else', guard('psql billing-live -c "select 1"').status === 2 && /billing-test/.test(guard('psql billing-live').stderr) && guard('psql billing-test').status === 0);
const page = fs.readFileSync(path.join(projectDir, 'docs/plugins.md'), 'utf8');
const files = fs.readdirSync(example, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(example, path.join(f.parentPath, f.name)));
check('5: the page names each of its files, and quotes its settings.json as it is', files.every((f) => f === 'README.md' || page.includes(f)) && page.includes(fs.readFileSync(path.join(example, 'settings.json'), 'utf8')), files.filter((f) => !page.includes(f)));

fs.rmSync(tmp, { recursive: true, force: true });
done();
