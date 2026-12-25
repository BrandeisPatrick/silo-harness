// Flows that are held up (src/main/flows): places, limits, a copy of the project, a stop and a restart of the app in each
// state, a journal that was cut or cannot be written. A restart is a second app on the same folder.
// Run: npm run build && node test/flows-restart.js
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { flowApp, approves, call, gives, refuses, stuck } = require('./support/flow-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');
const { gate } = require('./support/mock-model.js');

(async () => {
  let clock = 0;
  const t = (await flowApp('flows-restart', { places: 2, now: () => Date.now() + clock })).open();
  const { script, state } = t;
  const sessionOf = (id, step, at = -1) => t.step(id, step).sessions.at(at)?.id;
  const states = (id) => t.run(id).steps.map((s) => s.state);
  const running = () => t.app.runtime.running().length;

  // ---------- Places ----------
  {
    const g = gate();
    let most = 0;
    script.A = script.B = script.C = script.D = () => ((most = Math.max(most, running())), gives('x', { held: g }));
    const id = await t.start('group', '## All\n\n### A\nDo.\n\n### B\nDo.\n\n### C\nDo.\n\n### D\nDo.\n\n## End\n- gets: all\nEnd.');
    script.End = gives('end');
    await waitFor(() => running() === 2, 5000, 'two at work');
    await sleep(50);
    check('a step waits for a free place, it is not refused', same(states(id), ['running', 'running', 'running', 'todo', 'todo', 'todo']) && t.run(id).state === 'running', states(id));
    g.open();
    await t.until(id, 'done');
    check('and all of them ran, two at a time', most === 2 && ['A', 'B', 'C', 'D'].every((s) => t.step(id, s).sessions.length === 1), most);
  }

  // ---------- Two runs at once ----------
  {
    script['one/Same'] = ({ text }) => gives(`one ${/for (\w+)/.exec(text)[1]}`);
    script['two/Same'] = ({ text }) => gives(`two ${/for (\w+)/.exec(text)[1]}`);
    const body = (name) => `---\nname: ${name}\ndescription: A test.\nasks:\n  who: Who?\n---\n## Same\nDo it for {who}.\n\n## Sign\n- person: you\n- gets: Same\nRight?`;
    const [a, b] = await Promise.all([t.start('one', body('one'), { who: 'ada' }), t.start('two', body('two'), { who: 'bob' })]);
    const [ra, rb] = [await t.until(a, 'waiting'), await t.until(b, 'waiting')];
    check('two runs at once keep apart', ra.signoff.shows[0].markdown === 'one ada' && rb.signoff.shows[0].markdown === 'two bob' && a !== b);
    await t.sign(a, true);
    await t.until(a, 'done');
    check('and one goes on while the other waits', t.run(b).state === 'waiting' && (await t.rpc('flows.runs')).find((r) => r.id === b).state === 'waiting');
    await t.rpc('flows.stop', b);
  }

  // ---------- Limits ----------
  {
    const g = gate();
    script.Costly = ({ n }) => (n === 1 ? call('list_directory', { path: '.' }, { usage: { prompt_tokens: 2_000_000, completion_tokens: 0 } }) : n === 2 ? call('list_directory', { path: '.' }) : gives('dear'));
    script.Next = gives('next');
    const id = await t.start('usd', '---\nname: usd\ndescription: A test.\nlimits: $1\n---\n## Costly\nDo.\n\n## Next\nDo.');
    const at = await t.until(id, 'paused');
    check('at the dollars it is paused, and no new step starts', /\$1/.test(at.reason) && !t.requestsOf('Next').length && at.spent.usd >= 2, at.reason);
    check('going on without raising it is refused, and so is too little', !(await t.rpc('flows.resume', id)).ok && !(await t.rpc('flows.resume', id, { usd: 1.5 })).ok && !(await t.rpc('flows.resume', id, { usd: -3 })).ok);
    check('raised, it goes on in the same session', (await t.rpc('flows.resume', id, { usd: 10 })).ok && (await t.until(id, 'done')) && t.step(id, 'Costly').sessions.length === 1 && t.run(id).limits.usd === 10);

    script.Tok = ({ n }) => gives(`t${n}`, { usage: { prompt_tokens: 5000, completion_tokens: 0 } });
    t.app.updateConfig({ prices: {} });
    const tok = await t.start('tok', '---\nname: tok\ndescription: A test.\nlimits: 4k tokens\n---\n## Tok\nDo.\n\n## Next\nDo.');
    const p = await t.until(tok, 'paused');
    check('tokens count where no price is known; what was handed over is kept', p.spent.usd === undefined && p.spent.tokens >= 5000 && p.steps[0].state === 'done' && p.steps[1].state === 'todo', p.spent);
    await t.rpc('flows.stop', tok);
    t.app.updateConfig({ prices: { mock: { input: 1, output: 1 } } });

    script.Slow = ({ n }) => gives('slow', n === 1 ? { held: g } : {});
    const min = await t.start('min', '---\nname: min\ndescription: A test.\nlimits: 1 min\n---\n## Ask\n- person: you\nReady?\n\n## Slow\nDo.');
    await t.until(min, 'waiting');
    clock += 3_600_000;
    await t.sign(min, true);
    await waitFor(() => running() === 1, 5000, 'Slow at work');
    check('waiting for a person does not count as minutes', t.run(min).state === 'running' && t.run(min).spent.minutes < 0.5, t.run(min).spent);
    g.open();
    await t.until(min, 'done');

    const long = gate();
    script.Long = ({ n }) => gives('long', n === 1 ? { held: long } : {});
    const short = await t.start('short', '---\nname: short\ndescription: A test.\nlimits: 0.01 min\n---\n## Long\nDo.\n\n## Next\nDo.');
    const m = await t.until(short, 'paused');
    check('at the minutes the step at work is stopped, and the run waits for a person', m.reached === 'minutes' && /0\.01 min/.test(m.reason) && (await waitFor(() => running() === 0, 2000, 'its session to end').then(() => true)) && m.steps[1].state === 'todo', m.reason);
    check('raised, the step goes on where it was', (await t.rpc('flows.resume', short, { minutes: 5 })).ok && (await t.until(short, 'done')) && t.step(short, 'Long').sessions.length === 1);

    // What the file leaves out comes from the settings
    t.app.updateConfig({ flows: { limits: { usd: 0.5, minutes: 7 } } });
    const set = await t.start('settings', '## Ask\n- person: you\nReady?');
    check('what the file leaves out comes from the settings', same(t.run(set).limits, { usd: 0.5, minutes: 7 }), t.run(set).limits);
    await t.rpc('flows.stop', set);
    t.app.updateConfig({ flows: undefined });
    const std = await t.start('settings');
    check('and without those there is a limit still', same(t.run(std).limits, { usd: 5, minutes: 60 }), t.run(std).limits);
    await t.rpc('flows.stop', std);
  }

  // ---------- The limit for each request (`limits` in settings.json): a step is one, with its reminders ----------
  {
    t.app.updateConfig({ limits: { usd: 0.05 } });
    const dear = (more) => ({ usage: { prompt_tokens: 60_000, completion_tokens: 0 }, ...more });
    script.Dear = ({ n }) => (n < 3 ? dear({ ...call('bash', { command: `echo ${n}` }) }) : gives('dear', dear()));
    const spend = await t.start('spend', '---\nname: spend\ndescription: A test.\nlimits: $9\n---\n## Dear\n- may: run commands\nDo.\n\n## Next\nDo.');
    const at = await t.until(spend, 'paused', 'stuck', 'done');
    const asked = () => t.requestsOf('Dear').length;
    check('at the limit for each request the run is paused: no reminder starts another one', at.state === 'paused' && asked() === 1 && t.step(spend, 'Dear').sessions.length === 1, [at.state, asked(), at.reason]);
    check('and it says which limit that was, not one of the flow', /^"Dear" stopped at your spending limit: this request cost \$0\.06 of \$0\.05\./.test(at.reason) && at.reached === undefined, [at.reason, at.reached]);
    check('gone on by the user, the step has that much again, in its session', (await t.rpc('flows.resume', spend)).ok && (await t.until(spend, 'paused')) && asked() === 2 && t.step(spend, 'Dear').sessions.length === 1, asked());
    await t.quit();
    t.open();
    check('and that pause holds over a restart', (await t.until(spend, 'paused')).reason === at.reason && (await sleep(60), asked() === 2), asked());
    await t.rpc('flows.stop', spend);

    script.Vague = ({ n }) => (n === 1 ? { content: 'Hm.', usage: { prompt_tokens: 30_000, completion_tokens: 0 } } : n < 4 ? dear({ ...call('bash', { command: `echo ${n}` }) }) : gives('vague'));
    const vague = await t.start('vague', '---\nname: vague\ndescription: A test.\nlimits: $9\n---\n## Vague\n- may: run commands\nDo.');
    const v = await t.until(vague, 'paused', 'stuck', 'done');
    check('a reminder goes on with the same request', v.state === 'paused' && /cost \$0\.09 of/.test(v.reason) && t.requestsOf('Vague').length === 2, [v.state, v.reason, t.requestsOf('Vague').length]);
    await t.rpc('flows.stop', vague);
    t.app.updateConfig({ limits: undefined });
  }

  // ---------- A stop in each state ----------
  {
    script.Hold = () => gives('late', { held: gate() });
    const flow = '## Hold\nDo.\n\n## Sign\n- person: you\nRight?';
    const stops = async (id, what, where) => {
      const at = Date.now();
      const r = await t.rpc('flows.stop', id);
      const run = t.run(id);
      check(`stopped ${what}: at once, and it says where`, r.ok && run.state === 'stopped' && Date.now() - at < 500 && run.reason.includes(where), run.reason);
      await waitFor(() => running() === 0, 1000, 'its session to end');
      return run;
    };
    const a = await t.start('stop', flow);
    await waitFor(() => running() === 1, 5000, 'at work');
    await stops(a, 'in the middle of a step', 'Hold');
    await sleep(80);
    check('nothing starts after it', running() === 0 && t.run(a).steps[1].state !== 'running' && t.journal(a).at(-1).t === 'stop', t.journal(a).at(-1));
    script.Hold = gives('now');
    const b = await t.start('stop');
    await t.until(b, 'waiting');
    await stops(b, 'at a signature', 'Sign');
    check('it can no longer be signed', !(await t.rpc('flows.sign', b, { step: 'Sign', hash: 'x', approve: true })).ok);
    script.Hold = stuck('No.');
    const c = await t.start('stop');
    await t.until(c, 'stuck');
    await stops(c, 'where it was stuck', 'Hold');
    script.Hold = { status: 401, error: 'no such thing' };
    const d = await t.start('stop');
    await t.until(d, 'failed');
    check('a step whose session failed says why', t.run(d).reason.includes('no such thing') || t.run(d).steps[0].note.includes('no such thing'), t.run(d));
    await stops(d, 'where it failed', 'Hold');
    script.Hold = () => gives('late', { held: gate() });
    const e = await t.start('stop');
    await waitFor(() => running() === 1, 5000, 'at work');
    t.app.runtime.stop(sessionOf(e, 'Hold'));
    const p = await t.until(e, 'paused');
    check('a step the user stops in its session pauses the run', p.reason.includes('You stopped "Hold"'), p.reason);
    await stops(e, 'while paused', 'Hold');
  }

  // ---------- Failed, then again ----------
  {
    script.Flaky = ({ n }) => (n === 1 ? { status: 401, error: 'bad day' } : gives('fine'));
    const id = await t.start('flaky', '## Flaky\nDo.');
    await t.until(id, 'failed');
    check('a failed step is done again when the user goes on', (await t.rpc('flows.resume', id)).ok && (await t.until(id, 'done')).steps[0].state === 'done');
  }

  // ---------- A restart in each state ----------
  const restart = async () => {
    await t.quit();
    const before = state.requests.length;
    await sleep(60);
    const none = state.requests.length === before;
    t.open();
    return none;
  };
  {
    script.First = gives('first result');
    script.Mid = ({ n }) => (n === 1 ? gives('never', { held: gate() }) : gives('mid result'));
    script.Out = ({ n }) => (n === 1 ? gives('never', { held: gate() }) : gives('out result'));
    const id = await t.start('restart', '## First\nDo.\n\n## Mid\n- gets: First\nDo.\n\n## Sign\n- person: you\n- gets: Mid\nRight?\n\n## Out\n- may: act outside\nDo.\n\n## Run\n- run: sh -c "sleep 1; echo ran >> ran.txt"\n\n## Last\n- gets: Mid, Out\nDo.');
    await waitFor(() => t.requestsOf('Mid').length === 1, 5000, 'Mid at work');
    const session = sessionOf(id, 'Mid');
    const quiet = await restart();
    check('quitting starts no model run', quiet);
    const at = await t.until(id, 'waiting');
    check('a step that was cut off goes on in its session; what was done is not done again', at.steps[0].sessions.length === 1 && sessionOf(id, 'Mid') === session && t.toldTo(session).length === 2 && at.signoff.shows[0].markdown === 'mid result' && t.requestsOf('First').length === 1, t.toldTo(session));
    const { hash } = at.signoff;
    await restart();
    check('a signature is a state on the disk: it waits after a restart', t.run(id).state === 'waiting' && t.run(id).signoff.hash === hash);
    check('and nobody is told twice of the same one', t.notices.filter((n) => n.body.includes('"restart"')).length === 1, t.notices);
    check('it can be signed then', (await t.sign(id, true)).ok);
    await waitFor(() => t.requestsOf('Out').length === 1, 5000, 'Out at work');
    await restart();
    const ask = await t.until(id, 'paused');
    check('a step that acts outside does not start again by itself', ask.reason.includes('"Out"') && ask.reason.includes('acts outside') && t.requestsOf('Out').length === 1, [ask.reason, t.requestsOf('Out').length]);
    await restart();
    check('a pause holds over a restart', t.run(id).state === 'paused' && t.run(id).reason === ask.reason);
    script.Last = ({ n }) => (n === 1 ? stuck('Which one?') : gives('last'));
    await t.rpc('flows.resume', id);
    await waitFor(() => t.step(id, 'Run').state === 'running' && running() === 1, 5000, 'the command at work');
    await restart();
    const cmd = await t.until(id, 'paused');
    check('nor does a command', cmd.reason.includes('runs a command') && !fs.existsSync(path.join(t.project, 'ran.txt')), cmd.reason);
    await t.rpc('flows.resume', id);
    await t.until(id, 'stuck');
    check('gone on by the user, it runs', fs.readFileSync(path.join(t.project, 'ran.txt'), 'utf8') === 'ran\n');
    await restart();
    check('stuck holds over a restart', t.run(id).state === 'stuck' && t.run(id).signoff.shows[0].markdown === 'Which one?');
    await t.sign(id, false, 'The first.');
    const over = await t.until(id, 'done');
    await restart();
    const read = t.run(id);
    check('and what is over is read the same from its journal', read.state === 'done' && same(read.steps, over.steps) && (await t.rpc('flows.runs')).some((r) => r.id === id && r.state === 'done'), [read.steps, over.steps]);
    check('a session of a step names its run then too', same((await t.rpc('flows.runs', sessionOf(id, 'Last'))).map((r) => r.id), [id]));
    check('no result was lost', t.toldTo(sessionOf(id, 'Last'))[0].includes('mid result') && t.toldTo(sessionOf(id, 'Last'))[0].includes('out result'));

    script.Boom = ({ n }) => (n === 1 ? { status: 401, error: 'bad' } : gives('ok'));
    const f = await t.start('boom', '## Boom\nDo.');
    await t.until(f, 'failed');
    const asked = t.requestsOf('Boom').length;
    await restart();
    check('failed holds over a restart, and nothing is tried again unasked', t.run(f).state === 'failed' && t.requestsOf('Boom').length === asked);
    await t.rpc('flows.resume', f);
    await t.until(f, 'done');

    // In the middle of a list, and at a card
    script.List = gives([{ id: 1 }, { id: 2 }, { id: 3 }]);
    script.Per = ({ entry, n }) => gives(`entry ${entry}`, entry === 2 && n === 1 ? { held: gate() } : {});
    const e = await t.start('entries', '## List\n- gives: list of id\nDo.\n\n## Per\n- each: item in List, at most 5\nDo {item}.\n\n## Sign\n- person: you\n- gets: Per\nOk?');
    await waitFor(() => t.step(e, 'Per').progress?.done === 2 && t.requestsOf('Per').length === 3, 5000, 'two of three done');
    await restart();
    const per = await t.until(e, 'waiting');
    check('in the middle of a list only the entry that was cut off is taken up', t.step(e, 'Per').sessions.length === 3 && t.requestsOf('Per').length === 4 && /entry 1[\s\S]*entry 2[\s\S]*entry 3/.test(per.signoff.shows[0].markdown), per.signoff);
    await t.rpc('flows.stop', e);
    t.app.updateConfig({ permissionMode: 'ask' });
    script.Card = ({ messages }) => (messages.at(-1).role === 'tool' ? gives('written') : call('write_file', { path: path.join(t.project, 'card.txt'), content: 'x' }));
    const c = await t.start('card', '## Card\n- may: change files\nDo.');
    const cards = () => t.events.filter((x) => x.type === 'approval_request' && x.sid === sessionOf(c, 'Card'));
    await waitFor(() => cards().length === 1 && t.run(c).state === 'waiting', 5000, 'the card');
    await restart();
    await waitFor(() => cards().length === 2, 5000, 'the card again');
    check('a card that was open is asked again, and nothing was done without it', !fs.existsSync(path.join(t.project, 'card.txt')) && t.run(c).state === 'waiting' && t.step(c, 'Card').waits === 'approval');
    t.app.runtime.respondApproval(cards()[1].id, true);
    await t.until(c, 'done');
    t.app.updateConfig({ permissionMode: 'bypass' });

    // Money already spent counts after it
    script.Spend = gives('x', { usage: { prompt_tokens: 3000, completion_tokens: 0 } });
    const s = await t.start('spend', '## Spend\nDo.\n\n## Sign\n- person: you\nOk?');
    const was = await t.until(s, 'waiting');
    await restart();
    check('what was spent is counted over a restart', same(t.run(s).spent, was.spent) && was.spent.tokens === 3000, [t.run(s).spent, was.spent]);

    // Killed in the middle: a session's own total is only on the disk as of its last save, the journal has every call
    script.Killed = ({ n }) => (n === 1 ? call('bash', { command: 'ls', description: 'x' }, { usage: { prompt_tokens: 3000, completion_tokens: 0 } }) : gives('x', { usage: { prompt_tokens: 100, completion_tokens: 0 }, ...(n === 2 ? { held: gate() } : {}) }));
    const k = await t.start('killed', '## Killed\nDo.');
    await waitFor(() => t.requestsOf('Killed').length === 2, 5000, 'its second call');
    await t.quit();
    await sleep(60);
    const saved = path.join(t.tmp, 'data', 'sessions', `${t.step(k, 'Killed').sessions[0].id}.json`);
    const { cost, ...kept } = JSON.parse(fs.readFileSync(saved, 'utf8'));
    fs.writeFileSync(saved, JSON.stringify(kept));
    t.open();
    const sum = await t.until(k, 'done');
    check('what a step used before the app was killed is not forgotten, by its limit neither', cost && sum.spent.tokens === 3100 && sum.steps[0].tokens === 3100, sum.spent);

    // Quit while an RPC comes
    t.app.runtime.stopAll();
    const r = await t.flows.start({ name: 'spend', cwd: t.project });
    check('nothing starts while the app closes', !r.ok && /closing/.test(r.error) && !(await t.rpc('flows.resume', s)).ok, r);
    await t.app.runQuit();

    // A journal cut in the middle of its last line
    const file = path.join(t.tmp, 'data', 'flows', s, 'journal.jsonl');
    fs.appendFileSync(file, '{"t":"signed","step":"Sign","ha');
    t.open();
    check('a journal cut in its last line is no problem', t.run(s).state === 'waiting');
    await t.sign(s, true);
    await t.until(s, 'done');
    check('and what is written after it can be read', t.run(s).state === 'done' && (await restart()) && t.run(s).state === 'done');
    fs.mkdirSync(path.join(t.tmp, 'data', 'flows', '20200101-000000-abcdef'));
    check('a folder with no journal in it is no run', (await t.rpc('flows.runs')).every((x) => x.id !== '20200101-000000-abcdef') && t.run('20200101-000000-abcdef') === null && t.run('../../x') === null);
  }

  // ---------- Cut off at any line ----------
  {
    script.Make = ({ n }) => gives(`made ${n}`);
    let judged = 0;
    script.Judge = () => (judged++ ? approves() : refuses('again'));
    script.Items = gives([{ id: 1 }, { id: 2 }]);
    script.Item = ({ entry }) => gives(`item ${entry}`);
    // (one that was cut off has its material in an earlier message)
    script.Close = ({ messages }) => gives(/made[\s\S]*item 1[\s\S]*item 2/.test(JSON.stringify(messages)) ? 'all of it' : 'something is missing');
    const id = await t.start('whole', '## Make\nDo.\n\n## Judge\n- if not approved: back to Make, at most 3 times\nGood?\n\n## Items\n- gives: list of id\nDo.\n\n## Item\n- each: it in Items, at most 5\nDo {it}.\n\n## Close\n- gets: Make, Item\nDo.');
    await t.until(id, 'done');
    const root = path.join(t.tmp, 'data', 'flows');
    const lines = fs.readFileSync(path.join(root, id, 'journal.jsonl'), 'utf8').trim().split('\n');
    await t.quit();
    const cuts = lines.slice(0, -1).map((_, i) => {
      const cut = `20300101-000000-${(0xa00000 + i).toString(16)}`;
      fs.cpSync(path.join(root, id), path.join(root, cut), { recursive: true });
      // (what was written of the next line, too)
      fs.writeFileSync(path.join(root, cut, 'journal.jsonl'), `${lines.slice(0, i + 1).join('\n').replace(id, cut)}\n${lines[i + 1].slice(0, 25)}`);
      return cut;
    });
    t.open();
    const ends = [];
    for (const cut of cuts) ends.push((await t.until(cut, 'done', 'stuck', 'failed', 'paused')).state);
    const wrong = cuts.filter((cut) => !fs.readdirSync(path.join(root, cut, 'results')).some((f) => /close/.test(f) && fs.readFileSync(path.join(root, cut, 'results', f), 'utf8').trim() === 'all of it'));
    check(`cut after any of its ${cuts.length} lines, a run goes on to the same end`, cuts.length > 15 && ends.every((e) => e === 'done') && !wrong.length, [ends, wrong.slice(0, 2).map((c) => [c, fs.readdirSync(path.join(root, c, 'results')).filter((f) => /close/.test(f)).map((f) => fs.readFileSync(path.join(root, c, 'results', f), 'utf8'))])]);
  }

  // ---------- A disk that takes nothing ----------
  {
    script.Full = gives('x');
    script.Later = gives('later');
    const id = await t.start('full', '## Sign\n- person: you\nOk?\n\n## Later\nDo.');
    await t.until(id, 'waiting');
    const real = fs.writeSync;
    const seen = console.error;
    console.error = () => {};
    fs.writeSync = (fd, ...rest) => {
      if (String(rest[0]).includes('"signed"')) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      return real(fd, ...rest);
    };
    const r = await t.sign(id, true);
    fs.writeSync = real;
    console.error = seen;
    check('what could not be written is not done: the run stands still and says so', !r.ok && t.run(id).state === 'paused' && /no space/.test(t.run(id).reason) && !t.requestsOf('Later').length, [r, t.run(id).reason]);
    check('with room again it goes on from what is on the disk', (await t.rpc('flows.resume', id)).ok && (await t.until(id, 'waiting')) && (await t.sign(id, true)).ok && (await t.until(id, 'done')));
  }

  // ---------- A copy of the project ----------
  {
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    script.Edit = ({ messages }) => (messages.at(-1).role === 'tool' ? gives('done') : call('write_file', { path: 'new.txt', content: 'new' }));
    const flow = '---\nname: copy\ndescription: A test.\ncopy: yes\n---\n## Edit\n- may: change files\nDo.\n\n## Sign\n- person: you\nOk?';
    t.flow('copy', flow);
    const no = await t.flows.start({ name: 'copy', cwd: t.project });
    check('a copy needs git: said before the start', !no.ok && /copy: yes/.test(no.error), no);
    git(t.project, 'init', '-q');
    fs.writeFileSync(path.join(t.project, 'old.txt'), 'old');
    git(t.project, 'add', 'old.txt');
    git(t.project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'one');
    const id = await t.start('copy');
    const at = await t.until(id, 'waiting');
    const { path: dir, branch } = at.worktree;
    check('the run works in a copy, and the project is left alone', fs.readFileSync(path.join(dir, 'new.txt'), 'utf8') === 'new' && !fs.existsSync(path.join(t.project, 'new.txt')) && git(dir, 'branch', '--show-current') === branch, at.worktree);
    check('the signature names what changed in it', same(at.signoff.files, ['new.txt']), at.signoff.files);
    await restart();
    await t.sign(id, true);
    await t.until(id, 'done');
    check('it is kept for the user at the end', fs.existsSync(path.join(dir, 'new.txt')));
  }

  // ---------- Plan mode ----------
  {
    t.app.updateConfig({ permissionMode: 'plan' });
    const r = await t.flows.start({ name: 'spend', cwd: t.project });
    check('nothing is started in Plan mode', !r.ok && /Plan mode/.test(r.error), r);
    t.app.updateConfig({ permissionMode: 'bypass' });
  }

  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
