// noteChange and rewindSession on a session made by hand: what is kept before a change, and going back to it, also over
// what something else did to the files meanwhile. Run: node test/rewind-and-tasks.js [projectDir]
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const sessions = require(path.join(projectDir, 'dist/main/sessions'));
const { check, done } = require('./support/check.js');
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);

(async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-tick2-')));
  const cwd = path.join(tmp, 'project');
  const trash = (process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash'));
  fs.mkdirSync(cwd);
  const f = (rel) => path.join(cwd, rel);
  fs.writeFileSync(f('a.txt'), 'a0');
  fs.writeFileSync(f('bin.dat'), Buffer.from([1, 0, 2]));
  const msg = (role, content) => ({ role, content });
  const t0 = { at: 0, createdAt: 1, text: 'first', files: {} };
  const s = { id: 's', title: 't', createdAt: 0, updatedAt: 0, messages: [msg('user', 'first'), msg('assistant', 'x')], turns: [t0] };
  /** The agent writes a file in a turn, as the file tools do it */
  const writes = async (session, turn, rel, data) => {
    await sessions.noteChange(session, turn, f(rel), Buffer.from(data));
    fs.writeFileSync(f(rel), data);
  };

  // turn 0: creates new.txt, edits a.txt twice, touches a binary
  await writes(s, t0, 'new.txt', 'n1');
  await writes(s, t0, 'a.txt', 'a0.5');
  await writes(s, t0, 'bin.dat', Buffer.from([1, 0, 3]));
  await writes(s, t0, 'a.txt', 'a1');
  check('kept: absent file null, first content, binary by name only', t0.files[f('new.txt')] === null && t0.files[f('a.txt')] === 'a0' && t0.skipped.length === 1, t0);

  await require('./rewind-and-tasks-2.js')({ cwd, f, s, writes, read, trash, msg, sessions, check });
  fs.rmSync(tmp, { recursive: true, force: true });
  await require('./rewind-and-tasks-3.js')({ check, done });
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
