// A file's change as the rows a diff draws and the words beside it (src/renderer/widgets/change-rows.ts): the file's own
// line numbers, a row for the lines between two pieces, and what is said when lines alone do not say it.
// Run: npm run build && node test/change-rows.js
const fs = require('node:fs');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');

(async () => {
  const src = fs.readFileSync(path.join(projectDir, 'dist/renderer/widgets/change-rows.js'), 'utf8');
  const { changeRows, changeNote } = await import('data:text/javascript,' + encodeURIComponent(src));
  const change = {
    kind: 'overwrite', added: 3, removed: 1,
    hunks: [{ old: 7, new: 7, lines: [' a', '-b', '+B', ' c'] }, { old: 28, new: 28, lines: [' x', '+y', '+z', ' '] }],
  };
  const rows = changeRows(change);
  check('a removed line has the number it had, every other the one it gets', same(rows.map((r) => `${r.kind} ${r.no ?? ''} ${r.text}`), ['ctx 7 a', 'del 8 b', 'add 8 B', 'ctx 9 c', 'ctx  18 unchanged lines', 'ctx 28 x', 'add 29 y', 'add 30 z', 'ctx 31 ']), rows);
  check('the row between two pieces is no line of the file', rows.filter((r) => r.gap).length === 1 && !rows[0].gap);
  const said = (more, asked) => changeNote({ kind: 'overwrite', added: 0, removed: 0, hunks: [], ...more }, asked);
  check('lines that say all of it need no words', changeNote(change) === '' && changeNote(change, true) === '');
  check('what they do not say is said', /too large/.test(said({ unshown: 'large' }, true)) && /not a text file/.test(said({ unshown: 'binary' })) && said({ added: 9, cut: 1 }) === '1 more changed line is not kept here. The Diff pane shows the file.' && said({ added: 1, ends: true }) === 'Its line ends change too.');
  check('… and that nothing changes', said({}, true) === 'Nothing in the file changes.' && said({ ends: true }) === 'Only its line ends changed.' && said({ kind: 'new' }) === 'An empty file.');
  process.exit(done() ? 1 : 0);
})();
