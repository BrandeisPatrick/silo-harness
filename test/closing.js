// Closing the window and quitting (src/main/app/closing.ts), with stand-ins for Electron: what hides, what asks, what
// ends the runs. Run: npm run build && node test/closing.js
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { createClosing } = require(path.join(projectDir, 'dist/main/app/closing.js'));
const { check, done } = require('./support/check.js');

/** An app with `working` sessions; the user answers the question with `answer` (undefined: never) */
function app({ hides = false, working = 0, answer } = {}) {
  const log = [];
  const w = { working, exited: false, log };
  const event = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
  const closing = createClosing({
    hides,
    hide: () => log.push('hidden'),
    working: () => w.working,
    ask: (message, detail) => (log.push(message, detail), answer === undefined ? new Promise(() => {}) : Promise.resolve(answer)),
    finish: async () => void log.push('ended'),
    quit: () => w.quit(),
  });
  // As Electron does it: before-quit, then each window's close, then gone
  w.quit = () => {
    const e = event();
    closing.beforeQuit(e);
    if (!e.prevented && !w.close()) w.exited = true;
  };
  w.close = () => {
    const e = event();
    closing.windowClose(e);
    return e.prevented;
  };
  w.now = closing.now;
  w.settle = () => new Promise((r) => setTimeout(r, 10));
  return w;
}

(async () => {
  let a = app({ hides: true, working: 2 });
  check('macOS: closing the window hides it, nothing ends, nothing is asked', a.close() === true && a.log.join() === 'hidden' && !a.exited, a.log);
  a = app({ hides: true });
  a.close();
  a.close();
  check('macOS: and so without a run, every time', a.log.join() === 'hidden,hidden', a.log);

  a = app();
  a.close();
  await a.settle();
  check('elsewhere closing the window quits', a.exited && a.log.join() === 'ended', a.log);
  a = app({ working: 1, answer: false });
  a.close();
  await a.settle();
  check('… but asks first while a session works', !a.exited && a.log[0] === '1 session is working. Quit anyway?' && !a.log.includes('ended'), a.log);
  a.quit();
  await a.settle();
  check('… and again the next time', a.log.filter((x) => /Quit anyway/.test(x)).length === 2 && !a.exited, a.log);

  a = app({ hides: true, working: 3, answer: true });
  a.quit();
  a.quit();
  await a.settle();
  check('quitting with runs going asks once, then ends them and quits', a.exited && a.log[0] === '3 sessions are working. Quit anyway?' && a.log.length === 3 && a.log[2] === 'ended', a.log);

  a = app({ working: 3 });
  a.now();
  await a.settle();
  check('a signal or a shutdown is not held up by the question', a.exited && a.log.join() === 'ended', a.log);
  a = app({ working: 3 });
  a.quit();
  a.now();
  await a.settle();
  check('… not even by one that is up already', a.exited && a.log.at(-1) === 'ended', a.log);
  done();
  process.exit(process.exitCode ?? 0);
})();
