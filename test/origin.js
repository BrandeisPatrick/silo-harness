// Messages that were not typed in the window carry a frame written for the model (who sent it, its id, what to do
// next). The transcript shows them without it (src/renderer/transcript/origin.ts). This runs the real frames, as the main
// process writes them, through the window's side, so a change of wording in one shows up here.
// Run: node test/origin.js
const path = require('node:path');
const fs = require('node:fs');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { Subagents, messageHead, mergedText, pauseNotice, NOTE_CAP, NOTE_REPLY_CHARS } = require(path.join(projectDir, 'dist/main/subagents/service.js'));
const { frameMessage } = require(path.join(projectDir, 'dist/main/schedules/service.js'));
const { check, done } = require('./support/check.js');

(async () => {
  // The renderer compiles to ES modules; origin.js imports types only, so its source loads as a data: module.
  const src = fs.readFileSync(path.join(projectDir, 'dist/renderer/transcript/origin.js'), 'utf8');
  const desktop = await import('data:text/javascript,' + encodeURIComponent(src));
  const { appNotice } = desktop;
  // Every frame read here is read again by the phone page's own copy (remote/app.js) at the end
  const tried = [];
  const unframe = (origin, text) => (tried.push([origin, text]), desktop.unframe(origin, text));

  const child = { id: '4cd9a99f-6f07-44cc-8f0a-89064bb48750', title: 'Load-test the limiter' };
  const note = (reason, text, c = child) => Subagents.prototype.noteText.call(null, c, { type: 'run_end', reason, text });

  // ---------- a sub-session's report ----------
  let u = unframe('session', note('done', 'Held at 100 a minute.\n\nNo client was blocked by mistake.'));
  check('a report shows what the sub-session said', u.text === 'Held at 100 a minute.\n\nNo client was blocked by mistake.', u);
  check('… and says it finished a turn in the label', u.note === 'finished a turn', u.note);
  check('no id or tool name is left in it', !/4cd9a99f|session_read|session_merge|\[Sub-session/.test(u.text));
  for (const [reason, words] of [['error', 'it ended with an error'], ['max_turns', 'it reached the turn limit'], ['plan', 'a plan waits for approval'], ['aborted', 'it was stopped']]) {
    u = unframe('session', note(reason, 'Partial.'));
    check(`a report that ended otherwise says so: ${words}`, u.text === 'Partial.' && u.note === words, u);
  }
  u = unframe('session', note('done', ''));
  check('a report without a reply keeps the placeholder', u.text === '(no reply text)', u);
  u = unframe('session', note('done', 'First line.\n\nNext: read more with care.\n\nLast line.'));
  check('a reply that itself has blank lines and a "Next:" line is kept whole', u.text === 'First line.\n\nNext: read more with care.\n\nLast line.', u);
  u = unframe('session', note('done', 'x'.repeat(NOTE_REPLY_CHARS + 50)));
  check('a clipped reply keeps its ellipsis', u.text.endsWith(' …') && u.text.length <= NOTE_REPLY_CHARS + 2, u.text.length);
  const odd = { id: 'abc-123', title: 'Fix "the" (odd) [title]' };
  u = unframe('session', note('done', 'Fine.', odd));
  check('a title with quotes, brackets and parentheses does not confuse it', u.text === 'Fine.' && u.note === 'finished a turn', u);

  const { goneText } = require(path.join(projectDir, 'dist/main/subagents/messages.js'));
  u = unframe('session', goneText(odd));
  check('a sub-session deleted at work: said in the same line', u.sender === odd.title && u.note === 'it was deleted' && u.text === '(no reply text)', u);

  // ---------- a message from another session ----------
  u = unframe('session', `${messageHead(child, 'sub-session')}\nThe replay is done: 429s only for one client.`);
  check('a message shows its text only', u.text === 'The replay is done: 429s only for one client.' && u.note === undefined, u);
  check('… and names its sender for the row ("Received message from …")', u.sender === child.title, u.sender);
  check('the head line says it is not from the user, in one line, and none of that reaches the row', /^\[[^\n]*Not from the user: [^\]\n]*\]$/.test(messageHead(child, 'peer session')) && !/Not from the user|session_send|no user authority/.test(u.text), messageHead(child, 'peer session'));
  u = unframe('session', `${messageHead(odd, 'peer session')}\nTwo\nlines.`);
  check('… with an odd title and a body of several lines', u.text === 'Two\nlines.', u);
  u = unframe('session', `${messageHead(undefined, '')}\nHello.`);
  check('… and from a session that is gone', u.text === 'Hello.' && u.sender === undefined, u);
  check('a report names its sub-session for the row too', unframe('session', note('aborted', 'Stopped early.')).sender === child.title);
  for (const rel of ['parent', 'sub-session', 'peer session', 'source session', 'fork']) {
    const head = messageHead(child, rel);
    check(`the head line for a message from a ${rel} is one line with "]" only at its end, and the row shows the text only`, /^\[[^\]\n]*\]$/.test(head) && unframe('session', `${head}\nHi.`).text === 'Hi.', head);
  }

  // ---------- the app's own lines about other sessions: a quiet notice ----------
  const paused = pauseNotice(odd.title, 'receiver');
  check('an exchange paused: shown as a quiet notice, without its brackets', appNotice('command', 'sessions', paused) === paused.slice(1, -1) && /^Paused the exchange with "Fix "the" \(odd\) \[title\]": /.test(appNotice('command', 'sessions', paused)), appNotice('command', 'sessions', paused));
  check('… for the sender too', appNotice('command', 'sessions', pauseNotice('B', 'sender'))?.endsWith("so this session's last message started no run. Write in either session to continue."), pauseNotice('B', 'sender'));
  const reportsPaused = `[Reports from sub-sessions are paused: ${NOTE_CAP} arrived here without a message from the user in between. They resume after the user's next message; session_list and session_read still show what the sub-sessions did.]`;
  check('reports paused: a quiet notice as well (no longer a bubble labelled "merged")', appNotice('command', 'sessions', reportsPaused)?.startsWith('Reports from sub-sessions are paused'));
  check('a merged summary is not a notice', appNotice('command', child.id, mergedText(child.title, 'r')) === null && appNotice('command', 'sessions', mergedText(child.title, 'r')) === null);
  check('nor is a message from a session, or a line of several lines', appNotice('session', 'sessions', paused) === null && appNotice('command', 'sessions', '[a\nb]') === null);

  // ---------- a command that ended ----------
  const { commandEndText } = require(path.join(projectDir, 'dist/main/agent/command-ends.js'));
  const over = commandEndText('tab-2', { command: 'npm run build -- "a]b"\n  --all', output: '[done]\nok', exitCode: 1, elapsedMs: 200_400 });
  check('a command that ended: its first line as a quiet notice, not what it printed', appNotice('terminal', 'tab-2', over) === 'Terminal tab-2: "npm run build -- "a]b" --all" ended with exit code 1 after 3 min 20 s', appNotice('terminal', 'tab-2', over));
  check('the model gets the output too', over.endsWith(']\n[done]\nok') && commandEndText('tab-1', { command: 'true', output: '', exitCode: 0, elapsedMs: 9000 }) === '[Terminal tab-1: "true" ended with exit code 0 after 9 s]\n(it printed nothing)', over);

  // ---------- a merged summary ----------
  u = unframe('command', mergedText(child.title, '## What it did\n\n- Replayed an hour of traffic.'));
  check('a merge shows the summary only', u.text === '## What it did\n\n- Replayed an hour of traffic.', u);

  // ---------- a scheduled task ----------
  const prompt = 'Run npm audit and summarise anything high or critical.\n\nKeep it short.';
  u = unframe('schedule', frameMessage({ name: 'Nightly dependency audit', describe: 'every day at 03:00', prompt }));
  check('a scheduled run shows the prompt the schedule holds', u.text === prompt, u);
  u = unframe('schedule', frameMessage({ name: 'Odd "name" (x)', describe: 'once on Nov 6 at 09:00 (in 2 hours)', prompt: 'One line.' }));
  check('… with an odd name and a description in parentheses', u.text === 'One line.', u);

  // ---------- anything else stays as it is ----------
  const plain = '[Sub-session "x" (y) finished a turn: done]\nnot quite the frame';
  check('a text that only looks like a frame is left alone', unframe('session', plain).text === plain);
  check('a typed message is never touched', unframe('user', note('done', 'Hi.')).text === note('done', 'Hi.') && unframe(undefined, 'Hello').text === 'Hello');
  check('a frame under another origin is left alone', unframe('remote', mergedText('T', 'r')).text === mergedText('T', 'r') && unframe('mod', 'x').text === 'x');
  check('nothing at all gives an empty text', unframe('session', undefined).text === '' && unframe('schedule', null).text === '');

  // ---------- a dream's digest ----------
  const { buildDigest } = require(path.join(projectDir, 'dist/main/dreaming/digest.js'));
  const digest = buildDigest({ cwd: '/p', mode: 'approve', lookFor: { skills: true, mods: false, memory: true }, sessions: [], existing: { skills: [], mods: [], instructions: [] }, budget: 100000 }).text;
  u = unframe('dream', digest);
  check('a dream\'s digest shows without its frame and the line that asks for the review', u.text.startsWith('Look for: skills, memory (mods turned off by the user).') && !/\[Dream\]|Review these sessions/.test(u.text), u.text.slice(0, 120));

  // ---------- "Keep fixing until green" on a pull request's card ----------
  const { keepFixingMessage, fixMessage } = require(path.join(projectDir, 'dist/main/outputs/chat-cards/failed-checks.js'));
  const failed = { ref: { owner: 'acme', repo: 'api', number: 128, url: 'https://github.com/acme/api/pull/128' }, broken: 1, total: 6 };
  u = unframe('checks', keepFixingMessage(failed, '/tmp/x.txt', 2, 3));
  check('a message about failed checks shows as the Fix button sends it, the try in the label', u.text === fixMessage(failed, '/tmp/x.txt') && u.note === 'try 2 of 3', u);

  // ---------- The check of the session's goal (/goal) ----------
  const { goalMessage, resumeMessage, newGoal } = require(path.join(projectDir, 'dist/main/agent/goal.js'));
  const goal = { ...newGoal('npm test passes\n\nand the linter is clean'), checks: 3 };
  u = unframe('goal', goalMessage(goal, '2 tests fail [api].'));
  check('a goal check shows what it said, its number in the label', u.text === 'Not met yet: 2 tests fail [api].' && u.note === 'check 3', u);
  u = unframe('goal', goalMessage({ ...goal, check: 'npm test' }, 'npm test ended with exit code 1.\n\nThe end of its output:\n```\n2 failed\n```'));
  check('… and with a command the end of its output', u.text === 'Not met yet: npm test ended with exit code 1.\n\nThe end of its output:\n```\n2 failed\n```' && u.note === 'check 3', u);
  u = unframe('goal', resumeMessage(goal));
  check('a goal the user resumed', u.text === 'Go on with the goal.' && u.note === undefined, u);

  // ---------- what the agent that started a flow hears of the run ----------
  const { tellStarter } = require(path.join(projectDir, 'dist/main/flows/tell.js'));
  const news = (over = {}) => {
    let sent;
    const run = { id: '20261226-060643-36aca9', flow: { name: 'claim', steps: [] }, about: '1042', state: 'waiting', spent: { tokens: 1200, minutes: 3, usd: 0.41 }, signoff: { step: 'Sign', person: 'claims lead' }, steps: [], ...over };
    const state = { id: run.id, flow: run.flow, tell: true, sessionId: 's1', words: {}, results: new Map(), steps: [], done: [] };
    tellStarter({ store: { get: () => ({}) }, runtime: { isRunning: () => false, send: (_id, text) => ((sent = text), { ok: true }) } }, { now: state, run: () => run, told: () => {} }, { folderOf: () => '/x/flows/r1' });
    return sent;
  };
  u = unframe('flow', news());
  check('a flow that waits: the run by its name, and what for, in a line', u.sender === 'claim · 1042' && u.note === 'waits for you: Sign' && u.run === '20261226-060643-36aca9', u);
  check('… which opens to the whole text, with the name the tab has', u.text.startsWith('"claim · 1042" waits for a signature on "Sign" (claims lead).') && u.text.includes('Only the user can answer it, in the Flow tab.') && !/\[Flow|Flows panel/.test(u.text), u.text);
  for (const [state, words] of [['done', 'is done'], ['stuck', 'is stuck'], ['paused', 'is paused'], ['failed', 'ended in an error'], ['stopped', 'was stopped']]) {
    u = unframe('flow', news({ state, signoff: undefined, reason: '"Check" does not approve.' }));
    check(`… one that ${words}`, u.sender === 'claim · 1042' && u.note === words, u);
  }
  u = unframe('flow', news({ state: 'stuck', about: 'the "red" one (2)' }));
  check('… with quotes in its name, and a question where it is stuck', u.sender === 'claim · the "red" one (2)' && u.note === 'is stuck', u);
  u = unframe('flow', '[Flow "claim", run 20261226-060643-36aca9] "claim" waits for a signature on "Sign" (claims lead).\n\nOnly the user can answer it, in the Flows panel. You hear of this run only once.');
  check('… and one an older version sent, without what it was started with', u.sender === 'claim' && u.note === 'waits for you: Sign', u);
  u = unframe('flow', '[Flow "claim", run r-1] Something new.');
  check('… words nobody knows yet: the name and the text', u.sender === 'claim' && u.note === undefined && u.run === 'r-1' && u.text === 'Something new.', u);
  check("a step's own message is not news of a run", unframe('flow', '[Flow "claim", step "Write"] Look.').run === undefined);

  // ---------- the phone page reads every frame above the same way ----------
  const page = fs.readFileSync(path.join(projectDir, 'remote/app.js'), 'utf8');
  const from = page.indexOf('  const FRAME = {');
  const to = page.indexOf('\n  }\n', page.indexOf('  function unframe(', from)) + 4;
  const phone = new Function(`${page.slice(from, to)}\nreturn unframe;`)();
  const differ = tried.filter(([origin, text]) => JSON.stringify(phone(origin, text)) !== JSON.stringify(desktop.unframe(origin, text)));
  check(`the phone page unframes all ${tried.length} texts as the window does`, from > 0 && tried.length > 20 && !differ.length, differ.map(([o, t]) => [o, String(t).slice(0, 60)]));

  done();
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
