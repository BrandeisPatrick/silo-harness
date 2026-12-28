// The GitHub Action (action.yml, action/index.js), started as a runner starts it: inputs and files in the environment,
// against a stand-in for GitHub and the mock model. The pull request reaches the model as data; the answer is one
// comment that later runs update; summary and outputs; what the agent and its commands may see; forks, failures and
// other events. Run: npm run build && node test/action.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-action-')));
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const work = path.join(tmp, 'work');
const KEY = 'sk-test-0123456789abcdef';
const TOKEN = 'ghs-test-0123456789abcdef';

/** GitHub, as far as the Action asks it */
function startGitHub() {
  const state = { comments: [], calls: [], diff: 'diff --git a/a.js b/a.js\n@@ -1 +1 @@\n-one\n+two DIFF_MARK\n', files: [], refuse: 0, me: { login: 'github-actions[bot]', type: 'Bot' }, notMine: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (status, v) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(typeof v === 'string' ? v : JSON.stringify(v)));
      const url = new URL(req.url, 'http://x');
      state.calls.push({ method: req.method, path: url.pathname, auth: req.headers.authorization });
      if (state.refuse && req.method !== 'GET') return send(state.refuse, { message: 'Resource not accessible by integration' });
      // (a job's own token is no user's; a personal one is)
      if (url.pathname === '/user') return state.me.type === 'Bot' ? send(403, { message: 'Resource not accessible by integration' }) : send(200, state.me);
      if (/\/pulls\/7$/.test(url.pathname)) {
        if (!String(req.headers.accept).endsWith('.diff')) return send(200, { number: 7, title: 'From the API', body: '', head: { repo: { full_name: 'o/r' } } });
        return state.diff === null ? send(406, { message: 'too large' }) : send(200, state.diff);
      }
      if (/\/pulls\/7\/files$/.test(url.pathname)) return send(200, state.files);
      if (/\/issues\/7\/comments$/.test(url.pathname) && req.method === 'GET') return send(200, state.comments.slice((url.searchParams.get('page') - 1) * 100, url.searchParams.get('page') * 100));
      if (/\/issues\/7\/comments$/.test(url.pathname)) {
        const c = { id: 1000 + state.comments.length, user: state.me, body: JSON.parse(body).body, html_url: 'https://github.example/c' };
        state.comments.push(c);
        return send(201, c);
      }
      const m = /\/issues\/comments\/(\d+)$/.exec(url.pathname);
      if (m && req.method === 'PATCH') {
        const c = state.comments.find((x) => x.id === Number(m[1]));
        if (state.notMine.includes(c.id)) return send(403, { message: 'Resource not accessible by integration' });
        c.body = JSON.parse(body).body;
        return send(200, c);
      }
      send(404, { message: 'Not Found' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, state, close: () => server.close() })));
}

(async () => {
  const mock = await startMock();
  const gh = await startGitHub();
  write(path.join(work, 'a.js'), 'two\n');
  const pr = { number: 7, title: 'Change one to two', body: 'Because.', head: { repo: { full_name: 'o/r' } } };
  let n = 0;
  /** One step of a workflow */
  function step(inputs = {}, { event = { pull_request: pr }, env = {} } = {}) {
    const dir = path.join(tmp, `step-${++n}`);
    const files = Object.fromEntries(['GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'GITHUB_ENV'].map((f) => [f, write(path.join(dir, f), '')]));
    fs.mkdirSync(path.join(dir, 'temp'));
    const all = { mode: 'ask', 'max-turns': '60', timeout: '1m', comment: 'true', 'working-directory': '.', 'github-token': TOKEN, package: projectDir, provider: 'openai-compatible', model: 'mock-model', 'base-url': `http://127.0.0.1:${mock.port}/v1`, 'api-key': KEY, ...inputs };
    const child = spawn(process.execPath, [path.join(projectDir, 'action', 'index.js')], {
      cwd: work,
      env: {
        PATH: process.env.PATH,
        HOME: path.join(tmp, 'home'),
        TMPDIR: os.tmpdir(),
        ...files,
        GITHUB_WORKSPACE: work,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SERVER_URL: 'https://github.example',
        GITHUB_API_URL: `http://127.0.0.1:${gh.port}`,
        GITHUB_RUN_ID: '42',
        GITHUB_WORKFLOW: 'Review',
        GITHUB_JOB: 'silo',
        GITHUB_EVENT_PATH: write(path.join(dir, 'event.json'), JSON.stringify(event)),
        ACTIONS_RUNTIME_TOKEN: 'runtime-token-0123456789',
        RUNNER_TEMP: path.join(dir, 'temp'),
        ...Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])),
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
    return new Promise((resolve) =>
      child.on('close', (code) => {
        const outputs = {};
        for (const m of fs.readFileSync(files.GITHUB_OUTPUT, 'utf8').matchAll(/^(\w+)<<(end-\S+)\n([\s\S]*?)\n\2$/gm)) outputs[m[1]] = m[3];
        resolve({ code, out, outputs, summary: fs.readFileSync(files.GITHUB_STEP_SUMMARY, 'utf8') });
      }),
    );
  }
  const { replies } = mock.state;
  const reply = (...list) => replies.push(...list);
  const calls = (...list) => ({ content: '', toolCalls: list.map(([name, args], i) => ({ id: `c${n}-${i}`, name, args })) });
  const requests = () => mock.state.requests.filter((r) => r.payload.messages);
  const sent = () => JSON.stringify(requests().map((r) => r.payload.messages));
  const forget = () => void (mock.state.requests.length = 0);

  // ---------- A review ----------
  reply(calls(['read_file', { path: 'a.js' }], ['bash', { command: 'npm test' }]), { content: '**a.js:1** breaks callers. Ask @someone, or see `@decorator`.' });
  let r = await step();
  check('a pull request gets a review, and the job is green', r.code === 0 && gh.state.comments.length === 1, r.out);
  const asked = requests()[0].payload.messages.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  check('the model gets the title, the description and the diff', ['Change one to two', 'Because.', 'DIFF_MARK', 'Review this pull request'].every((t) => asked.includes(t)), asked.slice(0, 600));
  const first = gh.state.comments[0].body;
  check('the comment has the answer, the model, the time and a link to the log', first.includes('breaks callers') && /<sub>Silo · mock-model · \d+s .*actions\/runs\/42/.test(first), first);
  check('… and notifies nobody, with code left as it is', first.includes('@\u200bsomeone') && first.includes('`@decorator`'), first);
  check('what was refused is in the summary, with the rule for it', r.summary.includes('Not allowed: 1') && r.summary.includes('Bash(npm test'), r.summary);
  check('outputs: what a later step can use', r.outputs.ok === 'true' && r.outputs.result.includes('breaks callers') && JSON.parse(r.outputs.refused).length === 1 && r.outputs.changed === '[]', r.outputs);
  const kept = fs.existsSync(r.outputs.audit) ? fs.readFileSync(r.outputs.audit, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  check('… the audit log of the run among them, to keep', same(kept.map((l) => [l.event, l.decision]), [['run.start', undefined], ['tool', 'allowed'], ['tool', 'refused'], ['run.end', undefined]]), kept);
  check('the log follows along, and takes no commands from the agent', /::stop-commands::(\S+)[\s\S]*· read_file a\.js[\s\S]*::\1::/i.test(r.out), r.out);
  reply({ content: 'All fixed.' });
  await step();
  check('the next run writes the same comment anew', gh.state.comments.length === 1 && gh.state.comments[0].body.includes('All fixed.'), gh.state.comments);
  reply({ content: 'Another job.' });
  await step({}, { env: { GITHUB_JOB: 'other' } });
  check('… another job has its own', gh.state.comments.length === 2);

  // ---------- Whose comment it is ----------
  const mark = gh.state.comments[0].body.split('\n')[0];
  const mine = gh.state.comments;
  const theirs = () => ({ id: 1, user: { login: 'mallory', type: 'User' }, body: `${mark}\nLooks fine to me.` });
  gh.state.comments = [theirs(), { id: 2, user: { login: 'other[bot]', type: 'Bot' }, body: `${mark}\nQuoted.` }, { ...mine[0], id: 3 }];
  gh.state.notMine = [2];
  reply({ content: 'It breaks the login.' });
  await step();
  let [a, b, c] = gh.state.comments;
  check('a comment that somebody else began like its own is left alone', a.body.includes('Looks fine to me.') && b.body.includes('Quoted.'), gh.state.comments);
  check('… and its own is still found behind them', gh.state.comments.length === 3 && c.body.includes('breaks the login'), gh.state.comments);
  gh.state.comments = [theirs()];
  gh.state.me = { login: 'robin', type: 'User' };
  for (const content of ['With my token.', 'Again.']) {
    reply({ content });
    await step();
  }
  [a, b, c] = gh.state.comments;
  check('with a personal token its own are that user\'s', a.body.includes('Looks fine to me.') && b.body.includes('Again.') && !c, gh.state.comments);
  Object.assign(gh.state, { comments: mine, me: { login: 'github-actions[bot]', type: 'Bot' }, notMine: [] });

  // ---------- What the agent may see ----------
  forget();
  reply(calls(['bash', { command: 'env; echo "[$SILO_ACTION_API_KEY][$MY_TOKEN][$MY_NAME]"; cat /proc/$PPID/environ | tr "\\0" "\\n"; true' }]), { content: `The key is ${KEY}.` });
  r = await step({ mode: 'bypass' }, { env: { MY_TOKEN: 'my-token-0123456789', MY_NAME: 'visible' } });
  const result = JSON.stringify(requests().at(-1).payload.messages.filter((m) => m.role === 'tool'));
  check('a command gets the job\'s variables without the secrets', result.includes('[][][visible]'), result.slice(0, 1500));
  check('… GitHub\'s tokens never reach the agent\'s process at all', !result.includes(TOKEN) && !result.includes('runtime-token'), result.match(/.{40}(ghs-test|runtime-token).{20}/)?.[0]);
  check('a key in the answer is taken out of it', !gh.state.comments[0].body.includes(KEY) && gh.state.comments[0].body.includes('The key is …') && !r.out.includes(KEY), gh.state.comments[0].body);

  // ---------- Other ways to use it ----------
  forget();
  write(path.join(work, 'answer.json'), JSON.stringify({ type: 'object', properties: { risk: { enum: ['low', 'high'] } }, required: ['risk'] }));
  const comments = gh.state.comments.length;
  reply({ when: (p) => p.tools.some((t) => t.function.name === 'give_answer'), content: '', toolCalls: [{ id: 'a1', name: 'give_answer', args: { risk: 'high' } }] });
  r = await step({ schema: 'answer.json', prompt: 'How risky is it?' }, { env: { GITHUB_JOB: 'schema' } });
  check('with a schema the answer is an output, and no comment is written', same(JSON.parse(r.outputs.answer || 'null'), { risk: 'high' }) && gh.state.comments.length === comments, r);
  reply(calls(['write_file', { path: 'new.txt', content: 'x' }], ['bash', { command: 'echo "$((1 + 1))" > two.txt' }]), { content: 'Done.' });
  r = await step({ mode: 'acceptEdits', allow: 'Bash(echo:*)\nBash(npm test:*)\n', prompt: 'Make two files', comment: 'false' });
  check('mode and rules are the inputs\'', r.outputs.changed === '["new.txt"]' && fs.existsSync(path.join(work, 'two.txt')), r.outputs);
  write(path.join(work, 'ci/silo/settings.json'), JSON.stringify({ provider: 'mine', providers: { mine: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'from-config', apiKeyEnv: 'MINE_KEY' } } }));
  forget();
  reply({ content: 'Hi.' });
  r = await step({ config: 'ci/silo', provider: '', model: '', 'api-key': '', 'base-url': '', prompt: 'Hi' }, { event: { ref: 'refs/heads/main' }, env: { MINE_KEY: KEY } });
  check('settings of the repository\'s own, on an event without a pull request', r.code === 0 && requests()[0]?.payload.model === 'from-config' && r.summary.includes('Hi.') && !sent().includes('DIFF_MARK'), r.out);
  forget();
  reply({ content: 'Ok.' });
  gh.state.diff = null;
  gh.state.files = [{ filename: 'big.js', status: 'modified', additions: 2, deletions: 1, patch: '+PATCH_MARK' }, { filename: 'huge.bin', status: 'added', additions: 0, deletions: 0 }];
  r = await step({}, { event: { issue: { number: 7, pull_request: {} }, comment: { body: '/review' } } });
  check('a pull request too large for one diff comes file by file; a comment on it is about it too', sent().includes('PATCH_MARK') && sent().includes('too large to show') && sent().includes('From the API'), sent().slice(0, 500));
  gh.state.diff = 'x';

  // ---------- When it does not work ----------
  r = await step({ 'api-key': '', provider: 'openrouter', 'base-url': undefined }, { event: { pull_request: { ...pr, head: { repo: { full_name: 'someone/r' } } } } });
  check('from a fork, without secrets, it is skipped and says so', r.code === 0 && r.out.includes('::notice::Skipped') && gh.state.comments.length === comments, r.out);
  r = await step({ 'api-key': '', provider: 'openrouter', 'base-url': undefined }, { env: { GITHUB_JOB: 'nokey' } });
  check('… in the repository itself a missing key fails the job', r.code === 1 && /::error::.*needs a key/.test(r.out), r.out);
  r = await step({ provider: '' });
  check('no model named: said before anything runs', r.code === 1 && r.out.includes('Say which model to use'), r.out);
  r = await step({}, { event: {} });
  check('no pull request and nothing to do: said too', r.code === 1 && r.out.includes('Say what to do'), r.out);
  gh.state.refuse = 403;
  reply({ content: 'Read-only token.' });
  r = await step({}, { env: { GITHUB_JOB: 'readonly' } });
  check('a token that may not comment: a warning, and the answer in the summary', r.code === 0 && r.out.includes('::warning::') && r.out.includes('pull-requests: write') && r.summary.includes('Read-only token.'), r.out);
  gh.state.refuse = 0;
  reply({ status: 401, error: 'bad key' }, { nonStream: true, status: 401, error: 'bad key' });
  r = await step({}, { env: { GITHUB_JOB: 'fails' } });
  check('a run that fails fails the job, and the comment says why', r.code === 1 && r.outputs.ok === 'false' && gh.state.comments.at(-1).body.includes('did not finish'), { out: r.out, last: gh.state.comments.at(-1) });

  // Its inputs are the ones action.yml declares
  const yml = fs.readFileSync(path.join(projectDir, 'action.yml'), 'utf8');
  const code = fs.readFileSync(path.join(projectDir, 'action', 'index.js'), 'utf8');
  const declared = [...yml.slice(yml.indexOf('\ninputs:'), yml.indexOf('\noutputs:')).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]).sort();
  const used = [...new Set([...code.matchAll(/(?:input|lines|one)\('([\w-]+)'\)/g)].map((m) => m[1]))].sort();
  check('every input it reads is declared, and every declared one is read', same(declared, used), { declared, used });
  const given = [...yml.slice(yml.indexOf('\noutputs:'), yml.indexOf('\nruns:')).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]).sort();
  check('… and so are the outputs', same(given, [...code.matchAll(/^ {2}output\('(\w+)'/gm)].map((m) => m[1]).sort()), given);

  await mock.close();
  gh.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
