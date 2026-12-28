// The permission modes in order (src/main/permissions/modes.ts): which of two lets less run without a question, and the
// names a mode goes by.
// Run: npm run build && node test/permission-modes.js
const fs = require('node:fs');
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
// The window has the same names, in one order for every list (Ask, the mode most start in, first)
(async () => {
  const window = await import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer/bars/modes.js'), 'utf8'))}`);
  const names = window.MODE_ORDER.map((m) => window.MODES[m].label);
  check('the window calls each by the same name', names.join() === 'Ask,Accept edits,Auto,Plan,Bypass' && window.MODE_ORDER.every((m, i) => modeWords(m).name === names[i]), names);
  done();
})();
