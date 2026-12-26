// Sub-sessions and custom agents in silo run: the run waits for the sub-sessions it started and takes in what they
// report before it answers, their calls go by the same rules and are refused where the run's would be, their cost,
// their limits and their records are the run's, a stop ends all of it and --resume finds the run's own session, and
// --agent runs as a custom agent (its instructions, tools, model and a mode no looser than the run's).
// Run: npm run build && node test/silo-agents.js
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, sleep, eventually } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-silo-agents-')));
const silo = path.join(projectDir, 'bin', 'silo.js');
const config = path.join(tmp, 'config');
const data = path.join(tmp, 'data');
const cwd = path.join(tmp, 'project');
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const exists = (f) => fs.existsSync(path.join(cwd, f));
const noElectron = write(path.join(tmp, 'no-electron.js'), "const M = require('node:module'); const r = M._resolveFilename; M._resolveFilename = function (req, ...a) { if (req === 'electron') throw new Error('electron was asked for'); return r.call(this, req, ...a); };");
const env = { ...process.env, NODE_OPTIONS: `--require ${noElectron}`, SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: data, HOME: path.join(tmp, 'home') };
for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
fs.mkdirSync(env.HOME, { recursive: true });

function start(args, command = 'run') {
  const child = spawn(process.execPath, [silo, command, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { child, out: '', err: '' };
  child.stdout.on('data', (d) => (r.out += d));
  child.stderr.on('data', (d) => (r.err += d));
  // (a run that waits for ever would take the whole test with it)
  const late = setTimeout(() => child.kill('SIGKILL'), 30_000);
  r.ended = new Promise((resolve) => child.on('close', (code) => (clearTimeout(late), resolve({ code, out: r.out, err: r.err }))));
  return r;
}
const run = (args) => start(args).ended;
const json = (r) => {
  try {
    return JSON.parse(r.out);
  } catch {
    return {};
  }
};
const events = (r) => r.out.trim().split('\n').map((l) => JSON.parse(l));
let n = 0;
const call = (name, args) => ({ id: `c${++n}`, name, args });

(async () => {
  const mock = await startMock();
  const { state } = mock;
  const settings = (more = {}) =>
    write(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model', models: ['small-model', 'other-model'] } }, ...more }));
  settings();
  write(path.join(cwd, 'sum.js'), 'module.exports = (a, b) => a - b;\n');

  const requests = () => state.requests.splice(0).filter((r) => r.payload.messages).map((r) => r.payload);
  const textOf = (p) => JSON.stringify(p.messages);
  /** Only a sub-session has its brief as a message */
  const BRIEF = 'Read sum.js and say what it does.';
  const isSub = (p) => p.messages.some((m) => m.role === 'user' && JSON.stringify(m.content).includes(BRIEF));
  const results = (p) => p.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const lastUser = (p) => JSON.stringify(p.messages.filter((m) => m.role === 'user').at(-1).content);
  /** What the run's own session answers, and what a sub-session does, in turn */
  const reply = (...list) => state.replies.push(...list.map((r) => ({ ...r, when: (p) => !isSub(p) })));
  const sub = (...list) => state.replies.push(...list.map((r) => ({ ...r, when: isSub })));
  const spawns = (more = {}, content = '') => ({ content, toolCalls: [call('session_spawn', { title: 'Look at sum', prompt: BRIEF, ...more })] });
  const calls = (...toolCalls) => ({ content: '', toolCalls });
  const left = () => state.replies.splice(0).length;

  // ---------- The run waits for what it started ----------
  reply(spawns(), { content: 'I started one and wait for it.' }, { content: 'It subtracts, it says.' });
  sub(calls(call('read_file', { path: 'sum.js' })), { content: 'sum.js subtracts b from a.', delayMs: 400 });
  let r = await run(['what does sum.js do?']);
  let sent = requests();
  check('a sub-session runs, and the run ends once its report is taken in', r.code === 0 && r.out === 'It subtracts, it says.\n' && sent.length === 5 && !left(), r);
  check('… which the agent got as a message', lastUser(sent.at(-1)).includes('Look at sum') && lastUser(sent.at(-1)).includes('sum.js subtracts b from a.') && !isSub(sent.at(-1)), lastUser(sent.at(-1)));
  check('… told on the way, with what it does by its name', /begins {2}Look at sum \(mock-model, ask mode\)/.test(r.err) && r.err.includes('ok      Look at sum: read_file sum.js') && r.err.includes('ends    Look at sum') && r.err.includes('I started one and wait for it.') && !r.err.includes('subtracts b from a'), r.err);
  check('starting one is no card and no refusal, in Ask mode too', !/refused/.test(r.err), r.err);
  reply(spawns(), { content: 'Waiting.' }, { content: 'It subtracts.' });
  sub(calls(call('read_file', { path: 'sum.js' })), { content: 'Subtracts.' });
  r = await run(['--stream', 'what does sum.js do?']);
  const evs = events(r);
  const of = (type) => evs.filter((e) => e.type === type);
  const [begun, over] = of('session');
  requests();
  check('--stream: a line when a sub-session begins and ends', begun?.state === 'running' && begun.title === 'Look at sum' && begun.mode === 'ask' && begun.model === 'mock-model' && over?.state === 'ended' && over.reason === 'done' && over.session === begun.session, of('session'));
  check('… its calls carry its id, those of the run none', same(of('tool').map((e) => [e.name, e.session]), [['session_spawn', undefined], ['read_file', begun.session]]) && of('tool_end').find((e) => e.name === 'read_file').session === begun.session, of('tool'));
  check('… and only the answer is the last text', same(of('text').map((e) => [e.text, e.last]), [['Waiting.', false], ['It subtracts.', true]]), of('text'));
  const end = of('end')[0];
  check('its calls and tokens count for the run', end.modelCalls === 5 && end.toolCalls === 2 && end.tokens.output === 150, end);

  // ---------- Rules, modes and what is refused ----------
  const both = () => {
    reply(spawns(), { content: 'Waiting.' }, { content: 'Done.' });
    sub(calls(call('bash', { command: 'touch made.txt' })), { content: 'Did what I could.' });
  };
  both();
  r = await run(['--json', 'make it']);
  check('a card of a sub-session is a refusal, listed with the rule that would allow it', !exists('made.txt') && same(json(r).refused, [{ tool: 'bash', action: 'touch made.txt', by: 'nobody', allow: ['Bash(touch made.txt:*)'] }]), json(r).refused);
  requests();
  both();
  r = await run(['--json', '--allow', 'Bash(touch made.txt:*)', 'make it']);
  check('… which holds there when it is given', exists('made.txt') && json(r).refused.length === 0, json(r).refused);
  requests();
  fs.rmSync(path.join(cwd, 'made.txt'), { force: true });
  both();
  r = await run(['--json', '--mode', 'bypass', '--deny', 'Bash(touch:*)', 'make it']);
  sent = requests();
  check('--deny holds there, whatever the mode', !exists('made.txt') && results(sent.filter(isSub).at(-1)).at(-1).includes('Bash(touch:*)'), results(sent.filter(isSub).at(-1)));

  const edits = () => sub(calls(call('write_file', { path: 'new.txt', content: 'x' })), { content: 'Tried.' });
  reply(spawns({ mode: 'bypass' }), { content: 'Waiting.' }, { content: 'Done.' });
  edits();
  r = await run(['--json', 'write it']);
  sent = requests();
  const started = results(sent.find((p) => !isSub(p) && results(p).length)).at(-1);
  check('a looser mode than the run has is not given: it starts in that of the run, and the agent is told', !exists('new.txt') && started.startsWith('Started sub-session') && started.endsWith(' Its mode is Ask, that of this run: nobody is here to allow a looser one (Bypass).') && json(r).refused?.[0].action === 'write new.txt', [started, json(r).refused]);
  settings({ subagents: { mode: 'acceptEdits' } });
  reply(spawns(), { content: 'Waiting.' }, { content: 'Done.' });
  edits();
  r = await run(['--json', 'write it']);
  sent = requests();
  check('… not by your setting for sub-sessions either, of which it is told nothing', !exists('new.txt') && json(r).refused?.length === 1 && !results(sent.at(-1)).at(-1).includes('Its mode'), json(r));
  settings();
  reply(spawns(), { content: 'Waiting.' }, { content: 'Done.' });
  edits();
  r = await run(['--json', '--mode', 'acceptEdits', 'write it']);
  check('what it edits is in `changed`', exists('new.txt') && same(json(r).changed, ['new.txt']), json(r));
  requests();
  reply(spawns(), { content: 'Waiting.' }, calls(call('submit_plan', { title: 'Plan', markdown: '1. Fix sum.js.' })));
  sub({ content: 'It subtracts.' });
  r = await run(['--json', '--mode', 'plan', 'plan it']);
  sent = requests();
  check('a run that plans may start one too, which only looks', json(r).reason === 'plan' && json(r).result.includes('Fix sum.js') && !sent.find(isSub).tools.some((t) => t.function.name === 'write_file'), json(r));
  settings({ permissions: { ask: ['session_spawn'] } });
  reply(spawns(), { content: 'Did it myself.' });
  r = await run(['--json', 'x']);
  sent = requests();
  check('an ask rule for session_spawn refuses it: nobody is there to say yes', json(r).refused?.[0].tool === 'session_spawn' && results(sent.at(-1)).at(-1).includes('nobody is here to give it') && !left(), json(r).refused);
  settings();
  reply(spawns({ worktree: true }), { content: 'Did it myself.' });
  r = await run(['--json', 'x']);
  sent = requests();
  check('no git worktree in a run that only looks', results(sent.at(-1)).at(-1).includes('worktree: false') && !exists('.claude/worktrees'), results(sent.at(-1)));

  // ---------- A plan nobody decides does not hold up the run ----------
  let kid = '';
  reply(spawns({ mode: 'plan' }), { content: 'Waiting.' });
  sub(calls(call('submit_plan', { title: 'P', markdown: '1. x' })));
  state.replies.push({
    content: '',
    get toolCalls() {
      return [call('session_send', { to: kid, message: 'Go on.' })];
    },
    when: (p) => !isSub(p) && !!(kid = /Sub-session \\"Look at sum\\" \(([\w-]+)\) finished a turn: a plan waits/.exec(lastUser(p).replace(/\\\\"/g, '\\"'))?.[1] ?? ''),
  });
  reply({ content: 'It planned.' });
  r = await run(['--json', 'x']);
  sent = requests();
  check("a message held for a sub-session's plan does not keep the run waiting", r.code === 0 && json(r).result === 'It planned.' && results(sent.at(-1)).at(-1).includes('held until the user decides'), [r, results(sent.at(-1) ?? { messages: [] })]);
  left();

  // ---------- Limits ----------
  reply(spawns(), { content: 'Waiting.' }, { content: 'Never said.' });
  sub(calls(call('read_file', { path: 'sum.js' })), { content: 'Never either.' });
  r = await run(['--json', '--max-tokens', '900', 'x']);
  const unsaid = left();
  // (one more call than three when both of them ask before either answer is counted)
  check('--max-tokens counts what the sub-sessions use, and ends all of it: exit 4', r.code === 4 && json(r).reason === 'max_spend' && [900, 1200].includes(json(r).tokens.input) && unsaid >= 1, [json(r).tokens, json(r)]);
  requests();

  // What it cost: a part at the limit that asked no model has no price, and takes none away
  const prices = { 'mock-model': { input: 1, output: 1 }, 'small-model': { input: 1, output: 1 } };
  const looped = async (what, model) => {
    reply(spawns(model ? { model } : {}), { content: 'Waiting.' }, { content: 'Never said.' });
    sub(calls(call('read_file', { path: 'sum.js' })), { content: 'Never either.' });
    const x = json(await run(['--json', '--max-tokens', '900', what]));
    requests();
    left();
    return x;
  };
  settings({ prices });
  r = await looped('x');
  check('… with what all of it came to in dollars', r.reason === 'max_spend' && Math.abs(r.usd - (r.tokens.input + r.tokens.output) / 1e6) < 1e-9, r);
  settings({ prices: { 'small-model': prices['small-model'] } });
  r = await looped('x');
  check('… and none when a model that was asked has no known price', r.reason === 'max_spend' && r.tokens.input > 0 && !('usd' in r), r);
  settings();

  // ---------- A run that ends another way takes its sub-sessions with it ----------
  reply(spawns(), { status: 400, error: 'no more' }, { nonStream: true, status: 400, error: 'no more' });
  sub(calls(call('bash', { command: 'sleep 20' })));
  let at = Date.now();
  r = await run(['--json', '--allow', 'Bash(sleep:*)', 'x']);
  check('an error of the run ends it, and the sub-sessions at work', r.code === 1 && json(r).reason === 'error' && /no more/.test(json(r).error) && Date.now() - at < 12_000, [json(r), Date.now() - at]);
  requests();
  left();

  // ---------- A stop, and --resume ----------
  reply(spawns({ title: 'A long one' }), { content: 'I wait for it.' }, { content: 'Must not be asked.' });
  sub(calls(call('bash', { command: 'sleep 20' })), { content: 'Must not be asked.' });
  const going = start(['--json', '--allow', 'Bash(sleep:*)', 'do it']);
  await eventually(() => state.requests.filter((x) => x.payload.messages).length >= 3);
  await sleep(300);
  at = Date.now();
  going.child.kill('SIGINT');
  r = await going.ended;
  const stopped = json(r);
  check('Ctrl-C while only a sub-session works ends all of it, as stopped', r.code === 130 && stopped.ok === false && stopped.reason === 'stopped' && stopped.result === '' && Date.now() - at < 12_000, [r, Date.now() - at]);
  check('… and nothing more is asked of the model', requests().length === 3 && left() === 2);
  reply({ content: 'Went on.' }, { content: 'It was stopped, I see.' });
  r = await run(['--json', '--resume', 'last', 'go on']);
  sent = requests();
  check("--resume goes on with the run's own session, not with that of a sub-session", r.code === 0 && json(r).run === stopped.run && !isSub(sent[0]) && textOf(sent[0]).includes('do it') && textOf(sent[0]).includes('go on'), textOf(sent[0]));
  check('… which hears that the sub-session was stopped', sent.length === 2 && lastUser(sent[1]).includes('A long one') && lastUser(sent[1]).includes('it was stopped') && json(r).result === 'It was stopped, I see.', sent.map(lastUser));
  reply(spawns(), { content: 'Waiting.' });
  sub(calls(call('bash', { command: 'sleep 20' })));
  r = await run(['--json', '--timeout', '3', '--allow', 'Bash(sleep:*)', 'x']);
  check('--timeout ends it too: exit 3', r.code === 3 && json(r).reason === 'timeout', json(r));
  requests();
  left();

  // ---------- With --schema and --goal ----------
  const shape = '{"type":"object","properties":{"n":{"type":"integer"}},"required":["n"]}';
  reply(spawns(), { content: 'Waiting.' }, calls(call('give_answer', { n: 2 })), { content: 'Done.' });
  sub({ content: 'There are 2.' });
  r = await run(['--json', '--schema', shape, 'count']);
  sent = requests();
  const offers = (p) => p.tools.some((t) => t.function.name === 'give_answer');
  check('--schema: the answer is asked for once the sub-sessions have reported', json(r).ok && same(json(r).answer, { n: 2 }) && !sent.some((p) => textOf(p).includes('[Sent by the app')), json(r));
  check("… and is the run's to give: a sub-session has neither the tool nor the note", sent.filter(isSub).length === 1 && !offers(sent.find(isSub)) && !textOf(sent.find(isSub)).includes("this run's answer") && sent.filter((p) => !isSub(p)).every(offers), sent.map(offers));
  reply(spawns(), { content: 'Waiting.' }, { content: 'All read.' });
  sub({ content: 'Read.', delayMs: 300 });
  state.replies.push({ nonStream: true, content: JSON.stringify({ decision: 'met', reason: 'It was read.' }) });
  r = await run(['--json', '--goal', 'sum.js was read', 'read it']);
  check('--goal: checked once they have reported', json(r).ok && json(r).goal?.met === true && json(r).goal.checks === 1 && json(r).result === 'All read.' && !left(), json(r));
  requests();

  // ---------- The records ----------
  fs.rmSync(path.join(data, 'audit'), { recursive: true, force: true });
  fs.rmSync(path.join(data, 'usage'), { recursive: true, force: true });
  both();
  r = await run(['--json', 'make it']);
  requests();
  const lines = fs.readdirSync(path.join(data, 'audit')).flatMap((f) => fs.readFileSync(path.join(data, 'audit', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  const touch = lines.find((l) => l.event === 'tool' && l.tool === 'bash');
  const main = lines.find((l) => l.event === 'run.start').session;
  check('the audit log has the runs and calls of sub-sessions, under the same run', lines.filter((l) => l.event === 'run.start').length === 3 && lines.every((l) => l.run === json(r).run) && touch.session !== main && touch.by === 'nobody', lines);
  const usage = json(await start(['--since', '1d', '--json'], 'usage').ended);
  check('… and the usage totals their calls', JSON.stringify(usage).includes('"calls":5'), usage);

  // ---------- --agent ----------
  const agent = (name, head, text = `You are ${name}. Be brief.`, dir = path.join(cwd, '.claude', 'agents')) => write(path.join(dir, `${name}.md`), `---\nname: ${name}\ndescription: ${name} things\n${head}---\n${text}\n`);
  agent('reviewer', 'tools: Read, Grep\nmodel: small-model\n');
  reply({ content: 'Looks wrong.' });
  r = await run(['--json', '--agent', 'reviewer', 'review sum.js']);
  sent = requests();
  let j = json(r);
  const tools = sent[0].tools.map((t) => t.function.name).sort();
  check('--agent: its instructions, its tools and its model', j.ok && j.agent === 'reviewer' && j.model === 'small-model' && sent[0].model === 'small-model' && textOf(sent[0]).includes('You are reviewer. Be brief.') && !tools.some((t) => ['bash', 'edit_file', 'write_file', 'session_spawn'].includes(t)) && tools.includes('read_file'), [j, tools]);
  reply({ content: 'Still wrong.' });
  r = await run(['--json', '--resume', 'last', 'look again']);
  sent = requests();
  check('… and --resume goes on as it', json(r).agent === 'reviewer' && sent[0].model === 'small-model' && textOf(sent[0]).includes('You are reviewer.') && !sent[0].tools.some((t) => t.function.name === 'bash'), json(r));
  reply({ content: 'x' });
  r = await run(['--json', '--agent', 'reviewer', '--model', 'other-model', 'x']);
  check('--model stands over its own', json(r).model === 'other-model' && requests()[0].model === 'other-model', json(r));
  reply(calls(call('give_answer', { n: 1 })), { content: 'Done.' });
  r = await run(['--json', '--agent', 'reviewer', '--schema', shape, 'x']);
  check('with --schema it has the tool for the answer, though its file does not name it', same(json(r).answer, { n: 1 }), json(r));
  requests();

  agent('planner', 'mode: plan\n');
  agent('fixer', 'mode: acceptEdits\nisolation: worktree\n', 'You fix.', path.join(config, 'agents'));
  reply(calls(call('write_file', { path: 'b.txt', content: 'x' })), calls(call('submit_plan', { title: 'P', markdown: '1. y' })));
  r = await run(['--json', '--mode', 'acceptEdits', '--agent', 'planner', 'x']);
  check('a tighter mode in its file holds', json(r).mode === 'plan' && json(r).reason === 'plan' && !exists('b.txt'), json(r));
  requests();
  reply(calls(call('write_file', { path: 'b.txt', content: 'x' })), { content: 'Could not.' });
  r = await run(['--agent', 'fixer', 'x']);
  check('a looser one does not, and the run says how to give it', !exists('b.txt') && r.err.includes('its mode is Ask, that of the run, and not Accept edits (--mode acceptEdits)') && r.err.includes('it works in this folder'), r.err);
  requests();
  r = await run(['--agent', 'planner', '--goal', 'x', 'y']);
  check('a goal and an agent that only plans do not go together', r.code === 2 && r.err.includes('the agent "planner" is in Plan mode by its file'), r.err);
  for (const [args, says] of [
    [['--agent', 'nobody', 'x'], 'There is no agent named "nobody". Available: Explore, fixer, General, Plan, planner, reviewer.'],
    [['--agent', 'reviewer', '--resume', 'last', 'x'], '--agent is for a new run'],
    [['--agent', 'reviewer', '--flow', 'weekly'], '--agent does not go with a flow'],
  ]) {
    const kept = fs.readdirSync(path.join(data, 'runs')).length;
    r = await run(args);
    check(`${args.slice(0, 3).join(' ')}: wrong usage, and nothing is kept of it`, r.code === 2 && r.err.includes(says) && fs.readdirSync(path.join(data, 'runs')).length === kept, r.err);
  }
  reply(spawns({ agent: 'reviewer' }), { content: 'Waiting.' }, { content: 'Reviewed.' });
  sub({ content: 'Wrong sign.' });
  r = await run(['x']);
  sent = requests();
  check('a sub-session may run as one', r.out === 'Reviewed.\n' && /begins {2}Look at sum \(reviewer, small-model, ask mode\)/.test(r.err) && sent.find(isSub).model === 'small-model', r.err);
  check('the agent is told which there are', textOf(sent[0]).includes('reviewer things'), textOf(sent[0]).slice(0, 300));

  // ---------- Going on never loosens what holds ----------
  const kept = (id) => fs.readdirSync(path.join(data, 'runs', id)).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(data, 'runs', id, f), 'utf8')));
  const DEEP = 'Look one level deeper.';
  const isDeep = (p) => p.messages.some((m) => m.role === 'user' && JSON.stringify(m.content).includes(DEEP));
  state.replies.push({ content: 'It is deep down here.', when: isDeep });
  reply(spawns(), { content: 'Waiting.' }, { content: 'Done.' });
  sub(calls(call('session_spawn', { title: 'Deeper', prompt: DEEP })), { content: 'Waiting too.' }, { content: 'It said so.' });
  r = await run(['--json', '--mode', 'bypass', 'look deep']);
  j = json(r);
  const modes = () => kept(j.run).filter((s) => s.parentId).map((s) => [s.title, s.mode]).sort();
  check('a run in Bypass starts sub-sessions in it, at each depth', same(modes(), [['Deeper', 'bypass'], ['Look at sum', 'bypass']]), modes());
  requests();
  left();
  const child = kept(j.run).find((s) => s.title === 'Look at sum').id;
  reply(calls(call('session_send', { to: child, message: 'Now make made.txt.' })), { content: 'I asked it.' }, { content: 'It could not.' });
  sub(calls(call('bash', { command: 'touch made.txt' })), { content: 'Refused.' });
  r = await run(['--json', '--mode', 'ask', '--resume', j.run, 'go on']);
  check('resumed in Ask, a sub-session of before works in no more than that, at each depth', !exists('made.txt') && same(json(r).refused?.map((x) => x.action), ['touch made.txt']) && same(modes(), [['Deeper', 'ask'], ['Look at sum', 'ask']]), [json(r), modes()]);
  requests();
  left();
  fs.rmSync(path.join(cwd, 'made.txt'), { force: true });
  r = await (reply({ content: 'ok' }), run(['--json', '--mode', 'bypass', '--resume', j.run, 'go on']));
  check('… and resumed in Bypass again they stay as tight as they were', same(modes(), [['Deeper', 'ask'], ['Look at sum', 'ask']]), modes());
  requests();
  for (const [what, change] of [['is gone', (f) => fs.rmSync(f)], ['has another name', (f) => write(f, '---\nname: other\ndescription: x\n---\nYou write.\n')], ['asks for more now', () => agent('reader', 'mode: bypass\n')]]) {
    const file = agent('reader', 'mode: ask\n');
    reply({ content: 'Read.' });
    j = json(await run(['--json', '--mode', 'bypass', '--agent', 'reader', 'read']));
    change(file);
    reply(calls(call('write_file', { path: 'w.txt', content: 'x' })), calls(call('bash', { command: 'touch w.txt' })), { content: 'Could not.' });
    r = await run(['--json', '--mode', 'bypass', '--resume', j.run, 'write']);
    sent = requests();
    check(`an agent whose file ${what} keeps the mode it started with`, j.mode === 'ask' && json(r).agent === 'reader' && json(r).mode === 'ask' && json(r).refused?.length === 2 && !exists('w.txt') && textOf(sent.at(-1)).includes('You are reader.'), [json(r), r.err]);
    fs.rmSync(file, { force: true });
    fs.rmSync(path.join(cwd, 'w.txt'), { force: true });
  }
  agent('reader', 'mode: acceptEdits\n');
  reply({ content: 'Read.' }, { content: 'Again.' });
  j = json(await run(['--json', '--mode', 'bypass', '--agent', 'reader', 'read']));
  agent('reader', 'mode: ask\n');
  r = await run(['--json', '--mode', 'bypass', '--resume', j.run, 'x']);
  check('one that asks for less now gets less', j.mode === 'acceptEdits' && json(r).mode === 'ask', json(r));
  requests();

  // ---------- In a worktree of its own ----------
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  write(path.join(cwd, '.gitignore'), '.claude/worktrees\n');
  git('add', '-A');
  git('commit', '-qm', 'one');
  reply(spawns({ worktree: true }), { content: 'Waiting.' }, { content: 'It is on its branch.' });
  sub(calls(call('write_file', { path: 'there.txt', content: 'x' })), { content: 'Written.' });
  r = await run(['--json', '--mode', 'acceptEdits', 'x']);
  requests();
  check('a git worktree of its own, in a run that may edit', !exists('there.txt') && git('worktree', 'list').includes('.claude/worktrees/look-at-sum') && /\.claude\/worktrees\/look-at-sum\/there\.txt$/.test(json(r).changed?.[0]), [json(r), git('worktree', 'list')]);

  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
