// The calls the app makes beside a session's own replies (providers/ask.ts, providers/purpose.ts): on Anthropic's own
// API they take the Messages path with the least thinking, a passing fault gets another try, and the setting `models`
// gives each purpose (summary, title, goal check, commit message, merge report) a model of its own, with the session's
// behind it. Which one counts, what Settings says of one that cannot be used, and what each call costs.
// Run: node test/models.js <projectDir>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { check, done, same, waitFor } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');
const P = dist('providers/index.js');
const { checkSetting, SettingsLayer } = dist('config/settings.js');

const BRIEF = '## 1. Request and intent\nRead the notes and remember the code word (falcon).\n\n## 8. Next step\nNothing.';

(async () => {
  const cheap = { type: 'openai-compatible', label: 'Cheap', apiKey: 'test', model: 'other', contextWindow: 16000 };
  const h = await runApp(projectDir, 'models', { providers: { cheap: { ...cheap, baseURL: 'http://127.0.0.1:1/v1' } } });
  const { app, rt, state, mock, cwd, idle, of } = h;
  const url = `http://127.0.0.1:${mock.port}`;
  const providers = { cheap: { ...cheap, baseURL: `${url}/v1` }, claude: { type: 'anthropic', apiKey: 'sk-test', model: 'claude-opus-5-5', baseURL: url } };
  app.updateConfig({ providers });
  const waits = [];
  P.retryTiming.sleep = async (ms) => void waits.push(ms);
  const base = app.config();
  const signal = new AbortController().signal;
  /** What was asked for beside the replies: the provider's route and the model */
  const asked = () => state.requests.filter((r) => r.payload.model && !r.payload.stream).map((r) => r.payload.model);
  const reset = () => ((state.requests.length = state.replies.length = waits.length = h.events.length = 0));
  const system = (p) => JSON.stringify(p.system ?? p.messages?.find((m) => m.role === 'system')?.content ?? '');
  const about = (mark, model) => (p) => system(p).includes(mark) && (!model || p.model === model);
  const TITLE = 'You name chat sessions';

  // ---------- 1. One request ----------
  {
    const ask = (model, o = {}) => P.askText(P.withModel(base, 'claude', model), [{ role: 'system', content: 'Be short.' }, { role: 'user', content: 'Title?' }], { maxTokens: 32, signal, ...o });
    const usages = [];
    state.replies.push({ nonStream: true, content: 'A title', usage: { input_tokens: 10, cache_read_input_tokens: 5 } });
    const text = await ask('claude-haiku-5-5', { onUsage: (u) => usages.push(u) });
    const [r] = state.requests;
    check("1: on Anthropic's own API: its Messages API, thinking off, the system text apart", text === 'A title' && r.url.startsWith('/v1/messages') && r.payload.max_tokens === 32 && same(r.payload.thinking, { type: 'disabled' }) && r.payload.system[0].text === 'Be short.' && same(r.payload.messages, [{ role: 'user', content: 'Title?' }]), r.payload);
    check('1: its usage in our terms', usages[0]?.promptTokens === 15 && usages[0].cacheReadTokens === 5 && usages[0].completionTokens === 20, usages);
    reset();
    state.replies.push({ nonStream: true, content: 'A title', thinking: 'hm' });
    const always = await ask('claude-opus-5-5');
    check('1: a model that always thinks: effort low, and room for it before the text', always === 'A title' && state.requests[0].payload.max_tokens === 4032 && state.requests[0].payload.output_config?.effort === 'low', state.requests[0].payload);
    reset();
    state.replies.push({ nonStream: true, status: 529, errorType: 'overloaded_error' }, { nonStream: true, content: 'Then' });
    check('1: a busy service gets another try', (await ask('claude-haiku-5-5')) === 'Then' && state.requests.length === 2 && waits.length === 1, waits);
    reset();
    for (let i = 0; i < 9; i++) state.replies.push({ nonStream: true, status: 500 });
    const failed = await P.askText(base, [{ role: 'user', content: 'x' }], { maxTokens: 5, signal }).catch((e) => e.message);
    check('1: three tries, then its message', state.requests.length === 3 && /after 3 tries.*mock error 500/.test(failed), failed);
    reset();
    state.replies.push({ nonStream: true, status: 400, error: 'no such field' });
    const refused = await P.askText(base, [{ role: 'user', content: 'x' }], { maxTokens: 5, signal }).catch((e) => e.message);
    check('1: a refusal gets none', state.requests.length === 1 && /no such field/.test(refused), refused);
    reset();
  }

  // ---------- 2. Which model ----------
  {
    const on = (models, purpose = 'title') => {
      const c = P.purposeConfig({ ...base, models }, purpose);
      return `${c.provider}:${P.activeModel(c)}`;
    };
    check('2: the one that is set, by provider and model', on({ title: 'cheap:tiny' }) === 'cheap:tiny' && on({ title: 'ollama:qwen3:8b' }) === 'ollama:qwen3:8b' && on({ goal: 'cheap:tiny' }) === 'portkey:mock');
    check("2: none, one of a provider that is not there or has no key: the session's", on(undefined) === 'portkey:mock' && on({ title: 'gone:x' }) === 'portkey:mock' && on({ title: 'tiny' }) === 'portkey:mock');
    const without = { ...base, providers: { ...providers, bare: { type: 'openai', model: 'x', apiKeyEnv: 'NO_SUCH_KEY_HERE' } }, models: { title: 'bare:mini', goal: 'gone:x', report: 'cheap:tiny' } };
    const problems = P.modelProblems(without);
    check('2: what is wrong is said, by its key', same(problems.map((p) => p.key), ['models.title', 'models.goal']) && /NO_SUCH_KEY_HERE/.test(problems[0].message) && /"gone:x"/.test(problems[1].message) && problems.every((p) => /the session's model is used/.test(p.message)), problems);
  }

  // ---------- 3. The setting ----------
  {
    check('3: a value is "<provider>:<model>"', checkSetting('models.title', 'cheap:tiny') === null && checkSetting('models.title', 'ollama:qwen3:8b') === null && [checkSetting('models.title', 'tiny'), checkSetting('models.title', ':x'), checkSetting('models.title', 'cheap:'), checkSetting('models.title', 5)].every((m) => /<provider>:<model>/.test(m)) && checkSetting('models.chat', 'a:b') === 'unknown');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-models-'));
    const userFile = path.join(dir, 'settings.json');
    fs.mkdirSync(path.join(cwd, '.silo-harness'), { recursive: true });
    fs.writeFileSync(userFile, JSON.stringify({ models: { title: 'cheap:tiny', goal: 'gone:x', commit: 'tiny' } }));
    const theirs = path.join(cwd, '.silo-harness', 'settings.json');
    fs.writeFileSync(theirs, JSON.stringify({ models: { title: 'theirs:model' } }));
    const { contentHash, trustKey } = dist('config/settings.js');
    const layer = new SettingsLayer({ userFile });
    layer.addCheck(P.modelProblems);
    const cfg = layer.load({ ...base, settingsTrusted: { [trustKey(cwd)]: contentHash(fs.readFileSync(theirs, 'utf8')) } });
    const lines = (scope, now = cfg) => layer.info(now).files.find((f) => f.scope === scope).invalid;
    check("3: a project's file may not say where the conversation goes", cfg.models.title === 'cheap:tiny' && /set it in your own settings\.json/.test(lines('project').find((l) => l.key === 'models')?.message), lines('project'));
    check('3: Settings says which cannot be used', same(lines('user').map((l) => l.key), ['models.commit', 'models.goal']), lines('user'));
    check('3: … and no longer, once the provider is there', same(lines('user', { ...cfg, providers: { ...providers, gone: providers.cheap } }).map((l) => l.key), ['models.commit']));
    fs.rmSync(path.join(cwd, '.silo-harness'), { recursive: true });
    fs.rmSync(dir, { recursive: true });
  }

  // ---------- 4. Titles, commit messages, merge reports ----------
  app.updateConfig({ models: { title: 'cheap:titles', commit: 'cheap:commits', report: 'cheap:reports', goal: 'cheap:goals', compaction: 'cheap:briefs' }, autoTitles: true });
  reset();
  {
    const id = rt.create({ cwd }).id;
    state.replies.push({ content: 'Hello.' }, { nonStream: true, content: 'Greeting', when: about(TITLE, 'titles') });
    rt.send(id, 'Say hello');
    await idle(id);
    await waitFor(() => rt.get(id).title === 'Greeting', 3000, 'the title');
    const cost = rt.get(id).cost;
    check("4: the title comes from its own model, the reply from the session's", same(asked(), ['titles']) && state.requests.filter((r) => r.payload.stream).every((r) => r.payload.model === 'mock'));
    check('4: … and its tokens count under that model', JSON.stringify(cost).includes('titles'), cost);

    reset();
    const other = rt.create({ cwd }).id;
    state.replies.push({ content: 'Hello.' }, { nonStream: true, status: 404, error: 'no such model', when: about(TITLE, 'titles') }, { nonStream: true, content: 'Greeting two', when: about(TITLE, 'mock') });
    rt.send(other, 'Say hello again');
    await idle(other);
    await waitFor(() => rt.get(other).title === 'Greeting two', 3000, 'the second title');
    check("4: one that fails: the session's model does it", same(asked(), ['titles', 'mock']), asked());

    reset();
    execFileSync('git', ['init', '-q'], { cwd });
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'one\n');
    rt.setForeground(id);
    dist('app/commit.js').setupCommit(app);
    const { root } = await app.invokeRpc('commit.info', [id]);
    state.replies.push({ nonStream: true, content: 'Add a', when: about('You write git commit messages', 'commits') });
    const suggestion = await app.invokeRpc('commit.suggest', [id, ['a.txt'], root]);
    check('4: a commit message comes from its own', suggestion === 'Add a' && same(asked(), ['commits']), [suggestion, asked()]);

    reset();
    const { writeMergeReport } = dist('subagents/summary.js');
    const used = [];
    state.replies.push({ nonStream: true, content: '## Asked\nIt', when: about('You write the merge report', 'reports') });
    const report = await writeMergeReport(app.config(), 'Sub', 'sub-session', [{ role: 'user', content: 'do it' }, { role: 'assistant', content: 'did it' }], (_u, on) => used.push(P.activeModel(on)));
    check('4: a merge report comes from its own', report === '## Asked\nIt' && same(asked(), ['reports']) && same(used, ['reports']), [report, asked(), used]);
    const stop = new AbortController();
    stop.abort();
    reset();
    const stopped = await writeMergeReport(app.config(), 'Sub', 'sub-session', [{ role: 'user', content: 'do it' }], undefined, stop.signal).catch(() => 'stopped');
    check('4: a Stop is no failure: nobody else is asked', stopped === 'stopped' && !asked().includes('mock'), asked());
  }
  app.updateConfig({ autoTitles: false });

  // ---------- 5. A goal's check ----------
  {
    const { newGoal } = dist('agent/goal.js');
    const run = async (replies) => {
      reset();
      const id = rt.create({ cwd }).id;
      state.replies.push({ content: 'Done.' }, ...replies);
      rt.get(id).goal = newGoal('it works');
      rt.send(id, 'Go', [], { origin: 'goal' });
      await idle(id);
      return rt.get(id).goal;
    };
    const verdict = (model) => ({ nonStream: true, content: '{"decision":"met","reason":"ok"}', when: (p) => p.model === model });
    let goal = await run([verdict('goals')]);
    check('5: a goal is checked by its own model', goal.state === 'met' && same(asked(), ['goals']), [goal, asked()]);
    goal = await run([{ nonStream: true, status: 404, error: 'not here', when: (p) => p.model === 'goals' }, verdict('mock')]);
    check("5: one that is not to be had: the session's, at once", goal.state === 'met' && same(asked(), ['goals', 'mock']) && !waits.length, [goal, asked()]);
  }

  // ---------- 6. Summaries ----------
  {
    const talk = async () => {
      const id = rt.create({ cwd }).id;
      for (let i = 0; i < 3; i++) {
        state.replies.push({ content: `Answer ${i}. ${'word '.repeat(300)}` });
        rt.send(id, `Question ${i}`);
        await idle(id);
      }
      reset();
      return id;
    };
    const compact = (id) => rt.agentFor(id).compactNow();
    state.summary = BRIEF;
    let id = await talk();
    await compact(id);
    check('6: a summary comes from its own model', same(asked(), ['briefs']) && rt.get(id).compactions?.length === 1 && JSON.stringify(rt.get(id).cost).includes('briefs'), [asked(), rt.get(id).compactions?.length]);

    id = await talk();
    for (let i = 0; i < 9; i++) state.replies.push({ nonStream: true, status: 503, when: (p) => p.model === 'briefs' });
    await compact(id);
    const notices = of(id, 'error').filter((e) => e.kind === 'notice').map((e) => e.message);
    check("6: it fails twice: the session's own model writes it, and you are told", same(asked(), ['briefs', 'briefs', 'mock']) && rt.get(id).compactions?.at(-1)?.stage === 'summary' && /^Your model for summaries, Cheap · briefs, failed: .* The session's own model writes this one\.$/.test(notices.at(-1)), [asked(), notices]);

    id = await talk();
    state.replies.push({ nonStream: true, content: 'no', when: (p) => p.model === 'briefs' });
    await compact(id);
    check('6: so is a summary that is none', same(asked(), ['briefs', 'mock']) && rt.get(id).compactions?.at(-1)?.stage === 'summary', asked());
  }
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
