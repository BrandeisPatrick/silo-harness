// What is no command of silo's: a folder, whose window it opens (`silo .`), and any other word, which is answered with what
// to type instead. bin/silo.js loads this file when it is asked for, and hands it what the commands share.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const COMMANDS = ['run', 'acp', 'flow', 'cases', 'provider', 'plugin', 'config', 'audit', 'usage', 'doctor', 'space', 'help'];

/** Words of Claude Code's and Codex' commands, and where that is here. `run`: what follows is for the agent */
const HABITS = {
  mcp: 'MCP servers are in Settings → MCP servers, and a project\'s in its .mcp.json',
  login: 'a key is added with: silo provider add <name> --type <type>, a ChatGPT plan is signed in to in Settings → Models',
  resume: 'the window has every session, and a run goes on with: silo run --resume last "<what to do>"',
  update: 'the app says when there is a newer version, in Settings → General',
};
const SAME = { auth: 'login', logout: 'login', 'setup-token': 'login', continue: 'resume', '-c': 'resume', '-r': 'resume', upgrade: 'update' };

module.exports = ({ load, fail, emit }) => {
  /** The app: its own program when this command is inside it, the checkout's Electron otherwise */
  function openWindow(space, folder) {
    const root = path.join(__dirname, '..');
    const { openWindow: open } = load('spaces/index.js');
    if (path.basename(root) === 'app.asar') return open(space, { exe: fs.realpathSync(process.execPath), folder });
    let exe;
    try {
      exe = require(path.join(root, 'node_modules', 'electron'));
    } catch {
      fail('the window needs the app, which is not here (in a checkout, run npm install)');
    }
    return open(space, { exe, root, folder });
  }

  /** silo run with these words, to be pasted */
  const asRun = (words) => {
    const { shellWord, siloCommand } = load('platform/index.js');
    return siloCommand(`run ${words.length ? shellWord(words.join(' ')) : '"<what to do>"'}`);
  };

  /** The folder a word names; null when it is none and does not look like one */
  function folderOf(word) {
    const dir = path.resolve(word);
    const there = fs.statSync(dir, { throwIfNoEntry: false });
    if (there?.isDirectory()) return dir;
    if (there) fail(`${word} is a file. Silo opens a folder: silo .`, 2);
    if (/^(\.{0,2}|~)\//.test(word)) fail(`There is no folder ${dir}`, 2);
    return null;
  }

  async function openFolder(dir) {
    const { currentSpace, spacesOf } = load('platform/index.js');
    let space = currentSpace()?.name ?? null;
    // No space was asked for: a customer's folder opens in the customer's window
    const theirs = space ? [] : spacesOf(dir);
    if (theirs.length > 1) fail(`the spaces ${theirs.join(' and ')} have worked in this folder: say which with --space <name>`, 2);
    if (theirs.length) space = theirs[0];
    await openWindow(space, dir);
    emit(theirs.length ? `Opened in the space ${space}, which works in this folder.` : '', { folder: dir, space });
  }

  /** `words`: the command line without its options */
  async function other(words) {
    const [word, ...rest] = words;
    const sentence = /\s/.test(word);
    const dir = sentence && !fs.existsSync(word) ? null : folderOf(word);
    if (dir) {
      if (rest.length) fail('one folder at a time: silo <folder>. What the agent shall do there is typed in the window', 2);
      return openFolder(dir);
    }
    if (word === '-p' || word === 'exec' || word === 'e') fail(`to run the agent once, without the window: ${asRun(rest)}`, 2);
    const habit = HABITS[SAME[word] ?? word];
    if (habit) fail(`silo has no "${word}": ${habit}`, 2);
    const { editDistance } = load('subagents/names.js');
    const [near] = COMMANDS.map((name) => ({ name, far: editDistance(word, name) })).sort((a, b) => a.far - b.far);
    if (!sentence && near.far <= (word.length < 5 ? 1 : 2)) fail(`unknown command "${word}". Did you mean: silo ${near.name}`, 2);
    if (sentence || rest.length) fail(`unknown command. To have the agent do it: ${asRun(words)}`, 2);
    fail(`unknown command "${word}" (see: silo --help). To have the agent do something: ${asRun([])}`, 2);
  }

  return { openWindow, other };
};
