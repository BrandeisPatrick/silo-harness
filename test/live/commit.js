// Live check of committing from the Diff pane, with the mock model, a repository whose remote is a folder and a fake
// GitHub CLI (SILO_HARNESS_GH): the message the model suggests, the files ticked and not, a new branch, the commit, the
// pull request, a hook that refuses, what is typed kept from a late suggestion, and the keyboard.
// Run: npm run build && node test/live/commit.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker, until } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-commit-')));
  const project = path.join(base, 'atlas');
  const remote = path.join(base, 'atlas.git');
  const put = (f, text, mode) => {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), text, mode ? { mode } : undefined);
  };
  fs.mkdirSync(project);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  put('src/rate-limit.js', 'const MAX = 50;\n\nexport function rateLimit(req, res, next) {\n  next();\n}\n');
  put('README.md', '# Atlas\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'Limit requests per address');
  git(base, 'clone', '-q', '--bare', project, remote);
  git(project, 'remote', 'add', 'origin', remote);
  git(project, 'fetch', '-q', 'origin');
  // GitHub's by its address, pushed to the folder
  git(project, 'remote', 'set-url', 'origin', 'https://github.com/acme/atlas.git');
  git(project, 'remote', 'set-url', '--push', 'origin', remote);
  put('src/rate-limit.js', "import { config } from './config.js';\n\nexport function rateLimit(req, res, next) {\n  if (hits(req) > config.maxRequests) return tooMany(res);\n  next();\n}\n");
  put('src/config.js', 'export const config = { maxRequests: Number(process.env.MAX_REQUESTS ?? 100) };\n');
  put('README.md', '# Atlas\n\nSet `MAX_REQUESTS` to change the limit.\n');
  put('.env', 'MAX_REQUESTS=10\nAPI_KEY=not-for-git\n');
  const log = path.join(base, 'gh.log');
  const gh = path.join(base, 'gh');
  fs.writeFileSync(gh, `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nrequire('fs').appendFileSync(${js(log)}, JSON.stringify(a) + '\\n');\nif (a[1] === 'list') console.log('[]');\nelse if (a[1] === 'create') console.log('https://github.com/acme/atlas/pull/12');\nelse process.exit(1);\n`, { mode: 0o755 });

  const app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1440, height: 900 }, env: { SILO_HARNESS_GH: gh }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const text = (sel) => ev(`document.querySelector(${js(sel)})?.textContent ?? null`);
  const shown = (sel) => ev(`(() => { const e = document.querySelector(${js(sel)}); return !!e && e.getBoundingClientRect().height > 0; })()`);
  const suggestions = () => app.mock.state.requests.filter((r) => /git commit messages/.test(js(r.payload.messages[0]))).length;
  const message = () => ev(`document.querySelector('#commit-message').value`);
  const ticks = () => ev(`[...document.querySelectorAll('.commit-file input')].map((i) => i.dataset.file + (i.checked ? ':yes' : ':no'))`);
  const open = async () => {
    await app.waitFor(`document.querySelector('.commit-open')?.getBoundingClientRect().height > 0`, 8000, 'the Commit button');
    await app.realClick(`document.querySelector('.commit-open')`);
    await app.waitFor(`!document.querySelector('.commit-form').hidden`, 3000, 'the form');
  };
  const changed = (n) => ev(`window.__oc_debug.emit({ type: 'changes_updated', count: ${n} })`);
  try {
    app.mock.state.replies.push({ content: 'Read the request limit from the environment\n\nMAX_REQUESTS sets it, 100 without.', nonStream: true });
    await app.key('d', { meta: true, shift: true });
    await open();
    check('with automatic titles off, the model is asked only when you want it', (await message()) === '' && (await shown('.commit-suggest')) && app.mock.state.requests.length === 0);
    await app.realClick(`document.querySelector('.commit-suggest')`);
    await app.waitFor(`document.querySelector('#commit-message').value !== ''`, 8000, 'the suggested message');
    check('the model writes a first message', (await message()) === 'Read the request limit from the environment\n\nMAX_REQUESTS sets it, 100 without.');
    const asked = app.mock.state.requests.at(-1).payload.messages.at(-1).content;
    check('… from the changes, without what .env holds', asked.includes('config.maxRequests') && !asked.includes('not-for-git'), asked.slice(0, 300));
    check('every file is ticked but .env', js(await ticks()) === js(['.env:no', 'README.md:yes', 'src/config.js:yes', 'src/rate-limit.js:yes']) && (await text('.commit-count')) === '3 of 4 files', await ticks());
    const row = await ev(`(() => { const r = [...document.querySelectorAll('.commit-file')].map((l) => ({ box: l.querySelector('input').getBoundingClientRect().width, name: l.querySelector('.change-base').getBoundingClientRect().width, text: l.innerText.replace(/\\s+/g, ' ') })); return r; })()`);
    check('each file reads: its box, name, lines, and what may hold secrets', row.every((r) => r.box < 20 && r.name > 20) && /^\.env may hold secrets \+2$/.test(row[0].text) && /config\.js src \+1/.test(row[2].text), row);
    check('the branch is the one checked out', (await ev(`document.querySelector('#commit-branch').value`)) === 'main' && (await text('#commit-branch-hint')) === 'The branch you are on.');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'commit-form'));

    // A pull request from the main branch: a branch first
    await app.realClick(`document.querySelector('[data-file="README.md"]')`);
    await app.realClick(`document.querySelector('.commit-pr')`);
    check('a pull request from main names a branch first, and waits', (await ev(`document.querySelector('#commit-branch').value`)) === 'silo/read-the-request-limit-from-the' && /branch of its own/.test(await text('#commit-branch-hint')) && git(project, 'log', '--format=%s', '-1') === 'Limit requests per address', await ev(`document.querySelector('#commit-branch').value`));
    await app.cdp('Input.insertText', { text: 'limit-from-env' });
    await app.realClick(`document.querySelector('.commit-pr')`);
    await app.waitFor(`/Opened pull request/.test(document.querySelector('.commit-bar').textContent)`, 15_000, 'the pull request');
    check('commits the ticked files on that branch', git(project, 'branch', '--show-current') === 'limit-from-env' && git(project, 'show', '--name-only', '--format=', 'HEAD') === 'src/config.js\nsrc/rate-limit.js' && git(project, 'status', '--porcelain') === 'M README.md\n?? .env', git(project, 'status', '--porcelain'));
    check('pushes it, and gh opens the pull request', git(remote, 'log', '-1', '--format=%s', 'limit-from-env') === 'Read the request limit from the environment' && fs.readFileSync(log, 'utf8').includes(js(['pr', 'create', '--head', 'limit-from-env', '--base', 'main', '--title', 'Read the request limit from the environment', '--body', 'MAX_REQUESTS sets it, 100 without.'])), fs.readFileSync(log, 'utf8'));
    check('… and the pane says so, with the way there', (await text('.commit-bar .du-said')) === 'Opened pull request #12' && (await text('.commit-bar-go')) === 'View' && (await shown('.commit-bar')));
    await app.waitFor(`document.querySelectorAll('#change-list .change-item').length === 2`, 5000, 'the list without them');
    await app.settle();
    await app.screenshot(path.join(shots, 'commit-pull-request.png'));

    let rail = '';
    for (let i = 0; i < 20 && !rail.includes('limit-from-env'); i++) {
      rail = (await app.frameEval('environment', 'document.body.innerText')) ?? '';
      if (!rail.includes('limit-from-env')) await new Promise((r) => setTimeout(r, 200));
    }
    check('the Environment panel shows the new branch', rail.includes('limit-from-env'), rail);
    // A hook that refuses; what was typed is not replaced by a late suggestion
    put('.git/hooks/pre-commit', '#!/bin/sh\necho "README.md"\necho "  3:1  error  Line is too long  max-len"\necho "1 problem (1 error)" >&2\nexit 1\n', 0o755);
    await ev(`oc.getConfig().then((c) => oc.setConfig({ ...c, autoTitles: true }))`);
    await changed(2);
    // (the pane reads the repository and the setting again a moment after the change)
    await new Promise((r) => setTimeout(r, 1000));
    app.mock.state.replies.push({ content: 'A late suggestion', nonStream: true, delayMs: 1500 });
    await open();
    // The suggestion is asked for first: a form with words in it asks for none
    await until(() => suggestions() === 2, 3000);
    await app.cdp('Input.insertText', { text: 'Say how to set the limit' });
    await new Promise((r) => setTimeout(r, 2200));
    check('typed words stay when the suggestion comes', (await message()) === 'Say how to set the limit' && suggestions() === 2, [await message(), suggestions()]);
    const head = git(project, 'rev-parse', 'HEAD');
    await app.key('Enter', { meta: true });
    await app.waitFor(`!document.querySelector('.commit-error').hidden`, 8000, 'the refusal');
    check('a hook that refuses: its words, nothing committed, the form as it was', /Line is too long/.test(await text('.commit-output')) && git(project, 'rev-parse', 'HEAD') === head && (await message()) === 'Say how to set the limit', await text('.commit-error'));
    await app.settle();
    await app.screenshot(path.join(shots, 'commit-hook.png'));
    fs.rmSync(path.join(project, '.git/hooks/pre-commit'));
    await app.realClick(`document.querySelector('.commit-go')`);
    await app.waitFor(`/^Committed 1 file to limit-from-env/.test(document.querySelector('.commit-bar .du-said').textContent) && document.querySelector('.commit-form').hidden`, 8000, 'the commit');
    check('Commit alone: said, with the pull request as the next step', (await text('.commit-bar-go')) === 'Open pull request' && git(remote, 'log', '-1', '--format=%s', 'limit-from-env') !== 'Say how to set the limit');
    check('… and the next words go into the chat bar', await ev(`document.activeElement?.id === 'input'`), await ev(`document.activeElement?.outerHTML.slice(0, 120)`));

    // The keyboard
    await app.waitFor(`document.querySelectorAll('#change-list .change-item').length === 1`, 5000, 'the last file');
    await app.settle();
    await ev(`document.querySelector('.commit-open').focus()`);
    await app.key('Enter');
    await app.waitFor(`document.activeElement?.id === 'commit-message'`, 3000, 'the message box');
    check('only .env is left, and it is not ticked: nothing to commit yet', js(await ticks()) === js(['.env:no']) && (await ev(`document.querySelector('.commit-go').disabled`)));
    await app.key('Escape');
    check('Esc closes the form and goes back to the button', (await ev(`document.querySelector('.commit-form').hidden && document.activeElement.matches('.commit-open')`)));
    await ev(`document.querySelector('#input').focus()`);
    await app.cdp('Input.insertText', { text: '/commit' });
    await app.key('Escape');
    await app.key('Enter');
    await app.waitFor(`document.activeElement?.id === 'commit-message'`, 5000, 'the form from the chat');
    await app.key('Escape');
    check('opened from the chat, Esc goes back to the chat bar', await ev(`document.querySelector('.commit-form').hidden && document.activeElement?.id === 'input'`), await ev(`document.activeElement?.outerHTML.slice(0, 120)`));

    // Nothing to commit, but a commit that is not in the pull request yet
    fs.rmSync(path.join(project, '.env'));
    await changed(0);
    check('no errors in the window', app.errors().length === 0, app.errors());
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
