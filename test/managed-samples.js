// docs/enterprise.md against the app: its three sample files load with nothing skipped and every lock holds, their schema
// is the one the code gives, and the page names every lock and every host there is.
// Run: npm run build && node test/managed-samples.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { validate } = require('./support/json-schema.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-samples-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
const org = managed.place(root);

const { policy, SettingsLayer, PRESETS } = dist('config/index.js');
const { managedSchema } = dist('config/managed-schema.js');
const { checkPolicy } = dist('app/index.js');
const docs = (f) => fs.readFileSync(path.join(root, 'docs', f), 'utf8');
const page = docs('enterprise.md');

(async () => {
  const schema = managedSchema();
  check('docs/managed-settings.schema.json is what the code gives (run npm run schema)', docs('managed-settings.schema.json') === JSON.stringify(schema, null, 2) + '\n');
  check('the settings a person has know no policy', !('policy' in JSON.parse(docs('settings.schema.json')).properties));
  check('the schema refuses a lock there is not, and an entry that is no text', validate(schema, { policy: { features: { voices: false } } }).length === 1 && validate(schema, { policy: { use: { web: { deny: [3] } } } }).length === 1);
  check('… and takes a plugin by who signed it, there alone', validate(schema, { plugins: { keys: { Acme: 'a', Else: ['a', 'b'] }, required: [{ source: 'acme/tools', signedBy: 'Acme' }] }, policy: { use: { plugin: { allow: ['acme/*', { signedBy: 'Acme' }] } } } }).length === 0 && validate(schema, { policy: { use: { web: { allow: [{ signedBy: 'Acme' }] } } } }).length === 1 && validate(schema, { policy: { use: { plugin: { allow: [{ by: 'Acme' }] } } } }).length === 1);

  const locks = {};
  for (const name of ['open', 'standard', 'strict']) {
    const text = docs(`enterprise/${name}.json`);
    const data = JSON.parse(text);
    check(`${name}.json fits the schema`, validate(schema, data).length === 0, validate(schema, data));
    org.write(text);
    const layer = new SettingsLayer({});
    const cfg = layer.compute(testConfig({ workingDirectory: tmp }), undefined, tmp);
    const { managed: info } = layer.info();
    check(`${name}.json: nothing is skipped, and a run can start`, info.problems.length === 0 && !info.stop && policy.why('run') === null, info);
    const r = await checkPolicy(cfg);
    check(`${name}.json: every lock holds`, r.ok && r.locks.length > 0, r.locks.filter((l) => !l.holds));
    locks[name] = r.locks.map((l) => l.key);
    check(`${name}.json: no Bypass`, policy.why('mode', 'bypass') !== null);
  }
  check('each is stricter than the one before', locks.open.length < locks.standard.length && locks.standard.length < locks.strict.length && locks.open.every((k) => locks.standard.includes(k)), locks);
  check('strict.json: the search service follows the list of websites', policy.why('web', 'https://html.duckduckgo.com/') !== null && policy.why('web', 'https://github.com/x') === null);
  check('the page shows standard.json as it is', page.includes('```json\n' + docs('enterprise/standard.json') + '```'));

  const use = schema.properties.policy.properties;
  const keys = [...Object.keys(use).filter((k) => k !== 'use' && k !== 'features'), ...Object.keys(use.use.properties).map((k) => `use.${k}`)];
  const missing = [...keys.map((k) => `policy.${k}`), ...Object.keys(use.features.properties)].filter((k) => !page.includes(`\`${k}\``));
  check('the page names every lock', missing.length === 0, missing);

  // Every address in the code that a request can go to
  const hosts = new Set([...Object.values(PRESETS).map((p) => p.baseURL).filter(Boolean), dist('app/updates.js').RELEASES_API].map((u) => new URL(u).hostname).filter((h) => !/^(localhost|127\.)/.test(h)));
  for (const f of ['web/search.js', 'providers/chatgpt.js', 'outputs/artifacts.js']) for (const m of fs.readFileSync(path.join(root, 'dist/main', f), 'utf8').matchAll(/https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g)) hosts.add(m[1]);
  hosts.delete('duckduckgo.com'); // (a link in its results is told by it)
  const unnamed = [...hosts].filter((h) => !page.includes(`\`${h}\``));
  check('the page names every host the app itself goes to', hosts.size > 10 && unnamed.length === 0, unnamed);

  org.end();
  check('… and the place of the file', !policy.place() || page.includes(`\`${policy.place()}\``), policy.place());
  const links = [...page.matchAll(/\]\((?!https?:)([^)#]+)?(#[^)]+)?\)/g)].filter(([, f]) => f && !fs.existsSync(path.join(root, 'docs', f)));
  check('its links lead somewhere', links.length === 0, links.map((l) => l[0]));

  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
