// silo run --flow, and an agent: no command of an agent, of a flow's step or of a hook signs for a person, and what an
// agent starts says so in its record.
// Run: npm run build && node test/flows-run-agent.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { call, textOf } = require('./support/flow-app.js');
const { tmp, silo, data, env, write, run, mine, runName, suite } = require('./support/flow-cli.js');
const { check } = require('./support/check.js');

suite(async ({ state, settings }) => {
  let r;
  // ---------- An agent does not sign for a person ----------
  // (the command as the agent would type it)
  fs.chmodSync(write(path.join(tmp, 'bin', 'silo'), `#!/bin/sh\nexec "${process.execPath}" "${silo}" "$@"\n`), 0o755);
  env.PATH = `${path.join(tmp, 'bin')}:${process.env.PATH}`;
  mine('asks', '## Sign\n- person: legal\nIs it right?');
  const open = runName(await run('--flow', 'asks'));
  const stands = async () => JSON.parse((await run('--resume', open, '--json')).out).state;
  /** What the agent of `silo run --mode bypass` reads after it ran this command */
  const typed = async (command, ...more) => {
    state.requests.length = 0;
    state.replies.first({ content: 'I tried.' });
    state.replies.first(call('bash', { command }));
    const x = await run('--mode', 'bypass', ...more, 'see how the run stands');
    return { ...x, read: textOf(state.requests.findLast((q) => q.payload.messages?.at(-1).role === 'tool')?.payload.messages.at(-1) ?? {}) };
  };
  // The rules see it in the command and ask a person, also in Bypass: here nobody can answer. What they cannot see in it (a
  // script does it) the command itself refuses
  fs.chmodSync(write(path.join(tmp, 'bin', 'signer'), '#!/bin/sh\nexec silo run --resume "$@"\n'), 0o755);
  const told = (text) => /A person (signs|ends a run)\. Run this in a terminal of your own\./.test(text);
  for (const how of ['--approve', '--send-back "No."', '--again', '--end']) {
    r = await typed(`silo run --resume ${open} ${how}`);
    check(`${how} from an agent asks a person, in Bypass too, and the run waits on`, r.read.startsWith("Not permitted: this needs the user's approval") && !told(r.read) && (await stands()) === 'waiting', r.read);
    r = await typed(`signer ${open} ${how}`);
    check('… by a script it is refused, exit 2, and the run waits on', told(r.read) && r.read.endsWith('[exit code: 2]') && (await stands()) === 'waiting', r.read);
  }
  r = await typed(`nohup sh -c 'signer ${open} --approve' 2>&1 | cat`);
  check('and from what the command starts', told(r.read) && (await stands()) === 'waiting', r.read);
  mine('signs', `## Sign it\n- run: silo run --resume ${open} --approve`);
  r = await run('--flow', 'signs', '--mode', 'bypass');
  check("a flow's own command does not sign either", r.code === 4 && r.out.includes("needs the user's approval") && (await stands()) === 'waiting', r);
  mine('signs', `## Sign it\n- run: signer ${open} --approve`);
  r = await run('--flow', 'signs', '--mode', 'bypass');
  check('… nor by a script', r.code === 4 && r.out.includes('A person signs.') && (await stands()) === 'waiting', r);
  const said1 = path.join(tmp, 'hook.txt');
  settings({ hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: `silo run --resume ${open} --approve > ${said1} 2>&1; true` }] }] } });
  await typed('true');
  settings();
  check("nor does a hook's", fs.readFileSync(said1, 'utf8').includes('A person signs.') && (await stands()) === 'waiting', fs.readFileSync(said1, 'utf8'));
  state.replies.first({ content: 'inner answer' });
  state.replies.first(call('bash', { command: 'silo run "what is it"' }));
  state.requests.length = 0;
  r = await run('--mode', 'bypass', 'ask another');
  check('silo run in silo run works as before', r.code === 0 && state.requests.some((q) => JSON.stringify(q.payload.messages ?? '').includes('inner answer')), r);
  r = await typed('silo run --flow asks');
  const byAgent = JSON.parse(fs.readFileSync(path.join(data, 'runs', 'flows', runName({ err: r.read }), 'journal.jsonl'), 'utf8').split('\n')[0]);
  check('a flow an agent starts this way says so in its record', byAgent.by.startsWith(os.userInfo().username) && /a command of an agent, session [0-9a-f-]+/.test(byAgent.by), byAgent.by);
  r = await run('--flow', 'asks', '--cwd', env.HOME);
  const inHome = await run('--resume', runName(r), '--cwd', env.HOME, '--json');
  check('what a signature does not cover is said, with --json too', /Not covered: changes to files\. This is your home folder/.test(r.err) && JSON.parse(inHome.out).waits.uncovered.startsWith('Not covered: '), [r.err, inHome.out]);
  r = await run('--resume', open, '--approve');
  check('and a person signs as before', r.code === 0, r);
});
