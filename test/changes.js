// The change tracker behind the Diff pane and the Outputs panel: snapshots, the changed-file list, diff and revert,
// with the project reached through a symlink (as /tmp and /var are on macOS) and files written into folders that did
// not exist when the snapshot was taken. Run: node test/changes.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { listChanges, changedFileCount, diffOf, revertChange, undoChangePart, putChangeBack, writtenBy, writtenSince } = require(path.join(projectDir, 'dist/main/workspace/changes.js'));
const { noteChange } = require(path.join(projectDir, 'dist/main/sessions'));
const { undoPart } = require(path.join(projectDir, 'dist/main/workspace/change-parts.js'));
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { check, done } = require('./support/check.js');

(async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-changes-')));
  const real = path.join(tmp, 'real');
  const link = path.join(tmp, 'link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  const trash = path.join(tmp, 'trash');
  process.env.SILO_HARNESS_TRASH_DIR = trash;
  /** What is in the Trash, taken out of it: name → bytes */
  const inTrash = () => {
    const found = {};
    for (const n of fs.existsSync(trash) ? fs.readdirSync(trash) : []) {
      found[n.replace(/-\d+-[a-z0-9]+$/, '')] = fs.readFileSync(path.join(trash, n));
      fs.rmSync(path.join(trash, n));
    }
    return found;
  };
  /** The agent writes a file, as the file tools do it */
  const agentWrites = async (s, file, data) => {
    await noteChange(s, null, file, Buffer.from(data));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const says = (p) => p.then(() => 'no error', (e) => e.message);
  const session = {};

  // An existing file, edited through the symlinked path
  fs.writeFileSync(path.join(real, 'a.txt'), 'one\ntwo\n');
  await agentWrites(session, path.join(link, 'a.txt'), 'one\ntwo\nthree\n');

  // A new file in a folder that does not exist yet when the snapshot is taken
  await agentWrites(session, path.join(link, 'new', 'deep', 'b.txt'), 'x\ny\n');

  check('snapshot keys are real paths, also for a file whose folder did not exist', JSON.stringify(Object.keys(session.changes).sort()) === JSON.stringify([path.join(real, 'a.txt'), path.join(real, 'new', 'deep', 'b.txt')]), Object.keys(session.changes));

  let list = await listChanges(session, link);
  check('both files are listed with paths relative to the project', JSON.stringify(list.map((e) => e.relPath)) === JSON.stringify(['a.txt', 'new/deep/b.txt']), list.map((e) => e.relPath));
  const a = list.find((e) => e.relPath === 'a.txt');
  const b = list.find((e) => e.relPath === 'new/deep/b.txt');
  check('the edit counts one added line', a?.status === 'modified' && a.additions === 1 && a.deletions === 0, a);
  check('the new file counts as added', b?.status === 'added' && b.additions === 2, b);
  check('the count matches the list', changedFileCount(session, link) === 2);

  const diff = await diffOf(session, link, b.path);
  check('the diff of the new file is found by the path the list gave', diff.status === 'added' && diff.original === '' && diff.current === 'x\ny\n', { status: diff.status, relPath: diff.relPath });
  const viaLink = await diffOf(session, link, path.join(link, 'a.txt'));
  check('… and by the symlinked path', viaLink.original === 'one\ntwo\n' && viaLink.current === 'one\ntwo\nthree\n');

  list = await revertChange(session, link, b.path);
  check('reverting the new file removes it', !fs.existsSync(path.join(real, 'new', 'deep', 'b.txt')) && list.length === 1 && list[0].relPath === 'a.txt', list.map((e) => e.relPath));
  list = await revertChange(session, link, path.join(link, 'a.txt'));
  check('reverting the edit puts the text back', fs.readFileSync(path.join(real, 'a.txt'), 'utf8') === 'one\ntwo\n' && list.length === 0);
  const gone = inTrash();
  check('what stood there both times is in the Trash', String(gone['b.txt']) === 'x\ny\n' && String(gone['a.txt']) === 'one\ntwo\nthree\n', Object.keys(gone));

  // A session saved by an earlier version can hold a key that was never resolved (the path as written, through the link)
  const old = { changes: { [path.join(link, 'late', 'c.txt')]: { original: null } } };
  fs.mkdirSync(path.join(real, 'late'));
  fs.writeFileSync(path.join(real, 'late', 'c.txt'), 'c\n');
  list = await listChanges(old, link);
  check('an unresolved key from an older session still lists relative', list.length === 1 && list[0].relPath === 'late/c.txt' && list[0].path === path.join(real, 'late', 'c.txt'), list);
  const oldDiff = await diffOf(old, link, list[0].path);
  check('… and its diff and revert find the snapshot', oldDiff.status === 'added' && oldDiff.others === true && (await revertChange(old, link, list[0].path, true)).length === 0 && !fs.existsSync(path.join(real, 'late', 'c.txt')));

  // Outside the project the path stays absolute
  const outside = path.join(tmp, 'elsewhere.txt');
  const s2 = {};
  await agentWrites(s2, outside, 'z\n');
  list = await listChanges(s2, link);
  check('a file outside the project keeps its full path', list.length === 1 && list[0].relPath === outside, list.map((e) => e.relPath));

  // ---- One change undone, the others left ----
  // The window's own modules make the rows and the change, as in the pane
  const mods = path.join(tmp, 'mods');
  fs.mkdirSync(path.join(mods, 'side-pane'), { recursive: true });
  fs.writeFileSync(path.join(mods, 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(projectDir, 'dist/renderer/side-pane/diff-undo-model.js'), path.join(mods, 'side-pane/diff-undo-model.js'));
  const diffSrc = fs.readFileSync(path.join(projectDir, 'dist/renderer/widgets/diff.js'), 'utf8').replace(/^import .*$/gm, '');
  fs.writeFileSync(path.join(mods, 'diff.js'), diffSrc);
  const { partAt } = await import(pathToFileURL(path.join(mods, 'side-pane/diff-undo-model.js')).href);
  const { lineDiff, numberRows } = await import(pathToFileURL(path.join(mods, 'diff.js')).href);
  const flat = (t) => t.replace(/\r\n/g, '\n').replace(/\n$/, '');
  const partsOf = (was, now) => {
    const rows = numberRows(lineDiff(flat(was), flat(now)), 1);
    const parts = [];
    for (let i = 0; i < rows.length; i++) {
      const p = partAt(rows, i);
      if (!p) continue;
      parts.push(p.part);
      i = p.to;
    }
    return parts;
  };
  const was = 'a\nb\nc\nd\ne\nf\ng\n';
  const now = 'a\nB1\nB2\nc\nd\nf\ng\nh\n'; // b changed into two lines, e removed, h added at the end
  const parts = partsOf(was, now);
  check('the rows make three changes', parts.length === 3 && JSON.stringify(parts[0]) === JSON.stringify({ oldStart: 2, newStart: 2, oldLines: ['b'], newLines: ['B1', 'B2'] }), parts);
  check('undo a changed line: the others stay', undoPart(was, now, parts[0]) === 'a\nb\nc\nd\nf\ng\nh\n');
  check('undo a removed line: it is back in its place', undoPart(was, now, parts[1]) === 'a\nB1\nB2\nc\nd\ne\nf\ng\nh\n');
  check('undo lines added at the end', undoPart(was, now, parts[2]) === 'a\nB1\nB2\nc\nd\nf\ng\n');
  check('the file changed since (other lines there): not touched', undoPart(was, now.replace('B2', 'B3'), parts[0]) === null && undoPart(was, `new\n${now}`, parts[1]) !== undoPart(was, now, parts[1]) && undoPart(was, 'a\n', parts[0]) === null);

  // Every file this can meet: undoing all changes, one after the other in any order, gives the original back
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  const wrong = [];
  for (let k = 0; k < 600; k++) {
    const eol = k % 3 === 0 ? '\r\n' : '\n';
    const lines = Array.from({ length: rnd(9) }, () => ['x', 'y', '', '}', 'z'][rnd(5)]);
    const next = lines.flatMap((l) => (rnd(3) ? [l] : rnd(2) ? [] : [`${l}!`, 'new']));
    if (!rnd(3)) next.push('end');
    const text = (ls, last) => ls.map((l) => l + eol).join('').replace(/\r?\n$/, (e) => (last ? e : ''));
    const from = text(lines, rnd(4) > 0);
    let to = text(next, rnd(4) > 0);
    const first = to;
    for (let left = partsOf(from, to); left.length; left = partsOf(from, to)) {
      const out = undoPart(from, to, left[rnd(left.length)]);
      if (out === null || partsOf(from, out).length >= left.length) {
        wrong.push([from, first, to, out]);
        break;
      }
      to = out;
    }
    if (flat(to) !== flat(from)) wrong.push([from, first, to]);
  }
  check('600 made-up files: undoing change after change ends at the original', wrong.length === 0, wrong.slice(0, 2));
  check('a file checked out with other line endings keeps them', undoPart('a\nb\nc\n', 'a\r\nX\r\nc\r\n', { oldStart: 2, newStart: 2, oldLines: ['b'], newLines: ['X'] }) === 'a\r\nb\r\nc\r\n');
  check('the end of the file is as it was: no line break stays none', undoPart('a', 'a\nb\n', { oldStart: 2, newStart: 2, oldLines: [], newLines: ['b'] }) === 'a' && undoPart('a\nb', 'a\n', { oldStart: 2, newStart: 2, oldLines: ['b'], newLines: [] }) === 'a\nb');

  // On disk, against the session's snapshot
  const s3 = { id: 's3' };
  const f = path.join(real, 'parts.txt');
  const read = () => fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, was);
  fs.chmodSync(f, 0o755);
  await agentWrites(s3, f, now);
  list = await undoChangePart(s3, link, path.join(link, 'parts.txt'), parts[1]);
  check('on disk: that change alone is undone, and the list counts the rest', read() === 'a\nB1\nB2\nc\nd\ne\nf\ng\nh\n' && list[0].additions === 3 && list[0].deletions === 1 && (fs.statSync(f).mode & 0o777) === 0o755, list);
  check('the same change again: refused, with the reason', /parts\.txt has changed since\. Look at the diff again\./.test(await says(undoChangePart(s3, link, f, parts[2]))) && read().endsWith('g\nh\n'));
  list = await putChangeBack(s3, link);
  check('put back: the file is as the agent left it', read() === now && list[0].deletions === 2);
  check('… once', /nothing to put back/.test(await says(putChangeBack(s3, link))));
  await undoChangePart(s3, link, f, parts[0]);
  fs.appendFileSync(f, 'more\n');
  check('not over what was written since', /has changed since/.test(await says(putChangeBack(s3, link))) && read().endsWith('more\n'));
  fs.writeFileSync(f, was.replace('b', 'B'));
  list = await undoChangePart(s3, link, f, partsOf(was, read())[0]);
  check('the last change undone: the file is off the list', read() === was && list.every((e) => e.path !== f));
  fs.writeFileSync(f, Buffer.from([0x61, 0x0a, 0xff, 0x0a]));
  await undoChangePart(s3, link, f, { oldStart: 2, newStart: 1, oldLines: ['b'], newLines: ['a'] });
  check('a file that is not UTF-8: the rest of its bytes stay', fs.readFileSync(f).equals(Buffer.from([0x62, 0x0a, 0xff, 0x0a])), fs.readFileSync(f));
  await agentWrites(s3, path.join(real, 'made.txt'), 'one\n');
  check('a new file has no change of its own to undo', /was added: undo the whole file/.test(await says(undoChangePart(s3, link, path.join(real, 'made.txt'), { oldStart: 1, newStart: 1, oldLines: [], newLines: ['one'] }))));

  // A file only git knows of: against the last commit
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'g.txt'), was);
  git('add', '-A');
  git('commit', '-qm', 'first');
  fs.writeFileSync(path.join(repo, 'g.txt'), now);
  list = await undoChangePart({ id: 's4' }, repo, path.join(repo, 'g.txt'), parts[0]);
  check('a file changed by a command: against the last commit', fs.readFileSync(path.join(repo, 'g.txt'), 'utf8') === 'a\nb\nc\nd\nf\ng\nh\n' && list[0].source === 'git' && list[0].additions === 1, list);

  // ---- Revert and somebody else's work ----
  inTrash();
  const s5 = { id: 's5' };
  const t = path.join(real, 'shared.txt');
  fs.writeFileSync(t, 'v0\n');
  await agentWrites(s5, t, 'v1\n');
  check('others: the session\'s own version says nothing', (await diffOf(s5, link, t)).others === undefined);
  fs.writeFileSync(t, 'v1\nby hand\n');
  check('others: the user changed it since: the diff says so', (await diffOf(s5, link, t)).others === true);
  check('… Revert does not happen without the user knowing', /Something else has changed shared\.txt since/.test(await says(revertChange(s5, link, t))) && fs.readFileSync(t, 'utf8') === 'v1\nby hand\n');
  await revertChange(s5, link, t, true);
  check('… and with it, their version is in the Trash', fs.readFileSync(t, 'utf8') === 'v0\n' && String(inTrash()['shared.txt']) === 'v1\nby hand\n');
  await agentWrites(s5, t, 'v2\n');
  check('… after which the file is the session\'s again', (await diffOf(s5, link, t)).others === undefined);
  fs.writeFileSync(t, 'v2\nby hand\n');
  await agentWrites(s5, t, 'v2\nby hand\nv3\n');
  check('others: changed by hand between two changes of the agent: still said', (await diffOf(s5, link, t)).others === true);
  const s6 = { id: 's6' };
  const latin = path.join(real, 'latin.txt');
  fs.writeFileSync(latin, Buffer.from('caf\xe9\none\n', 'latin1'));
  await agentWrites(s6, latin, Buffer.from('caf\xe9\ntwo\n', 'latin1'));
  const ld = await diffOf(s6, link, latin);
  check('a file that is not UTF-8 shows its letters, and one changed line', ld.original === 'café\none\n' && ld.additions === 1 && ld.deletions === 1, ld);
  await revertChange(s6, link, latin);
  check('… and Revert gives its bytes back', fs.readFileSync(latin).equals(Buffer.from('caf\xe9\none\n', 'latin1')) && (await listChanges(s6, link)).length === 0);

  // The Trash cannot take it: the file stays
  const blocked = path.join(tmp, 'blocked');
  fs.writeFileSync(blocked, '');
  process.env.SILO_HARNESS_TRASH_DIR = blocked;
  await agentWrites(s6, latin, 'mine\n');
  check('no Trash, no Revert', (await says(revertChange(s6, link, latin))) !== 'no error' && fs.readFileSync(latin, 'utf8') === 'mine\n');
  process.env.SILO_HARNESS_TRASH_DIR = trash;

  // ---- Reverting what git knows: every way a file can be changed there ----
  inTrash();
  git('add', '-A');
  git('commit', '-qm', 'second');
  const at = (n) => path.join(repo, n);
  const s7 = { id: 's7' };
  fs.writeFileSync(at('staged [new].txt'), 'new\n');
  git('add', '-A');
  fs.writeFileSync(at('staged n.txt'), 'untouched\n');
  list = await revertChange(s7, repo, at('staged [new].txt'));
  check('git: a new file that is staged is taken back, out of the index too', !fs.existsSync(at('staged [new].txt')) && list.length === 1 && list[0].relPath === 'staged n.txt' && String(inTrash()['staged [new].txt']) === 'new\n', list);
  git('add', '-A');
  fs.writeFileSync(at('staged n.txt'), 'changed again\n');
  list = await revertChange(s7, repo, at('staged n.txt'));
  check('git: … also when it was changed after that', !fs.existsSync(at('staged n.txt')) && list.length === 0 && String(inTrash()['staged n.txt']) === 'changed again\n', list);
  fs.writeFileSync(at('ghost.txt'), 'x\n');
  git('add', '-A');
  fs.rmSync(at('ghost.txt'));
  list = await revertChange(s7, repo, at('ghost.txt'));
  check('git: … and when it is gone already', list.length === 0 && git('status', '--porcelain') === '', list);
  fs.writeFileSync(at('g.txt'), 'staged\n');
  git('add', '-A');
  fs.writeFileSync(at('g.txt'), 'and more\n');
  list = await revertChange(s7, repo, at('g.txt'));
  check('git: a staged change of a file it has: the last commit again, what was there in the Trash', list.length === 0 && String(inTrash()['g.txt']) === 'and more\n', list);
  fs.rmSync(at('g.txt'));
  list = await revertChange(s7, repo, at('g.txt'));
  check('git: a removed file is back', list.length === 0 && fs.existsSync(at('g.txt')) && Object.keys(inTrash()).length === 0);
  fs.writeFileSync(at('loose.txt'), 'loose\n');
  await revertChange(s7, repo, at('loose.txt'));
  check('git: a file it does not know goes to the Trash', !fs.existsSync(at('loose.txt')) && String(inTrash()['loose.txt']) === 'loose\n');


  // What the session wrote, and what lay there uncommitted before it
  {
    const old = new Date('2020-01-01');
    fs.writeFileSync(at('before.txt'), 'mine\n');
    fs.writeFileSync(at('src.txt'), 'mine\n');
    fs.writeFileSync(at('gone.txt'), 'x\n');
    git('add', 'gone.txt');
    git('commit', '-qm', 'gone');
    await new Promise((r) => setTimeout(r, 30));
    const since = Date.now();
    await new Promise((r) => setTimeout(r, 30));
    const s = { id: 's' };
    await agentWrites(s, at('own.txt'), 'by its tools\n');
    fs.writeFileSync(at('made.txt'), 'by a command\n');
    fs.copyFileSync(at('src.txt'), at('copy.txt'));
    fs.utimesSync(at('copy.txt'), old, old);
    fs.rmSync(at('gone.txt'));
    list = await listChanges(s, repo);
    check('git tells of all of them', list.map((e) => e.relPath).join() === 'before.txt,copy.txt,gone.txt,made.txt,own.txt,src.txt', list.map((e) => e.relPath));
    s.byCommand = await writtenSince(list, since);
    check('… a command wrote those that changed since, a copy with an old date too; one that is gone is none', s.byCommand.map((f) => path.basename(f)).join() === 'copy.txt,made.txt', s.byCommand);
    const names = (...sessions) => writtenBy(list, sessions).map((e) => e.relPath).join();
    check('the session wrote what its tools and commands did, not what lay there before', names(s) === 'copy.txt,made.txt,own.txt', names(s));
    const child = { id: 'c' };
    await agentWrites(child, at('src.txt'), 'by a sub-session\n');
    check('… and what a sub-session of it wrote', names(s, child) === 'copy.txt,made.txt,own.txt,src.txt', names(s, child));
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
