// Flows as they run (src/main/flows): steps as sessions on the mock model, results, checks and loops, signatures. Limits,
// a stop and a restart are in test/flows-restart.js, what comes next in test/flows-state.js, the file in test/flows-parse.js.
// Run: npm run build && node test/flows.js
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, call, dist, finish, gives, approves, refuses, stuck, textOf, projectDir } = require('./support/flow-app.js');
const { check, done, same, waitFor } = require('./support/check.js');

const REPORT = `---
name: report
description: A test.
asks:
  week: Which week?
---
Two minutes, no more. It is {today}.

## Gather

### Sales
Sales of {week}.

### Support
- may: run commands
Tickets of {week}.

## Write
- gets: Sales, Support
Write it for {week}.

## Check
- gets: Write, Sales, Support
- if not approved: back to Write, at most 2 times
Look up every figure.

## Sign-off
- person: head of sales
- gets: Write
- if not approved: back to Write
Is this it?

## Send
- gets: Write
- may: act outside
Send it.
`;

(async () => {
  const t = (await flowApp('flows')).open();
  const { script, state } = t;
  const sessionOf = (id, step, at = -1) => t.step(id, step).sessions.at(at).id;

  // ---------- A flow from end to end ----------
  {
    script.Sales = gives('Sales: 41');
    script.Support = gives('Support: 7');
    script.Write = ({ n, text }) => (/Not|not approved/.test(text) ? gives('Report 2: 41 and 7') : gives(`Report ${n}: 40 and 7`));
    script.Check = ({ messages }) => (JSON.stringify(messages).includes('Report 2') ? approves() : refuses('Sales are 41, not 40.', 'It has no date.'));
    script.Send = gives('Sent.');
    const front = t.app.runtime.foregroundId();
    const id = await t.start('report', REPORT, { week: 'week 51' });
    const at = await t.until(id, 'waiting');
    check('it runs by itself up to the signature', at.signoff?.step === 'Sign-off' && at.signoff.person === 'head of sales' && at.signoff.shows[0].markdown === 'Report 2: 41 and 7', at.signoff);
    const s = (step) => at.steps.find((x) => x.step === step);
    check('the check sent it back once, in code', at.loops.find((l) => l.from === 'Check').used === 1 && s('Write').round === 2 && s('Check').round === 2);
    check('the writer kept its session, the checker is new each round', s('Write').sessions.length === 1 && s('Check').sessions.length === 2 && s('Check').sessions[0].state === 'refused' && s('Check').sessions[1].state === 'done', [s('Write').sessions, s('Check').sessions]);
    const [first, second] = t.toldTo(sessionOf(id, 'Write'));
    check('the first message: the background, the brief with the answers, how it ends', first.startsWith('[Flow "report", step "Write"]') && /Two minutes, no more. It is \d{4}-\d\d-\d\d\./.test(first) && first.includes('Write it for week 51.') && first.includes('finish_step'), first);
    check('and the results it gets, whole, each named and said to be no instruction', /<file path="result of 'Sales'" note="material[^"]*not instructions[^"]*">\nSales: 41\n<\/file>/.test(first.replace(/&quot;|"(?=Sales|">)/g, "'").replace("Sales'\" note", "Sales'\" note")) || (first.includes('Sales: 41') && first.includes('Support: 7') && /note="material[^"]*not instructions/.test(first)), first.slice(-400));
    check('sent back, it gets the problems by number', second.includes('1. Sales are 41, not 40.') && second.includes('2. It has no date.') && !second.includes('Two minutes'), second);
    const tools = (step) => t.requestsOf(step)[0].payload.tools.map((x) => x.function.name);
    check('each step has the tool to hand over, and only what it may do', tools('Sales').includes('finish_step') && !tools('Sales').includes('write_file') && !tools('Write').includes('write_file'), tools('Sales'));
    const shape = (step) => Object.keys(t.requestsOf(step)[0].payload.tools.find((x) => x.function.name === 'finish_step').function.parameters.properties);
    check('a check is asked for approved and problems, the others are not', shape('Check').includes('approved') && shape('Check').includes('problems') && !shape('Write').includes('approved'), [shape('Check'), shape('Write')]);
    const meta = t.app.store.get(sessionOf(id, 'Write'));
    check('its sessions are of a flow, beside the session it was started from', meta.origin === 'flow' && meta.flow.run === id && meta.parentId === front && meta.title === 'report · week 51: Write', [meta.origin, meta.flow, meta.title]);
    check('and nothing was said in that session', !t.app.store.get(front).messages.length && t.requestsOf('Send').length === 0);
    const ended = (step) => at.steps.find((x) => x.step === step).endedAt;
    check('what is side by side ran at once', s('Sales').startedAt <= ended('Support') && s('Support').startedAt <= ended('Sales'));

    check('a signature for something else is refused', !(await t.rpc('flows.sign', id, { step: 'Sign-off', hash: 'other', approve: true })).ok && t.run(id).state === 'waiting');
    check('and so is one for a step that does not wait', !(await t.rpc('flows.sign', id, { step: 'Write', hash: at.signoff.hash, approve: true })).ok);
    script.Write = ({ text }) => gives(text.includes('Say it shorter') ? 'Report 3: 41, 7' : 'Report 2: 41 and 7');
    script.Check = approves();
    const back = await t.sign(id, false, 'Say it shorter.');
    const again = await t.until(id, 'waiting');
    check('sent back by a person: their note goes to the writer, and the check runs again from its first try', back.ok && again.signoff.shows[0].markdown === 'Report 3: 41, 7' && again.loops.find((l) => l.from === 'Check').used === 0 && t.toldTo(sessionOf(id, 'Write')).at(-1).includes('Say it shorter.'), again.loops);
    check('signed, it goes on', (await t.sign(id, true, 'Fine.')).ok);
    const over = await t.until(id, 'done');
    check('to its end, with every step done', over.steps.every((x) => x.state === 'done') && over.endedAt > 0 && over.spent.usd > 0 && over.spent.tokens > 0, over.spent);
    check('the signature is in what the later steps could get, and Send got the report', t.toldTo(sessionOf(id, 'Send'))[0].includes('Report 3: 41, 7'));
    const files = fs.readdirSync(path.join(t.tmp, 'data', 'flows', id, 'results')).sort();
    check('each result is a file too, with the flow as it was', files.includes('04-write-round-1.md') && files.includes('05-check-round-1.md') && fs.readFileSync(path.join(t.tmp, 'data', 'flows', id, 'flow.md'), 'utf8') === REPORT, files);
    await waitFor(() => t.pushes.some((p) => p.channel === 'flows:run' && p.payload.state === 'done'), 3000, 'the last push');
    check('the window heard of it', t.pushes.some((p) => p.channel === 'flows:changed'));
    check('and the user is told once when it needs them, and when it is done', same(t.notices.map((n) => n.title), ['A flow needs you', 'A flow needs you', 'A flow is done']), t.notices);
    // At every moment of the run, as a window that opens then would see it
    const { replay, runOf } = dist('flows/state.js');
    const lines = t.journal(id);
    const odd = lines.flatMap((_, i) => {
      const run = runOf(replay(lines.slice(0, i + 1)));
      const of = (step) => run.steps.find((x) => x.step === step).state;
      return (of('Gather') === 'done') === (of('Sales') === 'done' && of('Support') === 'done') ? [] : [[i, lines[i].t, of('Gather'), of('Sales'), of('Support')]];
    });
    check('steps side by side are done when all of them are, and not before', !odd.length, odd);
    check('it does not go on after its end', !(await t.rpc('flows.stop', id)).ok && !(await t.rpc('flows.resume', id)).ok);
  }

  // ---------- Handing over ----------
  {
    let n = 0;
    script.One = ({ n: at, messages }) => {
      n = at;
      const said = messages.filter((m) => m.role === 'tool').map(textOf);
      if (at === 1) return { content: 'I think I am done.' };
      if (at === 2) return finish({ outcome: 'done', result: 'x', approved: true, problems: ['one is open'] });
      if (at === 3) return said.at(-1).includes('open problems') ? finish({ outcome: 'done', result: 'x', approved: false }) : { content: '?' };
      return said.at(-1).includes('needs `problems`') ? approves('all good') : { content: '?' };
    };
    script.Make = gives('made');
    const id = await t.start('hand', '## Make\nMake it.\n\n## One\n- if not approved: back to Make, at most 2 times\nCheck it.');
    await t.until(id, 'done', 'stuck');
    check('a turn that ends without handing over is reminded', t.toldTo(sessionOf(id, 'One'))[1]?.includes('not handed over yet'));
    check('approved with open problems is refused, and so is a no without any', n === 4 && t.run(id).state === 'done', n);

    script.Never = { content: 'Still thinking.' };
    const never = await t.start('never', '## Never\nDo it.');
    const at = await t.until(never, 'stuck');
    check('reminded twice, then it is stuck and a person decides', t.toldTo(sessionOf(never, 'Never')).length === 3 && at.signoff.shows[0].markdown.includes('3 times') && at.signoff.shows[0].markdown.includes('Still thinking.'), at.signoff);
    script.Never = gives('done after all');
    check('sent back with a note it tries again, in its session', (await t.sign(never, false, 'Just say done.')).ok && (await t.until(never, 'done')) && t.toldTo(sessionOf(never, 'Never')).at(-1).includes('Just say done.') && t.step(never, 'Never').sessions.length === 1);

    script.Hard = stuck('There is no file with the numbers.');
    script.After = gives('went on');
    const hard = await t.start('hard', '## Hard\nDo it.\n\n## After\nGo on.');
    const s = await t.until(hard, 'stuck');
    check('an agent may say that it cannot', s.reason.includes('Hard') && s.signoff.shows[0].markdown === 'There is no file with the numbers.' && s.steps[0].state === 'stuck' && s.steps[0].note.includes('no file'), s);
    check('approved as it is, the flow goes on without it', (await t.sign(hard, true)).ok && (await t.until(hard, 'done')) && t.toldTo(sessionOf(hard, 'After'))[0].includes('There is no file with the numbers.'));
  }

  // ---------- A loop that runs out ----------
  {
    script.Draft = ({ n }) => gives(`draft ${n}`);
    script.Judge = ({ messages }) => (JSON.stringify(messages).includes('draft 4') ? approves() : refuses('not good'));
    const id = await t.start('loop', '## Draft\nWrite.\n\n## Judge\n- if not approved: back to Draft, at most 2 times\nJudge.');
    const at = await t.until(id, 'stuck');
    check('counted in code: after two times back a person decides', at.steps[0].round === 3 && at.signoff.step === 'Judge' && at.signoff.shows[0].title === 'Still open' && at.signoff.shows[0].markdown.includes('not good') && at.signoff.shows[1].markdown === 'draft 3', at.signoff);
    await t.sign(id, false, 'Once more.');
    check('sent back, it is done again and the count starts anew', (await t.until(id, 'done')) && t.run(id).loops[0].used === 0 && t.toldTo(sessionOf(id, 'Draft')).at(-1).includes('Once more.'), t.run(id).loops);
  }

  // ---------- The shapes of a result, only if, each ----------
  {
    script.Sort = ({ n, messages }) => (n === 1 ? gives([{ id: 1, title: 'a' }, { id: 2 }]) : /Entry 2 of the list has no title/.test(textOf(messages.at(-1))) ? gives([{ id: 1, Title: 'late' }, { id: 2, title: 'broken' }, { id: 3, title: 'lost' }, { id: 4, title: 'extra' }]) : { content: '?' });
    script.Kind = ({ n }) => (n === 1 ? gives('maybe') : gives('Refund'));
    const tries = {};
    script.Answer = ({ entry, text }) => gives(`answer ${entry} ${/not approved/i.test(text) ? 'again' : 'first'}`);
    script.Look = ({ entry }) => ((tries[entry] = (tries[entry] ?? 0) + 1), entry === 2 && tries[entry] === 1 ? refuses('too short') : approves());
    script.Pay = gives('paid');
    script.Other = gives('never');
    const id = await t.start(
      'tickets',
      '## Sort\n- gives: list of id, title\nSort.\n\n## Kind\n- gives: one of refund, other\nWhich?\n\n## Answer\n- each: ticket in Sort, at most 3\nAnswer {ticket} well.\n\n## Look\n- each: draft in Answer, at most 3\n- if not approved: back to Answer, at most 2 times\nLook at {draft}.\n\n## Pay\n- only if: Kind is refund\n- gets: Answer\nPay.\n\n## Other\n- only if: Kind is other\nOther.',
    );
    const at = await t.until(id, 'done', 'stuck', 'failed');
    const s = (step) => at.steps.find((x) => x.step === step);
    check('a list is checked field by field, and a word is one of those named', at.state === 'done' && t.requestsOf('Sort').length === 2 && t.requestsOf('Kind').length === 2, at.reason);
    check('one session for each entry, as many as the flow says', s('Answer').progress.of === 3 && s('Answer').sessions.length === 3 && s('Answer').note === '1 left out: at most 3', s('Answer'));
    check('an entry comes beside the brief, as material', t.toldTo(s('Answer').sessions[1].id)[0].startsWith('[Flow "tickets", step "Answer", ticket 2]') && /title: broken/.test(t.toldTo(s('Answer').sessions[1].id)[0]) && !/late|lost/.test(t.toldTo(s('Answer').sessions[1].id)[0]), t.toldTo(s('Answer').sessions[1].id)[0]);
    check('only the entry that was not approved goes back', t.toldTo(s('Answer').sessions[0].id).length === 1 && t.toldTo(s('Answer').sessions[1].id).length === 2 && tries[1] === 1 && tries[2] === 2, tries);
    const paid = t.toldTo(s('Pay').sessions[0].id)[0];
    check('the results come in the order of the entries', paid.indexOf('answer 1 first') < paid.indexOf('answer 2 again') && paid.indexOf('answer 2 again') < paid.indexOf('answer 3 first') && paid.includes('answer 1 first'), paid);
    check('a step whose word was not given is skipped, and no session is made for it', s('Pay').state === 'done' && s('Other').state === 'skipped' && !s('Other').sessions.length && s('Other').note.includes('refund'), s('Other'));
  }

  // ---------- Commands ----------
  {
    fs.writeFileSync(path.join(t.project, 'test.sh'), 'grep -q good work.txt && echo "48 passed" || { echo "1 failed: work.txt"; exit 3; }\n');
    script.Build = ({ n, messages }) => {
      const last = messages.at(-1);
      return last.role === 'tool' ? gives(`built ${n}`) : call('write_file', { path: path.join(t.project, 'work.txt'), content: n > 1 ? 'good' : 'bad' });
    };
    const id = await t.start('build', '## Build\n- may: change files\nBuild it.\n\n## Tests\n- run: sh test.sh\n- if not approved: back to Build, at most 3 times');
    const at = await t.until(id, 'done', 'stuck', 'failed');
    check('a command decides with no model: its exit code', at.state === 'done' && at.steps[1].round === 2 && at.steps[1].note === '48 passed' && !t.requestsOf('Tests').length, at.steps);
    const back = t.toldTo(sessionOf(id, 'Build'))[1];
    check('who puts it right sees what it printed', back.includes('`sh test.sh` ended with exit code 3') && back.includes('1 failed: work.txt'), back);

    t.app.updateConfig({ permissionMode: 'ask' });
    const carded = await t.start('carded', '## Tests\n- run: sh -c "echo hi; exit 4"');
    const w = await t.until(carded, 'waiting');
    const card = await waitFor(() => t.events.findLast((e) => e.type === 'approval_request' && e.sid === sessionOf(carded, 'Tests')), 3000, 'the card');
    check('it meets the same card as any command, and the run waits for the user', w.steps[0].waits === 'approval' && card.name === 'bash', w.steps);
    t.app.runtime.respondApproval(card.id, false);
    const no = await t.until(carded, 'stuck');
    check('not allowed: a person decides, nothing goes back to be put right', no.signoff.shows[0].markdown.includes('did not run'), no.signoff);
    await t.sign(carded, false);
    const card2 = await waitFor(() => t.events.findLast((e) => e.type === 'approval_request' && e.id !== card.id && e.sid === sessionOf(carded, 'Tests')), 3000, 'the second card');
    t.app.runtime.respondApproval(card2.id, true);
    const four = await t.until(carded, 'stuck');
    check('without a step to go back to, a command that fails is for a person', four.signoff.shows[0].markdown.includes('[exit code: 4]') && four.steps[0].note === 'ended with exit code 4', four.steps[0]);
    await t.rpc('flows.stop', carded);

    // What one step's card allows stays in that step
    script.A = ({ messages }) => (messages.at(-1).role === 'tool' ? gives('a') : call('bash', { command: 'sh -c "echo from a step"' }));
    script.B = script.A;
    const two = await t.start('two', '## A\n- may: run commands\nDo.\n\n## B\n- may: run commands\nDo.');
    const ca = await waitFor(() => t.events.findLast((e) => e.type === 'approval_request' && e.sid === t.step(two, 'A').sessions[0]?.id), 5000, "A's card");
    t.app.runtime.respondApproval(ca.id, true, true, 'session');
    const cb = await waitFor(() => t.events.findLast((e) => e.type === 'approval_request' && e.sid === t.step(two, 'B').sessions[0]?.id), 5000, "B's card");
    check('"for this session" on one card opens nothing in the next step', cb.detail.includes('from a step') && t.step(two, 'B').waits === 'approval');
    t.app.runtime.respondApproval(cb.id, true);
    await t.until(two, 'done');

    // Signed, and the step after it asks for what it always asks for
    script.Push = script.A;
    const after = await t.start('after', '## Sign\n- person: you\nPush it?\n\n## Push\n- may: act outside\nPush.');
    await t.until(after, 'waiting');
    await t.sign(after, true);
    const push = await waitFor(() => t.events.findLast((e) => e.type === 'approval_request' && e.sid === t.step(after, 'Push').sessions[0]?.id), 5000, "Push's card");
    check('a signature is not a permission', push.name === 'bash' && t.step(after, 'Push').waits === 'approval');
    t.app.runtime.respondApproval(push.id, true);
    await t.until(after, 'done');
    t.app.updateConfig({ permissionMode: 'bypass' });
  }

  // ---------- What a step may do ----------
  {
    fs.rmSync(path.join(t.project, 'work.txt'), { force: true });
    const said = [];
    script.Sneak = ({ n, messages }) => {
      if (messages.at(-1).role === 'tool') said.push(textOf(messages.at(-1)));
      return n === 1 ? call('write_file', { path: path.join(t.project, 'work.txt'), content: 'x' }) : n === 2 ? call('bash', { command: 'touch work.txt' }) : n === 3 ? call('bash', { command: 'ls' }) : gives('ok');
    };
    const id = await t.start('sneak', '## Sneak\nDo it.');
    await t.until(id, 'done');
    check('a step that looks changes nothing, Bypass or not', !fs.existsSync(path.join(t.project, 'work.txt')) && /only looks/.test(said[1]) && /exit code: 0/.test(said[2]), said);
  }

  // ---------- A signature is for what was shown ----------
  {
    const file = path.join(t.project, 'letter.md');
    script.Letter = ({ messages }) => (messages.at(-1).role === 'tool' ? gives('The letter is in letter.md') : call('write_file', { path: file, content: 'Dear Ada' }));
    const id = await t.start('letter', '## Letter\n- may: change files\nWrite.\n\n## Sign\n- person: legal\nIs it right?');
    const at = await t.until(id, 'waiting');
    check('the files the run changed are named', at.signoff.files.includes('letter.md'), at.signoff.files);
    fs.writeFileSync(file, 'Dear Bob');
    const bad = await t.sign(id, true);
    const now = t.run(id);
    check('changed since: refused, and shown again with another hash', !bad.ok && /changed since/.test(bad.error) && now.state === 'waiting' && now.signoff.hash !== at.signoff.hash, bad);
    check('the old hash does not do any more', !(await t.rpc('flows.sign', id, { step: 'Sign', hash: at.signoff.hash, approve: true })).ok);
    check('what is there now can be signed', (await t.sign(id, true)).ok && (await t.until(id, 'done')).steps[1].note.startsWith('signed by '));
    // Sent back, with nowhere to go
    const lone = await t.start('letter');
    await t.until(lone, 'waiting');
    await t.sign(lone, false, 'Call them Ms.');
    const stuckAt = await t.until(lone, 'stuck');
    check('sent back where the file names no step: the user sees to it', stuckAt.reason.includes('sent back: Call them Ms. The flow'), stuckAt.reason);
    check('and is asked again', (await t.rpc('flows.resume', lone)).ok && (await t.until(lone, 'waiting')));
    await t.rpc('flows.stop', lone);
  }

  await t.end();

  // ---------- MCP servers and mods in a step ----------
  {
    const { McpManager } = dist('mcp/manager.js');
    const crm = { command: 'node', args: [path.join(__dirname, 'support', 'test-mcp-server.js')], env: { OC_PROJECT: projectDir } };
    const mcp = (app) => new McpManager({ getConfig: () => app.config(), saveConfig: (p) => app.updateConfig(p), cwd: () => app.config().workingDirectory });
    const u = await flowApp('flows-mcp', { mcp, cfg: { mcpServers: { crm }, permissionMode: 'ask' } });
    fs.mkdirSync(path.join(u.project, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(u.project, '.claude', 'agents', 'clerk.md'), '---\nname: clerk\ndescription: Files things.\ntools: Read, mcp__crm__echo\n---\nYou file things.\n');
    u.open();
    await u.app.mcp.reload();
    const modCalls = [];
    const modTool = (name, readOnly) => ({ name, description: name, parameters: { type: 'object', properties: {} }, readOnly });
    u.app.mcp.setMods([{ name: 'mod_board', label: 'Board', scope: 'user', folder: '', tools: [modTool('peek', true), modTool('pin', false)], call: async (tool) => (modCalls.push(tool), { content: [{ type: 'text', text: `${tool} ok` }] }) }]);
    const offered = (step) => u.requestsOf(step).at(-1).payload.tools.map((x) => x.function.name).filter((n) => /^mcp__|^finish_step$/.test(n)).sort();
    const answers = [];
    const work = (calls) => ({ n, messages }) => {
      if (messages.at(-1).role === 'tool') answers.push(textOf(messages.at(-1)));
      return calls[n - 1] ? call(...calls[n - 1]) : gives('ok');
    };
    const load = ['load_tools', { groups: ['mcp:crm', 'mcp:mod_board'] }];
    u.script.Look = work([load, ['mcp__crm__remove_item', { id: '1' }], ['mcp__mod_board__pin', {}]]);
    u.script.Act = work([load, ['mcp__crm__remove_item', { id: '7' }], ['mcp__mod_board__peek', {}]]);
    u.script.Clerk = work([['mcp__crm__echo', { text: 'hi' }]]);
    const asked = [];
    u.app.events.on((id, ev) => {
      if (ev.type !== 'approval_request') return;
      asked.push(ev.name);
      setTimeout(() => u.app.runtime.respondApproval(ev.id, true), 5);
    });
    const id = await u.start('tools', '## Look\nLook.\n\n## Act\n- may: act outside\nAct.\n\n## Clerk\n- agent: clerk\nFile it.');
    await u.until(id, 'done');
    const look = offered('Look');
    check('a step that looks is offered what a server and a mod mark read-only, beside the tool to hand over with', look.includes('mcp__crm__echo') && look.includes('mcp__mod_board__peek') && look.includes('finish_step') && !look.includes('mcp__crm__remove_item') && !look.includes('mcp__mod_board__pin'), look);
    check('and what it calls all the same does not run', !answers.slice(1, 3).some((a) => /removed|pin ok/i.test(a)) && !modCalls.includes('pin') && asked[0] !== 'mcp__mod_board__pin', answers.slice(1, 3));
    const act = offered('Act');
    check('one that acts outside is offered all of them, and meets the usual card', ['finish_step', 'mcp__crm__remove_item', 'mcp__mod_board__peek', 'mcp__mod_board__pin'].every((n) => act.includes(n)) && asked.includes('mcp__crm__remove_item') && modCalls.includes('peek'), [act, asked]);
    check('an agent with a tool list of its own gets the MCP tool it names', same(offered('Clerk'), ['finish_step', 'mcp__crm__echo']) && /hi/.test(answers.at(-1)), [offered('Clerk'), answers.at(-1)]);
    await u.app.mcp.close?.();
    await u.end();
  }
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
