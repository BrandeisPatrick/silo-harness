// Undo under a call that was "always allowed": it takes back what that answer saved and nothing else, so the next call
// like it asks again; a rule that was there before stays. Run: node test/undo-rule.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-undo-rule-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
const { check, done, same, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { startMock } = require('./support/mock-model.js');
const { SessionRuntime } = dist('agent/runtime.js');
const { SessionStore } = dist('sessions/sessions.js');
const { savedBetween } = dist('agent/saved-answer.js');

(async () => {
  // ---------- 1. What an answer added, and only that ----------
  const was = { allowRules: { '/a': { allow: ['Edit'] }, '/b': { allow: ['Bash(cp:*)'] } }, browser: { search: 'x', alwaysAllowed: ['https://a.test'] } };
  const now = { ...was, allowRules: { ...was.allowRules, '/a': { allow: ['Edit', 'Bash(npm:*)'], reasons: ['uses sudo'] } } };
  const later = { ...now, allowRules: { ...now.allowRules, '/a': { allow: ['Edit', 'Bash(npm:*)', 'Bash(git:*)'], reasons: ['uses sudo'], deny: ['Read(x)'] } } };
  check('what came after the answer stays', same(savedBetween(was, now, '/a')(later).allowRules, { '/a': { allow: ['Edit', 'Bash(git:*)'], deny: ['Read(x)'] }, '/b': { allow: ['Bash(cp:*)'] } }), savedBetween(was, now, '/a')(later).allowRules);
  check('a folder with nothing left goes', same(savedBetween({}, { allowRules: { '/a': { allow: ['Edit'] } } }, '/a')({ allowRules: { '/a': { allow: ['Edit'] } } }).allowRules, {}));
  const site = { ...was, browser: { ...was.browser, alwaysAllowed: ['https://a.test', 'https://b.test'] } };
  check('a website', same(savedBetween(was, site, '/a')(site).browser, was.browser));
  const skill = { skillTools: { k: ['Bash(npm test)', 'Edit'], other: ['Read'] } };
  check("a skill's tools", same(savedBetween({ skillTools: { k: ['Edit'], other: ['Read'] } }, skill, '/a')(skill).skillTools, { k: ['Edit'], other: ['Read'] }));
  check('nothing saved: nothing to undo', savedBetween(was, was, '/a') === null);

  // ---------- 2. In a session ----------
  const mock = await startMock();
  const cwd = path.join(tmp, 'project');
  fs.mkdirSync(cwd);
  let config = testConfig({ workingDirectory: cwd, permissionMode: 'ask', allowRules: { [cwd]: { allow: ['Edit'] } }, provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' }, autoTitles: false, autoCompact: false });
  const store = new SessionStore(path.join(tmp, 'sessions'));
  const rt = new SessionRuntime({ store, config: () => config, skills: () => [], browser: () => null, updateConfig: (fn) => (config = fn(config)) });
  const cards = [];
  let ended = 0;
  let answer = [false];
  rt.onEvent((_id, ev) => {
    if (ev.type === 'approval_request') {
      cards.push(ev.id);
      setImmediate(() => rt.respondApproval(ev.id, ...answer));
    }
    if (ev.type === 'run_end') ended++;
  });
  let n = 0;
  const run = async (command, ...how) => {
    answer = how;
    const [before, runs] = [cards.length, ended];
    mock.state.replies.push({ content: '', toolCalls: [{ id: `c${++n}`, name: 'bash', args: JSON.stringify({ command }) }] }, { content: 'Done.' });
    rt.send(rt.foregroundId(), `run ${n}`);
    await waitFor(() => ended > runs && !rt.isRunning(rt.foregroundId()), 8000, `run ${n}`);
    return cards.length - before;
  };
  check('the first call asks and is always allowed', (await run('mkdir one', true, true, 'project')) === 1 && fs.existsSync(path.join(cwd, 'one')));
  const saved = cards.at(-1);
  check('the rule is saved, and the next call does not ask', same(config.allowRules[cwd].allow, ['Edit', 'Bash(mkdir:*)']) && (await run('mkdir two', false)) === 0, config.allowRules);
  check('Undo takes the rule back and leaves the others', rt.undoAnswer(saved) === true && same(config.allowRules[cwd].allow, ['Edit']), config.allowRules);
  check('…and the next call asks again, in the same session', (await run('mkdir three', false)) === 1 && !fs.existsSync(path.join(cwd, 'three')));
  check('a second Undo does nothing', rt.undoAnswer(saved) === false);
  await run('mkdir four', true, true, 'session');
  check('an answer for the session alone saved nothing to undo', rt.undoAnswer(cards.at(-1)) === false && (await run('mkdir five', false)) === 0);
  mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
