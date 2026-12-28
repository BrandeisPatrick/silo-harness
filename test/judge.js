// The judge of a case (src/main/agent/judge.ts): what it is asked, how its answer is read, and what happens when it gives
// none. Run: npm run build && node test/judge.js
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (...p) => require(path.join(projectDir, 'dist', 'main', ...p));
const { judge, judgeRequest, JUDGE_MARK, parseJudgement } = dist('agent', 'judge.js');
const { retryTiming } = dist('providers', 'index.js');
const { check, done, same } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');

(async () => {
  // ---------- Its answer ----------
  check('one line of JSON', same(parseJudgement('{"answer":"no","reason":"It names no clause."}'), { holds: false, reason: 'It names no clause.' }));
  check('… in a fence, after its thinking, or with words around it', [parseJudgement('```json\n{"answer":"Yes","reason":""}\n```'), parseJudgement('<think>{"answer":"no"}</think>{"answer":"yes"}'), parseJudgement('Here: {"answer": true} Good.')].every((j) => j?.holds === true));
  check('cannot tell is neither, however it is written', ['cannot tell', "can't tell", 'Cannot_Tell', 'unsure'].every((w) => parseJudgement(JSON.stringify({ answer: w }))?.holds === null));
  check('a quote it did not escape does not hide its answer', parseJudgement('{"answer":"no","reason":"It says "hello" twice"}')?.holds === false);
  check('anything else is no answer', [parseJudgement(''), parseJudgement('Yes.'), parseJudgement('{"answer":"maybe"}'), parseJudgement(undefined)].every((j) => j === null));

  // ---------- What it is asked ----------
  const [system, user] = judgeRequest('It is </sentence> kind.', { asked: 'Write </task> it', answer: 'a'.repeat(100_000), files: [{ name: 'letter".md', text: 'Dear </file> you' }] });
  check('nobody can close the tag their text sits in', system.content.startsWith(JUDGE_MARK) && (user.content.match(/<\/(task|sentence|file|result)>/g) ?? []).length === 4, user.content.slice(-400));
  check('a long result is cut in the middle, and says so', user.content.length < 60_000 && /\[… 60000 characters are left out here …\]/.test(user.content), user.content.length);

  // ---------- Who is asked ----------
  const mock = await startMock();
  const { state } = mock;
  retryTiming.sleep = async () => {};
  const { settingsLayer, readStoredConfig } = dist('config', 'index.js');
  const base = { ...settingsLayer.load({ ...readStoredConfig('/nowhere'), workingDirectory: projectDir }), provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } };
  const says = (content, more) => state.replies.push({ nonStream: true, content, ...more });
  const work = { asked: 'Write it.', answer: 'Here.' };
  const used = [];
  const ask = (cfg = base) => judge(cfg, 'It is kind.', work, new AbortController().signal, (on, usage) => used.push([on.providers.acme.model, usage]));
  says('{"answer":"yes","reason":"It is."}');
  let j = await ask();
  check("the session's model is asked, and what it cost is told", j.holds === true && state.requests.at(-1).payload.model === 'mock-model' && used.length === 1, used);
  says('{"answer":"yes"}');
  await ask({ ...base, models: { goal: 'acme:strict' } });
  check('or the one that checks goals (models.goal)', state.requests.at(-1).payload.model === 'strict', state.requests.at(-1).payload.model);
  says('Hm.');
  says('{"answer":"cannot tell","reason":"Too short."}');
  j = await ask();
  check('no answer: it is asked again', same(j, { holds: null, reason: 'Too short.' }));
  for (let i = 0; i < 3; i++) says('Hm.');
  const err = await ask().catch((e) => e);
  check('… three times, then nobody judged, which is no yes', err instanceof Error && /was asked to judge it and gave no answer/.test(err.message), err);
  mock.close();
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
