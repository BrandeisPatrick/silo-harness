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
check('2: silo plugin new writes a folder, and says what to do next', s.code === 0 && /silo plugin check acme-setup/.test(s.out) && ['skills/', 'flows/', 'cases/'].every((f) => fs.readFileSync(path.join(tmp, 'acme-setup/README.md'), 'utf8').includes(`\`${f}\``)) && ['.claude-plugin/plugin.json', 'settings.json', 'INSTRUCTIONS.md', 'README.md'].every((f) => fs.existsSync(path.join(tmp, 'acme-setup', f))), s);
s = silo('check', './acme-setup');
check('2: … with nothing wrong in it', s.code === 0 && s.out === 'acme-setup 0.1.0 would install: 1 skill, 1 setting, instructions.\n', s);
s = silo('install', './acme-setup', '--yes');
check('2: … that installs', s.code === 0 && /Installed acme-setup\./.test(s.out) && /It sets these, under your own:\n {2}permissions\.deny {2}Read\(\*\*\/\.env\)/.test(s.out) && /Tells every session:\n {2}- Say what you changed/.test(s.out), s);
// (what a session is told has the value that is given, or the name of the one that is not: never a hole in the sentence)
tree(path.join(tmp, 'told'), { '.claude-plugin/plugin.json': { name: 'told', version: '1.0.0', description: 'd', userConfig: { client: { type: 'string', title: 'Client' }, region: { type: 'string', title: 'Region', default: 'EU' } } }, 'INSTRUCTIONS.md': 'You work for ${user_config.client} in the ${user_config.region}.\n' });
const saysTo = (...args) => /Tells every session:\n(.*)\n/.exec(silo('install', './told', ...args).out)?.[1];
check('2: the review tells what a session is told with the values given', saysTo('--set', 'client=Hospital North') === '  You work for Hospital North in the EU.' && saysTo() === '  You work for [Client: not set] in the EU.', [saysTo('--set', 'client=Hospital North'), saysTo()]);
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
// Its models: one that its provider does not list, and dollars that nobody can count
const dear = tree(path.join(tmp, 'dear'), {
  '.claude-plugin/plugin.json': { name: 'dear', version: '1.0.0' },
  'settings.json': '{\n  "providers": {\n    "acme": { "type": "openai-compatible", "baseURL": "https://models.acme.example/v1", "model": "acme-large", "models": ["acme-large", "acme-small"] },\n    "house": { "type": "ollama", "model": "qwen3" }\n  },\n  "models": { "title": "acme:acme-smal" },\n  "limits": { "usd": 2 }\n}\n',
  'flows/claim.md': '---\nname: claim\ndescription: d\nlimits: $2, 15 min\n---\n## Look\n- model: acme:acme-smal\nLook.\n\n## Say\n- model: acme:own-tune\nSay.\n',
  'flows/house.md': '---\nname: house\ndescription: d\nlimits: $2\nmodel: house:qwen3:latest\n---\n## Look\nLook.\n',
});
s = silo('check', 'dear', '--json');
let looked = s.json().findings;
const has = (file, n, re, wrong) => looked.some((f) => f.file === file && f.line === n && re.test(f.text) && f.wrong === wrong);
check('3: a model its provider does not list, in a flow and in the settings', s.code === 1 && has('flows/claim.md', 7, /^model: "acme-smal" is not among the "models" of the provider "acme"\. Did you mean "acme-small"\?$/, true) && has('settings.json', 6, /^models\.title: "acme-smal"/, true) && has('flows/claim.md', 11, /"own-tune" is not among/, false) && !looked.some((f) => f.file === 'flows/house.md'), looked);
check('3: … a limit in dollars for a model without a price, and what holds instead', has('settings.json', 7, /^limits\.usd: the prices of acme-large and .* are not known, and a plugin cannot set one\..* Set limits\.tokens too/, false) && has('flows/claim.md', 4, /^limits: the prices of .* Set a limit in tokens too/, false), looked);
write(path.join(dear, 'settings.json'), fs.readFileSync(path.join(dear, 'settings.json'), 'utf8').replace('"usd": 2', '"usd": 2, "tokens": 500000'));
write(path.join(dear, 'flows/claim.md'), fs.readFileSync(path.join(dear, 'flows/claim.md'), 'utf8').replace('15 min', '500k tokens'));
looked = silo('check', 'dear', '--json').json().findings;
check('3: … and nothing where a limit in tokens stands beside it', !looked.some((f) => /price/.test(f.text)), looked);
check('3: nothing is installed or left by a check', same(silo('list', '--json').json().plugins.map((p) => p.name), ['acme-setup', 'base', 'customer']) && !fs.readdirSync(path.join(config, 'plugins')).some((n) => n.startsWith('.fetch-')));

// What its files name that is not there
const lost = tree(path.join(tmp, 'lost'), {
  '.claude-plugin/plugin.json': { name: 'lost', version: '1.0.0', userConfig: { style: { type: 'string', title: 'Style' }, token: { type: 'string', title: 'Token', sensitive: true } } },
  'settings.json': '{\n  "tools": {\n    "off": ["browser_*", "Bash", "nosuch"]\n  },\n  "agentModels": {\n    "revewer": "ollama:m"\n  },\n  "permissions": {\n    "deny": ["web_serch", "web_fetch", "Bash(${CLAUDE_PLUGIN_ROOT}/gone.sh:*)"]\n  }\n}\n',
  'INSTRUCTIONS.md': 'Hello.\nWrite in ${user_config.stile}.\n${user_config.style} and ${user_config.token}\n',
  'agents/reviewer.md': '---\nname: reviewer\ndescription: d\ntools:\n  - Read\n  - Raed\n  - brwser_click\n  - NotebookEdit\n  - mcp__any\nmodel: sonet\nskills: look, none\n---\nReview.\n',
  'agents/other.md': '---\nname: other\ndescription: d\nmodel: ghost:small\n---\nReview ${user_config.nope}.\n',
  'agents/notes.md': 'Some notes.\n',
  'skills/look/SKILL.md': '---\nname: look\ndescription: d\nallowed-tools: Read, Baash(git *)\n---\nLook.\n',
  'flows/ship.md': '---\nname: ship\ndescription: d\n---\n## Look\n- agent: reviewer\nLook.\n\n## Again\n- agent: revewer\nLook.\n',
  'flows/none.md': '---\nname: none\ndescription: d\n---\nJust text.\n',
  'hooks/hooks.json': '{\n  "hooks": {\n    "PreToolUse": [\n      { "matcher": "Bsh", "hooks": [\n        { "type": "command", "command": "\\"${CLAUDE_PLUGIN_ROOT}/hooks/gaurd.sh\\" now" },\n        { "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/x.js", "${user_config.gone}"] }\n      ] },\n      { "matcher": "Edit|Write|NotebookEdit", "hooks": [{ "type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/hooks/guard.sh" }] }\n    ]\n  }\n}\n',
  'hooks/guard.sh': 'echo $CLAUDE_PLUGIN_OPTION_STILE $CLAUDE_PLUGIN_OPTION_STYLE\n',
  '.mcp.json': '{\n  "mcpServers": {\n    "one": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"] },\n    "two": { "command": "node", "args": ["run.js", "--config=${CLAUDE_PLUGIN_ROOT}/two.json"], "cwd": "${CLAUDE_PLUGIN_ROOT}/hooks" },\n    "three": { "command": "npx", "args": ["-y", "some-server"], "env": { "DB": "${CLAUDE_PLUGIN_ROOT}/new.db" } }\n  }\n}\n',
});
s = silo('check', 'lost', '--json');
const names = s.json().findings;
const line = (file, n, re, bad = true) => names.some((f) => f.file === file && f.line === n && re.test(f.text) && f.wrong === bad);
const of = (file) => names.filter((f) => f.file === file);
check('3: a script of a hook that is not there, with the one that was meant, and one that may not run', s.code === 1 && line('hooks/hooks.json', 5, /no hooks\/gaurd\.sh in the plugin\. Did you mean "hooks\/guard\.sh"/) && line('hooks/hooks.json', 6, /no hooks\/x\.js/) && line('hooks/hooks.json', 8, /hooks\/guard\.sh may not be run as a program: chmod \+x/), of('hooks/hooks.json'));
check('3: … a file of a server: by its folder, by the folder it starts in, in an option; and one it may make itself', line('.mcp.json', 3, /no server\.js/) && line('.mcp.json', 4, /no hooks\/run\.js|no two\.json/) && of('.mcp.json').filter((f) => f.wrong).length === 3 && line('.mcp.json', 5, /no new\.db/, false), of('.mcp.json'));
check('3: a setting it does not ask for, wherever it is named', line('INSTRUCTIONS.md', 2, /\$\{user_config\.stile\}.* Did you mean "style"/) && line('agents/other.md', 6, /user_config\.nope/) && line('hooks/hooks.json', 6, /user_config\.gone/) && line('hooks/guard.sh', 1, /OPTION_STILE.* Did you mean "CLAUDE_PLUGIN_OPTION_STYLE"/, false) && line('INSTRUCTIONS.md', 3, /is a secret/, false) && names.filter((f) => /asks for no such/.test(f.text)).length === 4, names.filter((f) => /setting/.test(f.text)));
check('3: tools nobody knows: of an agent, a skill, a rule, tools.off, a hook', line('agents/reviewer.md', 6, /tools: there is no tool "Raed"\. Did you mean "Read"/) && line('agents/reviewer.md', 7, /"brwser_click"\. Did you mean "browser_click"/) && line('agents/reviewer.md', 8, /NotebookEdit is a tool of Claude Code/, false) && line('skills/look/SKILL.md', 4, /"Baash"\. Did you mean "Bash"/) && line('settings.json', 9, /permissions\.deny: .*"web_serch"\. Did you mean "web_search"/) && line('settings.json', 3, /tools\.off: .*"nosuch"/) && line('hooks/hooks.json', 4, /"Bsh" fits no tool.* Did you mean "Bash"/) && names.filter((f) => /no tool/.test(f.text)).length === 6, names.filter((f) => /tool/.test(f.text)));
check('3: an agent with a model nobody has, and one that a flow or a setting names and nobody brings', line('agents/reviewer.md', 10, /"sonet" is no model\. Did you mean "sonnet"/) && line('agents/other.md', 4, /provider "ghost"/) && line('flows/ship.md', 10, /"revewer" is no agent of lost.* Did you mean "reviewer"/) && line('settings.json', 6, /agentModels: "revewer"/, false) && line('agents/reviewer.md', 11, /skills: "none"/, false) && line('agents/notes.md', 1, /Not read as an agent/, false), names.filter((f) => /^(?:agents|flows)/.test(f.file)));
check('3: a flow without a step, and a rule\'s file', line('flows/none.md', 6, /The flow has no steps/) && line('settings.json', 9, /no gone\.sh/), of('flows/none.md'));
const $schema = (what) => `https://agent-plugins.org/schemas/1.1.0/${what}.schema.json`;
tree(path.join(tmp, 'open'), { 'plugin.json': { $schema: $schema('plugin'), name: 'open', version: '1.0.0', description: 'd' }, 'hooks.json': { $schema: $schema('hooks'), hooks: { Stop: [{ command: './stop.sh' }, { command: 'node', args: ['${PLUGIN_ROOT}/a.js', 'b.js'] }] } }, 'mcp.json': { $schema: $schema('mcp'), mcpServers: { s: { type: 'stdio', command: './serve', args: ['main.py'] } } } });
s = silo('check', 'open', '--json');
check('3: … in the open format too', s.code === 1 && ['stop.sh', 'a.js', 'b.js', 'serve', 'main.py'].every((f) => s.json().findings.some((x) => x.wrong && x.text.startsWith(`there is no ${f} in`))), s.json().findings);
// A file it has, by a path that leads there only in the project it was made in
const moved = tree(path.join(tmp, 'moved'), {
  '.claude-plugin/plugin.json': { name: 'moved', version: '1.0.0', description: 'd' },
  'settings.json': '{\n  "permissions": {\n    "allow": ["Bash(python3 tools/totals.py:*)", "Bash(npm test)"]\n  }\n}\n',
  'tools/totals.py': 'print("ok")\n',
  'tools/list.txt': 'x',
  'check.js': 'x',
  'package.json': '{}',
  'flows/week.md': '---\nname: week\ndescription: d\nasks:\n  folder: Which folder? (inbox)\n---\n## Look\n- may: run commands\nRun `python3 ./tools/totals.py {folder}`. The rule book is `rules/book.xlsx`, and package.json is the project\'s own.\n\n## Totals\n- run: python3 tools/totals.py out/register.xlsx --with=tools/list.txt > out/log.txt\n\n## Whole\n- run: sh -c "node check.js && python3 \'tools/totals.py\'"\n\n## Right\n- run: python3 "${CLAUDE_PLUGIN_ROOT}/tools/totals.py" && cd tests && node check.js\n',
  'agents/reader.md': '---\nname: reader\ndescription: d\n---\nLook things up in tools/list.txt.\n',
  'skills/look/SKILL.md': '---\nname: look\ndescription: d\n---\nRun scripts/own.py, then tools/totals.py.\n',
  'skills/look/scripts/own.py': 'x',
  'scripts/own.py': 'x',
  'hooks/hooks.json': '{\n  "hooks": {\n    "PreToolUse": [\n      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "sh hooks/guard.sh" }] },\n      { "matcher": "Edit", "hooks": [{ "type": "command", "command": "sh \\"$CLAUDE_PROJECT_DIR\\"/hooks/guard.sh now" }] },\n      { "matcher": "Write", "hooks": [{ "type": "command", "command": "sh", "args": ["hooks/guard.sh"] }] }\n    ]\n  }\n}\n',
  'hooks/guard.sh': 'x',
  '.mcp.json': '{\n  "mcpServers": {\n    "one": { "command": "node", "args": ["check.js"] }\n  }\n}\n',
  'cases/small.md': '---\nflow: week\nanswers:\n  folder: contracts/small\nexpect:\n  Totals: approved\n---\n',
  'cases/far.md': '---\nfiles: rules/book.xlsx\ncontains: x\n---\nWhat does the book say?\n',
  'cases/half.md': '---\nflow: week\nanswers:\n  folder: inbox/week 12\nexpect:\n  Totals: approved\n---\n',
  'rules/book.xlsx': 'x',
  'cases/inbox/week 12/a.txt': 'x',
  'cases/good.md': '---\nflow: week\nfiles: inbox/week 12\nanswers:\n  folder: inbox/week 12\nexpect:\n  Totals: approved\n---\n',
  'cases/plain.md': '---\nflow: week\nanswers:\n  folder: 24/7\nexpect:\n  Totals: approved\n---\n',
});
s = silo('check', 'moved', '--json');
looked = s.json().findings;
const ROOT_ = '${CLAUDE_PLUGIN_ROOT}';
check('3: a command of a flow that names a file of the plugin by the project\'s path: the line to write', s.code === 0 && looked.some((f) => f.line === 12 && f.text === `tools/totals.py and tools/list.txt are files of the plugin, but these paths lead into the project of whoever installs it. Write: - run: python3 "${ROOT_}/tools/totals.py" out/register.xlsx --with="${ROOT_}/tools/list.txt" > out/log.txt`) && looked.some((f) => f.line === 15 && f.text.endsWith(`Write: - run: sh -c "node ${ROOT_}/check.js && python3 '${ROOT_}/tools/totals.py'"`)), looked.filter((f) => f.file === 'flows/week.md'));
tree(path.join(tmp, 'led'), { '.claude-plugin/plugin.json': { name: 'led', version: '1.0.0', description: 'd' }, 'tools/totals.py': 'x', 'flows/week.md': `---\nname: week\ndescription: d\n---\nThe rules are in \${CLAUDE_PLUGIN_ROOT}/tools.\n## Look\n- may: run commands\nRun \`python3 "\${CLAUDE_PLUGIN_ROOT}/tools/totals.py"\`.\n` });
const led = silo('check', 'led', '--json').json().findings;
check('3: … and that line is no mistake then, in a flow\'s text either', led.length === 0, led);
check('3: … in what an agent is told to run as well, and nothing of the project\'s own or that is right', looked.filter((f) => f.file === 'flows/week.md').map((f) => f.line).join() === '9,12,15' && has('flows/week.md', 9, /^tools\/totals\.py and rules\/book\.xlsx are .*python3 "\$\{CLAUDE_PLUGIN_ROOT\}\/tools\/totals\.py" \{folder\}/, false) && has('agents/reader.md', 5, /Write: Look things up in "\$\{CLAUDE_PLUGIN_ROOT\}\/tools\/list\.txt"\.$/, false), looked.filter((f) => /^(?:flows|agents)/.test(f.file)));
check('3: … of a skill what is not in its own folder', looked.filter((f) => f.file === 'skills/look/SKILL.md').length === 1 && has('skills/look/SKILL.md', 5, /^tools\/totals\.py is a file.*Run scripts\/own\.py, then "\$/, false), looked.filter((f) => /^skills/.test(f.file)));
check('3: … of a hook, a server and a rule: as it stands in the file', has('hooks/hooks.json', 4, /Write: "sh \\"\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/guard\.sh\\""$/, false) && has('hooks/hooks.json', 5, /Write: "sh \\"\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/guard\.sh\\" now"$/, false) && has('hooks/hooks.json', 6, /Write: "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/guard\.sh"$/, false) && has('.mcp.json', 3, /Write: "\$\{CLAUDE_PLUGIN_ROOT\}\/check\.js"$/, false) && has('settings.json', 3, /Write: "Bash\(python3 \$\{CLAUDE_PLUGIN_ROOT\}\/tools\/totals\.py:\*\)"$/, false), looked.filter((f) => /json$/.test(f.file)));
check('3: a case whose folder is not in the plugin, one whose file is in another place, and one that forgot to say that it brings its folder', has('cases/small.md', 4, /^answers: "folder" is contracts\/small, which does not come with the case, .* Put it at cases\/contracts\/small, and write: files: contracts\/small$/, false) && has('cases/far.md', 2, /^files: rules\/book\.xlsx is not beside the case, .* The plugin has it in another place: put it at cases\/rules\/book\.xlsx\.$/, false) && has('cases/half.md', 4, /^answers: inbox\/week 12 lies beside the case, but .* Write: files: inbox\/week 12$/, false) && !looked.some((f) => /good|plain/.test(f.file)), looked.filter((f) => /^cases/.test(f.file)));
const { BROUGHT_TOOLS } = require(path.join(projectDir, 'dist/main/plugins/check-names.js'));
const { builtInToolNames } = require(path.join(projectDir, 'dist/main/agent/index.js'));
const sources = fs.readdirSync(path.join(projectDir, 'src/main'), { recursive: true }).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(projectDir, 'src/main', f), 'utf8')).join('\n');
// (a tool of one word could be anything's name there: those are all built in)
const defined = [...new Set([...sources.matchAll(/^\s*name: '([a-z]+(?:_[a-z]+)+)'/gm)].map((m) => m[1]))];
const knows = [...builtInToolNames(), ...BROUGHT_TOOLS].filter((t) => t.includes('_') && t !== 'load_tools');
check('3: the tools it knows are those there are', defined.length > 40 && same(knows.sort(), defined.sort()), [defined.filter((t) => !knows.includes(t)), knows.filter((t) => !defined.includes(t))]);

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
// … and for a script, what a table of many machines needs
s = silo('list', '--json').json().plugins;
const [base4, more4] = ['base', 'more'].map((name) => s.find((p) => p.name === name));
const kept4 = JSON.parse(read('config/plugins/.installed.json')).plugins;
check('4: --json: what is there, from where, as which files, and whether it is used', more4.version === '1.1.0' && more4.source === path.join(tmp, 'more') && base4.source === 'github.com/acme/base' && more4.hash === kept4.more.hash && /^[0-9a-f]{64}$/.test(more4.hash) && more4.state === 'on' && base4.state === 'on' && !('before' in base4), [more4.hash, kept4.more.hash, more4.state, more4.source]);
check('4: … whose yes holds for what, what waits for one, and the older one that is kept', same(more4.waits.map((w) => w.key), ['permissionMode']) && /without asking/.test(more4.waits[0].asks) && more4.waits[0].value === 'acceptEdits' && same(more4.yes, [{ key: 'maxTurns', value: '90', by: 'you' }]) && more4.before.version === '1.0.0' && more4.before.hash === kept4.more.before.hash, [more4.waits, more4.yes, more4.before]);
silo('agree', 'more', 'permissionMode');
fs.appendFileSync(path.join(config, 'plugins/base/plugin-note.md'), 'mine\n');
silo('disable', 'base');
s = silo('list', '--json').json().plugins;
check('4: … a yes with whose it is; one that is off; a file changed where it is', same(s.find((p) => p.name === 'more').yes.map((y) => [y.key, y.value, y.by]), [['maxTurns', '90', 'you'], ['permissionMode', 'acceptEdits', 'you']]) && !s.find((p) => p.name === 'more').waits.length && s.find((p) => p.name === 'base').state === 'off' && same(s.find((p) => p.name === 'base').changed, ['plugin-note.md']) && same(s.find((p) => p.name === 'more').changed, []), s.map((p) => [p.name, p.state, p.yes, p.waits, p.changed]));
fs.rmSync(path.join(config, 'plugins/base/plugin-note.md'));
silo('enable', 'base');
silo('agree', 'more', 'permissionMode', '--undo');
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
check('5: with it, it does, from its folder, and says what it holds and what waits', s.code === 0 && !s.out.includes('tok-acme') && /1 hook, 1 MCP server, 1 skill, 1 agent, 1 flow, 8 settings, instructions/.test(silo('list').out) && /Not used until you say yes: models\.title, permissions\.allow/.test(silo('list').out), silo('list').out);
check('5: … with no problem of its own', same(acme.problems, []) && same(acme.notes, []), [acme.problems, acme.notes]);
const { SettingsLayer } = require(path.join(projectDir, 'dist/main/config/settings.js'));
const { defaultConfig } = require(path.join(projectDir, 'dist/main/config/config.js'));
process.env.SILO_HARNESS_CONFIG_DIR = config;
const cfg = new SettingsLayer().load({ ...defaultConfig(), workingDirectory: tmp });
check('5: its provider is there with the token, and its words, rules and limit hold', cfg.providers.acme.baseURL === 'https://models.acme.example/v1' && cfg.providers.acme.apiKey === 'tok-acme-1a2b3c' && cfg.prompt.plugins[0].replace.finish.startsWith('End with three') && cfg.limits.usd === 5 && cfg.limits.tokens === 3_000_000 && cfg.permissions.plugins.find((p) => p.name === 'acme-setup').deny.length === 2 && cfg.models?.title === undefined, [cfg.providers, cfg.prompt, cfg.limits]);
const guard = (command) => spawnSync(process.execPath, [path.join(example, 'hooks/no-live-database.js')], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' });
check('5: its hook refuses the live database, and nothing else', guard('psql billing-live -c "select 1"').status === 2 && /billing-test/.test(guard('psql billing-live').stderr) && guard('psql billing-test').status === 0);
const page = fs.readFileSync(path.join(projectDir, 'docs/plugins.md'), 'utf8');
const files = fs.readdirSync(example, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(example, path.join(f.parentPath, f.name)));
check('5: the page names each of its files, and quotes its settings.json as it is', files.every((f) => f === 'README.md' || page.includes(f)) && page.includes(fs.readFileSync(path.join(example, 'settings.json'), 'utf8')), files.filter((f) => !page.includes(f)));

fs.rmSync(tmp, { recursive: true, force: true });
done();
