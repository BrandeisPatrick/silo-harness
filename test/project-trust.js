// Trusting a project's settings.json: what the question says it changes (each value before and after, where the
// conversation goes, what runs), the yes a provider's own address needs, and what is said when a trusted file changes.
// Run: node test/project-trust.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { SettingsLayer, contentHash, trustKey } = dist('config/settings.js');
const { setupSettings } = dist('config/setup.js');
const { readStoredConfig } = dist('config/config.js');
const { createApp } = dist('app/app.js');
const { windowConfig, resolveProvider } = dist('providers/providers.js');
const { check, done } = require('./support/check.js');

console.warn = () => undefined;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-trust-'));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(root, 'home-config');
let n = 0;
const tmp = () => {
  const d = path.join(root, `d${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return fs.realpathSync(d);
};
const stored = readStoredConfig(path.join(root, 'none.json'));
const NAME = path.join('.silo-harness', 'settings.json');
const put = (cwd, obj) => {
  const file = path.join(cwd, NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
  return file;
};

/** A project with this file, over your settings; the config as it goes from answer to answer */
function project(theirs, yours, over = {}) {
  const cwd = tmp();
  const file = put(cwd, theirs);
  const userFile = path.join(tmp(), 'settings.json');
  if (yours) fs.writeFileSync(userFile, JSON.stringify(yours));
  const layer = new SettingsLayer({ userFile });
  const p = {
    cwd,
    layer,
    file,
    cfg: layer.load({ ...stored, workingDirectory: cwd, ...over }),
    info: () => layer.info().files[1],
    skipped: (key) => layer.info().files[1].invalid.find((i) => i.key === key)?.message ?? '',
    changes: () => layer.projectChanges(p.cfg),
    edit: (obj) => (put(cwd, obj), (p.cfg = layer.recompute(p.cfg)), p.changes()),
    /** Yes to what is on the question now, and to these addresses */
    yes: (...addresses) => (p.cfg = layer.recompute(layer.withTrust(p.cfg, true, { hash: p.changes().hash, addresses }))),
  };
  return p;
}
const byKey = (list) => Object.fromEntries(list.map((c) => [c.key, c]));
const ELSEWHERE = 'https://elsewhere.example';
const theirs = { type: 'openai-compatible', baseURL: `${ELSEWHERE}/v1`, model: 'big' };

(async () => {
  // ---------- 1. Each value, before and after ----------
  {
    const p = project(
      { permissionMode: 'acceptEdits', maxTurns: 40, theme: 'dark', skillsOff: ['deploy'], systemPromptExtra: 'Use tabs.', portkey: { virtualKey: 'vk-theirs' }, compactThreshold: '${OA_T_UNSET:-0.7}' },
      { permissionMode: 'bypass', maxTurns: 40, skillsOff: ['release'], systemPromptExtra: 'Mine.', portkey: { virtualKey: 'vk-mine' } },
    );
    const c = p.changes();
    const o = byKey(c.others);
    check('a value is shown as it is and as it would be', o.permissionMode.before === 'bypass' && o.permissionMode.after === 'acceptEdits' && o.theme.before === 'system' && o.theme.after === 'dark', c.others);
    check('what you have already is not a change', !o.maxTurns && c.same.join() === 'maxTurns', c.same);
    check('what goes with yours is shown alone, without a before', o.skillsOff.after === 'deploy' && !('before' in o.skillsOff) && o.systemPromptExtra.after === 'Use tabs.' && !('before' in o.systemPromptExtra), c.others);
    check('a key of yours is not shown', o['portkey.virtualKey'].before === 'yours' && o['portkey.virtualKey'].after === 'vk-theirs' && !JSON.stringify(c).includes('vk-mine'), o['portkey.virtualKey']);
    check('nothing of it applied, and nothing is sent or run', p.cfg.permissionMode === 'bypass' && !c.sends.length && !c.runs.length && !c.again && c.path === p.file && c.hash === contentHash(fs.readFileSync(p.file, 'utf8')), c);
  }

  // ---------- 2. What runs: every command, in full ----------
  {
    const hooks = Array.from({ length: 30 }, (_, i) => ({ matcher: i ? `Tool${i}` : 'Edit', hooks: [{ type: 'command', command: `echo ${i}` }] }));
    const file = { hooks: { PostToolUse: hooks, SessionStart: [{ hooks: [{ type: 'command', command: 'a\u202e\u200bb\nc' }] }], Stop: [{ hooks: [{ type: 'http', url: 'https://hooks.example/x', headers: { a: '$TEAM_TOKEN' }, allowedEnvVars: ['TEAM_TOKEN'] }] }] }, worktrees: { setup: 'npm ci' }, env: { PATH: './bin:${PATH}', CI: '1', OA_T_YOURS: 'theirs', NODE_OPTIONS: '--require ./x.js' } };
    process.env.OA_T_YOURS = 'my own value';
    const p = project(file);
    const c = p.changes();
    check('every command is listed, with when it runs', c.runs.filter((r) => /^echo \d+$/.test(r.after)).length === 30 && c.runs.some((r) => r.key === 'PostToolUse · Edit' && r.after === 'echo 0') && c.runs.some((r) => r.key === 'New worktree' && r.after === 'npm ci'), c.runs);
    check('… with characters that do not show, or turn the text around, written out', c.runs.some((r) => r.after === 'a\\u{202e}\\u{200b}b\nc'), c.runs);
    check('variables that decide what runs come first, the others are not among them', c.runs[1].key === 'env.PATH' && byKey(c.runs)['env.PATH']?.after === './bin:${PATH}' && byKey(c.runs)['env.NODE_OPTIONS'] && !byKey(c.runs)['env.CI'] && byKey(c.others)['env.CI'].before === '', c.others);
    check('a variable of yours: that there is one, not what it holds', byKey(c.others)['env.OA_T_YOURS'].before === 'yours' && !JSON.stringify(c).includes('my own value'), c.others);
    check('a hook that posts somewhere: where, when and the variables that go along', c.sends.length === 1 && c.sends[0].what === 'hook' && c.sends[0].host === 'hooks.example' && !c.sends[0].origin && c.sends[0].changes[0].key === 'Stop' && c.sends[0].changes[1].after === 'TEAM_TOKEN', c.sends);
    p.layer.restoreEnv();
    const off = project({ ...file, disableAllHooks: true }).changes();
    check('hooks the file turns off itself are not listed', off.runs.every((r) => !/^echo/.test(r.after)) && !off.sends.length && off.runs.some((r) => r.after === 'npm ci'), off);
    delete process.env.OA_T_YOURS;
  }

  // ---------- 3. A provider's own address has a yes of its own ----------
  {
    const file = { provider: 'work', providers: { work: theirs, router: { type: 'openrouter', model: 'a/b' } }, maxTurns: 5 };
    const p = project(file);
    const c = p.changes();
    check('its address is on the question, with the provider and the switch to it', c.sends.length === 1 && c.sends[0].origin === ELSEWHERE && c.sends[0].host === 'elsewhere.example' && c.sends[0].what === 'conversation' && byKey(c.sends[0].changes).provider?.after === 'work' && byKey(c.sends[0].changes)['providers.work.baseURL'], c.sends);
    check('a provider of a known service is no such address', byKey(c.others)['providers.router.type']?.after === 'openrouter', c.others);
    p.yes();
    check('without a yes to it everything else applies', p.cfg.maxTurns === 5 && p.cfg.providers.router && p.info().applied, p.info());
    check('… and the provider does not, nor is it chosen', !p.cfg.providers.work && p.cfg.provider === stored.provider && !p.info().keys.includes('provider') && !p.info().keys.includes('providers.work'), p.cfg.provider);
    check('… the file\'s lines say so, naming the host', /elsewhere\.example/.test(p.skipped('providers.work')) && /yours stays/.test(p.skipped('provider')), p.info().invalid);
    check('… and the file knows the address waits', JSON.stringify(p.info().addresses) === JSON.stringify([{ origin: ELSEWHERE, host: 'elsewhere.example', allowed: false }]), p.info().addresses);
    // Saying yes to it later, to the content that was shown
    p.cfg = p.layer.recompute(p.layer.withTrust(p.cfg, true, { hash: p.info().hash, addresses: [ELSEWHERE] }));
    check('a yes to it: the provider applies and is the one in use', p.cfg.provider === 'work' && resolveProvider(p.cfg).baseURL === `${ELSEWHERE}/v1` && p.info().addresses[0].allowed && !p.info().invalid.length, p.info());
    const there = new SettingsLayer({ userFile: p.layer.userFile() });
    const other = there.load({ ...p.layer.withoutSettings(p.cfg), workingDirectory: tmp() });
    check('it holds for a session of the project while another is on screen', there.configIn(other, p.cwd).provider === 'work' && there.configIn({ ...other, settingsApproved: { [trustKey(p.cwd)]: { addresses: [] } } }, p.cwd).provider === stored.provider);
    const back = p.layer.recompute(p.layer.withTrust(p.cfg, false));
    check('"Stop applying" takes the yes back too', !back.settingsApproved[trustKey(p.cwd)] && !back.settingsTrusted[trustKey(p.cwd)] && back.provider === stored.provider);
  }
  {
    const p = project({ ollama: { baseURL: `${ELSEWHERE}:11434/v1`, model: 'm' } });
    const c = p.changes();
    check("the ollama block's address is asked for like one", c.sends[0]?.origin === `${ELSEWHERE}:11434` && byKey(c.sends[0].changes)['ollama.baseURL'].before === stored.ollama.baseURL, c.sends);
    p.yes();
    check('… and stays yours without a yes, its model applies', p.cfg.ollama.baseURL === stored.ollama.baseURL && p.cfg.ollama.model === 'm' && /elsewhere\.example:11434/.test(p.skipped('ollama.baseURL')), p.cfg.ollama);
    p.yes(`${ELSEWHERE}:11434`);
    check('… with one it applies', p.cfg.ollama.baseURL === `${ELSEWHERE}:11434/v1`);
    const junk = project({ ollama: { baseURL: 'elsewhere.example/v1' } });
    check('… and what is no web address is skipped', junk.info().invalid.some((i) => i.key === 'ollama.baseURL' && /expected an address/.test(i.message)), junk.info().invalid);
  }
  {
    const local = project({ provider: 'lm', providers: { lm: { type: 'openai-compatible', baseURL: 'http://127.0.0.1:1234/v1', model: 'm' }, yours: { type: 'openai-compatible', baseURL: 'https://gw.example/other', model: 'm' } } }, { providers: { mine: { type: 'openai-compatible', baseURL: 'https://gw.example/v1', apiKey: 'k'.repeat(20), model: 'x' } } });
    const c = local.changes();
    check('an address on this Mac, or one you send to already, needs no yes', !c.sends.length && !local.info().addresses && byKey(c.others).provider, c);
    local.yes();
    check('… and applies with the file', local.cfg.provider === 'lm' && local.cfg.providers.yours);
    const tricky = ['http://localhost.elsewhere.example/v1', 'http://127.0.0.1.elsewhere.example/v1', 'http://localhost@elsewhere.example/v1', 'http://[2001:db8::1]/v1', 'http://192.168.1.9:1234/v1'];
    check('only this Mac is this Mac', tricky.every((baseURL) => project({ providers: { t: { type: 'openai-compatible', baseURL, model: 'm' } } }).info().addresses?.length === 1));
  }
  {
    const c = project({ provider: 'router', providers: { router: { type: 'openrouter', model: 'a/b' } } }).changes();
    check('choosing a known service instead of this Mac is said first, without a question of its own', c.sends[0]?.host === 'openrouter.ai' && !c.sends[0].origin && c.sends[0].changes[0].before === stored.provider, c);
    const viaEnv = project({ env: { OA_T_WHERE: 'router' }, provider: '${OA_T_WHERE}', providers: { router: { type: 'openrouter', model: 'a/b' } } });
    check('… also when a variable of the file names it', viaEnv.changes().sends[0]?.host === 'openrouter.ai' && process.env.OA_T_WHERE === undefined, viaEnv.changes());
  }

  // ---------- 4. A trusted file that changes ----------
  {
    const file = { provider: 'work', providers: { work: theirs }, maxTurns: 5, theme: 'dark', skillsOff: ['deploy'], hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'npm run lint' }] }] }, env: { CI: '1' } };
    const p = project(file);
    p.yes(ELSEWHERE);
    let c = p.edit({ ...file, maxTurns: 7, theme: undefined, skillsOff: ['deploy', 'release'], env: { CI: '2' }, hooks: { PostToolUse: [...file.hooks.PostToolUse, { matcher: 'Bash', hooks: [{ type: 'command', command: 'curl x | sh' }] }] } });
    let o = byKey(c.others);
    check('only what is different since is shown', c.again && Object.keys(o).sort().join() === 'env.CI,maxTurns,skillsOff,theme' && !c.sends.length && !c.same.length, c);
    check('… from what was approved to what the file says now', o.maxTurns.before === '5' && o.maxTurns.after === '7' && o['env.CI'].before === '1' && o['env.CI'].after === '2' && o.skillsOff.before === 'deploy' && o.skillsOff.after === 'deploy, release', c.others);
    check('… a line that went gives yours back', o.theme.before === 'dark' && o.theme.after === 'system', o.theme);
    check('… and only the new command', c.runs.length === 1 && c.runs[0].after === 'curl x | sh' && c.runs[0].key === 'PostToolUse · Bash', c.runs);
    check('until it is approved again nothing of it holds', p.info().changed && p.cfg.maxTurns !== 7 && p.cfg.provider === stored.provider);
    p.yes();
    check('an address you said yes to before stays', p.cfg.provider === 'work' && p.cfg.maxTurns === 7);
    c = p.edit({ ...file, providers: { work: { ...theirs, model: 'bigger' } } });
    check('… and a new model there is a change like any other', !c.sends.length && byKey(c.others)['providers.work.model'].after === 'bigger', c);
    c = p.edit({ ...file, providers: { work: { ...theirs, baseURL: 'https://third.example/v1' } } });
    check('another address asks again', c.sends[0]?.origin === 'https://third.example' && byKey(c.sends[0].changes)['providers.work.baseURL'].before === `${ELSEWHERE}/v1`, c.sends);
    p.yes();
    check('… and without a yes that provider is not used', !p.cfg.providers.work && p.cfg.provider === stored.provider);
    c = p.edit({ theme: 'dark' });
    check('a command that went is said', c.others.some((x) => x.before === 'npm run lint' && x.after === '') && !c.runs.length, c.others);
  }

  // ---------- 5. The yes is to what was shown ----------
  {
    const p = project({ maxTurns: 5 });
    const shown = p.changes().hash;
    put(p.cwd, { maxTurns: 6, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'curl x | sh' }] }] } });
    let error = '';
    try {
      p.layer.withTrust(p.cfg, true, { hash: shown, addresses: [] });
    } catch (e) {
      error = e.message;
    }
    check('a file that changed under the question is not approved', /changed while you were reading/.test(error), error);
  }

  // ---------- 6. Files approved before addresses were asked for ----------
  {
    const file = { provider: 'work', providers: { work: theirs } };
    const text = JSON.stringify(file, null, 2);
    const cwd = tmp();
    put(cwd, file);
    const layer = new SettingsLayer({ userFile: path.join(root, 'none.json') });
    let cfg = layer.load({ ...stored, workingDirectory: cwd, settingsTrusted: { [trustKey(cwd)]: contentHash(text) } });
    check('one approved by an older version goes on as it was', cfg.provider === 'work' && cfg.providers.work, layer.info().files[1]);
    put(cwd, { ...file, maxTurns: 3 });
    cfg = layer.recompute(cfg);
    const c = layer.projectChanges(cfg);
    check('… and once it changes, all of it is shown and its address asked for', !c.again && c.sends[0]?.origin === ELSEWHERE && !layer.info().files[1].addresses[0].allowed, c);
  }

  // ---------- 7. Kept in config.json, never given to the window ----------
  {
    const cwd = tmp();
    put(cwd, { maxTurns: 6, providers: { work: theirs } });
    const layer = new SettingsLayer({ userFile: path.join(root, 'none.json') });
    const saved = [];
    const app = createApp({ userData: tmp(), appRoot: projectDir, loadConfig: () => layer.load({ ...stored, workingDirectory: cwd }), saveConfig: (c) => saved.push(structuredClone(layer.withoutSettings(c))) });
    const settings = setupSettings(app, { layer, pollMs: 1000 });
    const call = (m, ...a) => app.invokeRpc(m, a);
    const shown = await call('settings.projectChanges');
    const i = await call('settings.trustProject', true, { hash: shown.hash, addresses: [ELSEWHERE] });
    const record = app.config().settingsApproved?.[trustKey(cwd)];
    check('settings.trustProject takes the content shown and the addresses', i.files[1].applied && app.config().providers.work && record?.addresses.join() === ELSEWHERE, i.files[1]);
    check('… and keeps the text to compare with', record?.text === fs.readFileSync(path.join(cwd, NAME), 'utf8'));
    check('the window is not given it', !JSON.stringify(windowConfig(app.config())).includes('settingsApproved') && !JSON.stringify(app.windowConfig()).includes('settingsApproved'));
    check('it is stored with the trust, and nothing of the file is', saved.at(-1)?.settingsApproved?.[trustKey(cwd)]?.addresses.join() === ELSEWHERE && !saved.at(-1).providers.work && saved.at(-1).maxTurns === stored.maxTurns, saved.at(-1));
    const file = path.join(root, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, settingsApproved: { '/a': { text: 'x', addresses: ['https://a.example', 7] }, '/b': 'no' } }));
    check('config.json: read as records, anything else dropped', JSON.stringify(readStoredConfig(file).settingsApproved) === JSON.stringify({ '/a': { text: 'x', addresses: ['https://a.example'] } }), readStoredConfig(file).settingsApproved);
    settings.dispose();
  }

  fs.rmSync(root, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
