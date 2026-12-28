// The messages you sent, back in the chat bar (src/renderer/composer/composer.ts, createComposerHistory): ↑ in an empty
// bar brings back the last one and again the one before, ↓ walks back; ⌘↑ and ⌘↓ do from a draft too, which comes back.
// The arrows stay the caret's in a text you wrote or changed, and once you moved the caret in a recalled one.
// Run: node test/composer-history.js (after npm run build)
const path = require('node:path');
const fs = require('node:fs');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');

(async () => {
  // composer.js imports nothing, so its source loads as a data: module (as test/tool-labels.js does)
  const src = fs.readFileSync(path.join(projectDir, 'dist/renderer/composer/composer.js'), 'utf8');
  const { createComposerHistory } = await import('data:text/javascript,' + encodeURIComponent(src));

  const bar = (sent, value = '') => {
    const input = {
      value,
      selectionStart: value.length,
      selectionEnd: value.length,
      setSelectionRange(a, b) {
        this.selectionStart = a;
        this.selectionEnd = b;
      },
    };
    const h = createComposerHistory({ input, entries: () => sent, onRecall: () => undefined });
    const key = (k, mods = {}) => {
      let held = false;
      const used = h.handleKey({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, preventDefault: () => (held = true), ...mods });
      return used && held ? input.value : used === held ? 'not mine' : 'half';
    };
    return { input, h, up: (m) => key('ArrowUp', m), down: (m) => key('ArrowDown', m), type: (t) => ((input.value += t), input.setSelectionRange(input.value.length, input.value.length)) };
  };
  const sent = ['Fix the cart', 'Run the tests\nand say what fails', 'Commit it'];
  const cmd = { metaKey: true };

  let b = bar(sent);
  check('↑ in an empty bar: the last message', b.up() === 'Commit it');
  check('again: the one before, whole', b.up() === sent[1]);
  check('and again, past one of two lines', b.up() === 'Fix the cart');
  check('at the oldest it stays', b.up() === 'Fix the cart');
  check('↓ goes back', b.down() === sent[1] && b.down() === 'Commit it');
  check('… to the empty bar', b.down() === '');
  check('↓ in the empty bar is somebody else\'s (it moves onto a card)', b.down() === 'not mine');

  b = bar(sent, 'and the docs');
  check('with something typed ↑ is the caret\'s', b.up() === 'not mine' && b.input.value === 'and the docs');
  check('⌘↑ is for a draft too, and gives it back', b.up(cmd) === 'Commit it' && b.down(cmd) === 'and the docs');
  check('after ⌘↑ from a draft ↑ stays the caret\'s, as before', b.up(cmd) === 'Commit it' && b.up() === 'not mine');

  b = bar(sent);
  b.up();
  b.type(' now');
  check('a recalled message that was changed is a draft', b.up() === 'not mine' && b.down() === 'not mine' && b.input.value === 'Commit it now');
  b = bar(sent);
  b.up();
  b.up();
  b.input.setSelectionRange(3, 3);
  check('with the caret moved in it the arrows are the caret\'s', b.up() === 'not mine' && b.down() === 'not mine');

  check('nothing sent yet: nothing happens', bar([]).up() === 'not mine');
  for (const mods of [{ shiftKey: true }, { altKey: true }, { isComposing: true }]) check(`not with ${Object.keys(mods)[0]}`, bar(sent).up(mods) === 'not mine');
  b = bar(sent);
  b.up();
  b.h.reset();
  check('another session: the walk is over', b.up() === 'not mine');

  process.exit(done() ? 1 : 0);
})();
