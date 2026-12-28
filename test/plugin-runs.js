// The rows of the install card against what really starts (src/main/plugins/runs.ts): a plugin's hooks and servers with
// its settings written in odd places, each row next to what the hook engine and the MCP manager make of the same entry.
// Run: npm run build && node test/plugin-runs.js
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-plugin-runs-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { SettingsHooks } = dist('config/hooks-source.js');
const { defaultConfig } = dist('config/config.js');
const { hookStart, runHandler, startText } = dist('hooks/run.js');
const { McpManager } = dist('mcp/manager.js');
const { Plugins } = dist('plugins/service.js');
const { pluginServers } = dist('workspace/plugins.js');
const { check, done, same } = require('./support/check.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, JSON.stringify(text, null, 2)), file);
const cwd = path.join(tmp, 'project');
fs.mkdirSync(cwd);
const SECRET = 'sk-runs-0123456789abcdef';
const userConfig = {
  token: { type: 'string', title: 'Token', sensitive: true },
  folder: { type: 'string' },
  tags: { type: 'string', multiple: true },
  loud: { type: 'boolean' },
  odd: { type: 'string' },
  host: { type: 'string' },
  empty: { type: 'string' },
};
/** What was typed: a space, a list, text that reads like a reference or a pattern itself */
const values = { token: SECRET, folder: 'My Files', tags: ['a', 'b c'], loud: true, odd: '${HOME} $& ${CLAUDE_PLUGIN_ROOT}' };
const R = '${CLAUDE_PLUGIN_ROOT}';

(async () => {
  // Answers every request, and keeps what came
  const got = [];
  const site = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${site.address().port}`;
    got.push({ url: req.url, headers: req.headers });
    const json = (o) => (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify(o)));
    if (req.url.startsWith('/.well-known/oauth-protected-resource')) return json({ resource: `${base}/signed`, authorization_servers: [base] });
    if (req.url.startsWith('/.well-known/')) return json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
    if (req.url.startsWith('/signed')) return (res.statusCode = 401), res.setHeader('www-authenticate', `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`), res.end();
    json({});
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const at = `127.0.0.1:${site.address().port}`;
  values.host = at;

  const svc = new Plugins({ trash: async (d) => fs.rmSync(d, { recursive: true, force: true }) });
  let n = 0;
  /** Installs a plugin with this one hook or server; its card and the plugin */
  const plugin = async (files) => {
    const dir = path.join(tmp, 'src', `p${++n}`);
    write(path.join(dir, '.claude-plugin/plugin.json'), { name: `p${n}`, version: '1.0.0', userConfig });
    for (const [f, t] of Object.entries(files)) write(path.join(dir, f), t);
    const { review } = await svc.fetch(dir);
    await svc.install(review.token, values);
    return svc.list().find((p) => p.name === `p${n}`);
  };
  const root = () => path.join(tmp, 'config/plugins', `p${n}`);
  /** As the card writes it: the plugin's folder by its name, a secret by its name, a word with a space in quotes */
  const shown = (text) => text.split(root()).join(R).split(SECRET).join('${user_config.token}');
  const words = (list) => shown(list.map((w) => (/^$|\s/.test(w) ? JSON.stringify(w) : w)).join(' '));

  // ---------- 1. Hooks ----------
  const hooksOf = () => new SettingsHooks({ config: () => ({ ...defaultConfig(), workingDirectory: cwd }), userFile: () => path.join(tmp, 'none.json') }).forCwd(cwd).sets.find((s) => s.label === `p${n}`);
  const HOOKS = {
    'a value with a space is one word': { command: 'node', args: ['x.js', '--in', '${user_config.folder}'] },
    'words with a space, and an empty one': { command: 'sh', args: ['-c', 'echo a b', ''] },
    'a list and a switch': { command: 'node', args: ['--tags=${user_config.tags}', '${user_config.loud}'] },
    'a value that reads like a reference': { command: 'node', args: ['${user_config.odd}'] },
    'the variable in an argument is no shell\'s to fill in': { command: 'node', args: ['${CLAUDE_PLUGIN_OPTION_FOLDER}', '$CLAUDE_PLUGIN_OPTION_FOLDER'] },
    'a name nobody declared': { command: 'node', args: ['${user_config.constructor}', '${user_config.toString}'] },
    'a secret': { command: 'node', args: ['--key', '${user_config.token}'] },
    'the program itself': { command: '${user_config.host}', args: [] },
  };
  for (const [what, h] of Object.entries(HOOKS)) {
    const p = await plugin({ 'hooks/hooks.json': { hooks: { Stop: [{ hooks: [{ type: 'command', ...h }] }] } } });
    const set = hooksOf();
    const start = hookStart(set.groups[0].handlers[0], { cwd, projectDir: cwd, plugin: set.plugin });
    const real = words([start.program, ...start.args]);
    check(`1: ${what}: the row is what starts`, p.parts[0].detail === real, [p.parts[0].detail, real]);
    check(`1: ${what}: … and so says Settings → Hooks, a secret cut`, startText(start).split('…').join('${user_config.token}').split(root()).join(R) === real, startText(start));
  }
  let p = await plugin({ 'hooks/hooks.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'cat "$CLAUDE_PLUGIN_OPTION_FOLDER" ${CLAUDE_PLUGIN_OPTION_TAGS} "$CLAUDE_PLUGIN_OPTION_TOKEN"' }] }] } } });
  let set = hooksOf();
  let start = hookStart(set.groups[0].handlers[0], { cwd, projectDir: cwd, plugin: set.plugin });
  check('1: a shell line stands as it is, with the variables it reads', p.parts[0].detail === start.line && same(p.parts[0].with, [`env CLAUDE_PLUGIN_OPTION_FOLDER=${start.env.CLAUDE_PLUGIN_OPTION_FOLDER}`, `env CLAUDE_PLUGIN_OPTION_TAGS=${start.env.CLAUDE_PLUGIN_OPTION_TAGS}`]) && same(p.parts[0].reads, ['its setting "Token"']), p.parts[0]);

  p = await plugin({
    'hooks/hooks.json': {
      hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://${user_config.host}/hook?in=${user_config.loud}', headers: { 'X-Folder': '${user_config.folder}', 'X-Key': 'Bearer $CLAUDE_PLUGIN_OPTION_TOKEN', 'X-Other': '$CLAUDE_PLUGIN_OPTION_FOLDER' }, allowedEnvVars: ['CLAUDE_PLUGIN_OPTION_TOKEN'] }] }] },
    },
  });
  set = hooksOf();
  got.length = 0;
  const answer = await runHandler(set.groups[0].handlers[0], '{}', { cwd, projectDir: cwd, plugin: set.plugin, timeoutMs: 5000 });
  const [post] = got;
  check('1: an address of a setting is the one asked', answer.code === 0 && p.parts[0].detail === `http://${post?.headers.host}${post?.url}` && post.url === '/hook?in=true', [p.parts[0], answer, post]);
  check('1: … with the headers of the row', p.parts[0].with?.includes(`header X-Folder: ${post?.headers['x-folder']}`) && post.headers['x-folder'] === 'My Files' && post.headers['x-other'] === '', [p.parts[0].with, post?.headers]);
  check('1: … and the secret goes where the row says', post?.headers['x-key'] === `Bearer ${SECRET}` && same(p.parts[0].reads, [`its setting "Token" → ${at}`]), [p.parts[0].reads, post?.headers]);

  // ---------- 2. Servers ----------
  const starts = [];
  const serverOf = async (raw, more = {}) => {
    const one = await plugin({ '.mcp.json': { mcpServers: { s: raw } } });
    starts.length = 0;
    const m = new McpManager({ getConfig: defaultConfig, saveConfig: () => {}, cwd: () => cwd, plugins: () => pluginServers().filter((s) => s.plugin === `p${n}`), ...more });
    await m.reload();
    return { part: one.parts[0], problems: one.problems, m };
  };
  const STDIO = {
    'a value with a space is one word': { command: 'node', args: [`${R}/s.js`, '--dir', '${user_config.folder}'] },
    'a list, in the environment too': { command: 'node', args: ['${user_config.tags}'], env: { TAGS: '${user_config.tags}', KEY: '${user_config.token}' } },
    'a value that reads like a reference': { command: 'node', args: ['${user_config.odd}'], env: { ODD: '${user_config.odd}' } },
    'the variable with a default': { command: 'node', args: ['${CLAUDE_PLUGIN_OPTION_FOLDER:-/tmp}'] },
    'a setting for the name of a variable': { command: 'node', env: { '${user_config.host}': '1' } },
    'the folder it starts in': { command: 'node', cwd: `${R}/\${user_config.folder}` },
  };
  for (const [what, raw] of Object.entries(STDIO)) {
    const { part, m } = await serverOf(raw, { refuses: (run) => (starts.push(run), 'not here') });
    const run = starts[0];
    const real = words([run.command, ...run.args]);
    const env = Object.entries(run.sets).filter(([k]) => !/^(?:CLAUDE_)?PLUGIN_(?:ROOT|DATA)$|^CLAUDE_PROJECT_DIR$/.test(k)).map(([k, v]) => shown(`env ${k}=${v}`));
    const real2 = [...env, ...(raw.cwd ? [shown(`cwd ${run.cwd}`)] : [])];
    check(`2: ${what}: the row is what starts`, part.detail === real && same(part.with ?? [], real2), [part, real, real2]);
    await m.close?.();
  }
  got.length = 0;
  const { part: api, m: mcp } = await serverOf({ type: 'http', url: 'http://${user_config.host}/mcp', headers: { 'X-Folder': '${user_config.folder}', 'X-Key': '${user_config.token}' } });
  const call = got.find((g) => g.url === '/mcp');
  check('2: an address and its headers', api.detail === `http://${call?.headers.host}/mcp` && same(api.with, [`header X-Folder: ${call?.headers['x-folder']}`, `header X-Key: ${shown(call?.headers['x-key'] ?? '')}`]) && call.headers['x-key'] === SECRET, [api, call]);
  await mcp.close?.();
  let opened = '';
  const { part: signed, m: oauth } = await serverOf({ type: 'http', url: `http://${at}/signed`, oauth: { clientId: 'silo-${user_config.loud}', scopes: ['read:${user_config.loud}'] } }, { auth: { store: new (dist('mcp/mcp-auth.js').MemoryTokenStore)(), openExternal: async (url) => void (opened = url), signInTimeoutMs: 1500 } });
  await oauth.signIn(oauth.list()[0].name, 'plugin').catch(() => {});
  const asked = opened ? new URL(opened).searchParams : new URLSearchParams();
  check('2: what it signs in with', same(signed.with, [`oauth client ${asked.get('client_id')}`, `oauth scopes ${asked.get('scope')}`]) && asked.get('client_id') === 'silo-true', [signed, opened]);
  await oauth.close?.();

  site.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
