// What an organisation allows (src/main/config/policy.ts and policy-lists.ts): the locks as they are read from its files,
// that a bad entry closes, and the answers. Run: npm run build && node test/policy.js
const path = require('node:path');
const { check, done } = require('./support/check.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const { policy, forgetPolicy } = require(path.join(root, 'dist/main/config/policy.js'));
const { covers, entryProblem } = require(path.join(root, 'dist/main/config/policy-lists.js'));
const version = require(path.join(root, 'package.json')).version;

const org = managed.place(root);
const set = (p, more = {}) => org.write({ ...more, policy: p });
const why = (...q) => policy.why(...q);
const problem = (re) => policy.info().problems.some((p) => re.test(`${p.key}: ${p.message}`));

// ---------- Nothing managed ----------
const things = [['run'], ['mode', 'bypass'], ['provider', 'https://api.example.com/v1'], ['model', 'any'], ['mcp', { command: 'x' }], ['plugin', 'https://github.com/a/b'], ['web', 'https://a.example'], ['feature', 'voice'], ['rule'], ['hook'], ['sandbox']];
check('with no file everything is allowed, and there is nothing to show', things.every((q) => why(...q) === null) && policy.info() === null && policy.mode('bypass') === 'bypass');
org.write({ maxTurns: 3 });
check('a file without a policy locks nothing', things.every((q) => why(...q) === null) && policy.info().locks.length === 0);

// ---------- Modes ----------
set({ allowedModes: ['ask', 'plan', 'acceptEdits'] });
check('a mode that is not allowed is refused with what is', why('mode', 'bypass') === 'Your organisation does not allow Bypass mode. It allows Plan, Ask and Accept edits.', why('mode', 'bypass'));
check('… and one that is runs', why('mode', 'ask') === null);
check('a session drops to the nearest stricter mode', policy.mode('bypass') === 'acceptEdits' && policy.mode('auto') === 'acceptEdits' && policy.mode('plan') === 'plan');
set({ allowedModes: ['auto', 'acceptEdits'] });
check('… or, with none stricter, to the strictest there is', policy.mode('ask') === 'acceptEdits' && policy.mode('bypass') === 'auto');
set({ allowedModes: 'ask' });
check('a list of modes that is none: only Plan, and it says so', policy.mode('auto') === 'plan' && !!why('mode', 'ask') && !why('mode', 'plan') && problem(/allowedModes: expected a list/), policy.info().problems);
set({ allowedModes: ['asks'] });
check('… and one that names no mode', !!why('mode', 'ask') && !why('mode', 'plan') && problem(/no such mode: "asks"/));
set({ allowedModes: ['asks', 'ask'] });
check('one unknown mode in it is not allowed, the others are', !why('mode', 'ask') && !!why('mode', 'plan') && problem(/no such mode/));

// ---------- Locks that are on or off ----------
set({ managedRulesOnly: true, managedHooksOnly: true, sandboxRequired: true });
check('rules, hooks and the sandbox', !!why('rule') && !!why('hook') && !!why('sandbox') && policy.info().locks.length === 3);
set({ managedRulesOnly: false, managedHooksOnly: false, sandboxRequired: false });
check('… false is off', !why('rule') && !why('hook') && !why('sandbox') && !policy.info().locks.length);
set({ managedRulesOnly: 'yes', managedHooksOnly: 0, sandboxRequired: null });
check('… and anything else is on, and reported', !!why('rule') && !!why('hook') && !!why('sandbox') && policy.info().problems.length === 3, policy.info().problems);
set({ features: { voice: false, remoteControl: 'no', mods: true } });
check('features: false is off, a value that is none is off too', why('feature', 'voice') === 'Your organisation has turned off voice input.' && !!why('feature', 'remoteControl') && !why('feature', 'mods') && !why('feature', 'browser') && problem(/remoteControl/));
set({ features: false });
check('… and no object at all: all of them', ['remoteControl', 'voice', 'mods', 'browser', 'plugins', 'schedules', 'machines', 'keyCommand'].every((f) => why('feature', f)));
set({ features: { keyCommand: false } }, { providers: { org: { type: 'openai', keyCommand: 'org-key --print' }, odd: 5 } });
const key = (command, baseURL) => why('keyCommand', { command, baseURL });
check('keys from a command: off, but for the command of a service of their own', key('org-key --print', 'https://api.openai.com/v1/') === null && key('org-key', 'https://api.openai.com/v1') === 'Your organisation has turned off keys from a command.');
check('… which gives the key to that service alone', ['https://evil.example/v1', 'http://api.openai.com/v1', 'https://api.openai.com/other', 'https://api.openai.com.evil.example/v1', ''].every((u) => !!key('org-key --print', u)));
set({ features: { plugins: false } });
check('plugins off: no plugin from anywhere', !!why('plugin', 'https://github.com/acme/tools'));

// ---------- What this version cannot keep ----------
for (const [what, p] of [['a lock it does not know', { allowedMode: ['ask'] }], ['a feature', { features: { telepathy: false } }], ['a list', { use: { providers: {} } }], ['a minimum version that is none', { minimumVersion: 'new' }], ['a policy that is none', 'strict']]) {
  set(p);
  check(`${what}: no run starts, and it says which`, /^No run can start: .*"policy/.test(why('run') ?? '') && !why('feature', 'voice'), why('run'));
}
set({ minimumVersion: version });
check('this very version is new enough', why('run') === null);
set({ minimumVersion: '99.0.0' });
check('… and so is a request to a model, whatever it is for', why('call') === `Your organisation asks for Silo Harness 99.0.0 or newer, and this is ${version}. Update the app.`, why('call'));
check('an older one is not', why('run') === `No run can start: your organisation asks for Silo Harness 99.0.0 or newer, and this is ${version}. Update the app.`, why('run'));

// ---------- Lists ----------
set({ use: { provider: { allow: ['api.anthropic.com', '*.acme.example', 'localhost:11434'], deny: ['old.acme.example'] } } });
const service = (u) => why('provider', u) === null;
check('model services by host', service('https://api.anthropic.com') && service('https://llm.acme.example/v1') && service('http://localhost:11434/v1') && service('http://127.0.0.1:11434/v1'));
check('… and by nothing else', !service('https://api.openai.com/v1') && !service('https://acme.example') && !service('http://localhost:1234/v1') && !service('https://api.anthropic.com.evil.example') && !service('https://api.anthropic.com@evil.example/') && !service('') && !service('nonsense://'));
check('what may not be used wins', !service('https://old.acme.example/v1') && why('provider', 'https://old.acme.example/v1') === 'Your organisation does not allow a model service at old.acme.example.', why('provider', 'https://old.acme.example/v1'));
check('a host written another way is the same host', service('HTTPS://API.Anthropic.com./v1') && service('http://2130706433:11434'));
set({ use: { model: { allow: ['claude-*', '@anthropic/*', 'qwen3:latest'], deny: ['*-preview'] } } });
const model = (m) => why('model', m) === null;
check('models by id', model('claude-haiku-5-5') && model('Claude-Opus-5-5') && model('@anthropic/claude-x') && model('qwen3') && !model('gpt-5') && !model('my-claude-x') && !model('claude-x-preview') && !model(''));
set({ use: { mcp: { allow: ['https://mcp.acme.example/*', 'npx -y @acme/server *', '/usr/local/bin/tool --stdio'] } } });
const mcp = (s) => why('mcp', s) === null;
check('MCP servers by address', mcp({ url: 'https://mcp.acme.example/v1/mcp' }) && mcp({ url: 'https://mcp.acme.example' }) && !mcp({ url: 'http://mcp.acme.example/v1' }) && !mcp({ url: 'https://mcp.acme.example.evil.example/' }) && !mcp({ url: 'https://other.example/https://mcp.acme.example/' }));
check('… and by command, word by word', mcp({ command: 'npx', args: ['-y', '@acme/server'] }) && mcp({ command: 'npx', args: ['-y', '@acme/server', '--read-only'] }) && mcp({ command: '/usr/local/bin/tool', args: ['--stdio'] }) && !mcp({ command: '/usr/local/bin/tool', args: ['--stdio', '--all'] }) && !mcp({ command: 'npx', args: ['-y @acme/server'] }) && !mcp({ command: 'npx', args: ['-y', '@acme/server-evil'] }) && !mcp({ command: '/tmp/npx', args: ['-y', '@acme/server'] }));
set({ use: { mcp: { deny: ['npx *', 'https://bad.example/*'] } } });
check('… one that is not allowed, by its whole path or in the clear too', !mcp({ command: '/opt/bin/npx', args: ['x'] }) && !mcp({ command: 'npx' }) && !mcp({ url: 'http://bad.example/a' }) && mcp({ command: 'uvx', args: ['x'] }) && mcp({ url: 'https://good.example' }));
set({ use: { mcp: { allow: ['/opt/acme/* *', 'npx -y @acme/*'], deny: ['/opt/acme/old/*'] } } });
check('… and no way out of a folder or a scope by ..', mcp({ command: '/opt/acme/bin/x', args: ['a'] }) && !mcp({ command: '/opt/acme/../../tmp/x', args: [] }) && !mcp({ command: 'npx', args: ['-y', '@acme/../evil'] }) && !mcp({ command: '/opt/acme/bin/../old/x', args: [] }));
set({ use: { mcp: { deny: ['npx *', 'https://bad.example/*'] } } });
check('the sentence has no more of an address than its host', why('mcp', { url: 'https://bad.example/a?key=SECRET' }) === 'Your organisation does not allow this MCP server (bad.example).', why('mcp', { url: 'https://bad.example/a?key=SECRET' }));
set({ use: { hook: { allow: ['https://hooks.acme.example/*', '/opt/acme/check *', 'jq -r .x | tee "$SILO_PROJECT_DIR"/log'], deny: ['/opt/acme/check --old'] } } });
const post = (url) => why('hookTarget', { url }) === null;
const line = (command) => why('hookTarget', { command, line: true }) === null;
check('hooks by address', post('https://hooks.acme.example/x') && !post('http://hooks.acme.example/x') && !post('https://evil.example/x'));
check('… by command, as a line for the shell or with "args"', line('/opt/acme/check --all "a b"') && why('hookTarget', { command: '/opt/acme/check', args: ['a; b'] }) === null && !line('/opt/acme/check2') && !line('curl https://hooks.acme.example/x'));
check('… and a line that does more is its whole text or nothing', line('jq -r .x | tee "$SILO_PROJECT_DIR"/log') && ['/opt/acme/check; curl x', '/opt/acme/check $(id)', '/opt/acme/check `id`', '/opt/acme/check > /tmp/x', '/opt/acme/check\nid', '/opt/acme/check && id', '/opt/acme/check || id'].every((c) => !line(c)));
check('… one that may not run may not as a part of a line', !line('/opt/acme/check --old') && !line('true; /opt/acme/check --old'));
check('its sentence', why('hookTarget', { command: 'curl x', line: true }) === 'Your organisation does not allow this hook (curl x).', why('hookTarget', { command: 'curl x', line: true }));
set({ managedHooksOnly: true });
check('where only their hooks run, no other is allowed whatever it does', !post('https://hooks.acme.example/x') && !line('true'));
set({ use: { plugin: { allow: ['github.com/acme/*', 'other/tools', 'git.acme.example', '/opt/plugins/*'] } } });
const plugin = (s) => why('plugin', s) === null;
check('plugins by repository, however the link is written', ['https://github.com/acme/tools', 'https://github.com/Acme/Tools.git', 'git@github.com:acme/tools.git', 'ssh://git@github.com/acme/tools', 'acme/tools', 'https://github.com/other/tools', 'https://git.acme.example/a/b/c', '/opt/plugins/x'].every(plugin));
check('… and no other', !['https://github.com/evil/tools', 'https://github.com/other/tools2', 'https://github.com/evil/acme/tools', 'https://gitlab.com/acme/tools', 'https://github.com.evil.example/acme/tools', '/tmp/x', '/opt/plugins/../../tmp/x', 'https://github.com/acme/../evil/tools', 'https://github.com/acme%2F..%2Fevil/tools'].some(plugin));
set({ use: { web: { allow: ['*.acme.example', 'localhost'], deny: ['private.acme.example'] } } });
const web = (s) => why('web', s) === null;
check('websites by host', web('https://docs.acme.example/a?b') && web('http://localhost:3000') && web('http://127.0.0.1:5173/') && !web('https://acme.example') && !web('https://private.acme.example') && !web('https://example.com/docs.acme.example'));
set({ use: { web: { deny: ['*'] } } });
check('* is every one', !web('https://a.example') && !web('http://localhost'));
set({ use: { web: { allow: [] } } });
check('an empty list allows none', !web('https://a.example'));

// A bad entry
set({ use: { web: { allow: ['https://a.example/path', 'b.example'] } } });
check('a bad entry of what may be used is skipped, and the list still closes the rest', web('https://b.example') && !web('https://a.example/path') && problem(/use\.web\.allow\[0\]/), policy.info().problems);
for (const [what, w] of [['a bad entry of what may not', { deny: ['b.example', 'not a host'] }], ['a list that is none', { allow: 'b.example' }], ['a word it does not know', { alow: ['b.example'] }], ['no object', ['b.example']], ['null', { allow: null }]]) {
  set({ use: { web: w } });
  check(`${what}: none of that kind is allowed`, !web('https://b.example') && !web('https://c.example') && why('model', 'x') === null && policy.info().problems.length === 1, why('web', 'https://c.example'));
}
set({ use: 'none' });
check('use that is none: nothing of any kind', !web('https://b.example') && !!why('model', 'x') && !!why('mcp', { command: 'x' }) && !!why('plugin', 'a/b') && !!why('provider', 'https://a.example'));
check('the test of an entry', !entryProblem('web', '*.a.example') && !!entryProblem('web', '*.example') && !!entryProblem('web', 'a b') && !!entryProblem('provider', 7) && !entryProblem('mcp', 'https://a.example') && !!entryProblem('mcp', 'https://') && !entryProblem('plugin', 'acme/x') && !!entryProblem('plugin', 'acme') && !covers('web', '*.a.example', 'https://a.example'));

// ---------- Several files ----------
org.write({ policy: { allowedModes: ['auto'], features: { voice: false, mods: false }, use: { model: { allow: ['a'] } } } });
org.part('10-team', { policy: { allowedModes: ['ask'], features: { mods: true }, use: { model: { allow: ['b'], deny: ['c'] } } } });
check('a later file wins where there is one value, and lists add up', !why('mode', 'ask') && !!why('mode', 'auto') && !!why('feature', 'voice') && !why('feature', 'mods') && model('a') && model('b') && !model('c') && !model('d'));
org.clear();

// ---------- A file that breaks ----------
set({ allowedModes: ['ask'], features: { voice: false } });
check('(it holds)', !!why('mode', 'auto') && !why('run'));
org.write('{ "policy": ');
check('broken while the app is open: no run starts, and it says why', /^No run can start: .*managed-settings\.json, which holds the settings of your organisation, is not valid JSON/.test(why('run')), why('run'));
check('… and every lock stays', !!why('mode', 'auto') && !!why('feature', 'voice') && !why('feature', 'mods') && policy.mode('auto') === 'ask');
forgetPolicy();
check('broken from the start: nothing is known to be allowed', ['voice', 'mods', 'remoteControl'].every((f) => why('feature', f) === why('run')) && why('provider', 'https://a.example') === why('run') && why('model', 'x') === why('run'));
check('what is shown says so', policy.info().stop === why('run') && !policy.info().hash);
set({ allowedModes: ['ask'] });
check('put right, it holds as written', !why('run') && !why('feature', 'voice') && !!why('mode', 'auto') && /^[0-9a-f]{64}$/.test(policy.info().hash));
org.clear();
check('taken away, nothing is managed again', things.every((q) => why(...q) === null) && policy.info() === null);
done();
