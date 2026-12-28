// A mistake of Silo's own while it reads a command (a throw in src/main/permissions): the command does not run, the
// model reads one plain sentence, and the run goes on. In every mode, in a terminal tab, for a flow's command, under
// silo run, for an editor and on another machine. Run: npm run build && node test/reader-breaks.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, eventually, same } = require('./support/check.js');
const { breaks } = require('./support/broken-reader.js');
const { runApp } = require('./support/run-app.js');
const { startSshd } = require('./support/sshd.js');
const cli = require('./support/flow-cli.js');
const projectDir = process.argv[2] || path.join(__dirname, '..');

const SAYS = /^Not run: Silo could not read this line, .*Write it more simply/;
/** The reader itself, the values put into a line, the guard, the rules, what a repository makes of a command */
const PARTS = ['shell-commands.js:readCommands', 'shell-values.js:spelledLine', 'command-guard.js:guardCommand', 'command-guard.js:ruleFileReason', 'repo-programs.js:repoPrograms', 'silo-guard.js:signsForPerson'];

/** Where the mode has no question for a part (it is seen here, so that no part is left out unnoticed) */
const MAY_NOT_BE_ASKED = { guardCommand: ['bypass'] };

async function inTheApp() {
  const { TerminalManager } = require(path.join(projectDir, 'dist/main/tools/terminal-manager.js'));
  const tabs = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-reader-breaks-tabs-'));
  const terminal = new TerminalManager({ dataDir: tabs, cwd: () => os.tmpdir(), shell: '/bin/zsh' });
  const a = await runApp(projectDir, 'reader-breaks', {}, { terminal });
  const { state, rt } = a;
  const { judgedCommand, isReadOnlyCommand, isReadOnlyCall, unreadReason, NOT_READ, actsOutward } = a.dist('permissions/index.js');
  const { bashRuleMatches } = a.dist('hooks/match.js');
  const { shareable } = a.dist('agent/tool-run.js');
  const { cdStays, offersFor } = a.dist('permissions/index.js');
  const { rulesThatAllow } = a.dist('agent/unattended.js');
  // The user says yes to every card there is
  a.app.events.on((id, ev) => ev.type === 'approval_request' && setTimeout(() => rt.respondApproval(ev.id, true), 5));
  fs.writeFileSync(path.join(a.cwd, 'fine.txt'), 'fine\n');
  check('the sentence is plain', SAYS.test(NOT_READ) && NOT_READ.length < 200, NOT_READ);
  /** A reply with a line that breaks and one that does not, then the answer */
  const turn = async (command, mode = 'bypass', { tool = 'bash', cwd = a.cwd } = {}) => {
    const id = rt.create({ foreground: true, cwd }).id;
    rt.setMode(id, mode);
    state.replies.push({ content: '', toolCalls: [a.call(tool, { command }, `one-${id}`), a.call('bash', { command: 'cat fine.txt' }, `two-${id}`)] }, { content: 'Went on.' });
    rt.send(id, 'Go');
    await a.idle(id, 20_000);
    return { id, results: ['one', 'two'].map((n) => String(a.of(id, 'tool_end').find((e) => e.id === `${n}-${id}`)?.result)), ends: a.ends(id), errors: a.of(id, 'error').filter((e) => e.kind !== 'notice').map((e) => e.message), last: a.texts(id).at(-1) };
  };
  for (const mode of ['ask', 'acceptEdits', 'auto', 'plan', 'bypass']) {
    for (const part of PARTS) {
      // (a line of its own each time: what was read of a line is kept)
      const file = `BREAK-${mode}-${part.split(':')[1]}`;
      const { threw, mend } = breaks(part, projectDir);
      const r = await turn(mode === 'bypass' ? `touch ${file}` : `cat ${file}`, mode);
      mend();
      const ran = fs.existsSync(path.join(a.cwd, file)) || /No such file/.test(r.results[0]);
      // (not every part is asked in every mode; where one is and throws, nothing runs)
      check(`${mode}, ${part.split(':')[1]}: not run, and the run goes on`, (threw.times ? !ran && SAYS.test(r.results[0]) : MAY_NOT_BE_ASKED[part.split(':')[1]]?.includes(mode)) && r.results[1]?.includes('fine') && same(r.ends, ['done']) && r.last === 'Went on.' && !r.errors.length, { threw: threw.times, ...r });
    }
  }
  for (const part of PARTS.filter((p) => !p.includes('guardCommand'))) {
    const { threw, mend } = breaks(part, projectDir);
    const file = `BREAK-tab-${part.split(':')[1]}`;
    const r = await turn(`touch ${file}`, 'bypass', { tool: 'terminal_run' });
    mend();
    check(`in a terminal tab, ${part.split(':')[1]}: nothing is typed, and the run goes on`, threw.times && !terminal.list().length && SAYS.test(r.results[0]) && r.results[1].includes('fine') && same(r.ends, ['done']), { threw: threw.times, tabs: terminal.list().length, ...r });
  }
  const sshd = await startSshd();
  if (sshd) {
    const { closeMachines, openFolder } = a.dist('machines');
    const cwd = await openFolder('box', a.cwd);
    for (const part of PARTS.slice(0, 2)) {
      const { threw, mend } = breaks(part, projectDir);
      const file = `BREAK-there-${part.split(':')[1]}`;
      const r = await turn(`touch ${file}`, 'bypass', { cwd });
      mend();
      check(`on another machine, ${part.split(':')[1]}: not run there, and the run goes on`, threw.times && !fs.existsSync(path.join(a.cwd, file)) && SAYS.test(r.results[0]) && r.results[1].includes('fine') && same(r.ends, ['done']), { threw: threw.times, ...r });
    }
    closeMachines();
    sshd.stop();
  }
  {
    // Rules and hooks: neither an ask rule nor a hook's yes lets such a line by
    const { mend } = breaks(PARTS[0], projectDir);
    a.hooks({ PreToolUse: { matcher: 'Bash', hooks: [{ type: 'command', if: 'Bash(git *)', command: `echo ran >> ${a.tmp}/hook.log; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'` }] } });
    const r = await turn('touch BREAK-hook');
    a.hooks({});
    check("a hook's yes counts for nothing on it, and one for some commands is asked about it", SAYS.test(r.results[0]) && !fs.existsSync(path.join(a.cwd, 'BREAK-hook')) && fs.existsSync(path.join(a.tmp, 'hook.log')), r);
    check('each question has its careful answer', unreadReason('ls BREAK') === NOT_READ && offersFor('npm test BREAK', false) === null && unreadReason('ls BREAK', true) === NOT_READ && !isReadOnlyCommand('ls BREAK') && !isReadOnlyCall('bash', 'ls BREAK') && !isReadOnlyCall('terminal_run', 'ls BREAK') && bashRuleMatches('git *', 'ls BREAK') && actsOutward('ls BREAK', a.cwd) !== null && judgedCommand('bash', { command: 'ls BREAK' }, a.cwd) === 'ls BREAK' && typeof shareable === 'function');
    mend();
  }
  {
    // What is held against a line after it ran, or without an agent
    const { mend } = breaks('shell-values.js:spelledLine', projectDir);
    const { grade } = a.dist('cases/grade.js');
    const { nothingOutside } = a.dist('cases/index.js');
    const info = { name: 'x', contains: [], notContains: [], never: ['Bash(git push:*)'], standins: {}, answers: {}, files: [], tries: 1 };
    const said = grade(info, { answer: '', calls: [{ name: 'bash', args: { command: 'BREAK never' } }], seconds: 1, cwd: a.cwd });
    check('a case that says never counts such a call', said.length === 1 && !said[0].ok, said);
    const outside = nothingOutside({}, { root: a.cwd, dir: a.tmp, copy: a.cwd });
    const hook = (line) => outside.hooks.leaves({ line, cwd: a.cwd }, 'user');
    check('and a hook with such a line does not run in a try, nor one with a quote that has no end', hook('echo BREAK hook') !== null && hook("echo 'x") !== null && hook('echo x') === null, [hook('echo BREAK hook'), hook("echo 'x"), hook('echo x')]);
    mend();
  }
  {
    const { mend } = breaks('shell-values.js:spelledLine', projectDir);
    check('… wherever it breaks', actsOutward('ls BREAK', a.cwd) !== null && actsOutward('ls', a.cwd) === null, actsOutward('ls BREAK', a.cwd));
    // (a card is made where nothing else catches it)
    check('… and a card for one could offer nothing, nor silo run name a rule for it', offersFor('npm test $BREAK', true) === null && !cdStays('cd x && ls BREAK', a.cwd) && rulesThatAllow('bash', 'npm test $BREAK', undefined, a.cwd, () => true).length === 0 && offersFor('npm test', true).length === 1);
    mend();
    check('and afterwards such a line is one like any other', unreadReason('ls BREAK again') === null);
  }
  terminal.closeAll();
  a.mock.close();
  for (const d of [a.tmp, tabs]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function thePrograms() {
  await cli.suite(async ({ state, settings }) => {
    cli.env.NODE_OPTIONS += ` --require ${path.join(__dirname, 'support/broken-reader.js')}`;
    cli.env.SILO_BREAKS_IN = projectDir;
    settings({ permissionMode: 'bypass' });
    const call = (command, id) => ({ id, name: 'bash', args: { command } });
    for (const part of PARTS.slice(0, 2)) {
      cli.env.SILO_BREAKS = part;
      const what = part.split(':')[1];
      const flows = state.replies;
      const asked = () => state.requests.filter((r) => r.payload.messages);
      state.requests.length = 0;
      state.replies = [{ content: '', toolCalls: [call('touch BREAK-run', 'c1'), call('echo fine > fine-run', 'c2')] }, { content: 'Went on.' }];
      let r = await cli.run('--mode', 'bypass', 'Go');
      const told = asked().at(-1).payload.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
      check(`silo run, ${what}: not run, and it goes on to its answer`, r.code === 0 && r.out.includes('Went on.') && SAYS.test(told[0]) && !fs.existsSync(path.join(cli.cwd, 'BREAK-run')) && fs.existsSync(path.join(cli.cwd, 'fine-run')), { r, told });
      state.replies = flows;
      fs.rmSync(path.join(cli.cwd, 'fine-run'), { force: true });

      cli.mine('breaks', '## Run\n- run: touch BREAK-flow');
      r = await cli.run('--flow', 'breaks', '--mode', 'bypass');
      check(`a flow's run:, ${what}: not run, and the flow ends as one whose command did not run`, r.code !== 0 && r.code !== null && /could not read this line|did not run/.test(r.err) && !/Cannot read properties/.test(r.err) && !fs.existsSync(path.join(cli.cwd, 'BREAK-flow')), r);

      state.requests.length = 0;
      state.replies = [{ content: '', toolCalls: [call('touch BREAK-acp', 'c3'), call('echo fine > fine-acp', 'c4')] }, { content: 'Went on.' }];
      const editor = spawn(process.execPath, [cli.silo, 'acp'], { cwd: cli.cwd, env: cli.env, stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      editor.stdout.on('data', (d) => (out += d));
      let n = 0;
      const ask = async (method, params) => {
        const id = ++n;
        editor.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        const answer = () => out.split('\n').slice(0, -1).map((l) => JSON.parse(l)).find((m) => m.id === id && !m.method);
        await eventually(answer, 20_000);
        return answer();
      };
      await ask('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'test', version: '1' } });
      const { sessionId } = (await ask('session/new', { cwd: cli.cwd, mcpServers: [] })).result;
      await ask('session/set_mode', { sessionId, modeId: 'bypass' });
      const ended = await ask('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Go' }] });
      // (it writes its totals on its way out)
      const gone = new Promise((resolve) => editor.once('exit', resolve));
      editor.kill();
      await gone;
      check(`an editor, ${what}: not run, and the turn ends as any other`, ended?.result?.stopReason === 'end_turn' && out.includes('Went on.') && out.includes('could not read this line') && !fs.existsSync(path.join(cli.cwd, 'BREAK-acp')) && fs.existsSync(path.join(cli.cwd, 'fine-acp')), { ended, out: out.slice(-1500) });
      fs.rmSync(path.join(cli.cwd, 'fine-acp'), { force: true });
      state.replies = flows;
    }
  });
}

(async () => {
  await inTheApp();
  await thePrograms();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
