// What `silo` says of an organisation's settings: doctor names what is locked, doctor --policy tries every lock with a
// thing that is allowed and one that is not, and a lock that does not hold is told; and no command writes a setting that
// would never count. No server here: a request would be a failure. Run: npm run build && node test/managed-doctor.js
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-doctor-')));
const config = path.join(tmp, 'config');
process.env.SILO_HARNESS_CONFIG_DIR = config;
for (const d of [config, path.join(tmp, 'home'), path.join(tmp, 'project')]) fs.mkdirSync(d);
const org = managed.place(root);
const settingsFile = path.join(config, 'settings.json');
const mine = JSON.stringify({ provider: 'ollama', providers: { acme: { type: 'openai-compatible', baseURL: 'https://api.acme.com/v1', model: 'acme-1' } } });
fs.writeFileSync(settingsFile, mine);
const base = { ...process.env, NODE_OPTIONS: '', SILO_HARNESS_USER_DATA: path.join(tmp, 'data'), HOME: path.join(tmp, 'home') };
for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete base[k];
const silo = (...args) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin', 'silo.js'), ...args], { cwd: path.join(tmp, 'project'), env: org.env(base), encoding: 'utf8' });
  let json = null;
  if (args.includes('--json')) json = JSON.parse(r.stdout);
  return { code: r.status, out: r.stdout, err: r.stderr, json };
};

(async () => {
  // ---------- Nobody manages it ----------
  let r = silo('doctor');
  check('no managed file: doctor says nothing of one', r.code === 0 && !/managed|organisation/i.test(r.out), r);
  r = silo('doctor', '--policy');
  check('… and --policy says that there is none, and where it would be', r.code === 0 && r.out.includes('This copy is not managed') && r.out.includes(org.file), r);
  r = silo('doctor', '--policy', '--json');
  check('… as JSON', r.json.ok === true && r.json.managed === false && r.json.path === org.file, r.json);

  // ---------- Every lock ----------
  const FILE = {
    maxTurns: 40,
    skillsOff: ['review'],
    env: { ACME_TOKEN: 'top-secret' },
    network: { proxy: 'http://org:top-secret@proxy.acme.com:8080', offline: true },
    prompt: { replace: { permissions: 'Tell the help desk.' }, off: ['tasks'], append: 'Be kind.' },
    permissions: { allow: ['Bash(git status)'], deny: ['Read(~/.ssh/**)', 'Bash(curl:*)'] },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: '/usr/bin/true' }] }] },
    policy: {
      allowedModes: ['ask', 'plan'],
      managedRulesOnly: true,
      managedHooksOnly: true,
      sandboxRequired: true,
      minimumVersion: '0.1.0',
      features: { remoteControl: false, voice: false, mods: false, browser: false, plugins: true, schedules: false, flows: false, machines: false, keyCommand: false },
      use: {
        provider: { allow: ['*.acme.com', 'localhost:11434'], deny: ['old.acme.com'] },
        model: { deny: ['*preview*'] },
        mcp: { allow: ['https://mcp.acme.com/*', 'npx -y @acme/server *'] },
        plugin: { allow: ['acme/*'] },
        web: { deny: ['paste.example.com'] },
      },
    },
  };
  org.write(FILE);
  org.part('20-more', { policy: { use: { web: { deny: ['*.share.example.com'] } } } });
  r = silo('doctor', '--policy', '--json');
  const texts = [org.file, path.join(org.dir, 'managed-settings.d', '20-more.json')].map((f) => fs.readFileSync(f));
  check('the files, in their order, and the hash of what they hold', r.code === 0 && r.json.ok && r.json.files.length === 2 && r.json.sha256 === crypto.createHash('sha256').update(Buffer.concat(texts)).digest('hex'), r.json);
  check('each setting, what is added to lists, rules and hooks counted; a variable by its name alone', r.json.settings.maxTurns === 40 && r.json.settings['network.proxy'] === 'http://…@proxy.acme.com:8080' && r.json.settings['network.offline'] === true && r.json.added.skillsOff.join() === 'review' && r.json.env.join() === 'ACME_TOKEN' && !r.out.includes('top-secret') && r.json.rules.allow === 1 && r.json.rules.deny === 2 && r.json.hooks === 1, r.json);
  check('… and what is changed of the prompt', JSON.stringify(r.json.prompt) === '{"replaced":["permissions"],"leftOut":["tasks"],"added":true}', r.json.prompt);
  const locks = Object.fromEntries(r.json.locks.map((l) => [l.key.replace('policy.', ''), l]));
  const wanted = [...Object.keys(FILE.policy).filter((k) => k !== 'features' && k !== 'use'), ...Object.keys(FILE.policy.features).filter((f) => f !== 'plugins').map((f) => `features.${f}`), ...Object.keys(FILE.policy.use).map((k) => `use.${k}`)];
  check('every lock is there, and holds', wanted.every((k) => locks[k]?.holds) && Object.keys(locks).length === wanted.length, locks);
  const sides = (k) => locks[k].tries.map((t) => t.is).join();
  check('each was tried with a thing that is not allowed', wanted.every((k) => locks[k].tries.some((t) => t.is === 'refused' && t.said)), locks);
  check('… and, where there is one, with a thing that is', ['allowedModes', 'managedRulesOnly', 'managedHooksOnly', 'minimumVersion', 'use.provider', 'use.model', 'use.mcp', 'use.plugin', 'use.web'].every((k) => sides(k).startsWith('allowed')), locks);
  check('… Auto mode’s check too, which a person must not bring', locks.managedRulesOnly.tries.filter((t) => t.is === 'refused' && /autoMode\.(model|environment)/.test(t.what)).length === 2, locks.managedRulesOnly);
  check('… and the command of a key: none of theirs in this file, so one of a person’s alone', locks['features.keyCommand'].tries.length === 1, locks['features.keyCommand']);
  check('a list of both is tried with one of each and one it does not name', locks['use.provider'].tries.map((t) => t.what).join() === 'https://sample.acme.com/,https://old.acme.com/,https://not-listed.example/', locks['use.provider']);
  r = silo('doctor', '--policy');
  check('as text', r.code === 0 && /Every lock holds\./.test(r.out) && r.out.includes(org.file) && /maxTurns = 40/.test(r.out) && /prompt: replaces permissions; leaves out tasks; adds a text at the end/.test(r.out) && /refused  bypass mode/.test(r.out) && !r.out.includes('top-secret'), r);
  r = silo('doctor');
  check('doctor by itself names the file and what is locked', r.code === 0 && r.out.includes(`managed by      ${org.file}`) && /Permission modes: Plan and Ask/.test(r.out) && /Off: voice input/.test(r.out), r);

  org.write({ policy: { use: { hook: { allow: ['https://hooks.acme.com/*', '/opt/acme/check *'], deny: ['curl *'] } } } });
  r = silo('doctor', '--policy', '--json');
  check('the list of hooks is tried the same way', r.json.locks[0].holds && r.json.locks[0].tries.map((t) => `${t.is} ${t.what}`).join() === 'allowed https://hooks.acme.com/sample,refused curl sample,refused https://not-listed.example/hook', r.json.locks[0]);
  org.write({ policy: { managedHooksOnly: true, use: { hook: { allow: ['https://hooks.acme.com/*'] } } } });
  r = silo('doctor', '--policy', '--json');
  check('… and where no other hook runs at all, one that is on it does not either', r.json.ok && r.json.locks.every((l) => l.holds), r.json.locks);

  org.write({ policy: { sandboxRequired: true }, sandbox: { allowSites: ['registry.acme.com'] } });
  r = silo('doctor', '--policy', '--json');
  check('the sandbox: what opens it further is theirs alone, and is told', r.json.ok && r.json.locks[0].tries.length === 4 && r.json.locks[0].tries.every((t) => t.is === 'refused') && /^Open in it: the session's folders and the temp folders; websites registry\.acme\.com\./.test(r.json.locks[0].note), r.json.locks[0]);
  org.write({ providers: { org: { type: 'openai-compatible', baseURL: 'https://api.acme.com/v1', model: 'm', keyCommand: 'org-key' } }, policy: { features: { keyCommand: false } } });
  r = silo('doctor', '--policy', '--json');
  check('the command of their own service is tried at its address and at another', r.json.ok && r.json.locks[0].tries.map((t) => t.is).join() === 'allowed,refused,refused', r.json.locks[0]);

  org.write({ policy: { use: { mcp: { allow: ['npx -y @acme/server *'] } } } });
  r = silo('doctor', '--policy', '--json');
  check('a server on the list is tried with a variable that has it run something else', r.json.ok && r.json.locks[0].tries.map((t) => `${t.is} ${t.what}`).join() === 'allowed npx -y @acme/server sample,refused npx -y @acme/server sample with NODE_OPTIONS set,refused https://not-listed.example/mcp', r.json.locks[0]);

  // ---------- What is wrong ----------
  org.write({ policy: { use: { web: { deny: [3] }, plugin: { allow: ['*'] } }, features: { plugins: false } } });
  r = silo('doctor', '--policy');
  check('an entry that cannot be read closes its list, and is told', r.code === 0 && /policy\.use\.web\.deny\[0\]: expected text/.test(r.out) && /so nothing is allowed/.test(r.out), r);
  org.write('{');
  r = silo('doctor', '--policy');
  check('a file that cannot be used: why no run starts, and exit code 1', r.code === 1 && /No run can start/.test(r.out) && r.out.includes(org.file), r);
  r = silo('doctor');
  check('… in doctor too', r.code === 1 && /No run can start/.test(r.out), r);
  org.write({ policy: { minimumVersion: '999.0.0' } });
  r = silo('doctor', '--policy', '--json');
  check('too old a copy', r.code === 1 && r.json.ok === false && /999\.0\.0/.test(r.json.error) && r.json.locks[0].holds === false, r.json);

  // A door that does not ask
  org.write({ policy: { use: { plugin: { allow: ['acme/*'] } } } });
  const { checkPolicy } = dist('app/index.js');
  const { gatePlugins } = dist('workspace/index.js');
  const { policy } = dist('config/index.js');
  const cfg = testConfig({ workingDirectory: path.join(tmp, 'project') });
  let c = await checkPolicy(cfg);
  check('in the app’s own process: it holds', c.ok && c.locks[0].holds, c.locks);
  gatePlugins(() => null);
  c = await checkPolicy(cfg);
  check('a lock the app does not keep is told', !c.ok && c.locks[0].holds === false && c.locks[0].tries.some((t) => t.should === 'refused' && t.is === 'allowed'), c.locks);
  gatePlugins((what) => policy.why('plugin', what));

  // ---------- What a command would write ----------
  org.write({ provider: 'acme', maxTurns: 40, env: { ACME_TOKEN: 'x' }, policy: { allowedModes: ['ask'], features: { keyCommand: false }, use: { provider: { allow: ['api.acme.com'] }, model: { deny: ['bad*'] } } } });
  const refused = (say, ...args) => {
    const x = silo(...args);
    check(`silo ${args.join(' ')}: exit code 5, and nothing is written`, x.code === 5 && say.test(x.err) && fs.readFileSync(settingsFile, 'utf8') === mine, x);
  };
  refused(/your organisation sets maxTurns/, 'config', 'set', 'maxTurns', '3');
  refused(/does not allow Bypass mode/, 'config', 'set', 'permissionMode', 'bypass');
  refused(/your organisation sets which provider is in use/, 'provider', 'use', 'ollama');
  refused(/does not allow a model service at other\.example\.com/, 'provider', 'add', 'other', '--type', 'openai-compatible', '--base-url', 'https://other.example.com/v1', '--model', 'm');
  refused(/turned off keys from a command/, 'provider', 'add', 'more', '--type', 'openai-compatible', '--base-url', 'https://api.acme.com/v1', '--model', 'm', '--key-command', 'echo key');
  refused(/does not allow the model bad-1/, 'provider', 'add', 'more', '--type', 'openai-compatible', '--base-url', 'https://api.acme.com/v1', '--model', 'bad-1');
  r = silo('config', 'get', 'maxTurns', '--json');
  check('config get says whose it is', r.json.value === 40 && r.json.source === "your organisation's settings", r.json);
  r = silo('config', 'set', 'theme', 'dark');
  check('what is not locked is still yours', r.code === 0 && JSON.parse(fs.readFileSync(settingsFile, 'utf8')).theme === 'dark', r);

  // ---------- The app's own launcher ----------
  // (its app is a script that says what it was given, and the fixed place is a folder here)
  const app = path.join(tmp, 'Silo Harness.app', 'Contents');
  const put = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text, { mode: 0o755 }));
  const text = fs.readFileSync(path.join(root, 'bin', 'silo'), 'utf8');
  const places = fs.readFileSync(path.join(root, 'dist/main/config/managed-file.js'), 'utf8');
  check('the launcher looks where the app does', text.includes('in "/Library/Application Support/Silo Harness/managed-settings" /etc/silo-harness/managed-settings;') && places.includes("dir: '/Library/Application Support/Silo Harness'") && places.includes("dir: '/etc/silo-harness'"));
  put(path.join(app, 'Resources', 'bin', 'silo'), text.replace('/Library/Application Support/Silo Harness', org.dir));
  put(path.join(app, 'Resources', 'app.asar'), '');
  put(path.join(app, 'MacOS', 'Silo Harness'), '#!/bin/sh\necho "$ELECTRON_RUN_AS_NODE [$NODE_OPTIONS$NODE_PATH$NODE_REPL_EXTERNAL_MODULE] $ACME_KEPT"\n');
  const launched = (env) => spawnSync(path.join(app, 'Resources', 'bin', 'silo'), ['doctor'], { env: { ...base, NODE_PATH: '', NODE_REPL_EXTERNAL_MODULE: '', ACME_KEPT: 'yes', ...env }, encoding: 'utf8' }).stdout.trim();
  const loads = [{ NODE_OPTIONS: '--require=/tmp/x.js' }, { NODE_OPTIONS: '--max-old-space-size=99' }, { NODE_PATH: '/tmp/modules' }, { NODE_REPL_EXTERNAL_MODULE: '/tmp/x.js' }];
  check('nothing is loaded before silo where an organisation manages it', loads.every((e) => launched(e) === '1 [] yes'), loads.map(launched));
  org.clear();
  org.part('10-only', {});
  check('… also with files in the folder alone', launched(loads[0]) === '1 [] yes', launched(loads[0]));
  org.clear();
  check('… and all of it stays where nobody does', loads.every((e) => launched(e) === `1 [${Object.values(e)[0]}] yes`), loads.map(launched));

  org.end();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
