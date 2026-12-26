// `silo --space <name> <command>`: every command there is does in the space what it does with SILO_SPACE set, wherever the
// option stands, and nothing outside it. The commands come from `silo --help`, so a new one has to be added here.
// Without a command it opens the window, which test/spaces.js has.
// Run: npm run build && node test/silo-space.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

const cli = path.join(projectDir, 'bin/silo.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-every-')));
const home = path.join(tmp, 'home');
const project = path.join(tmp, 'project');
for (const dir of [home, project]) fs.mkdirSync(dir);
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)));

// (as somebody's terminal: no variable of the app's, nor of a program that starts this test)
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SILO|OPEN_HARNESS|XDG_|ELECTRON_)/.test(k)));
env.HOME = home;
const silo = (args, more = {}) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: project, env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { args: args.join(' '), code: null, out: '', err: '' };
    child.stdout.on('data', (d) => (r.out += d));
    child.stderr.on('data', (d) => (r.err += d));
    child.on('close', (code) => resolve({ ...r, code }));
  });
/** Every file under a folder with what is in it, but for the spaces */
const filesOf = (dir) =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath ?? e.path, e.name))
      .filter((f) => !/\.silo-harness\/spaces\//.test(f))
      .map((f) => [path.relative(dir, f), fs.readFileSync(f, 'utf8')]),
  );

(async () => {
  const mock = await startMock();
  const pack = path.join(tmp, 'pack');
  write(path.join(pack, '.claude-plugin/plugin.json'), { name: 'pack', version: '1.0.0', description: 'A pack.', userConfig: { region: { type: 'string', title: 'Region', description: '' } } });
  write(path.join(pack, 'settings.json'), { maxTurns: 99 });
  write(path.join(pack, 'skills/tidy/SKILL.md'), '---\nname: tidy\ndescription: Tidies.\n---\nTidy up.');
  write(path.join(project, '.silo-harness/flows/notes.md'), '---\nname: notes\ndescription: Notes.\n---\n## Write\nWrite.');
  write(path.join(project, '.silo-harness/cases/hello.md'), '---\nnot contains: goodbye\n---\nSay hello.');

  /** Each command, in an order in which it has something to work on */
  const EVERY = [
    ['provider', 'add', 'm', '--type', 'openai-compatible', '--base-url', `http://127.0.0.1:${mock.port}/v1`, '--model', 'mock-model'],
    ['provider', 'use', 'm'],
    ['provider', 'list'],
    ['provider', 'test'],
    ['config', 'path'],
    ['config', 'set', 'maxTurns', '7'],
    ['config', 'get', 'maxTurns'],
    ['config', 'unset', 'maxTurns'],
    ['plugin', 'new', 'NEW-kit'],
    ['plugin', 'check', 'NEW-kit'],
    ['plugin', 'install', pack, '--yes'],
    ['plugin', 'list'],
    ['plugin', 'update'],
    ['plugin', 'set', 'pack', 'region=eu'],
    ['plugin', 'disable', 'pack'],
    ['plugin', 'enable', 'pack'],
    ['plugin', 'remove', 'pack'],
    ['run', 'Say hello'],
    ['run', '--flow', 'notes', '--yes'],
    ['flow', 'list'],
    ['flow', 'record', 'last'],
    ['flow', 'record', '--all', 'NEW-flows'],
    ['cases'],
    ['cases', 'list'],
    ['acp', '--setup'],
    ['acp'],
    ['audit'],
    ['audit', '--csv'],
    ['usage'],
    ['usage', '--by', 'model', '--csv'],
    ['doctor'],
    ['space', 'new', 'NEW'],
    ['space', 'list'],
    ['space', 'show'],
    ['space', 'remove', 'NEW', '--yes'],
    ['provider', 'remove', 'm'],
  ];
  const help = (await silo(['--help'])).out;
  const listed = [...help.matchAll(/^ {2}([a-z]+)((?:(?: \| |[| ])[a-z]+)*)(?= |$)/gm)].flatMap(([, cmd, subs]) => {
    const names = subs.split(/[ |]+/).filter(Boolean);
    return names.length ? names.map((s) => `${cmd} ${s}`) : [cmd];
  });
  const has = (c) => EVERY.some((e) => e.slice(0, c.split(' ').length).join(' ') === c);
  // (after a command without subcommands the help goes on in words)
  const called = listed.filter((c) => /^(run|acp|flow|cases|provider|plugin|config|audit|usage|doctor|space)\b/.test(c));
  const inMain = [...fs.readFileSync(cli, 'utf8').matchAll(/\bcmd === '([a-z]+)'/g)].map((m) => m[1]).filter((c) => !['help', 'plugins', 'spaces', 'case'].includes(c));
  check('every command silo --help lists is called here, and every one there is is listed', called.length >= 26 && called.every(has) && inMain.every(has), [called.filter((c) => !has(c)), inMain.filter((c) => !has(c))]);

  for (const name of ['first', 'after', 'byenv']) await silo(['space', 'new', name]);
  const before = filesOf(home);
  /** What a command printed, without what is another one each time: the names and their order, moments, ids and how long it took */
  const plain = (text, name) =>
    text
      .replaceAll(name, 'SPACE')
      .replace(/\b(first|after|byenv)\b/g, 'OTHER')
      .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?Z?)?|\d{8}-\d{6}-[\w-]+|\b[0-9a-f]{8}(-[0-9a-f-]+)?\b|\b[0-9a-f]{64}\b|\b\d+(\.\d+)? ?(ms|s|min|B|KB|MB)\b/g, '#')
      .replace(/,done,\d+,/g, ',done,#,')
      .replace(/ +/g, ' ')
      .split('\n')
      .sort()
      .join('\n');
  const ways = { first: (a) => silo(['--space', 'first', ...a]), after: (a) => silo([...a, '--space=after']), byenv: (a) => silo(a, { SILO_SPACE: 'byenv' }) };
  const did = {};
  // (side by side, each in its own space: it is a program to start for each of them)
  await Promise.all(
    Object.entries(ways).map(async ([name, call]) => {
      did[name] = [];
      for (const c of EVERY) did[name].push(await call(c.map((w) => w.replace(/^NEW/, `${name}-2`))));
    }),
  );
  // (the mock model hands over no work, so the flow waits for a person: 4)
  const failed = did.byenv.filter((r) => r.code !== (r.args.startsWith('run --flow') ? 4 : 0));
  check('with SILO_SPACE each of them works', !failed.length, failed);
  for (const name of ['first', 'after']) {
    // (which spaces the other two have made by then is chance)
    const told = (r, own) => (/space list/.test(r.args) ? plain(r.out, own).replace(/.*OTHER.*\n?/g, '') : plain(r.out, own)).trim();
    const others = did[name].filter((r, i) => r.code !== did.byenv[i].code || told(r, name) !== told(did.byenv[i], 'byenv'));
    check(`… and does the same with --space ${name === 'first' ? 'before the command' : 'after it'}`, !others.length, others.map((r) => [r, did.byenv[did[name].indexOf(r)]]));
  }
  // What is printed to be pasted: without the space's name it would do it to your own setup, outside every space
  const pasted = did.first.filter((r) => /^--space first (provider|plugin|config|cases|doctor|space) /.test(`${r.args} `)).flatMap((r) => (`${r.out}\n${r.err}`.match(/(?<![\w/])silo (?:provider|config|plugin|run|flow|cases|doctor)\b[^\n]*/g) ?? []).filter((c) => !/--help|silo run and editors/.test(c)).map((c) => `${r.args}: ${c}`));
  check('a command that one of them prints to be pasted names the space', !pasted.length && did.first.some((r) => r.out.includes('silo --space first plugin agree pack')) && did.first.some((r) => r.out.includes('silo --space first plugin check')), pasted);
  const after = filesOf(home);
  const touched = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]);
  const own = touched.flatMap((f) => (/\/audit\/[\d-]+\.jsonl$/.test(f) ? after[f].trim().split('\n').map((l) => JSON.parse(l)) : [{ event: f }])).map((l) => `${l.event} ${l.target}`);
  check('nothing outside the spaces was written, but a line in your own log for each space that was removed', same(own.sort(), ['space after-2', 'space byenv-2', 'space first-2']), own);

  const wrong = await silo(['--space', 'gone', 'audit']);
  check('a space that is not there is an error, not your own log', wrong.code === 2 && /no space "gone"/.test(wrong.err) && !wrong.out, wrong);
  const streamed = await silo(['--space', 'first', 'run', '--stream', '--mode', 'yolo', 'x']);
  const said = streamed.out.trim().split('\n').at(-1);
  check('run --stream ends with a line of JSON when it fails, also with --space before it', streamed.code === 2 && /^\{"type":"end","ok":false/.test(said), streamed);
  const unknown = await silo(['run', '--stream', '--bogus', 'x']);
  check('… and with an option there is none of', unknown.code === 2 && /^\{"type":"end","ok":false/.test(unknown.out), unknown);

  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
