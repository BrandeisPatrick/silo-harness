// Rewind scenarios on a hand-built session: the way back, and what something else did to the files meanwhile.
module.exports = async ({ cwd, f, s, writes, read, trash, msg, sessions, check }) => {
  const fs = require('node:fs');
  const { toTranscript, rewindSession, filesBack } = sessions;
  // turn 1: edits a.txt again and creates b.txt
  const t1 = { at: 4, createdAt: 2, text: 'second', files: {} };
  s.messages.push(msg('user', 'mid'), msg('assistant', 'y'), msg('user', 'second'), msg('assistant', 'z'));
  s.turns.push(t1);
  s.lastPrompt = { tokens: 100, at: 6 };
  await writes(s, t1, 'a.txt', 'a2');
  await writes(s, t1, 'b.txt', 'b1');
  const items = toTranscript(s);
  check('transcript marks checkpointed user messages only', items[0].turn === 0 && items[2].turn === undefined && items[4].turn === 1, items.map((i) => i.turn));
  check('nothing else changed them: nothing to ask about', (await filesBack(s, cwd, 0)).changed.length === 0);
  let r = await rewindSession(s, cwd, 1);
  check('rewind to the middle: a.txt back to a1, b.txt removed, new.txt kept', read(f('a.txt')) === 'a1' && read(f('b.txt')) === null && read(f('new.txt')) === 'n1', r);
  check('result lists relative paths and the text', r.text === 'second' && r.restored.join() === 'a.txt' && r.deleted.join() === 'b.txt' && r.skipped.length === 0 && r.changed.length === 0 && r.trashed.length === 0, r);
  check('conversation cut before the message, earlier turn kept, lastPrompt dropped', s.messages.length === 4 && s.turns.length === 1 && s.lastPrompt === undefined);
  check('what a rewind put there is the session\'s own', (await filesBack(s, cwd, 0)).changed.length === 0);
  r = await rewindSession(s, cwd, 0);
  check('rewind to the start restores the original state', read(f('a.txt')) === 'a0' && read(f('new.txt')) === null && s.messages.length === 0 && s.turns.length === 0 && r.text === 'first' && r.skipped.join() === 'bin.dat', r);
  const says = (p) => p.then(() => 'no error', (e) => e.message);
  check('rewinding to a missing checkpoint throws', /no longer/.test(await says(rewindSession(s, cwd, 0))));

  // ---- Somebody else's work ----
  let clock = 10;
  const start = () => ({ id: `s${clock}`, title: 't', createdAt: 0, updatedAt: 0, messages: [], turns: [] });
  const turn = (session, text) => {
    const t = { at: session.messages.length, createdAt: ++clock, text, files: {} };
    session.messages.push(msg('user', text), msg('assistant', 'ok'));
    session.turns.push(t);
    return t;
  };
  const inTrash = () => (fs.existsSync(trash) ? fs.readdirSync(trash) : []).map((n) => [n.replace(/-\d+-[a-z0-9]+$/, ''), fs.readFileSync(`${trash}/${n}`, 'utf8')]).sort();
  const set = (files) => {
    for (const [rel, text] of Object.entries(files)) text === null ? fs.rmSync(f(rel), { force: true }) : fs.writeFileSync(f(rel), text);
  };
  const scene = async () => {
    fs.rmSync(trash, { recursive: true, force: true });
    set({ 'mine.txt': 'm0', 'hand.txt': 'h0', 'made.txt': null, 'gone.txt': 'g0' });
    const x = start();
    const t = turn(x, 'work');
    for (const [rel, text] of [['mine.txt', 'm1'], ['hand.txt', 'h1'], ['made.txt', 'new'], ['gone.txt', 'g1']]) await writes(x, t, rel, text);
    // The user edits one, writes the new one anew and removes another
    set({ 'hand.txt': 'h1 and mine', 'made.txt': 'written by hand', 'gone.txt': null });
    return x;
  };
  let x = await scene();
  check('others: the files something else changed since are named', (await filesBack(x, cwd, 0)).changed.join() === 'gone.txt,hand.txt,made.txt', (await filesBack(x, cwd, 0)).changed);
  r = await rewindSession(x, cwd, 0);
  check('others: without a yes they stay as they are, and are listed', read(f('mine.txt')) === 'm0' && read(f('hand.txt')) === 'h1 and mine' && read(f('made.txt')) === 'written by hand' && read(f('gone.txt')) === null && r.changed.join() === 'gone.txt,hand.txt,made.txt' && r.restored.join() === 'mine.txt' && !r.deleted.length, r);
  check('… and nothing went to the Trash', inTrash().length === 0 && !r.trashed.length);
  x = await scene();
  r = await rewindSession(x, cwd, 0, undefined, ['hand.txt', 'made.txt', 'gone.txt']);
  check('others: with a yes they go back too', read(f('hand.txt')) === 'h0' && read(f('made.txt')) === null && read(f('gone.txt')) === 'g0' && !r.changed.length && r.deleted.join() === 'made.txt', r);
  check('… and what they held is in the Trash', JSON.stringify(inTrash()) === JSON.stringify([['hand.txt', 'h1 and mine'], ['made.txt', 'written by hand']]) && r.trashed.join() === 'hand.txt,made.txt', inTrash());
  x = await scene();
  set({ 'mine.txt': 'later' });
  r = await rewindSession(x, cwd, 0, undefined, ['hand.txt', 'made.txt', 'gone.txt']);
  check('others: one changed after the question was asked stays', read(f('mine.txt')) === 'later' && r.changed.join() === 'mine.txt', r);
  x = await scene();
  fs.rmSync(trash, { recursive: true, force: true });
  fs.writeFileSync(trash, '');
  r = await rewindSession(x, cwd, 0, undefined, ['hand.txt', 'made.txt', 'gone.txt']);
  check('others: when the Trash cannot take one, it stays', read(f('hand.txt')) === 'h1 and mine' && read(f('made.txt')) === 'written by hand' && r.skipped.join() === 'hand.txt,made.txt', r);
  fs.rmSync(trash);

  // Changed by hand between two changes of the agent: what the agent left holds the user's lines too
  set({ 'mix.txt': 'v0' });
  x = start();
  let t = turn(x, 'one');
  await writes(x, t, 'mix.txt', 'v1');
  set({ 'mix.txt': 'v1 by hand' });
  t = turn(x, 'two');
  await writes(x, t, 'mix.txt', 'v1 by hand v2');
  check('others: work from between two turns: nothing to ask before the second', (await filesBack(x, cwd, 1)).changed.length === 0);
  check('… but before the first, which would lose it', (await filesBack(x, cwd, 0)).changed.join() === 'mix.txt');
  r = await rewindSession(x, cwd, 1);
  check('… going back one step keeps it', read(f('mix.txt')) === 'v1 by hand' && r.restored.join() === 'mix.txt', r);
  check('… and the next step still asks', (await filesBack(x, cwd, 0)).changed.join() === 'mix.txt');

  // Left alone once, then written again and rewound to an earlier message
  set({ 'left.txt': 'v0' });
  x = start();
  await writes(x, turn(x, 'one'), 'left.txt', 'v1');
  await writes(x, turn(x, 'two'), 'left.txt', 'v2');
  set({ 'left.txt': 'v2 by hand' });
  r = await rewindSession(x, cwd, 1);
  check('others: left alone by one rewind', r.changed.join() === 'left.txt' && read(f('left.txt')) === 'v2 by hand', r);
  await writes(x, turn(x, 'three'), 'left.txt', 'v2 by hand v3');
  check('… it is not forgotten for the next', (await filesBack(x, cwd, 0)).changed.join() === 'left.txt' && (await filesBack(x, cwd, 1)).changed.length === 0);

  // Not a change of somebody else: a write that never happened, a session from before the marks
  set({ 'fail.txt': 'v0' });
  x = start();
  t = turn(x, 'one');
  await writes(x, t, 'fail.txt', 'v1');
  await sessions.noteChange(x, t, f('fail.txt'), Buffer.from('v2'));
  check('a write that failed is nobody else\'s change', (await filesBack(x, cwd, 0)).changed.length === 0);
  delete x.changes[f('fail.txt')].wrote;
  check('a session from an earlier version cannot tell: it asks', (await filesBack(x, cwd, 0)).changed.join() === 'fail.txt');

  // Bytes that are not UTF-8 come back as they were
  const old = Buffer.from('caf\xe9\n', 'latin1');
  fs.writeFileSync(f('latin.txt'), old);
  x = start();
  await writes(x, turn(x, 'one'), 'latin.txt', Buffer.from('th\xe9\n', 'latin1'));
  const saved = JSON.parse(JSON.stringify(x));
  await rewindSession(saved, cwd, 0);
  check('a file that is not UTF-8 is restored byte for byte, from the saved session too', fs.readFileSync(f('latin.txt')).equals(old), fs.readFileSync(f('latin.txt')));
};
