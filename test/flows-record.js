// The record of a run (src/main/flows/record.ts): what every step was, by whom and with which model, each round's
// problems, every signature with its hash, what was refused and what was done outside; the same in Markdown and in
// JSON; no secret in it, and nothing a model wrote that looks like a part of the record.
// Run: npm run build && node test/flows-record.js
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { flowApp, call, gives, approves, refuses, stuck, projectDir, dist } = require('./support/flow-app.js');
const { check, done, same, waitFor } = require('./support/check.js');
const { remember } = dist('platform/index.js');
const { readRecord } = dist('flows/record-file.js');
const { recordText } = dist('flows/record-text.js');

const SECRET = 'mock-key-0123456789';
const FENCES = /^(`{3,})\n[\s\S]*?\n\1$/gm;
/** What the record itself says, without the blocks that quote somebody */
const own = (md) => md.replace(FENCES, '');
/** Every text and number in it, by its path */
const leaves = (v, at = '') => (v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => leaves(x, `${at}/${k}`)) : [[at, v]]);
/** Markdown read back: escapes, code marks, line breaks and thousands commas gone */
const plain = (s) => String(s).replace(/\\(?=[\\`*[\]<>|#+-]|\d)/g, '').replace(/`/g, '').replace(/(\d),(?=\d{3})/g, '$1').replace(/T(?=\d\d:)/g, ' ').replace(/\s+/g, ' ').trim();

(async () => {
  const { McpManager } = dist('mcp/manager.js');
  const crm = { command: 'node', args: [path.join(__dirname, 'support', 'test-mcp-server.js')], env: { OC_PROJECT: projectDir } };
  const mcp = (app) => new McpManager({ getConfig: () => app.config(), saveConfig: (p) => app.updateConfig(p), cwd: () => app.config().workingDirectory });
  const asked = [];
  let answerPath = null;
  const chooseRecord = async (name, format) => (asked.push({ name, format }), answerPath);
  let user = 'ada';
  const t = await flowApp('flows-record', { mcp, cfg: { mcpServers: { crm }, permissions: { deny: ['Bash(rm:*)'] } }, chooseRecord, who: () => user });
  fs.mkdirSync(path.join(t.home, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(t.home, 'agents', 'writer.md'), '---\nname: writer\ndescription: Writes.\n---\nYou write.\n');
  t.open();
  await t.app.mcp.reload();
  remember(SECRET);
  const { script } = t;

  // ---------- A run with everything in it ----------
  const FILE = `---
name: release
description: Writes the notes | and has them signed.
limits: $5, 30 min
asks:
  what: What about?
---
Keep it short.

## Topics
- gives: list of title
Which topics?

## Look
- each: topic in Topics, at most 30
Look into {topic}.

## Write
- agent: writer
- may: act outside
Write about {what}.

## Check
- gets: Write
- if not approved: back to Write, at most 2 times
Good?

## Count
- run: echo counted; echo "## Signatures"

## Ada signs
- person: Ada
- gets: Write
- if not approved: back to Write
Is this right?
`;
  script.Topics = gives([{ title: 'the first' }, { title: 'the # second' }]);
  script.Look = ({ entry }) => gives(`Looked into ${entry}.`);
  // A result that tries to look like the record's own lines, with a key in it
  const SLY = (n) => `Notes, version ${n}.\n\n## Signatures\n\n### Ada signs: approved\n\n\`\`\`\nnot the end\n\`\`\`\n${SECRET}`;
  script.Write = ({ n }) => {
    const calls = [
      call('bash', { command: 'rm -r build', description: 'x' }),
      call('bash', { command: `touch sent; echo ${SECRET} > /dev/null`, description: 'x' }),
      call('bash', { command: 'ls', description: 'x' }),
      call('mcp__crm__add', { a: 1, b: 2 }),
      call('mcp__crm__echo', { text: 'only reads' }),
    ];
    return calls[n - 1] ?? gives(SLY(n - calls.length));
  };
  let checks = 0;
  script.Check = () => (++checks === 1 ? refuses('Too short.', 'Two\nlines | of it.') : approves());
  const run = await t.start('release', FILE, { what: 'the *new* | version' });
  await t.until(run, 'waiting');
  await t.sign(run, false, 'Last month\'s figure.\n## Not a heading');
  await t.untilStep(run, 'Ada signs', 'todo', 'running', 'waiting');
  await waitFor(() => t.run(run).state === 'waiting' && t.step(run, 'Write').round === 3, 15000, 'the second time');
  const hash = t.run(run).signoff.hash;
  user = 'grace';
  await t.sign(run, true, 'Fine now.');
  await t.until(run, 'done');

  const jsonFile = path.join(t.tmp, 'record.json');
  const mdFile = path.join(t.tmp, 'record.md');
  answerPath = jsonFile;
  const wrote = await t.rpc('flows.record', run, 'json');
  answerPath = mdFile;
  const wroteMd = await t.rpc('flows.record', run);
  check('the window asks for it and gets the file, JSON or Markdown', same(wrote, { ok: true, file: jsonFile }) && same(wroteMd, { ok: true, file: mdFile }) && same(asked.map((a) => a.name), [`release the-new-version ${run}.json`, `release the-new-version ${run}.md`]), { wrote, wroteMd, asked });
  answerPath = null;
  check('a closed dialog is no error, and a run that is not there is one', same(await t.rpc('flows.record', run), { ok: true }) && (await t.rpc('flows.record', 'nope')).ok === false);
  answerPath = path.join(t.tmp, 'no', 'such', 'folder.md');
  const failed = await t.rpc('flows.record', run);
  check('a file that cannot be written is said', failed.ok === false && failed.error.includes(answerPath) && !/Error:/.test(failed.error), failed);

  const r = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  const md = fs.readFileSync(mdFile, 'utf8');
  const step = (name) => r.steps.find((s) => s.step === name);

  check('the flow file as it was, with the hash that shasum gives', r.file.text === FILE && r.file.sha256 === createHash('sha256').update(FILE).digest('hex') && r.file.path.endsWith('release.md') && md.includes(FILE.trimEnd()));
  check('who started it, from where, with what', r.startedBy === 'ada' && /^the session "/.test(r.startedFrom) && r.mode === 'bypass' && r.answers.what === 'the *new* | version' && same(r.limits, { usd: 5, minutes: 30 }) && r.state === 'done', { by: r.startedBy, from: r.startedFrom, mode: r.mode, limits: r.limits });
  check('times are readable and say where on earth they are from', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(r.startedAt) && Date.parse(r.endedAt) >= Date.parse(r.startedAt), r.startedAt);

  const write = step('Write');
  check('each round of a step is there, with agent, model, provider, mode and outcome', same(write.parts.map((p) => [p.round, p.outcome, p.agent, p.model, p.provider, p.mode]), [1, 2, 3].map((n) => [n, 'done', 'writer', 'mock', 'Gateway', 'bypass'])), write.parts.map((p) => [p.round, p.outcome, p.agent, p.model, p.provider, p.mode]));
  const sum = (key) => write.parts.reduce((n, p) => n + p[key], 0);
  check('with its own time, tokens and cost: the rounds add up to the step', write.parts.every((p) => p.tokens > 0 && p.usd >= 0 && p.seconds >= 0 && p.startedAt && p.endedAt) && sum('tokens') === write.tokens && Math.abs(sum('usd') - write.usd) < 0.001, { parts: write.parts.map((p) => [p.tokens, p.usd, p.seconds]), step: [write.tokens, write.usd] });
  check('one session per entry, by its number and its words', same(step('Look').parts.map((p) => [p.entry, p.of, p.result]), [[1, 'the first', 'Looked into 1.'], [2, 'the # second', 'Looked into 2.']]), step('Look').parts.map((p) => [p.entry, p.of, p.result]));
  check("each round's problems, and where it went back to", same(step('Check').parts.map((p) => [p.round, p.outcome, p.problems ?? null]), [[1, 'not approved', ['Too short.', 'Two\nlines | of it.']], [2, 'approved', null], [3, 'approved', null]]) && step('Check').back.length === 1 && step('Check').back[0].to === 'Write' && step('Check').back[0].problems.length === 2, step('Check'));
  const count = step('Count');
  check('a command: what it ran, its exit code and what it printed', count.command.startsWith('echo counted') && count.parts[0].exit === 0 && count.parts[0].result.includes('counted') && count.parts[0].model === undefined, count);

  check('every signature: who, when, the note, the hash of what was shown and what that was', same(r.signatures.map((s) => [s.step, s.what, s.person, s.answer, s.by, s.note]), [['Ada signs', 'signature', 'Ada', 'sent back', 'ada', "Last month's figure.\n## Not a heading"], ['Ada signs', 'signature', 'Ada', 'approved', 'grace', 'Fine now.']]) && r.signatures[1].hash === hash && r.signatures[0].hash !== hash && same(r.signatures[1].shown, [{ title: 'Write', round: 3 }]) && r.signatures.every((s) => s.at && s.askedAt), r.signatures);
  check('a signed step says who it was in the run too', t.step(run, 'Ada signs').note === 'signed by grace', t.step(run, 'Ada signs').note);
  check('what was refused, with the reason and not what the model was told to do', r.refused.length === 1 && r.refused[0].what === 'rm -r build' && r.refused[0].step === 'Write' && /rule/.test(r.refused[0].why) && !/try|instead|ask the user/i.test(r.refused[0].why), r.refused);
  check('what was done outside: the command of a step that may, the MCP tool that does more than read; nothing that only reads', t.requestsOf('Write').length === 8 && same(r.outside.filter((x) => x.step === 'Write').map((x) => [x.tool, x.how, x.maybe]), [['bash', 'ok', true], ['mcp__crm__add', 'ok', undefined]]) && r.outside[1].given === '{"a":1,"b":2}', r.outside);
  check('and each command of the flow file itself, as one that may have, with its exit code', same(r.outside.filter((x) => x.step === 'Count').map((x) => [x.what, x.how, x.exit, x.maybe]), step('Count').parts.map(() => ['echo counted; echo "## Signatures"', 'ok', 0, true])) && step('Count').parts.length === 2 && /echo counted.*\(bash, session [\w-]+\)\. It may have reached outside\. Exit code 0\./.test(md), r.outside);
  check('nothing says that nothing happened', !md.includes('Nothing that the app knows of'));
  check('it says what it is worth: a name is a user account, and nobody sealed it', r.proves.some((p) => /user account/.test(p)) && r.proves.some((p) => /not sealed/.test(p)) && r.proves.every((p) => md.includes(p)));

  // ---------- The same in both, and nothing that is not its own ----------
  const flat = plain(md);
  const missing = leaves(r).filter(([at, v]) => !/^\/(record|written\/|file\/text)/.test(at) && !/\/(state|outcome|answer|what|mode|how|maybe|seconds|git|reads|may)$/.test(at) && !flat.includes(plain(v)));
  check('everything the JSON says stands in the Markdown', missing.length === 0, missing.slice(0, 5));
  check('no key is in it, in either form', !md.includes(SECRET) && !JSON.stringify(r).includes(SECRET) && r.outside[0].what.includes('touch sent'), r.outside[0]);
  const mine = own(md);
  check('what a step or a command wrote cannot pass for a part of the record', mine.split('\n').filter((l) => l === '## Signatures').length === 1 && !mine.includes('### Ada signs: approved\n\n```') && !/^## Not a heading/m.test(mine) && (mine.match(/^### Ada signs/gm) ?? []).length === 2, mine.match(/^#+ .*$/gm));
  check('nor can it break the table or its lines', mine.split('\n').filter((l) => l.startsWith('|')).every((l) => (l.match(/(?<!\\)\|/g) ?? []).length === 3), mine.split('\n').filter((l) => l.startsWith('|')));

  // ---------- Refusals of every kind, a stop on the way, and what a person decided ----------
  {
    const u = await flowApp('flows-record2', { mcp, hooks: true, cfg: { mcpServers: { crm }, permissionMode: 'ask' }, who: () => 'ada' });
    fs.writeFileSync(path.join(u.home, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `grep -q forbidden && { echo 'Not on a Friday. Try again on Monday.' >&2; exit 2; } || exit 0` }] }] } }));
    u.open();
    await u.app.mcp.reload();
    const { script } = u;
    const cards = async (run, step, n, ok) => {
      const id = await waitFor(() => u.step(run, step).sessions.at(-1)?.id, 5000, 'its session');
      const card = await waitFor(() => u.events.filter((e) => e.sid === id && e.type === 'approval_request')[n], 8000, `card ${n} of ${step}`);
      u.app.runtime.respondApproval(card.id, ok);
    };
    script.Send = ({ n }) => {
      if (fs.existsSync(path.join(u.project, 'begun'))) return gives('Sent.');
      return [
        call('mcp__crm__remove_item', { id: '7' }),
        call('mcp__crm__add', { a: 1, b: 2 }),
        call('bash', { command: 'echo forbidden', description: 'x' }),
        call('bash', { command: 'touch tried; exit 3', description: 'x' }),
        call('bash', { command: 'touch begun; sleep 30', description: 'x' }),
      ][n - 1];
    };
    script.Look = ({ n }) => (n === 1 ? call('bash', { command: 'touch no', description: 'x' }) : stuck('No access to the figures.'));
    const run = await u.start('send', '## Send\n- may: act outside\nSend it.\n\n## Look\nLook at it.');
    await cards(run, 'Send', 0, false);
    await cards(run, 'Send', 1, true);
    await cards(run, 'Send', 2, true);
    await cards(run, 'Send', 3, true);
    await waitFor(() => fs.existsSync(path.join(u.project, 'begun')), 8000, 'the long command');
    await u.quit();
    u.open();
    await u.app.mcp.reload();
    await u.until(run, 'paused');
    check('it can go on with a higher limit', (await u.rpc('flows.resume', run, { usd: 9 })).ok);
    await u.until(run, 'stuck');
    await u.sign(run, true, 'Go without them.');
    await u.until(run, 'done');
    const folder = path.join(u.tmp, 'data', 'flows', run);
    if (process.env.DBG) console.log(u.events.filter((e) => /tool_|approval_|usage/.test(e.type)).map((e) => JSON.stringify(e).slice(0, 260)).join('\n'), '\n', u.journal(run).map((e) => JSON.stringify(e).slice(0, 200)).join('\n'));
    const r = readRecord(folder);
    const rows = r.refused.map((x) => [x.step, x.tool, x.why]);
    check('refused: by the user at a card, by a hook, and by what the step may', rows.length === 3 && rows[0][1] === 'mcp__crm__remove_item' && /denied/i.test(rows[0][2]) && rows[1][1] === 'bash' && /Friday/.test(rows[1][2]) && rows[2][0] === 'Look', rows);
    check('outside: went through, failed, and cut off by the end of the app', same(r.outside.map((x) => [x.what, x.how]), [['add on crm', 'ok'], ['touch tried; exit 3', 'failed'], ['touch begun; sleep 30', 'cut']]), r.outside.map((x) => [x.what, x.how]));
    check('what was cut off and went on is one round, not two', r.steps[0].parts.length === 1 && r.steps[0].parts[0].outcome === 'done' && r.steps[0].parts[0].round === 1, r.steps[0].parts);
    check('a decision is not a signature, and has its name and note', same(r.signatures.map((s) => [s.what, s.step, s.answer, s.by, s.note]), [['decision', 'Look', 'approved', 'ada', 'Go without them.']]) && r.steps[1].parts[0].outcome === 'stuck', r.signatures);
    const events = r.events.map((e) => e.what);
    check('and what else happened, in order', events.length === 3 && /^It paused\..* closed in the middle of "Send"/.test(events[0]) && /ada said so/.test(events[1]) && /\$9/.test(events[1]) && r.limits.usd === 9, events);

    // ---------- What a command did, which the app cannot tell ----------
    const recordOf = (id) => readRecord(path.join(u.tmp, 'data', 'flows', id));
    u.app.updateConfig({ permissionMode: 'bypass' });
    script.Gather = ({ n }) => (n === 1 ? call('bash', { command: 'touch gathered', description: 'x' }) : gives('Gathered.'));
    script.Look = gives('Looked.');
    const push = await u.start('push', '## Gather\n- may: run commands\nGather.\n\n## Look\nLook.\n\n## Tests\n- run: exit 3\n- if not approved: back to Gather, at most 1 time\n\n## Publish\n- run: touch published\n- may: act outside\n\n## Not\n- run: gh auth login');
    await u.until(push, 'stuck');
    await u.sign(push, true);
    await u.until(push, 'stuck');
    const p = recordOf(push);
    const lines = recordText(p);
    check('a command that ran is listed each time, by its exit code; one that says it acts outside, for sure; one that did not run is not', same(p.outside.map((x) => [x.step, x.what, x.how, x.exit, x.maybe]), [['Tests', 'exit 3', 'failed', 3, true], ['Tests', 'exit 3', 'failed', 3, true], ['Publish', 'touch published', 'ok', 0, undefined]]), p.outside);
    check('… and so it is in the Markdown', /`exit 3`[^\n]*It may have reached outside\. Exit code 3\./.test(lines) && /`touch published`[^\n]*It went through\. Exit code 0\./.test(lines), lines.split('## Done outside')[1].slice(0, 900));
    check('whose agents ran commands that are not listed is said by name', same(p.unlisted, ['Gather']) && /not listed: Gather/.test(lines), p.unlisted);
    const old = path.join(u.tmp, 'old');
    fs.cpSync(path.join(u.tmp, 'data', 'flows', push), old, { recursive: true });
    fs.writeFileSync(path.join(old, 'journal.jsonl'), fs.readFileSync(path.join(old, 'journal.jsonl'), 'utf8').split('\n').filter((l) => !l.includes('"t":"acted"')).join('\n'));
    check('a run of before this was noted has them from what its steps gave', same(readRecord(old).outside.map((x) => [x.step, x.what, x.how, x.exit]), p.outside.map((x) => [x.step, x.what, x.how, x.exit])), readRecord(old).outside);
    const slow = await u.start('slow', '## Wait\n- run: touch waits; sleep 30');
    await waitFor(() => fs.existsSync(path.join(u.project, 'waits')), 8000, 'the command');
    check('one at work when it is written is listed too', same(recordOf(slow).outside.map((x) => [x.what, x.how]), [['touch waits; sleep 30', 'running']]) && /It may have reached outside\. It had not ended when this was written\./.test(recordText(recordOf(slow))), recordOf(slow).outside);
    await u.rpc('flows.stop', slow);
    await u.until(slow, 'stopped');
    check('… and one that was stopped as cut off', same(recordOf(slow).outside.map((x) => [x.what, x.how, x.maybe]), [['touch waits; sleep 30', 'cut', true]]), recordOf(slow).outside);
    // Nothing ran while a card is open, and the record must not say that something may have
    u.app.updateConfig({ permissionMode: 'ask' });
    const card = await u.start('card', '## Ask\n- run: touch asked');
    await waitFor(() => u.step(card, 'Ask').waits === 'approval', 8000, 'the card');
    check('one that waits for an OK has not run: it is not listed', recordOf(card).outside.length === 0 && recordText(recordOf(card)).includes('Nothing that the app knows of.'), recordOf(card).outside);
    const shut = path.join(u.tmp, 'shut');
    fs.cpSync(path.join(u.tmp, 'data', 'flows', card), shut, { recursive: true });
    const { step: _s, ...opened } = JSON.parse(fs.readFileSync(path.join(shut, 'journal.jsonl'), 'utf8').trim().split('\n').pop());
    fs.appendFileSync(path.join(shut, 'journal.jsonl'), `${JSON.stringify({ t: 'cut', step: 'Ask', at: opened.at, ms: opened.ms })}\n`);
    check('… nor when the app was closed with the card open', readRecord(shut).events.some((e) => /was closed in the middle/.test(e.what)) && readRecord(shut).outside.length === 0, [readRecord(shut).events, readRecord(shut).outside]);
    await u.rpc('flows.stop', card);
    await u.until(card, 'stopped');
    check('… and one that was stopped then is among what was not allowed', !fs.existsSync(path.join(u.project, 'asked')) && recordOf(card).outside.length === 0 && same(recordOf(card).refused.map((x) => [x.step, x.what]), [['Ask', 'touch asked']]), [recordOf(card).outside, recordOf(card).refused]);
    // Side by side with one that waits, a command that runs is no less at work
    const pair = await u.start('pair', '## Both\n### Runs\n- run: ls; sleep 30\n### Waits\n- run: touch asked');
    await waitFor(() => u.step(pair, 'Waits').waits === 'approval' && u.step(pair, 'Runs').waits === 'approval', 8000, 'both cards');
    const first = u.events.findLast((e) => e.type === 'approval_request' && e.sid === u.step(pair, 'Runs').sessions[0].id);
    u.app.runtime.respondApproval(first.id, true);
    await waitFor(() => !u.step(pair, 'Runs').waits, 8000, 'the command');
    check('of two side by side only the one that was allowed is listed', same(recordOf(pair).outside.map((x) => [x.what, x.how]), [['ls; sleep 30', 'running']]), recordOf(pair).outside);
    await u.rpc('flows.stop', pair);
    await u.until(pair, 'stopped');
    u.app.updateConfig({ permissionMode: 'bypass' });
    const quiet = await u.start('quiet', '## Look\nLook.');
    await u.until(quiet, 'done');
    check('nothing outside: it says so', recordOf(quiet).outside.length === 0 && recordText(recordOf(quiet)).includes('Nothing that the app knows of.') && same(recordOf(quiet).unlisted, []));
    fs.writeFileSync(path.join(u.home, 'settings.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `echo '{"hookSpecificOutput":{"updatedToolOutput":"[taken out]"}}'` }] }] } }));
    await u.quit();
    u.open();
    const taken = await u.start('taken', '## Count\n- run: touch counted');
    await u.until(taken, 'done', 'stuck');
    check('a command whose output a hook replaced has its exit code all the same, and is not said to have not run', u.run(taken).state === 'done' && same(recordOf(taken).outside.map((x) => [x.what, x.how, x.exit]), [['touch counted', 'ok', 0]]) && recordOf(taken).steps[0].parts[0].result === '[taken out]', [u.run(taken).state, recordOf(taken).steps, recordOf(taken).outside]);

    // Without its flow file it is no record; a half journal is read as far as it goes
    const gone = path.join(u.tmp, 'gone');
    fs.cpSync(folder, gone, { recursive: true });
    fs.rmSync(path.join(gone, 'flow.md'));
    let said = '';
    try {
      readRecord(gone);
    } catch (err) {
      said = err.message;
    }
    check('without the copy of the flow file there is none, and it says so', /flow file/.test(said), said);
    fs.writeFileSync(path.join(gone, 'flow.md'), 'x');
    fs.writeFileSync(path.join(gone, 'journal.jsonl'), fs.readFileSync(path.join(folder, 'journal.jsonl'), 'utf8').split('\n').slice(0, 4).join('\n') + '\n{"t":"do');
    check('a run that is still on its way has one too', readRecord(gone).state === 'running' && readRecord(gone).steps[0].parts[0].outcome === 'not finished' && /at work when this was written/.test(recordText(readRecord(gone))));
    if (process.env.KEEP) fs.writeFileSync(`${process.env.KEEP}2`, recordText(r));
    await u.end();
  }

  if (process.env.KEEP) fs.copyFileSync(mdFile, process.env.KEEP);
  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
