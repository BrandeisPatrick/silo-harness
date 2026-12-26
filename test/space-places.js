// The list of everything in src/main and bin/ that turns a place of the user's into a path (the config folder, the data
// folder, ~/.claude, ~/.agents, the home and the temp folder), and what a space does with each. A new reader is not on the
// list, so this fails until somebody has thought about it. Then the proof: a run in a space, watched at the file system,
// touches nothing of yours. Run: npm run build && node test/space-places.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

/** What asks for a place, by the name the list below has for it */
const ASKS = {
  config: /\b(?:configDir|userSettingsPath)\(/g,
  data: /\bdataDir\(\)|getPath\('userData'\)/g,
  outer: /\b(?:outerConfigDir|outerDataDir|configDirOverride)\(/g,
  user: /\buserFolders\(/g,
  tool: /'\.(?:claude|agents)[/']/g,
  silo: /'\.(?:silo|open)-harness[/']/g,
  temp: /\btempDir\(/g,
  tmp: /\btmpdir\(\)/g,
  home: /\bhomedir\(\)/g,
  work: /\bdefaultWorkDir\(/g,
  downloads: /getPath\('downloads'\)/g,
  mac: /'\/(?:etc\/silo-harness|Library\/Application Support\/Silo Harness)'/g,
};

const TILDE = 'a ~ in a path the user wrote or reads, and where a program is looked for: the same in a space';
const GONE = 'a folder of one call, with a name of its own, gone when it ends';
const PLACE = 'decides where things are: this is the place itself';
/** The space's own, since the function it asks moves with the space */
const MOVES = 'the space\'s own';

/** file: what it asks for, and what a space does with it */
const PLACES = {
  'bin/silo.js': ['config data home', 'settings.json and config.json are the space\'s, after --space or SILO_SPACE; the rest is a ~'],
  'bin/silo-space.js': ['outer', 'the log of a space that is removed goes beside yours, where an organisation keeps it'],
  'bin/silo-flow.js': ['data', 'the runs of the space, after --space or SILO_SPACE'],
  'agent/agent.ts': ['temp', 'long output and copies: in <space>/tmp'],
  'agent/check-test.ts': ['silo tmp', GONE],
  'agent/prompt-changes.ts': ['config home', 'the space\'s own prompts/; yours are never read in it. The rest is a ~'],
  'agent/sandbox-plan.ts': ['temp', 'the package cache of sandboxed installs: one per space, in the temp folder, which the sandbox may write'],
  'app/app.ts': ['work', 'the folder a session works in when none was chosen: <space>/Silo'],
  'app/commit.ts': ['home', 'where `gh` starts for a folder on another machine: nothing is read there'],
  'app/setup.ts': ['downloads', 'where a save dialog opens: the Mac\'s, and the user chooses'],
  'browser/controller.ts': ['downloads temp', 'where a save dialog opens; screenshots are in <space>/tmp'],
  'browser/policy.ts': ['home', TILDE],
  'browser/setup.ts': ['downloads home', 'the Downloads folder, unless the space\'s settings name another'],
  'browser/zoom.ts': ['data', MOVES],
  'cases/files.ts': ['config silo', 'the space\'s own cases, and the project\'s'],
  'cases/runner.ts': ['silo temp tool', 'the copies of the project that cases run in: in <space>/tmp; and names inside a project'],
  'cases-run.ts': ['tmp', GONE],
  'config/as-in.ts': ['home', 'a rule for the project\'s path, read with its ~'],
  'config/claude-settings.ts': ['home outer tool', 'Claude Code\'s settings of yours are not read in a space, as your own settings.json is not; the rest is a project\'s'],
  'config/carry-over.ts': ['data home outer', 'the move from the app\'s old name: not in a space'],
  'config/config.ts': ['data home work', 'config.json is the space\'s; the home folder is only never a project'],
  'config/hooks-source.ts': ['config', MOVES],
  'config/managed-file.ts': ['mac', 'the organisation\'s settings: one file for the whole Mac, over every space\'s settings too, on purpose'],
  'config/one-window.ts': ['data', 'one window to a data folder: the lock is in the space\'s own'],
  'config/reset-at-launch.ts': ['data', MOVES],
  'config/reset.ts': ['config home tmp', 'a reset in a space is of the space only; home and temp say where a data folder may be'],
  'config/settings-file.ts': ['config home', 'settings.json is the space\'s, and no other is read below it; the rest is a ~'],
  'config/settings.ts': ['config', MOVES],
  'config/setup.ts': ['config', MOVES],
  'config/space-at-launch.ts': ['data', 'puts the app into the space, before anything else asks'],
  'config/worktree-setup.ts': ['config', MOVES],
  'dreaming/apply.ts': ['tmp', GONE],
  'dreaming/service.ts': ['config home', 'a space dreams over its own sessions, and into its own folders'],
  'flows/edit.ts': ['config', 'writes the space\'s own'],
  'flows/files.ts': ['config silo', 'the space\'s own flows, and the project\'s'],
  'flows/setup.ts': ['downloads', 'where a save dialog opens: the Mac\'s, and the user chooses'],
  'flows/tools.ts': ['config', 'the folder of the space\'s own flows, named in a sentence'],
  'history/service.ts': ['downloads', 'where a save dialog opens: the Mac\'s, and the user chooses'],
  'hooks/engine.ts': ['home', 'where a hook starts for a folder on another machine: nothing is read there'],
  'hooks/match.ts': ['home', TILDE],
  'hooks/run.ts': ['home', TILDE],
  'hooks/tools.ts': ['home', TILDE],
  'index.ts': ['data', MOVES],
  'machines/disk.ts': ['home temp', 'copies of files on other machines: in <space>/tmp'],
  'machines/open.ts': ['home', 'the names in ~/.ssh/config, for the list of machines: the Mac\'s, and shared (docs/spaces.md says so)'],
  'machines/ssh.ts': ['tmp', GONE],
  'mcp/config.ts': ['home', TILDE],
  'mcp/manager.ts': ['home', 'where a server starts when its folder is gone: nothing is read there'],
  'mcp/mine.ts': ['outer', 'your own MCP servers, only when space.json shares them'],
  'mods/mods.ts': ['config', MOVES],
  'mods/public-config.ts': ['home', 'the home folder\'s name, for a mod that shows a short path'],
  'outputs/images/local.ts': ['tmp', GONE],
  'outputs/images/store.ts': ['home', TILDE],
  'permissions/auto-rules.ts': ['home', TILDE],
  'permissions/paths.ts': ['config home outer silo temp tool', 'what counts as a secret or is protected: yours and the other spaces\' too'],
  'permissions/rules.ts': ['home', TILDE],
  'permissions/sandbox-profile.ts': ['silo tool', 'names inside a project'],
  'permissions/sandbox.ts': ['home tmp', 'folders the sandbox may never have; the temp folder it may write'],
  'permissions/shell-values.ts': ['tmp', 'what $TMPDIR stands for in a command: nothing is read there'],
  'platform/keychain.ts': ['outer', 'whether there is a Keychain for this copy; its items carry the space\'s name'],
  'platform/login-path.ts': ['home', TILDE],
  'platform/machine-path.ts': ['home', TILDE],
  'platform/network-tls.ts': ['config', 'certificates the user trusted: the space\'s own list'],
  'platform/network.ts': ['home', TILDE],
  'platform/paths.ts': ['config home outer silo work', PLACE],
  'platform/plugin-options.ts': ['home', TILDE],
  'permissions/outward-places.ts': ['home tmp', 'the temp folder and a folder by its short name, named to tell where a command writes'],
  'permissions/space-guard.ts': ['home', 'the home folder in a command\'s text: nothing is read there'],
  'platform/space-folders.ts': ['data outer temp tmp', 'which folders a space has worked in, in its own data; the rest is what can be nobody\'s alone'],
  'platform/space.ts': ['data home outer temp tmp user', PLACE],
  'platform/trash.ts': ['tmp', GONE],
  'platform/worktree-path.ts': ['tool', 'a name inside a project'],
  'plugins/from-project.ts': ['home tool', 'the folders of the project it is given, and no path into the home folder goes along: the same in a space'],
  'plugins/market.ts': ['tool', 'a name inside a plugin\'s repository'],
  'plugins/sets.ts': ['config', MOVES],
  'plugins/signature.ts': ['tmp', GONE],
  'plugins/source.ts': ['home', TILDE],
  'providers/key-command.ts': ['home', 'where a key\'s command starts; which one is the space\'s settings'],
  'providers/ollama.ts': ['home', TILDE],
  'providers/providers.ts': ['config home', 'settings.json, named in a sentence'],
  'providers/setup.ts': ['home', 'the link ~/.local/bin/silo: one command for the Mac, which takes --space'],
  'records/usage-export.ts': ['downloads', 'where a save dialog opens: the Mac\'s, and the user chooses'],
  'run.ts': ['tmp', GONE],
  'spaces/open.ts': ['outer', 'whether `open` may start the app: it hands on no variables'],
  'spaces/remove.ts': ['temp', 'the space\'s package cache goes with it'],
  'spaces/setup.ts': ['outer temp', 'watches the folder of spaces; clears the space\'s old long output'],
  'subagents/directory.ts': ['home', 'the home folder is no project: the same in a space'],
  'tools/fs.ts': ['home tmp', 'a ~, and a folder for a PDF\'s pages, gone when the call ends'],
  'tools/saved-output.ts': ['temp', 'long output: in <space>/tmp'],
  'tools/shell.ts': ['home', TILDE],
  'tools/terminal-manager.ts': ['home', 'your shell\'s own start-up files, in a space too: it is your shell (docs/spaces.md says so)'],
  'workspace/agent-edit.ts': ['config silo', 'writes the space\'s own; yours only outside every space'],
  'workspace/agents.ts': ['home outer silo tool user', 'the space\'s own; yours, ~/.claude/agents too, only when space.json shares them'],
  'workspace/copy.ts': ['home', 'a home folder is never copied'],
  'workspace/folders.ts': ['home', TILDE],
  'workspace/git-own.ts': ['tmp', GONE],
  'workspace/instructions.ts': ['config home outer silo tool', 'the space\'s own; yours, ~/.claude and ~/.agents too, only when space.json shares them'],
  'workspace/plugins.ts': ['config', 'the space\'s own plugins, with their settings and data'],
  'workspace/since.ts': ['home', 'the home folder is no project whose files are listed: the same in a space'],
  'workspace/skill-edit.ts': ['config silo', 'writes the space\'s own; yours only outside every space'],
  'workspace/skills.ts': ['home outer silo tool user', 'the space\'s own; yours, ~/.claude and ~/.agents too, only when space.json shares them'],
};

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const code = (file) => fs.readFileSync(file, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '').replace(/^import .*$/gm, '');
const main = path.join(projectDir, 'src', 'main');
const found = new Map();
for (const f of [...walk(path.join(projectDir, 'bin')).filter((n) => n.endsWith('.js')), ...walk(main).filter((n) => n.endsWith('.ts') && !n.endsWith(`${path.sep}index.ts`)), path.join(main, 'index.ts')]) {
  const text = code(f);
  const asks = Object.entries(ASKS).filter(([, re]) => text.match(re)).map(([n]) => n).sort().join(' ');
  if (asks) found.set(f.startsWith(main) ? path.relative(main, f) : path.relative(projectDir, f), asks);
}
const wrong = [
  ...[...found].filter(([f, asks]) => PLACES[f]?.[0] !== asks).map(([f, asks]) => `${f} asks for: ${asks}; the list says: ${PLACES[f]?.[0] ?? 'nothing'}`),
  ...Object.keys(PLACES).filter((f) => !found.has(f)).map((f) => `${f} is on the list and asks for no place`),
];
for (const w of wrong) console.log(`     ${w}`);
check('every reader of a place of the user\'s is on the list, with what a space does with it', !wrong.length, `${found.size} files`);

// ---------- A run in a space, watched ----------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-places-')));
const home = path.join(tmp, 'home');
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)), file);
/** Writes down every path given to node:fs, by whoever */
const watcher = write(path.join(tmp, 'watch.js'), `
const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
const out = fs.openSync(process.env.WATCHED, 'a'); const write = fs.writeSync;
const wrap = (o) => { for (const k of Object.keys(o)) { const f = o[k]; if (typeof f !== 'function' || /^(write|writeSync|close|closeSync|Stats|Dirent|ReadStream|WriteStream|FileReadStream|FileWriteStream|Dir|Utf8Stream)$/.test(k) || f.prototype?.constructor === f && /^[A-Z]/.test(k)) continue;
  o[k] = Object.assign(function (...a) { for (const p of a.slice(0, 2)) if (typeof p === 'string' && p[0] === '/') write(out, k + ' ' + p.replace(/\\n/g, ' ') + '\\n'); return f.apply(this, a); }, f); } };
wrap(fs); wrap(fs.promises); syncBuiltinESMExports();
`);

(async () => {
  const mock = await startMock();
  const settings = { provider: 'm', providers: { m: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } };
  const env = { PATH: process.env.PATH, HOME: home, NODE_OPTIONS: `--require ${watcher}` };
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const silo = async (log, ...args) => {
    const child = spawn(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), ...args], { cwd: project, env: { ...env, WATCHED: path.join(tmp, log) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
    const code = await new Promise((resolve) => child.on('close', resolve));
    const touched = fs.readFileSync(path.join(tmp, log), 'utf8').split('\n').filter(Boolean).map((l) => ({ how: l.slice(0, l.indexOf(' ')), at: l.slice(l.indexOf(' ') + 1) }));
    return { code, out, touched };
  };
  // Yours: something in every place
  write(path.join(home, '.silo-harness/settings.json'), settings);
  write(path.join(home, '.silo-harness/SILOHARNESS.md'), 'YOURS');
  for (const d of ['.silo-harness', '.agents', '.claude']) write(path.join(home, d, 'skills/yours/SKILL.md'), '---\nname: yours\ndescription: YOURS\n---\nYOURS');
  write(path.join(home, '.claude/agents/yours.md'), '---\nname: yours\ndescription: YOURS\n---\nYOURS');
  const data = process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Silo Harness') : path.join(home, '.local/share/silo-harness');
  write(path.join(data, 'config.json'), { mcpServers: { yours: { command: 'yours' } } });

  await silo('new.log', 'space', 'new', 'acme');
  await silo('new.log', 'space', 'new', 'globex');
  const space = path.join(home, '.silo-harness/spaces/acme');
  write(path.join(space, 'settings.json'), settings);
  // Looking whether a folder is there, or where it really is, gives nothing of what is in it
  const LOOKS = /^(existsSync|statSync|lstatSync|realpathSync|stat|lstat|realpath|access|accessSync)$/;
  // The names of the spaces, for the guard and the sandbox, the space.json of each, for the list of them, and in which folders
  // each has worked, so that nobody else goes there without asking
  const MAY = (p) => p === path.dirname(space) || /\/spaces\/[^/]+\/(space|data\/folders)\.json$/.test(p);
  const outside = (r) => [...new Set(r.touched.filter(({ how, at }) => at.startsWith(home + path.sep) && !at.startsWith(space) && !LOOKS.test(how) && !MAY(at)).map(({ how, at }) => `${how} ${path.relative(home, at)}`))];

  const own = await silo('own.log', 'run', 'Say hello');
  check('the watch sees a run outside every space read your folders, and none of a space\'s', own.code === 0 && ['.silo-harness/settings.json', '.silo-harness/SILOHARNESS.md', '.claude/skills', '.agents/skills'].every((f) => own.touched.some(({ at }) => at.startsWith(path.join(home, f)))) && !own.touched.some(({ how, at }) => at.startsWith(space) && !LOOKS.test(how) && !MAY(at)), [own.code, own.touched.length]);
  const asked = JSON.stringify(mock.state.requests.at(-1) ?? {});
  mock.state.requests.length = 0;
  const run = await silo('space.log', '--space', 'acme', 'run', 'Say hello');
  check('a run in a space opens, lists and writes nothing outside the space\'s folder', run.code === 0 && !outside(run).length, outside(run).length ? outside(run) : [run.code, run.touched.length]);
  check('… and its model hears nothing of yours, where outside it does', asked.includes('YOURS') && mock.state.requests.length > 0 && !JSON.stringify(mock.state.requests).includes('YOURS'));
  const org = process.platform === 'darwin' ? '/Library/Application Support/Silo Harness' : '/etc/silo-harness';
  const looks = (r) => [...new Set(r.touched.filter(({ at }) => at.startsWith(org)).map(({ at }) => at))].sort().join();
  check('… and it asks the one place of an organisation\'s settings, as a run outside every space does', looks(run).includes('managed-settings') && looks(run) === looks(own), looks(run));
  const doctor = await silo('doctor.log', '--space', 'acme', 'doctor');
  check('… nor does silo doctor in it', doctor.code === 0 && !outside(doctor).length, outside(doctor).length ? outside(doctor) : doctor.code);

  await mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
