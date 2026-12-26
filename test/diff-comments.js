// Comments on the diff's lines, without the window: where a comment sits after the file changed, and the message a set
// of them makes. The pane itself: test/live/diff-comments.js. Run: node test/diff-comments.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-dc-'));
  fs.copyFileSync(path.join(projectDir, 'dist/renderer/side-pane/diff-comments-model.js'), path.join(dir, 'm.mjs'));
  const { placeOf, commentsMessage } = await import(pathToFileURL(path.join(dir, 'm.mjs')).href);

  const row = (kind, no, text) => ({ kind, no, text });
  const rows = [row('ctx', 1, 'const a = 1;'), row('del', 2, 'const limit = 5;'), row('add', 2, 'const limit = 10;'), row('ctx', 3, ''), row('ctx', 4, '}'), row('add', 40, 'const limit = 10;')];
  const at = (kind, no, line) => placeOf(rows, { kind, no, line });
  check('a comment sits on its line', at('add', 2, 'const limit = 10;') === 2 && at('del', 2, 'const limit = 5;') === 1);
  check('… follows it when lines moved, to the nearest one with its text', at('add', 9, 'const limit = 10;') === 2 && at('add', 30, 'const limit = 10;') === 5);
  check('… also once the line counts as unchanged, but a removed line is not the new one', at('add', 1, 'const a = 1;') === 0 && at('del', 1, 'const a = 1;') === -1);
  check('a line that is gone has no place', at('add', 2, 'const limit = 11;') === -1);
  check('a blank line or a brace only close by', at('ctx', 5, '') === 3 && at('ctx', 30, '') === -1 && at('ctx', 30, '}') === -1);

  const c = (over = {}) => ({ id: 'c1', path: '/p/src/rate.ts', relPath: 'src/rate.ts', kind: 'add', no: 42, line: '  if (hits > 100) return tooMany(res);', text: 'Read the limit from config, please.', ...over });
  let m = commentsMessage([c()]);
  check('one comment: the file, the line, its text and what was said', m === 'Comment on src/rate.ts, line 42: `if (hits > 100) return tooMany(res);`\n\nRead the limit from config, please.', m);
  m = commentsMessage([c(), c({ kind: 'del', no: 7, line: 'use(`x`)', text: 'Why was this\nremoved?' }), c({ relPath: 'b.md', no: 3, line: '  ', text: 'No blank line here.' })]);
  check('several: numbered, a removed line said to be one, backticks fenced, a blank line without a quote', m === 'Comments on the changes:\n\n1. src/rate.ts, line 42: `if (hits > 100) return tooMany(res);`\nRead the limit from config, please.\n\n2. src/rate.ts, removed line 7: `` use(`x`) ``\nWhy was this\nremoved?\n\n3. b.md, line 3\nNo blank line here.', m);
  check('a long line is cut in the quote', commentsMessage([c({ line: 'x'.repeat(5000) })]).length < 400);
  fs.rmSync(dir, { recursive: true, force: true });
  // ---------- The tracked changes in a Word document's lines (src/renderer/widgets/tracked-text.ts) ----------
  const T = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer/widgets/tracked-text.js'), 'utf8')));
  const both = 'delivers {++goods++}(Ann Lee){--wares--}(Ben Ng) within 30 days';
  check('tracked: what was added and taken out, by whom', JSON.stringify(T.trackedParts(both, T.saysWho([both]))) === JSON.stringify([{ text: 'delivers ' }, { text: 'goods', change: 'ins', by: 'Ann Lee' }, { text: 'wares', change: 'del', by: 'Ben Ng' }, { text: ' within 30 days' }]), T.trackedParts(both, true));
  const one = ['within {--30--}{++45++} days', 'the {++price++}(net)'];
  check('tracked: with one author the marks name nobody, and brackets after one are text', !T.saysWho(one) && JSON.stringify(T.trackedParts(one[1], false)) === JSON.stringify([{ text: 'the ' }, { text: 'price', change: 'ins' }, { text: '(net)' }]));
  check('tracked: a line without a mark is as it is', JSON.stringify(T.trackedParts('a {b} --c--', true)) === JSON.stringify([{ text: 'a {b} --c--' }]) && !T.saysWho(['plain']));

  done();
})();
