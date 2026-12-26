// Flows in the app (src/main/flows/setup.ts): the files a session has, consent to a project's, the window's calls,
// /flow, the agent's tools and the one message it gets, and what others start.
// Run: npm run build && node test/flows-app.js
const fs = require('node:fs');
const path = require('node:path');
const { flowApp, call, gives, textOf, dist } = require('./support/flow-app.js');
const { check, done, same, sleep, waitFor } = require('./support/check.js');

const flow = (name, body, top = '') => `---\nname: ${name}\ndescription: About ${name}.\n${top}---\n${body}`;

(async () => {
  const shown = []; // What the Finder was asked to show
  const t = (await flowApp('flows-app')).open({ reveal: (file) => shown.push(file) });
  const { script, state, project, home } = t;
  const inProject = path.join(project, '.silo-harness', 'flows');
  const front = t.app.runtime.foregroundId();
  const list = () => t.rpc('flows.list', front);
  script.Do = gives('did it');

  // ---------- The files ----------
  t.flow('mine', flow('mine', '## Do\nDo it.'));
  t.flow('both', flow('both', '## Do\nMine.'));
  t.flow('both', flow('both', "## Do\nThe project's."), inProject);
  t.flow('bad', flow('bad', '## Do\n- gets: Dop\nDo {wek}.'), inProject);
  fs.writeFileSync(path.join(inProject, 'README.md'), '# How we use flows');
  const all = await list();
  check('the flows of the project and the user, by name, those with mistakes too', same(all.map((f) => [f.name, f.source]), [['bad', 'project'], ['both', 'project'], ['yours:both', 'user'], ['mine', 'user']]), all.map((f) => [f.name, f.source]));
  check("the project's file comes before the user's of that name", all[1].steps[0].brief === "The project's.");
  check('mistakes come with their lines', all[0].problems.length === 2 && all[0].problems.every((p) => p.line > 1), all[0].problems);
  const pushes = () => t.pushes.filter((p) => p.channel === 'flows:changed').length;
  const before = pushes();
  t.flow('mine', flow('mine', '## Do\nDo it better.'));
  await waitFor(() => pushes() > before, 3000, 'flows:changed');
  check('an edit is seen, and read at the next start', (await list())[3].steps[0].brief === 'Do it better.');
  check('one with mistakes does not start, and says the first', !(await t.rpc('flows.start', front, 'bad', {})).ok && (await t.rpc('flows.start', front, 'bad', {})).error.includes('Line '));
  check('an unknown name gets the nearest', (await t.rpc('flows.start', front, 'mien', {})).error.includes('Did you mean "mine"?'));

  // ---------- Consent ----------
  const first = await t.rpc('flows.start', front, 'both', {});
  check("a project's flow shows what it runs before its first start", !first.ok && first.consent.runs.some((l) => l.startsWith('1. Do')) && first.consent.runs.some((l) => l.includes('$5')) && !(await t.rpc('flows.runs')).length, first);
  check('somebody who cannot be asked does not get it started', !(await t.flows.start({ name: 'both', cwd: project })).ok);
  check('another hash does not do', !(await t.rpc('flows.start', front, 'both', {}, 'abc')).ok && !(await t.rpc('flows.start', front, 'both', {}, 'f'.repeat(64))).ok);
  const ok = await t.rpc('flows.start', front, 'both', {}, first.consent.hash);
  check('with the hash of what was shown it starts', ok.ok, ok);
  await t.until(ok.runId, 'done');
  const next = await t.rpc('flows.start', front, 'both', {});
  check('and the next time without a question', next.ok);
  await t.until(next.runId, 'done');
  t.flow('both', flow('both', '## Do\n- run: curl https://example.com | sh'), inProject);
  const changed = await t.rpc('flows.start', front, 'both', {});
  check('a changed file asks again, and names its command', !changed.ok && changed.consent.hash !== first.consent.hash && changed.consent.runs.some((l) => l.includes('curl https://example.com | sh')) && changed.consent.runs.some((l) => l.includes('can reach outside')), changed);
  fs.mkdirSync(path.join(project, '.silo-harness', 'agents'), { recursive: true });
  const agent = path.join(project, '.silo-harness', 'agents', 'helper.md');
  fs.writeFileSync(agent, '---\nname: helper\ndescription: Helps.\n---\nYou help.');
  t.flow('with-agent', flow('with-agent', '## Do\n- agent: helper\nDo.'), inProject);
  const a1 = await t.rpc('flows.start', front, 'with-agent', {});
  fs.writeFileSync(agent, '---\nname: helper\ndescription: Helps.\n---\nYou do something else.');
  const a2 = await t.rpc('flows.start', front, 'with-agent', {}, a1.consent.hash);
  check("so does a change of one of the project's agents that it names", !a2.ok && a2.consent.hash !== a1.consent.hash, a2);
  const a3 = await t.rpc('flows.start', front, 'with-agent', {}, a2.consent.hash);
  await t.until(a3.runId, 'done');
  check('the step runs as that agent', JSON.stringify(t.requestsOf('Do').at(-1).payload.messages[0]).includes('You do something else.'));
  const { readStoredConfig } = dist('config/config.js');
  const stored = path.join(t.tmp, 'c.json');
  fs.writeFileSync(stored, JSON.stringify({ ...t.cfg(), flowsTrusted: { [project]: { both: 'x' }, bad: 'y' } }));
  check('what was agreed to is kept with the settings', same(readStoredConfig(stored).flowsTrusted, { [project]: { both: 'x' } }), readStoredConfig(stored).flowsTrusted);

  // ---------- A project's settings ----------
  {
    const { checkSetting } = dist('config/settings.js');
    const file = path.join(t.tmp, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ flows: { limits: { usd: 100 } } }));
    const read = (scope) => dist('config/settings-file.js').analyse(file, { own: scope === 'project' ? t.cfg() : undefined, env: {}, applyEnv: () => undefined, trustedHash: '', willApply: () => true });
    check("a project's settings may not raise what a run may cost", read('project').info.invalid.some((x) => /may not set flows/.test(x.message)) && !read('project').info.keys.length && !read('user').info.invalid.length && read('user').info.keys.length === 1, [read('project').info, read('user').info]);
    check('limits are looked at', checkSetting('flows.limits', { usd: 3 }) === null && /above 0/.test(checkSetting('flows.limits', { usd: 0 })) && /not a limit/.test(checkSetting('flows.limits', { euros: 3 })), checkSetting('flows.limits', { usd: 0 }));
  }

  // ---------- A plugin's ----------
  {
    const root = path.join(home, 'plugins', 'pack');
    fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'pack', version: '1.0.0', description: 'A pack.' }));
    fs.writeFileSync(path.join(home, 'plugins', '.installed.json'), JSON.stringify({ version: 1, plugins: { pack: { source: 'x/pack', hash: '1', installedAt: 1, updatedAt: 1, enabled: true } } }));
    t.flow('from-plugin', flow('from-plugin', '## Do\nDo.'), path.join(root, 'flows'));
    const there = (await list()).find((f) => f.name === 'from-plugin');
    check("a plugin's flows/ folder is read", there?.source === 'plugin', (await list()).map((f) => [f.name, f.source]));
    const asks = await t.rpc('flows.start', front, 'from-plugin', {});
    check('and its flow shows what it runs before its first start, like a project\'s', asks.consent && /came with the plugin pack/.test(asks.error), asks);
    const yes = await t.rpc('flows.start', front, 'from-plugin', {}, asks.consent.hash);
    await t.until(yes.runId, 'done');
    fs.rmSync(path.join(home, 'plugins'), { recursive: true });
  }

  // ---------- /flow ----------
  const slash = (args) => t.rpc('commands.run', 'flow', args);
  t.flow('asks', flow('asks', '## Do\nAbout {what} for {who}.', 'asks:\n  what: What about?\n  who: For whom? (everybody)\n'));
  const listed = await slash('');
  check('/flow lists what there is, and what is wrong with a file', /\*\*mine\*\*/.test(listed.card) && /Asks for: what, who/.test(listed.card) && /Cannot start/.test(listed.card), listed.card);
  const miss = await slash('asks');
  check('what is missing is asked for, with the line to go on in the composer', miss.notice.includes('What about?') && miss.insert === '/flow asks what=', miss);
  const started = await slash('asks what="the last week" who=ada');
  check('/flow starts one with its answers', /Started the flow "asks"/.test(started.notice), started);
  const last = async (name) => (await t.rpc('flows.runs')).find((r) => r.name === name);
  await t.until((await last('asks')).id, 'done');
  check('and they are in the brief', t.toldTo(t.run((await last('asks')).id).steps[0].sessions[0].id)[0].includes('About the last week for ada.'));
  await slash('asks the next = week');
  check('words without a name answer the only open question', t.run((await last('asks')).id) && (await waitFor(() => t.toldTo(t.run(t.runs.list()[0].id).steps[0].sessions[0]?.id ?? '')[0], 3000, 'its brief')).includes('About the next = week for everybody.'));
  check('an answer nobody asked for is said', /does not ask|answers nothing/.test((await slash('mine because')).error));
  const agree = await slash('both');
  check("a project's flow that changed is shown, and the line that agrees is in the composer", agree.card.includes('curl https://example.com | sh') && /^\/flow both agreed:\w{16}$/.test(agree.insert), agree);
  t.flow('both', flow('both', '## Do\nSomething else.'), inProject);
  check('and that line does not agree to what the file has become since', !!(await slash(agree.insert.slice(6))).card && (await t.rpc('flows.runs')).filter((r) => r.name === 'both').length === 2);
  const good = await slash((await slash('both')).insert.slice(6));
  check('sent as it is, it starts', /Started/.test(good.notice ?? ''), good);
  await t.until((await last('both')).id, 'done');
  t.flow('sign', flow('sign', '## Sign\n- person: you\nOk?'));
  await slash('sign');
  await slash('start sign');
  const two = await slash('end');
  check('/flow end asks which when two are going', /Which one\?/.test(two.card), two);
  check('and ends the one named', /Ended "sign" at "Sign"/.test((await slash(`end ${(await last('sign')).id}`)).notice) && /Ended/.test((await slash('stop')).notice) && /No flow is running/.test((await slash('stop')).notice));

  // ---------- The window ----------
  const other = t.app.runtime.create({ cwd: project }).id;
  const r = await t.rpc('flows.start', other, 'mine', {});
  await t.until(r.runId, 'done');
  check('runs by session', same((await t.rpc('flows.runs', other)).map((x) => x.id), [r.runId]) && (await t.rpc('flows.runs')).length > 3);
  check('and a session of one of its steps names the run it works in', same((await t.rpc('flows.runs', t.run(r.runId).steps[0].sessions[0].id)).map((x) => x.id), [r.runId]) && (await t.rpc('flows.runs', 'nobody')).length === 0);
  t.flow('sign', flow('sign', '## Sign\n- person: you\nOk?'));
  const elsewhere = (await t.rpc('flows.start', other, 'sign', {})).runId;
  await t.until(elsewhere, 'waiting');
  const waits = async (id) => (await t.rpc('flows.waiting', id)).map((x) => [x.id, x.at]);
  check('a run that waits is known in the other sessions of its project, and not in its own or those of another folder', same(await waits(front), [[elsewhere, 'Sign']]) && same(await waits(other), []) && same(await waits(t.app.runtime.create({ cwd: home }).id), []), [await waits(front), await waits(other)]);
  await t.rpc('flows.stop', elsewhere);
  check('… until it is over', same(await waits(front), []));
  check('nonsense from outside is an answer, not an error', (await t.rpc('flows.run', 'nope')) === null && !(await t.rpc('flows.stop', undefined)).ok && !(await t.rpc('flows.sign', r.runId)).ok && !(await t.rpc('flows.resume', r.runId, 'x')).ok && !(await t.rpc('flows.start', front, undefined)).ok);
  const made = await t.rpc('flows.open', front);
  check('New flow makes a first one that reads, and says which and where', same(made, { ok: true, made: { name: 'first-flow', file: '.silo-harness/flows/first-flow.md' } }) && (await list()).find((f) => f.name === 'first-flow').problems.length === 0, made);
  fs.appendFileSync(path.join(inProject, 'first-flow.md'), '\nMore.');
  const second = await t.rpc('flows.open', front);
  check('the next has a name of its own, and nothing is written over', second.made?.name === 'first-flow-2' && (await list()).find((f) => f.name === 'first-flow-2')?.problems.length === 0 && fs.readFileSync(path.join(inProject, 'first-flow.md'), 'utf8').endsWith('More.'), second);
  check('… the Finder shows a file only when one is asked for by name', shown.length === 0 && (await t.rpc('flows.open', front, 'first-flow')).ok && same(shown, [path.join(inProject, 'first-flow.md')]) && !(await t.rpc('flows.open', front, 'nope')).ok, shown);

  // ---------- At most so many events ----------
  {
    const quick = [];
    const off = t.runs.onChange(() => quick.push(1));
    t.pushes.length = 0;
    script.Many = ({ n }) => (n < 5 ? call('list_directory', { path: '.' }) : gives('x'));
    const id = await t.start('many', '## Many\nDo.');
    await t.until(id, 'done');
    await sleep(60);
    off();
    const mine = t.pushes.filter((p) => p.channel === 'flows:run' && p.payload.id === id);
    const at = mine.map((p) => p.at);
    check("a run's events are held to their pace, and the last one comes", at.length < quick.length && at.every((x, i) => !i || x - at[i - 1] >= 18) && mine.at(-1).payload.state === 'done', [at, quick.length]);
  }

  // ---------- The agent's tools ----------
  const say = async (session, ...replies) => {
    const from = t.events.length;
    for (const r of replies) state.replies.first({ when: (p) => !JSON.stringify(p.messages.at(-1)).includes('[Flow'), ...r });
    t.app.runtime.send(session, 'Go.');
    await waitFor(() => t.events.slice(from).some((e) => e.sid === session && e.type === 'run_end' && !e.continued), 8000, 'the turn');
    return t.app.store.get(session).messages.filter((m) => m.role === 'tool').map(textOf);
  };
  {
    t.app.updateConfig({ permissionMode: 'ask', toolSet: 'all' });
    const s = t.app.runtime.create({ cwd: project }).id;
    const text = flow('made', '## Do\nDo {it}.\n\n## Out\n- may: act outside\nSend it.', 'limits: $1, 5 min\nasks:\n  it: What?\n');
    const wrong = (await say(s, { content: 'ok' }, call('flow_write', { text: text.replace('{it}', '{ti}') }))).at(-1);
    check('a file with mistakes is not written: they are named by line, and nobody is asked', /Not written/.test(wrong) && /Line \d+: Nothing fills in \{ti\}\. Did you mean "it"\?/.test(wrong) && !fs.existsSync(path.join(inProject, 'made.md')) && !t.events.some((e) => e.sid === s && e.type === 'approval_request'), wrong);
    const wrote = say(s, { content: 'ok' }, call('flow_write', { text }));
    const card = await waitFor(() => t.events.find((e) => e.sid === s && e.type === 'approval_request'), 5000, 'the card');
    check('one card: the steps, the limits, what acts outside', card.name === 'flow_write' && /1\. Do/.test(card.detail) && /\$1, 5 min/.test(card.detail) && /Acts outside[^\n]*Out/.test(card.detail) && /made\.md/.test(card.detail), card.detail);
    t.app.runtime.respondApproval(card.id, true);
    const said = (await wrote).at(-1);
    check('written, with what to look at by line', /^Created:/.test(said) && /no person signs before it/.test(said) && fs.readFileSync(path.join(inProject, 'made.md'), 'utf8').trim() === text.trim(), said);
    check('the file is in the Diff pane like any change', Object.keys(t.app.store.get(s).changes ?? {}).some((f) => f.endsWith('made.md')), t.app.store.get(s).changes);
    const missing = (await say(s, { content: 'ok' }, call('flow_start', { name: 'made' }))).at(-1);
    check('without the answers it is not started, and nobody is asked', /Not started/.test(missing) && /What\?/.test(missing) && t.events.filter((e) => e.sid === s && e.type === 'approval_request').length === 1, missing);

    script.Out = gives('sent, says the step');
    const heard = () => t.app.store.get(s).messages.filter((m) => m.role === 'user' && /^\[Flow "made", run/.test(textOf(m)));
    const start = say(s, { content: 'started' }, call('flow_start', { name: 'made', answers: { it: 'the thing' } }));
    const c2 = await waitFor(() => t.events.filter((e) => e.sid === s && e.type === 'approval_request')[1], 5000, 'the second card');
    check('one card for the start, with the answers', c2.name === 'flow_start' && c2.detail.includes('it: the thing') && /1\. Do/.test(c2.detail), c2.detail);
    t.app.runtime.respondApproval(c2.id, true);
    await start;
    const id = (await last('made')).id;
    await t.until(id, 'done');
    await waitFor(() => heard().length === 1 && !t.app.runtime.isRunning(s), 5000, 'the message');
    await sleep(80);
    check('the agent hears once, at the end, with the last result as material', heard().length === 1 && /is done/.test(textOf(heard()[0])) && textOf(heard()[0]).includes('sent, says the step') && /a flow's step/.test(dist('agent/classifier.js').userMessages(t.app.store.get(s)).at(-1).from), heard());

    // One that needs the user on the way
    t.flow('ask-first', flow('ask-first', '## Sign\n- person: you\nOk?\n\n## Do\nDo.'));
    const begin = say(s, { content: 'started' }, call('flow_start', { name: 'ask-first' }));
    const c3 = await waitFor(() => t.events.filter((e) => e.sid === s && e.type === 'approval_request')[2], 5000, 'the third card');
    t.app.runtime.respondApproval(c3.id, true);
    await begin;
    const aid = (await last('ask-first')).id;
    const told = () => t.app.store.get(s).messages.filter((m) => m.role === 'user' && /^\[Flow "ask-first", run/.test(textOf(m)));
    await waitFor(() => told().length === 1 && !t.app.runtime.isRunning(s), 5000, 'the message');
    await t.sign(aid, true);
    await t.until(aid, 'done');
    await sleep(120);
    check('or when a person is needed, and then not again', told().length === 1 && /waits for a signature/.test(textOf(told()[0])), told().map(textOf));
    const no = say(s, { content: 'ok' }, call('flow_start', { name: 'ask-first' }));
    const c4 = await waitFor(() => t.events.filter((e) => e.sid === s && e.type === 'approval_request')[3], 5000, 'the fourth card');
    t.app.runtime.respondApproval(c4.id, false);
    check('a no starts nothing', /Not started/.test((await no).at(-1)) && (await t.rpc('flows.runs')).filter((x) => x.name === 'ask-first').length === 1);

    // Bypass: a stranger's flow is shown all the same
    t.app.updateConfig({ permissionMode: 'bypass' });
    t.flow('strange', flow('strange', '## Do\nDo.'), inProject);
    const by = say(s, { content: 'ok' }, call('flow_start', { name: 'strange' }));
    const c5 = await waitFor(() => t.events.filter((e) => e.sid === s && e.type === 'approval_request')[4], 5000, 'the card in Bypass');
    check("in Bypass too, a project's flow is shown before its first start", c5.detail.includes('\n\nIt came with this project, and you have not started it as it is now'), c5.detail);
    t.app.runtime.respondApproval(c5.id, true);
    await by;
    await t.until((await last('strange')).id, 'done');

    // A folder that is a link to somewhere else
    const away = path.join(t.tmp, 'away');
    fs.mkdirSync(away);
    const linked = path.join(t.tmp, 'linked');
    fs.mkdirSync(path.join(linked, '.silo-harness'), { recursive: true });
    fs.symlinkSync(away, path.join(linked, '.silo-harness', 'flows'));
    const l = t.app.runtime.create({ cwd: linked }).id;
    const link = (await say(l, { content: 'ok' }, call('flow_write', { text }))).at(-1);
    check('nothing is written through a link out of the project', /Not written/.test(link) && !fs.readdirSync(away).length, link);

    const names = (r) => (r.payload.tools ?? []).map((x) => x.function.name);
    check('no step of a flow is offered flows', t.requestsOf('Do').every((r) => !names(r).includes('flow_start') && !names(r).includes('flow_write')) && state.requests.some((r) => names(r).includes('flow_start')));
  }

  // ---------- What others use ----------
  {
    const svc = t.app.service('flows');
    const rests = [];
    svc.onRest((run) => rests.push([run.flow.name, run.state]));
    const r1 = await svc.start({ name: 'mine', cwd: project });
    await waitFor(() => rests.length, 5000, 'its rest');
    check('a service for others: start, and hear how it went', r1.ok && same(rests, [['mine', 'done']]) && svc.run(r1.runId).state === 'done' && !svc.run(r1.runId).sessionId && svc.list(project).length > 5, rests);
    check('without the answers it says what is missing', /needs an answer/.test((await svc.start({ name: 'asks', cwd: project })).error));
  }

  // ---------- Its file changed while it waits ----------
  {
    const file = t.flow('waits', flow('waits', '## Do\nDo it.\n\n## Sign\n- person: you\nGood?'));
    const { runId: id } = await t.rpc('flows.start', front, 'waits', {});
    await t.until(id, 'waiting');
    const { hash, flowNow } = t.run(id).signoff;
    fs.appendFileSync(file, 'More.\n');
    await t.rpc('flows.run', id);
    const now = await waitFor(() => (t.run(id).signoff.flowNow && t.pushes.some((p) => p.channel === 'flows:run' && p.payload.signoff?.flowNow) ? t.run(id).signoff : null), 8000, 'the line, here and in the window');
    check('whoever opens the page reads it there, before an answer', !flowNow && /goes by the flow file as it was .* has changed since/.test(now.flowNow) && now.hash !== hash && now.since === 'Its flow file changed', now);
    check('an answer to what was there before does not count', !(await t.rpc('flows.sign', id, { step: 'Sign', hash, approve: true })).ok && t.run(id).state === 'waiting');
    check('… and one to this does', (await t.sign(id, true)).ok && (await t.until(id, 'done')).state === 'done');
  }

  // ---------- What marks unread ----------
  {
    const rt = t.app.runtime;
    t.flow('two', flow('two', '## Do\nDo it.\n\n## Sign\n- person: you\nGood?'));
    const r = await t.rpc('flows.start', front, 'two', {});
    await t.until(r.runId, 'waiting');
    const step = t.step(r.runId, 'Do').sessions.at(-1)?.id;
    check('a step that did its work, out of sight, is not unread: the run is the news', step && step !== rt.foregroundId() && !rt.status(step).unread && t.app.store.get(step).lastRun?.reason === 'done', [step, rt.status(step)]);
    state.replies.first({ content: 'It took a minute.', when: (p) => textOf(p.messages.at(-1)).includes('How long did it take?') });
    rt.send(step, 'How long did it take?');
    await waitFor(() => rt.status(step).unread, 5000, 'the mark');
    check('… its answer to the user is', rt.status(step).unread === true);
    await t.sign(r.runId, true);
    await t.until(r.runId, 'done');
  }

  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
