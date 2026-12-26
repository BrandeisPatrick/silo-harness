// An agent's command in a terminal tab that the person opened (terminal_run with tab_id): it carries the agent's session
// for that one line, so that nothing in it signs for the person, and their shell and what they see stay as they were.
// Real shells on a real pty: zsh, bash, sh. Run: npm run build && node test/terminal-person.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, sleep } = require('./support/check.js');

const projectDir = path.join(__dirname, '..');
const dist = (file) => require(path.join(projectDir, 'dist', 'main', file));
const { TerminalManager } = dist('tools/terminal-manager.js');
const { terminalRun } = dist('tools/terminal.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-person-')));
const cwd = path.join(tmp, 'project');
const home = path.join(tmp, 'home');
const write = (file, text, mode) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text, { mode }), file);
fs.mkdirSync(cwd);
fs.mkdirSync(home);
Object.assign(process.env, { HOME: home, SILO_HARNESS_CONFIG_DIR: path.join(tmp, 'config'), SILO_HARNESS_USER_DATA: path.join(tmp, 'data') });
for (const k of ['ZDOTDIR', 'SILO_HARNESS_DEFAULTS', 'PROMPT_COMMAND', 'ENV']) delete process.env[k];
write(path.join(home, '.zshrc'), 'PS1="mine> "\nsetopt nounset noclobber\n');
write(path.join(home, '.bash_profile'), 'PS1="mine> "\n');
write(path.join(home, '.profile'), 'PS1="mine> "\n');

const bin = path.join(tmp, 'bin');
const silo = path.join(projectDir, 'bin', 'silo.js');
write(path.join(bin, 'silo'), `#!/bin/sh\nexec "${process.execPath}" "${silo}" "$@"\n`, 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
write(path.join(tmp, 'config', 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: 'http://127.0.0.1:9/v1', model: 'm', apiKey: 'k' } } }));
write(path.join(tmp, 'config', 'flows', 'pay.md'), '---\nname: pay\ndescription: Pays.\n---\n## Boss\n- person: head of sales\nRight?\n');
write(path.join(cwd, 'release.sh'), '#!/bin/sh\nsilo run --resume last --approve\n', 0o755);
write(path.join(cwd, 'who.sh'), '#!/bin/sh\necho "session [$SILO_AGENT_SESSION]"\n', 0o755);

const SESSION = '0f3c9a52-1b7e-4a53-9d2f-6f1f0a7be111';

/** Asks until the answer is a yes, or the time is up (check.js's own takes no function that has to be waited for) */
async function eventually(fn, ms = 15_000) {
  for (const until = Date.now() + ms; ; await sleep(30)) {
    const v = await fn();
    if (v || Date.now() > until) return v;
  }
}

(async () => {
  for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    const name = path.basename(shell);
    if (!fs.existsSync(shell)) {
      check(`${name} is not here: left out`, true);
      continue;
    }
    const tm = new TerminalManager({ dataDir: path.join(tmp, 'term'), cwd: () => cwd, shell });
    // (what an app with the same process number left behind when it crashed)
    if (name === 'zsh') write(path.join(tmp, 'term', 'zsh', `typed-${process.pid}-tab-1`), 'of-another');
    const tab = tm.create(100, 40, false, cwd);
    const screen = async () => tm.read(tab.id, 60);
    const last = async () => (await screen()).split('\n').filter((l) => /^session \[/.test(l)).at(-1);
    const ctx = { sessionId: SESSION, cwd, terminal: tm, config: {}, approve: async () => ({ ok: true }) };
    const agent = async (command, timeout_ms = 15_000) => (await terminalRun.run({ command, tab_id: tab.id, timeout_ms }, ctx)).content;
    /** What the person types there: until it has printed */
    let n = 0;
    const person = async (line) => {
      const end = `end-${++n}`;
      tm.write(tab.id, `${line}; echo ${end.replace('-', '"-"')}\r`);
      const ok = await eventually(async () => new RegExp(`^${end}$`, 'm').test(await screen()), 15_000);
      if (!ok) throw new Error(`${name}: "${line}" did not end:\n${await screen()}`);
      return last();
    };
    await eventually(async () => /mine>/.test(await screen()));
    check(`${name}: what the person types has no session`, (await person('./who.sh')) === 'session []', await screen());

    let out = await agent('./who.sh');
    check(`${name}: what the agent types has its own`, out.includes(`session [${SESSION}]`), out);
    const shown = (await screen()).split('\n').filter((l) => l.startsWith('mine> ')).at(-1);
    check(`${name}: … and the line in the tab can be read${name === 'zsh' ? ', word for word as the agent wrote it' : ''}`, name === 'zsh' ? shown === 'mine> ./who.sh' : shown === `mine> SILO_AGENT_SESSION=${SESSION} command eval './who.sh'`, shown);
    check(`${name}: … the answer has the output alone`, /^\[terminal tab-\d+ \(\w+\)\]\nsession \[[\w-]+\]\n\[/.test(out), out);
    check(`${name}: the person's next line has none again`, (await person('./who.sh')) === 'session []', await screen());

    // Every command of a longer line, and what it leaves in the shell
    fs.mkdirSync(path.join(cwd, 'sub'), { recursive: true });
    await agent(`cd sub && MINE=1; export "OURS=it's"; true | ../who.sh > a.txt; (../who.sh > b.txt); for i in 1; do ../who.sh > c.txt; done; ../who.sh > d.txt &`);
    await eventually(() => fs.existsSync(path.join(cwd, 'sub/d.txt')) && fs.statSync(path.join(cwd, 'sub/d.txt')).size > 0);
    const each = ['a', 'b', 'c', 'd'].map((f) => fs.readFileSync(path.join(cwd, 'sub', `${f}.txt`), 'utf8').trim());
    check(`${name}: the whole line has it: a pipe, a subshell, a loop, one in the background`, each.every((x) => x === `session [${SESSION}]`), each);
    await person('echo "left [$MINE] [$OURS] $(basename "$PWD") [${SILO_AGENT_SESSION:-}]"');
    check(`${name}: … a folder and variables it set stay, as in any shell; the session does not`, /^left \[1\] \[it's\] sub \[\]$/m.test(await screen()), await screen());
    await person('cd ..');

    // Several lines
    fs.rmSync(path.join(cwd, 'sub'), { recursive: true });
    out = await agent('echo one\n./who.sh > two.txt\ncat <<END > three.txt\n$(./who.sh)\nEND');
    await eventually(() => fs.existsSync(path.join(cwd, 'three.txt')) && fs.statSync(path.join(cwd, 'three.txt')).size > 0);
    check(`${name}: a command of several lines has it in each of them`, ['two', 'three'].every((f) => fs.readFileSync(path.join(cwd, `${f}.txt`), 'utf8').trim() === `session [${SESSION}]`) && /^(> )*one$/m.test(out), out);
    if (name === 'zsh') {
      void agent('sleep 1\nsleep 1');
      check('zsh: … and the tab names it as the agent wrote it', await eventually(() => tm.get(tab.id).running === 'sleep 1\nsleep 1' && tm.get(tab.id).title === 'sleep'), tm.get(tab.id));
      await eventually(() => !tm.get(tab.id).running);
      void agent('echo !nothing-like-it', 1000);
      await eventually(async () => /event not found/.test(await screen()));
      await sleep(1200);
    }
    check(`${name}: … and none after`, (await person('./who.sh')) === 'session []', await screen());

    // Cut off
    const cut = agent('./who.sh; sleep 30', 1000);
    await eventually(async () => (await last()) === `session [${SESSION}]`);
    await cut;
    tm.interrupt(tab.id);
    check(`${name}: after Ctrl-C none is left either`, (await eventually(async () => /mine> $|mine>$/.test(await screen()))) && (await person('./who.sh')) === 'session []', await screen());
    const refused = await agent('echo x\x03./release.sh').catch((err) => err.message);
    check(`${name}: keys in a command (Ctrl-C) are not typed`, /control character/.test(refused), refused);

    // A signature by way of a script, which the text of the command does not tell
    const run = (...args) => spawnSync(process.execPath, [silo, 'run', ...args], { cwd, encoding: 'utf8', timeout: 60_000 });
    const stands = () => JSON.parse(run('--resume', id, '--json').stdout).state;
    const started = run('--flow', 'pay');
    if (started.status !== 4) throw new Error(`the flow does not wait: ${started.stderr}`);
    const id = /\d{8}-\d{6}-[0-9a-f]+/.exec(started.stderr)[0];
    out = await agent('./release.sh; echo "it said $?"', 60_000);
    await eventually(async () => /it said \d/.test((await screen()).split('release.sh').at(-1)), 60_000);
    check(`${name}: a script the agent starts there signs nothing`, /A person signs\. Run this in a terminal of your own\./.test(await screen()) && stands() === 'waiting', [stands(), (await screen()).slice(-900)]);

    // Where it cannot be told: another program is at the prompt
    if (name === 'bash') {
      tm.write(tab.id, 'cat\r');
      await sleep(500);
      const no = await agent('silo run --resume last --approve');
      check('bash: with another program at the prompt nothing that signs is typed', /A person signs/.test(no) && !/--approve/.test(await screen()), [no, await screen()]);
      await agent('only words', 1000);
      check('bash: … and other text as it is', /^only words\nonly words$/m.test(await screen()), await screen());
      tm.interrupt(tab.id);
      await sleep(300);
    }
    await person('./release.sh > ../signed.txt 2>&1');
    check(`${name}: the person signs there`, run('--resume', 'last', '--approve').status === 2 && /signed by|done/i.test(fs.readFileSync(path.join(tmp, 'signed.txt'), 'utf8')), fs.readFileSync(path.join(tmp, 'signed.txt'), 'utf8'));
    tm.closeAll();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
