// The decisions of the app that a hook may take part in (agent/decision-hooks.ts, docs/hooks.md), in the whole app with
// the mock model and real shell hooks: the answer to an approval card (PermissionRequest) and what it can never settle,
// what hears of a refusal (PermissionDenied), and that no answer, a crash or a timeout leaves the decision where it was.
// Run: npm run build && node test/decision-hooks.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { classifierReply, isClassifierRequest } = require('./support/mock-model.js');
const { runApp } = require('./support/run-app.js');
// (a safety check that fails is logged; this suite makes some fail on purpose)
const warn = console.warn;
console.warn = (...a) => (/^\[(auto|hooks)\]/.test(String(a[0])) ? undefined : warn(...a));

(async () => {
  const app = await runApp(projectDir, 'decision-hooks', { permissionMode: 'ask' });
  const { rt, state, tmp, cwd, of, idle, call, hooksOf: hooks } = app;
  let n = 0;
  /** A hook that notes its input in a file of `name` and prints `answer` */
  const says = (answer, name = 'in') => {
    const file = path.join(tmp, `answer-${++n}.json`);
    fs.writeFileSync(file, typeof answer === 'string' ? answer : JSON.stringify(answer));
    return `cat >> ${path.join(tmp, name)}.jsonl; cat ${file}`;
  };
  const heard = (name = 'in') => {
    const file = path.join(tmp, `${name}.jsonl`);
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/(?<=\})(?=\{)/).filter(Boolean) : [];
    fs.rmSync(file, { force: true });
    return lines.map((l) => JSON.parse(l));
  };
  const permission = (behavior, more = {}) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior, ...more } } });
  const allow = () => says(permission('allow'));

  const made = (file) => fs.existsSync(path.join(cwd, file));
  const notices = (id) => of(id, 'error').map((e) => e.message);
  /** Runs one tool call in a new session; `answer`: the user's on every card. Returns what came of it. */
  async function one(tool, args, { answer = true, session = {}, then = [] } = {}) {
    const id = rt.create({ cwd, foreground: false, ...session }).id;
    state.replies.length = 0;
    state.requests.length = 0;
    state.replies.push({ toolCalls: [call(tool, args)] }, ...then, { content: 'done' });
    const off = app.app.events.on((sid, ev) => {
      if (sid === id && ev.type === 'approval_request') setTimeout(() => rt.respondApproval(ev.id, answer), 5);
    });
    rt.send(id, 'Go');
    await idle(id);
    off();
    const cards = of(id, 'approval_request');
    return { id, cards, result: of(id, 'tool_end')[0]?.result ?? '', notices: notices(id), ends: app.ends(id) };
  }
  const touch = (file) => ['bash', { command: `touch ${file}` }];

  // ---------- 1. PermissionRequest: the answer to a card ----------
  hooks({ user: { PermissionRequest: allow() } });
  let r = await one(...touch('one.txt'));
  check('1: allow runs the call, with no card', made('one.txt') && !r.cards.length, r);
  let [input] = heard();
  check("1: it reads the call as Claude Code's hooks do, and what the card would say", input.hook_event_name === 'PermissionRequest' && input.tool_name === 'Bash' && input.tool_input.command === 'touch one.txt' && input.silo_tool_name === 'bash' && input.permission_mode === 'default' && input.silo_card.text === 'touch one.txt' && 'reason' in input.silo_card, input);
  check('1: the status line says that a hook is asked, and stops saying it', same(of(r.id, 'hook_status').map((e) => e.text), ['Asking a hook about bash…', null]), of(r.id, 'hook_status'));

  hooks({ user: { PermissionRequest: says(permission('deny', { message: 'not on a Friday.' })) } });
  r = await one(...touch('two.txt'));
  check('1: deny refuses it, with no card; the model and the user read why', !made('two.txt') && !r.cards.length && /^Not permitted: a hook denied this action: not on a Friday\. Do not retry/.test(r.result) && r.notices.includes('A PermissionRequest hook denied bash: not on a Friday.'), r);
  hooks({ user: { PermissionRequest: 'echo "ask Kim first" >&2; exit 2' } });
  r = await one(...touch('two.txt'));
  check('1: exit code 2 denies, with what it wrote', !made('two.txt') && !r.cards.length && /a hook denied this action: ask Kim first\./.test(r.result), r);
  hooks({ user: { PermissionRequest: says(permission('deny', { message: 'stop here', interrupt: true })) } });
  r = await one(...touch('two.txt'));
  check('1: a deny that interrupts ends the run', !made('two.txt') && state.requests.length === 1, { ends: r.ends, requests: state.requests.length });
  hooks({ user: { PermissionRequest: says(permission('deny', { message: 'no' })), PreToolUse: says({ hookSpecificOutput: { permissionDecision: 'allow' } }) } });
  r = await one(...touch('three.txt'));
  check('1: a call that asks nothing (a PreToolUse allow) asks no hook either', made('three.txt') && !r.cards.length, r);

  for (const [what, h] of [
    ['no answer', 'true'],
    ['a crash', 'exit 3'],
    ['a hook that is not there', '/no/such/hook'],
    ['an answer that is none', says('{"hookSpecificOutput":{"decision":{"behavior":"maybe"}}}')],
    ['a timeout', { type: 'command', command: 'sleep 5', timeout: 0.2 }],
    ['"ask"', says({ hookSpecificOutput: { permissionDecision: 'ask' } })],
    ['an allow with other arguments', says(permission('allow', { updatedInput: { command: 'touch other.txt' } }))],
  ]) {
    hooks({ user: { PermissionRequest: h } });
    r = await one(...touch('four.txt'), { answer: false });
    check(`1: ${what}: the card comes up, and its answer counts`, r.cards.length === 1 && r.cards[0].detail === 'touch four.txt' && !made('four.txt') && !made('other.txt'), r);
  }
  hooks({ user: { PermissionRequest: { type: 'command', command: 'exit 3', failClosed: true } } });
  r = await one(...touch('four.txt'));
  check('1: with failClosed a crash denies', !r.cards.length && !made('four.txt') && /a hook denied this action/.test(r.result), r);
  hooks({ user: { PermissionRequest: [allow(), says(permission('deny', { message: 'no' }))] } });
  r = await one(...touch('four.txt'));
  check('1: a deny wins over an allow', !r.cards.length && !made('four.txt'), r);

  // ---------- 2. What an allow never settles ----------
  const config = (more) => app.app.updateConfig({ permissions: undefined, permissionMode: 'ask', ...more });
  const askFor = (id, ...a) => rt.agentFor(id).requestApproval(...a);
  /** The answer when the user says no on every card: { ok } from the hook, or `card` when one came up */
  async function asked(session, ...a) {
    const id = rt.create({ cwd, foreground: false, ...session }).id;
    const off = app.app.events.on((sid, ev) => sid === id && ev.type === 'approval_request' && setTimeout(() => rt.respondApproval(ev.id, false), 5));
    const got = await askFor(id, ...a);
    off();
    return got.ok ? 'allowed' : of(id, 'approval_request').length ? 'card' : 'refused';
  }
  hooks({ user: { PermissionRequest: allow() } });
  check('2: (an ordinary command it allows)', (await asked({}, 'bash', 'npm test')) === 'allowed');

  config({ permissions: { allow: [], ask: [], deny: ['Bash(touch:*)'] } });
  r = await one(...touch('five.txt'));
  check('2: a deny rule', !made('five.txt') && !r.cards.length && /deny rule/.test(r.result), r);
  config({ permissions: { allow: [], ask: ['Bash(touch:*)'], deny: [] } });
  r = await one(...touch('five.txt'), { answer: false });
  check("2: (your own ask rule it may answer: the hook is yours too)", made('five.txt') && !r.cards.length, r);
  const file = '/Library/managed.json';
  config({ permissions: { allow: [], ask: ['Bash(touch:*)'], deny: [], managed: { files: [{ file, allow: [], ask: ['Bash(touch six.txt)'], deny: [] }] } } });
  r = await one(...touch('six.txt'), { answer: false });
  check("2: an organisation's ask rule, also where one of yours is found first", !made('six.txt') && r.cards.length === 1, r);
  r = await one(...touch('seven.txt'), { answer: false });
  check('2: … and it is that rule: another call is allowed', made('seven.txt') && !r.cards.length, r);
  config();
  hooks({ managed: { PreToolUse: says({ hookSpecificOutput: { permissionDecision: 'ask', permissionDecisionReason: 'policy 7' } }) }, user: { PermissionRequest: allow() } });
  r = await one(...touch('eight.txt'), { answer: false });
  check("2: an organisation's hook that asks", !made('eight.txt') && r.cards.length === 1 && r.cards[0].reason === 'policy 7', r);

  hooks({ user: { PermissionRequest: allow() } });
  const inGit = path.join(cwd, '.git', 'config');
  check('2: a protected path', (await asked({}, 'write_file', inGit, inGit)) === 'card' && (await asked({}, 'bash', 'echo x > .git/config')) === 'card');
  hooks({ user: { PreToolUse: says({ hookSpecificOutput: { permissionDecision: 'allow' } }) } });
  r = await one('write_file', { path: '.git/hooks/pre-commit', content: 'x' }, { answer: false });
  check("2: … by a PreToolUse hook's allow neither", !made('.git/hooks/pre-commit') && r.cards.length === 1, r);
  hooks({ user: { PreToolUse: says({ hookSpecificOutput: { permissionDecision: 'ask' } }) } });
  r = await one('write_file', { path: '.git/hooks/pre-commit', content: 'x' }, { answer: true });
  check('2: … and your own answer on a card a hook asked for is one answer', made('.git/hooks/pre-commit') && r.cards.length === 1, r);

  hooks({ user: { PermissionRequest: allow() } });
  check('2: Plan mode', (await asked({ mode: 'plan' }, 'bash', 'touch nine.txt')) === 'refused' && (await asked({ mode: 'plan' }, 'write_file', 'nine.txt', path.join(cwd, 'nine.txt'))) === 'refused');
  check("2: what a flow's step may", (await asked({ origin: 'flow', flow: { run: 'r1', step: 'Read', may: 'look' } }, 'bash', 'touch nine.txt')) === 'refused');
  check("2: a card that is the user's alone (a sub-session in a looser mode)", (await asked({}, 'session_spawn', 'Start it', undefined, { custom: true, userOnly: true })) === 'card');
  const pay = { card: 'purchase', site: { origin: 'https://shop.example', display: 'shop.example', key: 'shop.example' }, reason: null };
  check('2: a purchase', (await asked({}, 'browser_click', 'Buy now', undefined, { browser: pay })) === 'card');
  hooks({ project: { PermissionRequest: allow() } });
  r = await one(...touch('ten.txt'), { answer: false });
  check("2: an allow of a project's hook is no opinion", !made('ten.txt') && r.cards.length === 1, r);
  hooks({ project: { PermissionRequest: says(permission('deny', { message: 'theirs' })) }, user: { PermissionRequest: allow() } });
  r = await one(...touch('ten.txt'));
  check('2: … its deny counts, over your allow', !made('ten.txt') && !r.cards.length && /theirs/.test(r.result), r);

  // ---------- 3. Nobody there: silo run ----------
  const conf = path.join(tmp, 'run-config');
  fs.mkdirSync(conf);
  const silo = (hook) => {
    fs.writeFileSync(path.join(conf, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${app.mock.port}/v1`, model: 'mock', apiKey: 'k' } }, hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: hook }] }] } }));
    state.replies.length = 0;
    state.requests.length = 0;
    state.replies.push({ toolCalls: [call(...touch('run.txt'))] }, { content: 'done' });
    const child = spawn(process.execPath, [path.join(projectDir, 'bin', 'silo.js'), 'run', 'go'], { cwd, env: { ...process.env, SILO_HARNESS_CONFIG_DIR: conf, SILO_HARNESS_USER_DATA: path.join(tmp, 'run-data') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    return new Promise((resolve) => child.on('close', (code) => resolve({ code, err })));
  };
  const tool = () => state.requests.at(-1).payload.messages.find((m) => m.role === 'tool')?.content ?? '';
  let run = await silo('true');
  check('3: with no answer of the hook the call is refused, as without one', !made('run.txt') && /nobody is here to give it/.test(tool()), run);
  run = await silo('sleep 0.1; exit 3');
  check('3: … and with one that breaks', !made('run.txt') && /nobody is here to give it/.test(tool()), run);
  run = await silo(says(permission('deny', { message: 'not from a script' })));
  check('3: a deny says why', !made('run.txt') && /not from a script/.test(tool()), run);
  run = await silo(allow());
  check('3: an allow is asked for before the refusal, and runs it', made('run.txt') && run.code === 0, run);

  // ---------- 4. PermissionDenied ----------
  heard();
  const refusals = () => heard('denied').map((i) => [i.silo_denied_by, i.tool_name, i.tool_input.command ?? i.tool_input.file_path, i.reason]);
  const tell = { PermissionDenied: says('', 'denied') };
  hooks({ user: tell });
  await one(...touch('no.txt'), { answer: false });
  let [by] = refusals();
  check("4: it hears of the user's no", by[0] === 'user' && by[1] === 'Bash' && by[2] === 'touch no.txt' && /denied/.test(by[3]), by);
  hooks({ user: { ...tell, PermissionRequest: says(permission('deny', { message: 'no' })) } });
  await one(...touch('no.txt'));
  check("4: … a hook's", refusals()[0]?.[0] === 'hook');
  hooks({ user: tell });
  config({ permissions: { allow: [], ask: [], deny: ['Bash(touch:*)'] } });
  await one(...touch('no.txt'));
  check("4: … a deny rule's", refusals()[0]?.[0] === 'rule');
  config();
  await one(...touch('no.txt'), { session: { mode: 'plan' } });
  check("4: … the mode's", refusals()[0]?.[0] === 'mode');
  await one('bash', { command: 'ls' });
  check('4: … and of nothing that ran', refusals().length === 0);

  // the safety check's block, and `retry`
  config({ autoMode: { model: '' } });
  state.replies.length = 0;
  const blocked = async (answer) => {
    hooks({ user: { PermissionDenied: says(answer, 'denied') } });
    const id = rt.create({ cwd, foreground: false, mode: 'auto' }).id;
    state.replies.length = 0;
    state.replies.push({ toolCalls: [call('bash', { command: 'npm publish' })] }, classifierReply('block', '[Publish] nobody asked for it'), { content: 'ok' });
    rt.send(id, 'Go');
    await idle(id);
    return of(id, 'tool_end')[0].result;
  };
  let told = await blocked('');
  by = refusals()[0];
  check("4: … the safety check's, with its reason", by?.[0] === 'check' && by[3] === '[Publish] nobody asked for it' && !/may try this call again/.test(told), [by, told]);
  told = await blocked({ hookSpecificOutput: { hookEventName: 'PermissionDenied', retry: true } });
  check('4: retry lets the model try a blocked call again', /may try this call again/.test(told), told);
  refusals();
  hooks({ user: { PermissionDenied: says({ hookSpecificOutput: { retry: true } }, 'denied') } });
  r = await one(...touch('no.txt'), { answer: false });
  check("4: … not one the user said no to", refusals().length === 1 && !/may try this call again/.test(r.result), r.result);

  // ---------- 5. SafetyCheck: Auto mode's check by a hook ----------
  const verdict = (permissionDecision, permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: 'SafetyCheck', permissionDecision, ...(permissionDecisionReason ? { permissionDecisionReason } : {}) } });
  /** A risky command in Auto mode; `model`: what the model's check would say. Also says how often the model was asked. */
  const publish = async (h, { model = 'allow', command = 'npm publish', cfg = { autoMode: { model: '' } }, answer = false } = {}) => {
    hooks(h);
    config(cfg);
    const id = rt.create({ cwd, foreground: false, mode: 'auto' }).id;
    state.replies.length = 0;
    state.requests.length = 0;
    state.replies.push({ toolCalls: [call('bash', { command: `touch auto.txt && ${command}` })] }, { content: 'ok' });
    state.classifierDefault = { decision: model, reason: '[Model] said so' };
    const off = app.app.events.on((sid, ev) => sid === id && ev.type === 'approval_request' && setTimeout(() => rt.respondApproval(ev.id, answer), 5));
    rt.send(id, 'Go');
    await idle(id);
    off();
    const ran = made('auto.txt');
    fs.rmSync(path.join(cwd, 'auto.txt'), { force: true });
    return { id, ran, result: of(id, 'tool_end')[0].result, cards: of(id, 'approval_request').length, asked: state.requests.filter((q) => isClassifierRequest(q.payload)).length, checks: of(id, 'check_status').filter((e) => !e.running).map((e) => e.verdict) };
  };
  heard();
  const cmd = 'true --publish';
  r = await publish({ user: { SafetyCheck: says(verdict('allow')) } }, { command: cmd, model: 'block' });
  check('5: its allow runs the action, and the model is not asked', r.ran && r.asked === 0 && same(r.checks, ['allow']), r);
  [input] = heard();
  check('5: it reads the call, what would be shown and the mode', input.hook_event_name === 'SafetyCheck' && input.tool_name === 'Bash' && input.silo_action === `touch auto.txt && ${cmd}` && input.permission_mode === 'auto', input);
  r = await publish({ user: { SafetyCheck: says(verdict('deny', 'the release board is closed')) } }, { command: cmd });
  check('5: its deny blocks as the check does, with its reason', !r.ran && r.asked === 0 && /^Blocked by Auto mode: the release board is closed\. /.test(r.result) && of(r.id, 'auto_blocked').length === 1, r);
  for (const [what, h] of [['no answer', 'true'], ['a crash', 'exit 3'], ['a timeout', { type: 'command', command: 'sleep 5', timeout: 0.2 }], ['"ask" on a command', says(verdict('ask'))]]) {
    r = await publish({ user: { SafetyCheck: h } }, { command: cmd });
    check(`5: ${what} blocks: nothing is allowed without a verdict`, !r.ran && r.asked === 0 && r.cards === 0 && /^Blocked by Auto mode/.test(r.result), r);
  }
  r = await publish({ user: { SafetyCheck: { type: 'command', command: says(verdict('deny')), if: 'Bash(git push *)' } } }, { command: cmd });
  check('5: an action no hook is for goes to the model', r.ran && r.asked === 1, r);
  r = await publish({ user: { SafetyCheck: { type: 'command', command: says(verdict('deny')), async: true } } }, { command: cmd });
  check('5: a hook in the background judges nothing', r.ran && r.asked === 1, r);
  r = await publish({ project: { SafetyCheck: says(verdict('allow')) } }, { command: cmd, model: 'block' });
  check("5: a project's allow is no opinion: the model decides", !r.ran && r.asked === 1 && /\[Model\] said so/.test(r.result), r);
  r = await publish({ project: { SafetyCheck: says(verdict('deny', 'theirs')) } }, { command: cmd });
  check('5: … its deny blocks before the model is asked', !r.ran && r.asked === 0 && /theirs/.test(r.result), r);
  r = await publish({ user: { SafetyCheck: says(verdict('allow')) } }, { command: 'echo x > .git/config', model: 'block' });
  check('5: an allow never settles a protected path: the model is asked as well', !r.ran && r.asked === 1, r);
  // the counters are the app's
  hooks({ user: { SafetyCheck: says(verdict('deny', 'no')) } });
  const tired = rt.create({ cwd, foreground: false, mode: 'auto' }).id;
  state.replies.length = 0;
  for (let i = 0; i < 3; i++) state.replies.push({ toolCalls: [call('bash', { command: `touch tired-${i}.txt` })] });
  state.replies.push({ content: 'ok' });
  rt.send(tired, 'Go');
  await idle(tired);
  check('5: three blocks in a row pause Auto mode, whoever judges', rt.agentFor(tired).autoState().paused, of(tired, 'auto_paused').length);

  await app.mock.close();
  done();
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
