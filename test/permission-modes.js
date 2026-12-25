// The permission modes in order (src/main/permissions/modes.ts): which of two lets less run without a question, and the
// names a mode goes by.
// Run: npm run build && node test/permission-modes.js
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { isPermissionMode, looser, modeNamed, modeWords, narrower } = require(path.join(projectDir, 'dist/main/permissions/index.js'));
const { check, done } = require('./support/check.js');

const order = ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'];
const wrong = [];
for (const [i, a] of order.entries()) {
  for (const [k, b] of order.entries()) {
    if (narrower(a, b) !== order[Math.min(i, k)]) wrong.push(`narrower(${a}, ${b}) = ${narrower(a, b)}`);
    if (looser(a, b) !== i > k) wrong.push(`looser(${a}, ${b}) = ${looser(a, b)}`);
  }
}
check('from tight to loose: plan, ask, accept edits, auto, bypass', !wrong.length, wrong);
check('a mode by its own name', order.every((m) => isPermissionMode(m) && modeNamed(m) === m) && modeNamed(' plan ') === 'plan');
check("… and by Claude Code's", modeNamed('default') === 'ask' && modeNamed('bypassPermissions') === 'bypass');
check('any other text names none', ['', 'yolo', 'Plan', 'constructor', 'dontAsk', undefined, null, 3].every((v) => modeNamed(v) === undefined && !isPermissionMode(v)));
check('each has a name and a line for a person', order.every((m) => modeWords(m).name && modeWords(m).description) && new Set(order.map((m) => modeWords(m).name)).size === 5);
done();
