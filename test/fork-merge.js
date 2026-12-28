// What a merge reads of a fork, headless with the real App: everything the fork did since it split off, also when it
// compacted or was rewound in between, and nothing it was seeded with. The same after a restart, for a fork stored before
// its compactions said how much of them was the source's, and for one whose file is lost and is rebuilt from the log.
// Run: node test/fork-merge.js <projectDir>
const fs = require('node:fs');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');

(async () => {
  const r = await runApp(projectDir, 'fork-merge');
  const { app, rt, state, idle } = r;
  const { setupSubagents } = r.dist('subagents/setup.js');
  const { rewindSession, SessionStore } = r.dist('sessions/index.js');
  const { createHistory } = r.dist('history/service.js');
  const history = createHistory(app);
  const svc = setupSubagents(app, { retryMs: 50 });

  const turn = async (S, text, answer) => {
    state.replies.push({ content: answer });
    rt.send(S, text);
    await idle(S);
  };
  const compact = async (S, brief) => {
    state.summary = `## Goal\n${brief}: what was asked, what was decided and what is left to do.`;
    const res = await rt.agentFor(S).compactNow();
    if (!res.ok) throw new Error(`no compaction: ${res.error}`);
  };
  const LONG = ' x'.repeat(4000);
  /** Merges the fork and gives the transcript the summary was made from */
  const merged = async (into, S) => {
    const before = state.requests.length;
    state.summary = 'MERGED';
    const res = await svc.mergeFull(into, S);
    const text = state.requests.slice(before).flatMap((q) => q.payload.messages ?? []).map((m) => String(m.content)).join('\n').split('Transcript:')[1] ?? '';
    return { ok: res.ok, error: res.error, text, has: (...words) => words.filter((w) => text.includes(w)) };
  };
  const work = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `WORK-${from + i}.`);

  // The source has a compaction of its own before the split
  const A = rt.create({ foreground: false }).id;
  for (let i = 1; i <= 4; i++) await turn(A, `main question ${i}`, `MAIN-${i}.${LONG}`);
  await compact(A, 'BRIEF-OF-MAIN');
  for (let i = 5; i <= 8; i++) await turn(A, `main question ${i}`, `MAIN-${i}.`);
  const main = Array.from({ length: 8 }, (_, i) => `MAIN-${i + 1}.`);

  // ---- 1: the fork compacts and goes on until it is longer than its seed ----
  const F = app.store.fork(A).id;
  const seed = rt.get(F).seedLength;
  for (const w of work(1, 2)) await turn(F, `do ${w}`, `${w}${LONG}`);
  await compact(F, 'BRIEF-OF-FORK');
  check('1: the compaction took in the seed', rt.get(F).messages.length < seed && rt.get(F).seedLength === 0, [seed, rt.get(F).seedLength]);
  for (const w of work(3, 9)) await turn(F, `do ${w}`, w);
  check('1: the fork is longer than its seed again', rt.get(F).messages.length > seed);

  // Read before the merge marks it: the file, the same file as 0.23 wrote it, and the log alone
  app.store.save(rt.get(F), false);
  const file = path.join(r.tmp, 'sessions', `${F}.json`);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  const log = fs.readFileSync(history.log.file(F), 'utf8');

  const one = await merged(A, F);
  check('1: the merge reads all the fork did', one.ok && same(one.has(...work(1, 9)), work(1, 9)), [one.error, one.has(...work(1, 9))]);
  check('1: … and its brief', one.has('BRIEF-OF-FORK').length === 1);
  check('1: … and nothing from before the split', !one.has(...main).length && !one.has('BRIEF-OF-MAIN').length, one.has(...main, 'BRIEF-OF-MAIN'));

  // ---- 2: rewound to before the split, then further than the split again ----
  const G = app.store.fork(A).id;
  await turn(G, 'do WORK-1.', 'WORK-1.');
  await rewindSession(rt.get(G), r.cwd, rt.get(G).turns.length - 3, app.store);
  const cut = rt.get(G).messages.length;
  check('2: the rewind went behind the split', cut < seed && rt.get(G).seedLength === cut, [seed, cut, rt.get(G).seedLength]);
  for (const w of work(2, 7)) await turn(G, `do ${w}`, w);
  const two = await merged(A, G);
  check('2: the merge reads all that came after the rewind', two.ok && same(two.has(...work(1, 7)), work(2, 7)) && !two.has(...main).length, [two.error, two.has(...work(1, 7), ...main)]);

  // ---- 3: a compaction that folds only a part of the seed ----
  const { foldSeed, ownMessages } = r.dist('sessions/split.js');
  const m = (n) => ({ role: 'assistant', content: `m${n}` });
  const own = (s) => ownMessages(s).map((x) => x.content).join(' ');
  const part = { seedLength: 4, messages: [m('brief'), m(3), m(4), m(5), m(6)] };
  part.compactions = [{ folded: [m(1), m(2)], seeded: foldSeed(part, 2) }];
  check('3: the brief stands for the source, the rest of the seed stays the source\'s', part.seedLength === 3 && own(part) === 'm5 m6', [part.seedLength, own(part)]);
  const all = { seedLength: 4 };
  check('3: folding exactly the seed, too', foldSeed(all, 4) === 4 && all.seedLength === 1);
  check('3: no fork: everything is its own', foldSeed({}, 3) === undefined && own({ messages: [m(3)], compactions: [{ folded: [m(1), m(2)] }] }) === 'm1 m2 m3');

  // ---- 4: a fork as 0.23 stored it: the seed as long as at the split, and no word of it in the compactions ----
  const dir = path.join(r.tmp, 'old');
  fs.mkdirSync(dir);
  const old = structuredClone(stored);
  old.seedLength = seed;
  for (const c of old.compactions) delete c.seeded;
  fs.writeFileSync(path.join(dir, `${F}.json`), JSON.stringify(old));
  const back = new SessionStore(dir).get(F);
  check('4: read again, it knows what is its own', back.seedLength === 0 && same(ownMessages(back), ownMessages(stored)) && ownMessages(back).length > 18, [back.seedLength, ownMessages(back).length]);
  check('4: a fork of it has nothing of its own yet', ownMessages(new SessionStore(dir).fork(F)).length === 0);

  // ---- 5: the file is lost, the log rebuilds it ----
  const { createApp } = r.dist('app/app.js');
  const ud = path.join(r.tmp, 'lost');
  fs.mkdirSync(path.join(ud, 'history'), { recursive: true });
  fs.writeFileSync(path.join(ud, 'history', `${F}.jsonl`), log);
  const cfg = app.config();
  const app2 = createApp({ userData: ud, appRoot: projectDir, loadConfig: () => cfg, saveConfig: () => undefined });
  createHistory(app2);
  const built = app2.store.get(F);
  check('5: rebuilt with the number the compaction left', built && built.seedLength === 0 && built.messages.length === stored.messages.length, built && [built.seedLength, built.messages.length]);

  r.mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
