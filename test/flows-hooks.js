// The user's hooks in the steps of a flow: which flow, step and round it is, the agent's own name, and TaskCompleted,
// which looks at a result before it counts and sends it back with what is wrong.
// Run: npm run build && node test/flows-hooks.js
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, call, gives, approves, refuses, stuck, dist } = require('./support/flow-app.js');
const { check, done, same } = require('./support/check.js');
const { readRecord } = dist('flows/record-file.js');

(async () => {
  const t = await flowApp('flows-hooks', { hooks: true });
  const seen = path.join(t.tmp, 'seen.jsonl');
  // Writes every input down; a script beside it says what the hook answers to a result
  const script = path.join(t.tmp, 'look.js');
  fs.writeFileSync(script, `
    const fs = require('fs');
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify(input) + '\\n');
    if (input.hook_event_name !== 'TaskCompleted') process.exit(0);
    if (/no date/.test(input.silo_result)) { console.error('It has no date.'); process.exit(2); }
    if (/never/.test(input.silo_result)) { console.log(JSON.stringify({ decision: 'block', reason: 'Not this one.' })); process.exit(0); }
    if (/enough/.test(input.silo_result)) { console.log(JSON.stringify({ continue: false, stopReason: 'The books are closed.' })); process.exit(0); }
  `);
  const hook = { type: 'command', command: process.execPath, args: [script] };
  const all = Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStop', 'TaskCompleted'].map((e) => [e, [{ hooks: [hook] }]]));
  const named = path.join(t.tmp, 'named.txt');
  all.SubagentStop.push({ matcher: 'writer', hooks: [{ type: 'command', command: `echo writer >> ${named}` }] }, { matcher: 'sub-session', hooks: [{ type: 'command', command: `echo any >> ${named}` }] });
  fs.writeFileSync(path.join(t.home, 'settings.json'), JSON.stringify({ hooks: all }));
  fs.mkdirSync(path.join(t.home, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(t.home, 'agents', 'writer.md'), '---\nname: writer\ndescription: Writes.\n---\nYou write.\n');
  t.open();
  const heard = (event, step) => fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((i) => i.hook_event_name === event && (!step || i.step === step));

  // ---------- Which step it is, and a result that is sent back ----------
  t.script.Write = ({ n }) => [call('bash', { command: 'ls', description: 'x' }), gives('Notes, no date'), gives('Notes of 25 December')][n - 1] ?? gives('Notes of 26 December');
  let checks = 0;
  t.script.Check = () => (++checks === 1 ? refuses('Too short.') : approves());
  const run = await t.start('notes', '## Write\n- agent: writer\nWrite about {what}.\n\n## Check\n- gets: Write\n- if not approved: back to Write, at most 2 times\nGood?'.replace('{what}', 'the week'));
  await t.until(run, 'done');
  const bash = heard('PreToolUse', 'Write').find((i) => i.tool_name === 'Bash');
  check('a hook in a step gets the flow, the step, the round and the agent', same([bash.flow, bash.step, bash.round, bash.agent_type], ['notes', 'Write', 1, 'writer']), bash);
  check('in every event, and the round goes up', same(heard('UserPromptSubmit', 'Write').map((i) => i.round), [1, 2]) && heard('SessionStart', 'Check').length === 2 && heard('SessionStart', 'Check')[0].agent_type === undefined, heard('UserPromptSubmit', 'Write'));
  const tasks = heard('TaskCompleted');
  check('TaskCompleted comes when a step hands over, and carries what it hands over', same(tasks.map((i) => [i.step, i.round, i.silo_result, i.silo_approved ?? null]), [['Write', 1, 'Notes, no date', null], ['Write', 1, 'Notes of 25 December', null], ['Check', 1, 'Looked at all of it.', false], ['Write', 2, 'Notes of 26 December', null], ['Check', 2, 'Looked at all of it.', true]]), tasks.map((i) => [i.step, i.round, i.silo_result]));
  check("in Claude Code's own fields", tasks[0].task_id === `${run}/Write` && tasks[0].task_subject === 'Write' && tasks[0].task_description === 'Write about the week.' && same(tasks[2].silo_problems, ['Too short.']), tasks[0]);
  const told = t.app.store.get(t.step(run, 'Write').sessions[0].id).messages.filter((m) => m.role === 'tool').map((m) => m.content);
  check('what it finds goes back to the agent as a problem, and the step goes on', told.some((x) => /not handed over yet/.test(x) && /1\. It has no date\./.test(x)) && t.step(run, 'Write').sessions.length === 1, told);
  check('nothing that was not let pass reaches the next step', !JSON.stringify(t.requestsOf('Check').map((r) => r.payload.messages)).includes('no date'));
  check('it is in the record of the run', readRecord(path.join(t.tmp, 'data', 'flows', run)).events.some((e) => /A hook did not let the result of "Write" pass: It has no date\./.test(e.what)));
  check('a step that handed over is over: TaskCompleted was its last word, not SubagentStop', !heard('SubagentStop').length);
  t.script.Talk = ({ n }) => (n === 1 ? { content: 'I am done, I think.' } : gives('Now it is.'));
  t.script.Plain = t.script.Talk;
  await t.until(await t.start('talk', '## Talk\n- agent: writer\nDo.\n\n## Plain\nDo.'), 'done');
  const stops = heard('SubagentStop');
  check("a turn that ends without it: SubagentStop has the agent's name, and sub-session where there is none", same(stops.map((i) => [i.step, i.agent_type, i.last_assistant_message]), [['Talk', 'writer', 'I am done, I think.'], ['Plain', 'sub-session', 'I am done, I think.']]), stops.map((i) => [i.step, i.agent_type]));
  check('a matcher by that name finds it; one for sub-session finds all, as before', same(fs.readFileSync(named, 'utf8').trim().split('\n').sort(), ['any', 'any', 'writer']), fs.readFileSync(named, 'utf8'));

  // ---------- A hook that never lets it pass, and one that stops the work ----------
  t.app.updateConfig({ maxTurns: 30 });
  t.script.Never = gives('never');
  const never = await t.start('never', '## Never\nDo.\n\n## After\nDo.');
  const at = await t.until(never, 'stuck');
  check('after eight times a person decides, with the reason and the result', heard('TaskCompleted', 'Never').length === 9 && /Not this one\./.test(at.signoff.shows[0].markdown) && at.signoff.shows[0].markdown.endsWith('never') && !t.requestsOf('After').length, [heard('TaskCompleted', 'Never').length, at.signoff]);
  t.script.Enough = gives('enough');
  const enough = await t.start('enough', '## Enough\nDo.');
  const end = await t.until(enough, 'stuck');
  check('a hook that says stop: the step is stuck with its words, and no reminder goes around it', /The books are closed\./.test(end.signoff.shows[0].markdown) && t.requestsOf('Enough').length === 1, end.signoff);
  t.script.Lost = stuck('No access.');
  const lost = await t.start('lost', '## Lost\nDo.');
  await t.until(lost, 'stuck');
  check('a step that is stuck completed nothing', !heard('TaskCompleted', 'Lost').length);

  // A hook that stops a run on its way: the step is not reminded either. A guard that breaks: nothing the agent could put right
  fs.writeFileSync(path.join(t.home, 'settings.json'), JSON.stringify({ hooks: { TaskCompleted: [{ hooks: [{ type: 'command', command: 'echo no service >&2; exit 1', failClosed: true }] }], PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `echo '{"continue":false,"stopReason":"Not now."}'` }] }] } }));
  await t.quit();
  t.open();
  t.script.Halt = ({ n }) => (n === 1 ? call('bash', { command: 'ls', description: 'x' }) : gives('went on'));
  const halt = await t.start('halt', '## Halt\nDo.');
  const halted = await t.until(halt, 'stuck', 'done');
  check('nor when a hook stops it on its way', halted.state === 'stuck' && /Not now\./.test(halted.signoff.shows[0].markdown) && t.requestsOf('Halt').length === 1, halted.signoff);

  t.script.Guard = gives('It is done.');
  const guard = await t.start('guard', '## Guard\nDo.');
  const guarded = (await t.until(guard, 'stuck', 'done')).signoff;
  check('a guard that did not work: a person decides at once, with the result', /did not work: .*no service/s.test(guarded?.shows[0].markdown) && guarded.shows[0].markdown.endsWith('It is done.') && t.requestsOf('Guard').length === 1, guarded);

  // Its script is gone: nothing to put right for an agent, but a guard is not passed by taking it away
  const gone = (more) => fs.writeFileSync(path.join(t.home, 'settings.json'), JSON.stringify({ hooks: { TaskCompleted: [{ hooks: [{ type: 'command', command: `sh ${path.join(t.tmp, 'gone.sh')}`, ...more }] }] } }));
  for (const [closed, state] of [[false, 'done'], [true, 'stuck']]) {
    gone({ failClosed: closed });
    await t.quit();
    t.open();
    t.script.Gone = gives('It is done.');
    const run = await t.start('gone', '## Gone\nDo.');
    check(`a hook whose script is gone${closed ? ', as a guard' : ''}: ${state}`, (await t.until(run, 'done', 'stuck')).state === state);
  }

  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
