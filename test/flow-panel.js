// The Flow tab without its window (src/renderer/flows/flow-model.ts): what a run, a flow file and a tree of
// sub-sessions say on each card, and where the boxes and the lines go for a width: groups side by side or under each
// other, loops next to each other, inside each other and across, long names, twenty steps, the arrow keys, the limits
// and what goes on after a pause. Run: npm run build && node test/flow-panel.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');
const { audit, letters, auditRun, lettersRun, step } = require('./support/flow-runs.js');

(async () => {
  // The renderer's files are ES modules without a package.json that says so: a copy with one can be imported here
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-flow-model-'));
  for (const f of ['flows/flow-model.js', 'flows/run-names.js', 'dom.js', 'icons.js']) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(projectDir, 'dist/renderer', f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const M = await import(pathToFileURL(path.join(dir, 'flows/flow-model.js')).href);
  const { beforeText, goOnRows, lineOfRun, manyOf, nextOf, runName, runNames } = await import(pathToFileURL(path.join(dir, 'flows/run-names.js')).href);
  fs.rmSync(dir, { recursive: true, force: true });

  // ---------- What a run is called ----------
  {
    const at = (h, d = 26) => new Date(2026, 11, d, h, 5).getTime();
    const one = (id, about, startedAt = at(14), name = 'claim') => ({ id, name, ...(about ? { about } : {}), startedAt });
    const names = (...runs) => [...runNames(runs, at(18)).values()];
    check('a run is called by its flow and its answers', runName(one('a', '1042')) === 'claim · 1042' && names(one('a', '1042'), one('b', '1043'), one('c')).join('|') === 'claim · 1042|claim · 1043|claim', names(one('a', '1042'), one('b', '1043'), one('c')));
    const [first, second, other] = names(one('a'), one('b', '', at(16)), one('c', '', at(14), 'report'));
    check('two of one name say when they began, and no other does', /^claim · 0?2:05/.test(first) && /^claim · 0?4:05|16:05/.test(second) && other === 'report', [first, second, other]);
    const [old] = names(one('a', '1042', at(14, 24)), one('b', '1042'));
    check('… with the day, when that was not today', /^claim · 1042 · .*24.*:05/.test(old), old);
  }

  // ---------- Runs that were started at once ----------
  {
    const of = (...states) => states.map((state, i) => ({ id: `r${i + 1}`, name: 'claim', state }));
    check('they are one line: how many, and how they stand', JSON.stringify(manyOf(of('waiting', 'stuck', 'paused', 'running', 'failed', 'done', 'done', 'stopped'))) === '{"name":"claim, 8 runs","state":"waiting","line":"3 wait for you, 1 at work, 1 failed, 2 done, 1 stopped"}', manyOf(of('waiting', 'stuck', 'paused', 'running', 'failed', 'done', 'done', 'stopped')));
    check('… with the state that matters most', [['done', 'failed', 'running'], ['done', 'failed'], ['stopped', 'done'], ['stopped', 'stopped']].map((x) => manyOf(of(...x)).state).join() === 'running,failed,done,stopped' && manyOf(of('waiting', 'done')).line === '1 waits for you, 1 done');
    const runs = of('waiting', 'done', 'waiting', 'stuck', 'done');
    const next = (id) => JSON.stringify(nextOf(runs, id));
    check('the next that waits is the one after this in the list, then from its top', next('r2') === '{"more":3,"next":"r3"}' && next('r4') === '{"more":2,"next":"r1"}' && next('r5') === '{"more":3,"next":"r1"}' && next() === '{"more":3,"next":"r1"}' && nextOf(of('waiting', 'done'), 'r1') === null, [next('r2'), next('r4'), next('r5'), next()]);
    const line = lineOfRun({ ...auditRun('signing', { now: 1000, session: 's' }), batch: { id: 'b', nr: 2, of: 3 }, command: true });
    check('a run as the lists have it keeps with whom it was started, and where', line.batch.nr === 2 && line.command === true && line.state === 'waiting' && !!line.at, line);
  }

  // ---------- Going on with a changed flow ----------
  {
    const at = (h) => new Date(2026, 11, 26, h, 5).getTime();
    const on = { flow: 'claim', changed: true, run: 'a', startedAt: at(9), kept: [{ step: 'List' }, { step: 'Read', entries: { kept: 38, of: 40 } }, { step: 'Law', entries: { kept: 3, of: 3 } }], anew: ['Read', 'Sort'], first: { step: 'Read', entry: 'C-7', why: 'contracts/C-7.pdf changed since it was read' }, signed: [], answers: {}, hash: 'x' };
    const rows = (more = {}) => goOnRows({ ...on, ...more }, at(18)).map((r) => [r.name, r.text, r.why ?? ''].join('|'));
    check('the start page says what is kept, what is not and the first reason', rows().join('\n') === 'Kept|List, Read (38 of 40), Law|\nDone anew|Read, Sort|Read, C-7: contracts/C-7.pdf changed since it was read.', rows());
    const [, , ada] = rows({ signed: [{ step: 'Sign', by: 'ada', at: at(14) }] });
    check('who signed is asked again, and it says when that was', /^Asked again\|Sign\|Signed by ada, 0?(2|14):05.*\. No signature is kept\.$/.test(ada), ada);
    const [, , both] = rows({ signed: [{ step: 'Sign', by: 'ada', at: at(14) }, { step: 'Legal', at: at(15) }] });
    check('… each of several', /^Asked again\|Sign, Legal\|Sign was signed by ada, .*\. Legal was signed .*\. No signature is kept\.$/.test(both), both);
    check('nothing kept is said, with why', rows({ kept: [], anew: [], first: { step: 'Sign', why: 'its text changed' } }).join() === 'Kept|Nothing|Sign: its text changed.', rows({ kept: [], anew: [], first: { step: 'Sign', why: 'its text changed' } }));
    check('above the signature: that it was given before, and what is not done again', /^ada signed this in the run before, .*:05.*\. It is asked again, since the flow has changed\. Done after that, and not done again: Letter, Send\.$/.test(beforeText({ by: 'ada', at: at(14), done: ['Letter', 'Send'] }, at(18))) && /^Somebody signed .* has changed\.$/.test(beforeText({ at: at(14) }, at(18))));
    const run = auditRun('signing', { now: at(18) });
    Object.assign(run.steps.find((s) => s.step === 'Fix'), { note: 'kept', kept: 1 });
    run.steps.find((s) => s.step === 'Fix').sessions[0].kept = true;
    const card = M.pictureOf(run.flow, run, at(18)).rows.flatMap((r) => ('card' in r ? [r.card] : r.cards)).find((c) => c.id === 'Fix');
    check('the card of a step that is kept says so, and no time', card.note === 'kept' && card.time === '' && card.mark === 'done', card);
  }

  const NOW = 1_000_000_000;
  const cards = (pic) => pic.rows.flatMap((r) => ('card' in r ? [r.card] : r.cards));
  const card = (pic, id) => cards(pic).find((c) => c.id === id);
  /** A picture laid out with every card 56 px high (or as `tall` says) */
  const lay = (pic, width, tall = {}) => {
    const cols = M.columnsOf(pic, width);
    return { cols, ...M.place(pic, cols, (id) => tall[id] ?? 56) };
  };
  const box = (p, id) => p.boxes.get(id);
  const over = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  /** No card lies over another, each is inside the width, and a group's cards are inside its box */
  const tidy = (pic, p, width) => {
    const all = cards(pic).map((c) => box(p, c.id));
    const apart = all.every((a, i) => all.every((b, k) => i >= k || !over(a, b)));
    const inside = pic.rows.every((r) => !('group' in r) || r.cards.every((c) => { const g = box(p, r.group); const b = box(p, c.id); return b.x > g.x && b.y > g.y && b.x + b.w < g.x + g.w && b.y + b.h < g.y + g.h; }));
    return apart && inside && all.every((b) => b.x >= 16 && b.x + b.w <= width - 16) && p.width <= width;
  };
  const laneX = (l) => Number(/Q(-?[\d.]+) /.exec(l.d)[1]);

  // ---------- While nobody looks ----------
  {
    const at = new Date(2026, 11, 26, 1, 40).getTime();
    const later = lettersRun({ moment: 'later', now: at });
    const c = card(M.pictureOf(letters, later, at), 'Read each letter');
    check('a step whose provider does not answer: not at work, and until when', c.mark === 'paused' && c.note === '7 of 30, tries again at 02:10' && !c.bad, c);
    check('… the run says it in its head, with the reason', M.runWords(later) === 'Tries again at 02:10' && M.laterWords(later.later) === 'Waits for the provider, tries again at 02:10. Acme is overloaded. (HTTP 529)');
    check('… and its time stands', M.meters(later, at, at + 600_000)[0].text === '4 of 30 min', M.meters(later, at, at + 600_000));
    const undone = lettersRun({ moment: 'undone', now: at });
    const u = card(M.pictureOf(letters, undone, at), 'Read each letter');
    check('three of thirty could not be done: the question stands in the card', u.signs && u.note === 'stuck' && u.bad, u);
    undone.steps[1].state = 'running';
    check('while the others go on, both numbers', card(M.pictureOf(letters, { ...undone, state: 'running', signoff: undefined }, at), 'Read each letter').note === '27 of 30, 3 could not be done');
  }

  // ---------- Let through is not done ----------
  {
    const over = lettersRun({ moment: 'through' });
    const c = card(M.pictureOf(letters, over, NOW), 'Read each letter');
    check('the count leaves out what was let through', c.note === '29 of 30, 1 let through' && c.mark === 'done' && M.runWords({ state: 'done', through: 1 }) === 'Done, 1 let through', c);
    Object.assign(over.steps[3], { state: 'done', through: 1, note: 'let through by Ada' });
    const w = card(M.pictureOf(letters, over, NOW), 'Write the answers');
    check('a step that gave nothing has no tick, and is not called done', w.mark === 'skipped' && w.note === 'let through by Ada' && !/\bdone\b/.test(w.label), w);
  }

  // ---------- Words ----------
  let pic = M.pictureOf(audit, auditRun('refixing', { now: NOW }), NOW);
  let c = card(pic, 'Fix');
  check('a step that runs again: its mark, its round, who does it, and its time so far', c.mark === 'running' && c.note === 'round 2' && c.who === 'agent, may change files' && c.time === '1m 00s', c);
  check('… several rounds: a click opens a small list, the newest first', c.opens.entries?.length === 2 && c.opens.entries[0].text === 'Round 2' && c.opens.entries[0].mark === 'running' && c.opens.entries[1].state === 'done', c.opens);
  c = card(pic, 'Tests');
  check('a command that failed: red, what it is, its line, and the session it ran in on a click', c.mark === 'failed' && c.bad && c.note === '1 of 48 failed' && c.who === 'Command' && c.code === 'npm test' && c.opens.session === 's4', c);
  check('… and in words, the way back included', c.label === 'Tests, not approved, 1 of 48 failed, Command, npm test, 30s, goes back to Fix when it is not approved, 1 of 4 used', c.label);
  const push = { ...audit, steps: [{ name: 'Send', line: 1, kind: 'command', command: 'git push', brief: '', may: 'outside' }] };
  check('a command that acts outside says so, as an agent does', card(M.pictureOf(push, null, NOW), 'Send').who === 'Command, may act outside' && card(M.pictureOf(push, null, NOW), 'Send').code === 'git push' && card(pic, 'Fix').code === undefined);
  check('one session: a click opens it', card(pic, 'Audit cart totals').opens.session === 's0' && card(pic, 'Audit cart totals').used === '48.2k tokens · $0.31', card(pic, 'Audit cart totals'));
  check('the count of each loop, and which are in use', JSON.stringify(pic.loops.map((l) => [l.from, l.label, l.used])) === JSON.stringify([['Tests', '1/4', true], ['Review', '0/3', false], ['Your turn', '', false]]), pic.loops);
  check('the session on screen marks its step', card(M.pictureOf(audit, auditRun('refixing', { now: NOW }), NOW, 's2'), 'Security review of checkout').current && !card(pic, 'Security review of checkout').current);

  const signing = M.pictureOf(audit, auditRun('signing', { now: NOW }), NOW);
  check('a step that waits for a signature: its mark, and no time that only counts how long the person took', card(signing, 'Your turn').mark === 'waiting' && card(signing, 'Your turn').time === '' && card(signing, 'Your turn').opens === 'sign' && card(signing, 'Your turn').who === 'you sign' && /waiting for you/.test(card(signing, 'Your turn').label), card(signing, 'Your turn'));

  pic = M.pictureOf(letters, lettersRun({ now: NOW }), NOW);
  c = card(pic, 'Read each letter');
  check('one agent for each: "7 of 30", and a click opens the entries', c.note === '7 of 30' && c.who === 'one agent for each letter' && c.opens.entries.length === 11 && c.opens.entries[0].text === 'Frau Berger, broken lamp' && c.opens.entries[7].state === 'running', c);
  c = card(M.pictureOf(letters, { ...lettersRun({ now: NOW }), steps: [{ step: 'Write the answers', state: 'todo', round: 1, startedAt: NOW - 5000, sessions: [] }] }, NOW), 'Write the answers');
  check('a step the run reached and did not begin (it paused there) has no time', c.mark === 'todo' && c.time === '', c);
  c = card(pic, 'Ask the lawyer');
  check('a skipped step: light, why, and no time', c.mark === 'skipped' && c.note === 'no letter is a threat' && c.time === '' && !c.bad && c.who === 'our lawyer signs', c);
  const again = lettersRun({ now: NOW });
  again.steps[1].sessions.push({ id: 's99', round: 2, entry: 0, label: 'Frau Berger, broken lamp', state: 'running' });
  check('entries of two rounds: the newest of each first, and which round', M.pictureOf(letters, again, NOW).rows[1].card.opens.entries.slice(0, 2).map((e) => e.text).join('|') === 'Frau Berger, broken lamp, round 2|Frau Berger, broken lamp, round 1');

  pic = M.pictureOf(audit, null, NOW);
  check('a file before it runs: every step not started, no state in words, the loops with their most', cards(pic).every((x) => x.mark === 'todo' && x.opens === 'text' && !x.time) && card(pic, 'Fix').label === 'Fix, agent, may change files' && pic.loops.map((l) => l.label).join() === 'max 4,max 3,' && !pic.live, pic.loops);
  check('… what may act outside, named in one line', M.outsideText(audit) === 'Pull request may act outside this folder: send, push or use the browser.' && M.outsideText(letters) === '', M.outsideText(audit));
  check('… where it stops and asks', M.limitsText(audit.limits) === 'Stops and asks you at $8 or 90 minutes.' && M.limitsText(letters.limits) === 'Stops and asks you at 2M tokens or 30 minutes.' && M.limitsText({}) === 'Stops and asks you at the limits in Settings.', M.limitsText(letters.limits));
  check('… and what the file says of a step besides its brief', M.stepFacts(letters.steps[1]).join(' ') === 'Runs once for each letter that List the letters lists, 40 at most.' && M.stepFacts(audit.steps[3]).join(' ') === 'Answers "approved" or "not approved". When it is not approved, the run goes back to Fix, 3 times at most.', M.stepFacts(audit.steps[3]));

  c = card(M.pictureOf(audit, auditRun('paused', { now: NOW }), NOW), 'Fix');
  check('a paused run: the step in the middle of its work stands still, in words and mark, and no loop is in the accent', c.mark === 'paused' && c.note === 'paused' && c.time === '' && c.label.startsWith('Fix, paused, round 2') && !M.pictureOf(audit, auditRun('paused', { now: NOW }), NOW).live, c);

  // ---------- Limits ----------
  let run = auditRun('refixing', { now: NOW });
  check('time and cost against their limits, the time going on since the last event', JSON.stringify(M.meters(run, NOW, NOW + 60_000).map((m) => [m.name, m.text])) === JSON.stringify([['Time', '10 of 90 min'], ['Cost', '$2.10 of $8']]) && Math.abs(M.meters(run, NOW, NOW)[1].part - 2.1 / 8) < 0.001, M.meters(run, NOW, NOW + 60_000));
  check('tokens when there is no price', JSON.stringify(M.meters(lettersRun({ now: NOW }), NOW, NOW).map((m) => m.text)) === JSON.stringify(['4 of 30 min', '222k of 2M']), M.meters(lettersRun({ now: NOW }), NOW, NOW));
  check('no limits: what was used, without a bar', JSON.stringify(M.meters({ ...run, limits: {} }, NOW, NOW)) === JSON.stringify([{ name: 'Time', text: '9 min', part: null }, { name: 'Cost', text: '$2.10', part: null }]), M.meters({ ...run, limits: {} }, NOW, NOW));
  check('a long limit is in hours', M.meters({ ...run, limits: { minutes: 240 } }, NOW, NOW)[0].text === '9 min of 4h 00m', M.meters({ ...run, limits: { minutes: 240 } }, NOW, NOW)[0]);
  run = auditRun('paused', { now: NOW });
  check('paused at the cost: up to what it goes on', JSON.stringify(M.goOn(run)) === JSON.stringify({ label: 'Go on up to $14', limits: { usd: 14 } }), M.goOn(run));
  check('paused at the time or the tokens the same', M.goOn({ ...run, reached: 'minutes', raise: { minutes: 40 } }).label === 'Go on up to 40 minutes' && M.goOn({ ...run, reached: 'tokens', raise: { tokens: 3_200_000 } }).label === 'Go on up to 3.2M tokens');
  check('paused without a limit: it just goes on', JSON.stringify(M.goOn({ ...run, reached: undefined, raise: undefined })) === '{"label":"Go on"}');

  // ---------- Boxes ----------
  pic = M.pictureOf(audit, auditRun('refixing', { now: NOW }), NOW);
  const wide = lay(pic, 700);
  check('a wide pane: the group stands side by side in one box, as high as each other', new Set(audit.steps[0].steps.map((s) => box(wide, s.name).y)).size === 1 && wide.cols.across.get('Look') === 3 && tidy(pic, wide, 700), [...wide.boxes.values()]);
  const narrow = lay(pic, 380);
  check('a narrow pane: under each other, still in the box', new Set(audit.steps[0].steps.map((s) => box(narrow, s.name).x)).size === 1 && narrow.cols.across.get('Look') === 1 && tidy(pic, narrow, 380), [...narrow.boxes.values()]);
  const uneven = lay(pic, 700, { 'Audit tax rates': 90 });
  check('cards beside each other are as high as the highest', audit.steps[0].steps.every((s) => box(uneven, s.name).h === 90) && box(uneven, 'Fix').y - box(wide, 'Fix').y === 34);
  check('a line down between every two rows, dark as far as the run came', wide.downs.length === 5 && wide.downs.map((l) => l.reached).join() === 'true,true,false,false,false', wide.downs);
  const big = step('Many', 'group', { steps: Array.from({ length: 5 }, (_, i) => step(`Part ${i + 1}`, 'agent')) });
  const many = M.pictureOf({ ...audit, steps: [big] }, null, NOW);
  check('five side by side in even rows when they do not all fit', lay(many, 600).cols.across.get('Many') === 3 && tidy(many, lay(many, 600), 600), lay(many, 600).cols.across);

  const long = M.pictureOf({ ...audit, steps: [step('Compare the prices of every supplier in the south with the ones we paid last year', 'agent')] }, null, NOW);
  check('a long name takes no more room than the pane has', tidy(long, lay(long, 360), 360));
  run = auditRun('stuck', { now: NOW });
  c = card(M.pictureOf(audit, run, NOW), 'Pull request');
  check('a stuck step that waits for an answer: its session still opens, and why is said once, by what is to be signed', M.signCard(run) === 'Pull request' && c.mark === 'failed' && c.note === 'stuck' && c.opens.session === 's3' && !M.isOver('stuck') && M.needsYou('stuck'), c);
  const inLook = { ...run, steps: run.steps.map((s) => (s.step === 'Audit tax rates' ? { ...s, state: 'stuck' } : s)), signoff: { ...run.signoff, step: 'Look' } };
  const asks = M.pictureOf(audit, inLook, NOW);
  const row = asks.rows.find((r) => r.group === 'Look');
  check('… one in a group: the question is the whole group\'s, and stands in none of its steps', M.signCard(inLook) === 'Look' && row.signs && row.time === 'stuck' && cards(asks).every((x) => !x.signs) && card(asks, 'Audit tax rates').note === 'stuck', row);
  const loose = M.pictureOf(audit, { ...inLook, steps: auditRun('sending', { now: NOW }).steps }, NOW);
  check('… nor when a group did not approve', loose.rows.find((r) => r.group === 'Look').signs && cards(loose).every((x) => !x.signs));
  const asked = M.columnsOf(asks, 900);
  const at = (h) => M.place(asks, asked, (id) => (id === 'Look' ? h : 40));
  const [bare, full] = [at(0), at(300)];
  const under = (p) => p.boxes.get('Look').h - bare.boxes.get('Look').h;
  check('… its steps stay side by side, and the box grows by the question', asked.across.get('Look') === 3 && under(full) === 300 && full.boxes.get('Fix').y - bare.boxes.get('Fix').y === 300 && full.boxes.get('Audit tax rates').y === bare.boxes.get('Audit tax rates').y, [asked.across.get('Look'), under(full)]);
  const failed = { ...run, state: 'failed', signoff: undefined, reason: 'The model did not answer.' };
  check('a failed run is not over: it can be tried again', !M.isOver('failed') && M.needsYou('failed') && M.goOn(failed).label === 'Try again' && M.goOn({ ...failed, state: 'stuck' }).label === 'Go on' && !M.signCard(failed));
  const cut = auditRun('paused', { now: NOW });
  cut.steps.find((s) => s.step === 'Fix').state = 'waiting';
  c = card(M.pictureOf(audit, cut, NOW), 'Fix');
  check('a step cut off by a pause waits for the run to go on, not for an answer of its own', c.mark === 'paused' && c.note === 'paused' && c.time === '', c);
  const stuck = M.pictureOf(audit, failed, NOW);
  check('a long note goes on lines of its own; a short one stays beside the name', M.columnsOf(stuck, 600).cards.get('Pull request').shape === 'under' && M.columnsOf(stuck, 600).cards.get('Tests').shape === 'beside' && M.columnsOf(stuck, 700).cards.get('Audit tax rates').shape === 'tight');

  // ---------- Loops ----------
  const lanes = (p) => p.loops.map(laneX);
  const right = 16 + wide.cols.rows;
  check('loops into one step: the shorter one inside the longer, each with its own lane and its own way in', wide.cols.lanes.join() === '0,1,2' && lanes(wide)[0] > right && lanes(wide)[0] < lanes(wide)[1] && lanes(wide)[1] < lanes(wide)[2] && new Set(wide.loops.map((l) => l.head.y)).size === 3, wide.loops);
  check('… the longer one comes in above, so no line crosses another', wide.loops[2].head.y < wide.loops[1].head.y && wide.loops[1].head.y < wide.loops[0].head.y, wide.loops.map((l) => l.head));
  check('… and every way in is at the side of its card', wide.loops.every((l) => l.head.y > box(wide, 'Fix').y && l.head.y < box(wide, 'Fix').y + 56));
  const open = lay(pic, 700, { Fix: 400 });
  check('an open card keeps them at its head', open.loops.every((l) => l.head.y < box(open, 'Fix').y + 56), open.loops.map((l) => l.head));

  const four = ['A', 'B', 'C', 'D'].map((n) => step(n, 'agent'));
  const flowOf = (steps, back) => ({ ...audit, steps: steps.map((s) => (back[s.name] ? { ...s, back: back[s.name] } : s)) });
  let p = lay(M.pictureOf(flowOf(four, { C: { to: 'A', max: 2 }, D: { to: 'B', max: 2 } }), null, NOW), 500);
  check('loops that cross run in two lanes, and their counts do not lie on a line', p.cols.lanes.join() === '0,1' && p.loops.every((l, i) => p.loops.every((o, k) => i === k || Math.abs(o.head.y - l.label.y) > 9)), p.loops);
  p = lay(M.pictureOf(flowOf(four, { B: { to: 'A', max: 2 }, D: { to: 'C', max: 2 } }), null, NOW), 500);
  check('loops after each other share a lane', p.cols.lanes.join() === '0,0', p.cols.lanes);
  p = lay(M.pictureOf(flowOf(four, { B: { to: 'A', max: 2 }, C: { to: 'B', max: 2 } }), null, NOW), 500);
  check('… also when one begins where the other ends: out above, in below', p.cols.lanes.join() === '0,0' && Number(/ (\d+)H/.exec(p.loops[0].d)[1]) < p.loops[1].head.y, p.loops);
  p = lay(M.pictureOf(flowOf(four, { B: { to: 'A', max: 2 }, C: { to: 'A', max: 2 }, D: { to: 'A', max: 2 } }), null, NOW), 500);
  check('loops inside loops: a lane for each, from the shortest out', p.cols.lanes.join() === '0,1,2');
  const inGroup = M.pictureOf({ ...audit, steps: [audit.steps[0], step('Judge', 'agent', { back: { to: 'Audit tax rates', max: 2 } })] }, null, NOW);
  p = lay(inGroup, 700);
  check('a loop into one of a group side by side ends at the box', p.loops[0].head.x === 16 + p.cols.rows + 1 && p.loops[0].head.y < box(p, 'Audit tax rates').y, p.loops[0]);
  p = lay(inGroup, 380);
  check('… under each other, at that step', p.loops[0].head.y > box(p, 'Audit tax rates').y && p.loops[0].head.y < box(p, 'Audit tax rates').y + 56, p.loops[0]);
  p = lay(M.pictureOf({ ...audit, steps: [step('Alone', 'agent', { back: { to: 'Gone' } })] }, null, NOW), 500);
  check('a loop to a step that is not there draws nothing', p.loops.length === 0 && p.width === 500, p.width);

  // ---------- Twenty steps ----------
  const twenty = flowOf(Array.from({ length: 20 }, (_, i) => step(`Step ${i + 1}`, 'agent')), { 'Step 5': { to: 'Step 2', max: 10 }, 'Step 12': { to: 'Step 4', max: 3 }, 'Step 19': { to: 'Step 11' } });
  pic = M.pictureOf(twenty, null, NOW);
  p = lay(pic, 420);
  check('twenty steps: one under the other, nothing over anything, nineteen lines', tidy(pic, p, 420) && p.downs.length === 19 && p.height > 20 * 56 && p.cols.lanes.join() === '0,1,2', { height: p.height, lanes: p.cols.lanes });

  // ---------- Keys ----------
  const go = (from, key, at = wide) => M.neighbour(at, from, key);
  check('arrows: down into the group, along it, and out of it', go('Audit cart totals', 'ArrowRight') === 'Audit tax rates' && go('Audit tax rates', 'ArrowDown') === 'Fix' && go('Fix', 'ArrowUp') === 'Audit cart totals' && go('Audit tax rates', 'ArrowLeft') === 'Audit cart totals');
  check('… under each other they go down one by one', go('Audit cart totals', 'ArrowDown', narrow) === 'Audit tax rates' && go('Fix', 'ArrowUp', narrow) === 'Security review of checkout');
  check('… Home and End, and nothing past the ends', go('Fix', 'Home') === 'Audit cart totals' && go('Fix', 'End') === 'Pull request' && go('Pull request', 'ArrowDown') === null && go('Fix', 'ArrowRight') === null);

  // ---------- Sub-sessions ----------
  const meta = (id, title, parentId, more = {}) => ({ id, title, parentId, origin: parentId ? 'spawn' : undefined, createdAt: Number(id.slice(1)), updatedAt: 0, messageCount: 2, ...more });
  const metas = [meta('s1', 'Audit the shop'), meta('s4', 'Security review', 's1'), meta('s2', 'Audit cart totals', 's1', { agent: 'code-reviewer' }), meta('s3', 'Audit tax rates', 's1', { mergedInto: 's1' }), meta('s5', 'Look up the rates', 's3'), meta('s6', 'Another', undefined), { ...meta('s7', 'A fork', 's1'), origin: undefined }];
  const status = { s1: { running: true }, s2: { running: true }, s4: { running: false, attention: 'approval' } };
  const known = { status: (id) => status[id] ?? { running: false }, tokens: (id) => ({ s1: 40_000, s2: 12_400 })[id] };
  pic = M.pictureOfSessions('s1', metas, known, 's2');
  check('sub-sessions: the session on top, its children side by side, oldest first, then theirs', pic.rows.length === 3 && pic.rows[0].card.name === 'Audit the shop' && pic.rows[1].title === '3 sub-sessions' && pic.rows[1].cards.map((x) => x.id).join() === 's2,s3,s4' && pic.rows[2].title === '1 sub-session of Audit tax rates', pic.rows);
  check('… their state, who and how many tokens, and a click opens each', JSON.stringify(pic.rows[1].cards.map((x) => [x.mark, x.note, x.who, x.time, x.opens.session])) === JSON.stringify([['running', 'running', 'code-reviewer', '12.4k tokens', 's2'], ['done', 'merged', 'agent', '', 's3'], ['waiting', 'needs your approval', 'agent', '', 's4']]) && pic.rows[1].cards[0].current, pic.rows[1].cards);
  check('… the tree is the same from every session in it, and a fork is not in it', M.rootOf('s5', metas) === 's1' && M.rootOf('s6', metas) === 's6' && M.rootOf('s7', metas) === 's7' && M.treeOf('s1', metas).length === 5);
  check('… laid out like a run', tidy(pic, lay(pic, 700), 700) && lay(pic, 700).cols.across.get('of s1') === 3 && lay(pic, 380).cols.across.get('of s1') === 1);
  const circle = [meta('s1', 'One', 's2'), meta('s2', 'Two', 's1')];
  check('… and a circle in the data ends', ['s1', 's2'].includes(M.rootOf('s1', circle)) && M.treeOf('s1', circle).length === 2);

  process.exit(done() ? 1 : 0);
})();
