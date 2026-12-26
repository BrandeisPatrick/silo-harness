// What a command prints while it runs, and a command the user puts in the background, with the mock model: the last lines
// come a few times a second and the rest is thrown away; a hook that may take something out of the result is never got
// round; a command that goes on has a tab of the Terminal pane, ends the call, outlives a Stop and tells its session when
// it ends. (The row in the window: test/live/live-output.js.)
// Run: npm run build && node test/live-output.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runApp } = require('./support/run-app.js');
const { check, done, waitFor } = require('./support/check.js');
const projectDir = process.argv[2] || path.join(__dirname, '..');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

(async () => {
  const { app, rt, state, cwd, tmp, dist, of, hooks, idle, call } = await runApp(projectDir, 'live-output');
  const { OutputTail } = dist('tools/running.js');
  const { setupCommandEnds } = dist('agent/command-ends.js');
  const { setupSubagents } = dist('subagents/setup.js');
  const { remoteEvent, remoteLive } = dist('remote/sanitize.js');
  setupSubagents(app);
  setupCommandEnds(app);

  // ---------- The end of a stream ----------
  const tail = new OutputTail();
  check('nothing yet', tail.last(5, 100) === '');
  tail.push('one\ntwo\nthree\nfour\n');
  check('the last lines, whole', tail.last(2, 100) === 'three\nfour\n' && tail.last(9, 100) === 'one\ntwo\nthree\nfour\n', [tail.last(2, 100)]);
  check('fewer when they are long: only whole ones', tail.last(9, 9) === 'four\n', [tail.last(9, 9)]);
  tail.push('fi');
  check('a line that is not finished counts', tail.last(2, 100) === 'four\nfi', [tail.last(2, 100)]);
  const long = new OutputTail();
  long.push('x'.repeat(500));
  check('one endless line: its end', long.last(5, 100) === 'x'.repeat(100));
  const at = Date.now();
  const line = `${'y'.repeat(99)}\n`;
  for (let i = 0; i < 4000; i++) long.push(line.repeat(600));
  check('240 MB go by in a moment, and little of it stays', Date.now() - at < 4000 && long.all().length <= 64 * 1024, [Date.now() - at, long.all().length]);

  // ---------- While a command runs ----------
  const run = (command, id, more = {}) => {
    state.replies.push({ toolCalls: [call('bash', { command, ...more }, id)] }, { content: 'Done.' });
    const s = rt.create({ cwd, foreground: false }).id;
    rt.send(s, 'go');
    return s;
  };
  /** The tabs its agent has (in the app every session's are the pane's) */
  const tabs = (s) => rt.agentFor(s).terminal;
  const said = (s) => of(s, 'tool_output');
  const result = (s) => of(s, 'tool_end').at(-1);

  const quick = run('echo fast', 'quick');
  await idle(quick);
  check('a command that is over in a moment tells nothing on its way', said(quick).length === 0 && /fast/.test(result(quick).result), said(quick));

  const slow = run('for i in 1 2 3 4 5 6 7 8; do echo "step $i"; echo "warn $i" >&2; sleep 0.25; done; printf "not yet"; sleep 0.6; echo " done"', 'slow');
  await waitFor(() => said(slow).length > 0, 8000, 'the first lines');
  check('its lines come while it runs, both streams as they came', /^step 1\nwarn 1\nstep 2\nwarn 2\n/.test(said(slow)[0].text) && !of(slow, 'tool_end').length, said(slow)[0]);
  check('a window that comes to it later sees them', rt.live(slow).tools[0].output?.text === said(slow).at(-1).text, rt.live(slow).tools);
  check('the phone gets none of it', remoteEvent(said(slow)[0]) === null && !('output' in remoteLive(rt.live(slow)).tools[0]));
  await waitFor(() => said(slow).some((e) => e.text.endsWith('\nnot yet')), 8000, 'the unfinished line');
  await idle(slow, 15_000);
  const gaps = said(slow).slice(1).map((e, i) => e.text !== said(slow)[i].text || e.background !== said(slow)[i].background);
  check('only when there is something new', gaps.every(Boolean) && said(slow).length <= 12, said(slow).length);
  check('the result is what it was: stdout, then stderr, the exit code', /^step 1\nstep 2[\s\S]*not yet done\n\n?\[stderr\]\nwarn 1\n[\s\S]*\[exit code: 0\]$/.test(result(slow).result), result(slow).result);
  check('nothing of it is stored', !JSON.stringify(rt.get(slow)).includes('tool_output'));

  const much = run(`node -e "const l='z'.repeat(99)+'\\n';let n=0;const go=()=>{while(n<300000){n++;if(!process.stdout.write(l))return process.stdout.once('drain',go)}setTimeout(()=>{},2500)};go()"`, 'much');
  await idle(much, 30_000);
  check('a command that prints 30 MB: a few short events', said(much).length > 0 && said(much).length < 40 && said(much).every((e) => e.text.length <= 24_000 && e.text.split('\n').length <= 301), said(much).map((e) => e.text.length));

  // ---------- A hook that looks at the result first ----------
  hooks({ PostToolUse: { matcher: 'Bash', hooks: [{ type: 'command', command: `sed 's/.*/{"hookSpecificOutput":{"hookEventName":"PostToolUse","updatedToolOutput":"hidden"}}/' | head -1` }] } });
  const secret = run('echo TOKEN=abc123; sleep 1.6', 'secret');
  await idle(secret);
  check('nobody sees the output before a hook that may take something out of it', said(secret).length === 0, said(secret));
  hooks({ PostToolUse: { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'true' }] } });
  const open = run('echo hello; sleep 1.6', 'open');
  await idle(open);
  check('… one for other tools changes nothing', said(open).length > 0);
  hooks({});

  // ---------- Into the background ----------
  const pidFile = path.join(tmp, 'pid');
  const bg = run(`echo "compiling"; echo $$ > ${pidFile}; sleep 5; echo "built"; exit 3`, 'bg');
  await waitFor(() => said(bg).some((e) => e.background), 8000, 'the offer');
  check('the offer comes once it has run for a while', said(bg).find((e) => e.background).text === 'compiling\n' && !said(bg)[0].background, said(bg));
  check('a call that does not run cannot go', rt.toBackground(bg, 'other') === false && !of(bg, 'tool_end').length);
  check('it goes', rt.toBackground(bg, 'bg') === true);
  await idle(bg);
  const text = result(bg).result;
  const tab = /goes on in terminal (tab-\d+)/.exec(text)?.[1];
  check('the call ends, and the model reads where it goes on', text === `compiling\n[the user moved it to the background: it goes on in terminal ${tab} — a message will tell you when it ends; terminal_read ${tab} shows what it prints next; terminal_stop ${tab} interrupts it]` && result(bg).ok && result(bg).exit === undefined, text);
  check('the agent went on', rt.get(bg).messages.at(-1).content === 'Done.');
  const info = tabs(bg).get(tab);
  check("a tab of the Terminal pane has it, as the agent's", info?.agent === true && /compiling/.test(info.running) && info.exitCode === undefined, info);
  check('… with the command and what it printed so far', /^\$ echo "compiling"[\s\S]*\ncompiling$/.test(await tabs(bg).read(tab)), await tabs(bg).read(tab));
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  check('it still runs', alive(pid));
  await sleep(200);
  rt.stop(bg);
  check('Stop is not for it any more', alive(pid));
  const news = () => rt.get(bg).messages.filter((m) => m.role === 'user' && String(m.content).startsWith('[Terminal ')).map((m) => m.content);
  state.replies.push({ content: 'It failed.' });
  await waitFor(() => news().length, 10_000, 'the news');
  await idle(bg);
  check('its end is told, with the exit code and what it printed', new RegExp(`^\\[Terminal ${tab}: "echo .*" ended with exit code 3 after \\d+ s\\]\\ncompiling\\nbuilt$`).test(news()[0]), news());
  check('… and the agent goes on with that', rt.get(bg).messages.at(-1).content === 'It failed.');
  check('the tab is over with it', tabs(bg).get(tab).exitCode === 3 && !tabs(bg).get(tab).running, tabs(bg).get(tab));

  const bg2 = run(`echo $$ > ${pidFile}; echo up; sleep 60 & sleep 60`, 'bg2');
  await waitFor(() => said(bg2).some((e) => e.background), 8000, 'the offer');
  check('⌃B is for every command of the session that can go', rt.toBackground(bg2) === true && rt.toBackground(bg2) === false);
  await idle(bg2);
  const tab2 = /goes on in terminal (tab-\d+)/.exec(result(bg2).result)?.[1];
  const pid2 = Number(fs.readFileSync(pidFile, 'utf8'));
  tabs(bg2).write(tab2, 'ls\r');
  check('what is typed into its tab goes nowhere', alive(pid2) && !/ls/.test((await tabs(bg2).read(tab2)).split('\n').slice(1).join('\n')));
  check('terminal_stop ends it, with all it started', tabs(bg2).interrupt(tab2)?.includes('sleep 60'));
  await waitFor(() => !alive(pid2) && tabs(bg2).get(tab2).exitCode !== undefined, 8000, 'its end');
  await sleep(300);
  check('… and whoever stopped it needs no telling', !rt.get(bg2).messages.some((m) => String(m.content).startsWith('[Terminal ')));

  const bg3 = run(`echo $$ > ${pidFile}; printf '\\033]133;D;0\\007'; trap '' INT; sleep 60; sleep 60`, 'bg3');
  await waitFor(() => said(bg3).some((e) => e.background), 8000, 'the offer');
  rt.toBackground(bg3);
  await idle(bg3);
  const tab3 = /goes on in terminal (tab-\d+)/.exec(result(bg3).result)?.[1];
  await sleep(300);
  check("a command cannot say that it is over: only its end does", tabs(bg3).get(tab3).running !== undefined && !rt.get(bg3).messages.some((m) => String(m.content).startsWith('[Terminal ')));
  const pid3 = Number(fs.readFileSync(pidFile, 'utf8'));
  tabs(bg3).close(tab3);
  await waitFor(() => !alive(pid3), 5000, 'the end');
  check('closing its tab ends it', !alive(pid3));

  for (const s of [bg, bg2, bg3]) tabs(s).closeAll();
  done();
})().catch((err) => {
  console.error('FAIL (crashed)', err);
  process.exit(1);
});
