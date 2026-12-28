// The deny and ask rules for Read, everywhere a file is read or named without being asked for by its own path: a
// search or a listing from the folder above, an @-file, what an instruction file imports, a page of the browser, the
// message of a commit. (That a call which names the file itself is refused: test/permission-rules.js.)
// Run: npm run build && node test/read-rules.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oh-home-')));
process.env.HOME = home;
const { readRules } = dist('permissions');
const { grep, glob, listDirectory, setRipgrep, findRipgrep } = dist('tools/fs.js');
const { expandMentions, loadInstructions, diffText } = dist('workspace');
const { browserTools } = dist('browser/tools.js');
const { git } = dist('machines');
const { check, done } = require('./support/check.js');
const same = (label, a, b) => check(label, JSON.stringify(a) === JSON.stringify(b), [a, b]);

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oh-read-rules-')));
const cwd = path.join(top, 'project');
const put = (file, text) => (fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }), fs.writeFileSync(path.join(cwd, file), text));
for (const [file, text] of [
  ['src/a.js', 'WORD fine\n'],
  ['src/b.js', 'WORD fine too\n'],
  ['notes.local', 'WORD-CLOSED-1\n'],
  ['customers/list.csv', 'WORD-CLOSED-2\n'],
  ['customers/acme/deal.txt', 'WORD-CLOSED-3\n'],
  ['deploy/prod.pin', 'WORD-CLOSED-4\n'],
  // (a time in a name, as exports have it, reads like the line number of a match)
  ['deploy/export-10:30:00.pin', 'WORD-CLOSED-5\n'],
  ['drafts/plan.md', 'WORD-ASKS-1\n'],
  ['node_modules/x/k.pin', 'WORD-CLOSED-6\n'],
]) put(file, text);
fs.symlinkSync(path.join(cwd, 'customers/list.csv'), path.join(cwd, 'src/link.csv'));

const deny = ['Read(notes.local)', 'Read(customers/**)', 'Read(*.pin)'];
const cfg = (permissions) => ({ permissions, allowRules: {}, browser: {} });
const calls = [];
const ctxOf = (permissions, answer = { ok: true }) => ({ cwd, sessionId: 's1', mode: 'ask', config: cfg(permissions), skills: [], approve: async (...a) => (calls.push(a), answer) });
const DENY = ctxOf({ deny, ask: [], allow: [] });
const ASK = ctxOf({ deny: [], ask: ['Read(drafts/**)', 'Read(notes.local)'], allow: [] });
const run = async (tool, args, ctx = DENY) => (await tool.run(args, ctx)).content;
const leaks = (s) => /CLOSED|notes\.local|customers|\.pin|acme|list\.csv/.test(s);

(async () => {
  // ---------- 1. What the rules say of a path ----------
  {
    const of = (permissions, file, root) => {
      const v = readRules(cfg(permissions), cwd, root)?.of(path.join(cwd, file));
      return v ? `${v.list} ${v.rule}` : null;
    };
    const rules = { deny, ask: ['Read(drafts/**)', 'Read(customers/acme/**)'], allow: [] };
    same('each path has the rule that closes it, a file by the folder it is in too, and a deny rule comes before one that asks', ['src/a.js', 'notes.local', 'src/deep/notes.local', 'customers', 'customers/acme/deal.txt', 'x/customers/y', 'a/b.pin', 'drafts/plan.md', 'customers.txt'].map((f) => of(rules, f)), [null, 'deny Read(notes.local)', 'deny Read(notes.local)', 'deny Read(customers/**)', 'deny Read(customers/**)', 'deny Read(customers/**)', 'deny Read(*.pin)', 'ask Read(drafts/**)', null]);
    check('no rule for Read: nothing to ask, so nothing is looked at', readRules(cfg({ deny: ['Bash(rm:*)', 'Edit(src/**)'], ask: [], allow: ['Read'] }), cwd) === null && readRules(cfg(undefined), cwd) === null);
    const anchored = { deny: [`Read(/${cwd}/src/b.js)`, 'Read(~/keep/**)', 'Read(/docs)'], ask: [], allow: [] };
    same('… from /, from the home folder and from the project', [of(anchored, 'src/b.js'), readRules(cfg(anchored), cwd).of(path.join(home, 'keep/x'))?.rule, of(anchored, 'docs/x/y.md'), of(anchored, 'src/docs')], [`deny Read(/${cwd}/src/b.js)`, 'Read(~/keep/**)', 'deny Read(/docs)', null]);
    const real = readRules(cfg(rules), cwd).of(path.join(cwd, 'src/link.csv'), path.join(cwd, 'customers/list.csv'));
    check('… and a link has the rule of what it leads to', real?.rule === 'Read(customers/**)', real);
    same('a rule that asked about the folder itself has its answer', [of(rules, 'drafts/plan.md', [path.join(cwd, 'drafts')]), of(rules, 'drafts/plan.md', [cwd])], [null, 'ask Read(drafts/**)']);
    const reach = (rule, root) => readRules(cfg({ deny: [rule], ask: [], allow: [] }), cwd, [root]).below;
    same('whether a rule can close something below a folder', [reach('Read(~/.ssh/**)', cwd), reach('Read(~/.ssh/**)', home), reach('Read(*.pin)', cwd), reach('Read(/docs/**)', path.join(cwd, 'src')), reach('Read(/docs/**)', path.join(cwd, 'docs/a')), reach('Read(//**/x)', cwd), reach('Read(*.pin)', home)], [false, true, true, false, true, true, false]);
  }

  // ---------- 2. Searches and listings ----------
  for (const rg of [findRipgrep(), null].filter((x, i) => x || i)) {
    setRipgrep(rg);
    const by = rg ? 'ripgrep' : 'grep';
    let out = await run(grep, { pattern: 'WORD' });
    check(`grep from above (${by}) gives nothing of the closed files, and says how many there are`, out.includes('src/a.js:1:WORD fine') && out.includes('src/b.js') && !leaks(out) && out.includes('4 files and 1 folder are closed by a rule'), out);
    out = await run(grep, { pattern: 'CLOSED' });
    const none = await run(grep, { pattern: 'NOTHING-HAS-THIS' });
    check('… in the same words whether they hold a match or not', out === none && out.startsWith('No matches.') && out.includes('4 files and 1 folder are closed by a rule'), [out, none]);
    out = await run(grep, { pattern: 'WORD', path: 'src/a.js' });
    check('… of one file its lines, and no such line', out === 'src/a.js:1:WORD fine', out);
    out = await run(grep, { pattern: 'WORD' }, ASK);
    check('a rule that asks leaves its files out too, and says which to ask for', !out.includes('ASKS') && !out.includes('CLOSED-1') && out.includes('CLOSED-2') && /asks first.*drafts\/.*notes\.local/.test(out), out);
    out = await run(grep, { pattern: 'WORD', path: 'drafts' }, ASK);
    check('… and once it is asked for by its path, it is there', out === 'drafts/plan.md:1:WORD-ASKS-1', out);
  }
  setRipgrep(undefined);
  let out = await run(glob, { pattern: '**/*' });
  check('glob from above names none of them, and says how many there are', out.includes('src/a.js') && !leaks(out.replace('src/link.csv', '')) && out.includes('4 files and 1 folder are closed by a rule'), out);
  check('… nor a link that leads to one', !out.includes('link.csv'), out);
  same('… in the same words for a pattern that would have matched one and one that would not', await run(glob, { pattern: 'customers/**' }), (await run(glob, { pattern: 'nothing/**' })).replace('nothing', 'customers'));
  out = await run(glob, { pattern: '**/*' }, ASK);
  check('… and which a rule asks about first', !out.includes('plan.md') && out.includes('customers/list.csv') && /asks first.*drafts\/.*notes\.local/.test(out), out);
  out = await run(listDirectory, {});
  check('list_directory leaves them out and says so', out.includes('src/') && out.includes('deploy/') && !leaks(out) && out.includes('1 file and 1 folder are closed by a rule'), out);
  out = await run(listDirectory, {}, ASK);
  check('… and which a rule asks about first', !/^drafts\/$/m.test(out) && /^customers\/$/m.test(out) && /asks first.*drafts\/.*notes\.local/.test(out), out);
  out = await run(listDirectory, {}, ctxOf(undefined));
  check('without rules nothing is left out and nothing said', out === `${cwd}\n${['customers/', 'deploy/', 'drafts/', 'node_modules/', 'notes.local', 'src/'].join('\n')}`, out);
  calls.length = 0;
  fs.symlinkSync(path.join(cwd, 'customers'), path.join(cwd, 'src/people'));
  out = await run(glob, { pattern: '*', path: 'src/people' });
  check('nothing is named in a folder that is a link to a closed one', !out.includes('list.csv') && out.includes('closed by a rule'), out);
  check('none of this put up a card', calls.length === 0, calls);
  fs.rmSync(path.join(cwd, 'src/people'));

  // ---------- 3. @-files ----------
  {
    const say = (text, permissions) => expandMentions(text, cwd, [], readRules(cfg(permissions), cwd)).content;
    out = say('See @customers/list.csv, @src/link.csv, @src/a.js and @customers', { deny, ask: [], allow: [] });
    check('an @-file a rule closes does not go with the message, nor a folder or a link to one', out.includes('WORD fine') && !out.includes('CLOSED') && !out.includes('acme') && (out.match(/closed by the rule Read\(customers\/\*\*\)/g) ?? []).length === 3, out);
    out = say('See @./', { deny, ask: ['Read(drafts/**)'], allow: [] });
    check('… and the listing of a folder leaves out what is closed in it', out.includes('src/') && !/^(customers\/|notes\.local|drafts\/)$/m.test(out) && out.includes('1 file and 1 folder are closed by a rule') && /asks first.*drafts\//.test(out), out);
    out = say('See @drafts/plan.md', { deny: [], ask: ['Read(drafts/**)'], allow: [] });
    check('… where a rule asks, the agent reads it with read_file, which asks', !out.includes('ASKS') && out.includes('read_file asks'), out);
    check('without rules they come as before', say('See @drafts/plan.md', undefined).includes('WORD-ASKS-1'));
  }

  // ---------- 4. What an instruction file imports ----------
  {
    put('AGENTS.md', 'Read this:\n@drafts/plan.md\n@src/ok.md\n');
    put('src/ok.md', 'All fine here\n');
    const said = (permissions) => loadInstructions(cwd, { home, closed: readRules(cfg(permissions), cwd) }).map((f) => f.text).join('\n');
    check('an import a rule closes stays as it is written', said({ deny: ['Read(drafts/**)'], ask: [], allow: [] }) === 'Read this:\n@drafts/plan.md\nAll fine here', said({ deny: ['Read(drafts/**)'], ask: [], allow: [] }));
    check('… and comes in without the rule', said(undefined).includes('WORD-ASKS-1'));
  }

  // ---------- 5. A page of the browser that is a file ----------
  {
    const opened = [];
    let at = 'about:blank';
    const browser = { state: () => ({ tabs: [], activeId: 'tab-1', url: at }), url: () => at, navigate: async (u) => (opened.push(u), (at = u), 'Loaded'), getText: async () => 'the text of the page', pageOrigin: async () => '', secretValues: async () => [], typedSecrets: () => [] };
    const nav = browserTools.find((t) => t.name === 'browser_navigate');
    const page = browserTools.find((t) => t.name === 'browser_get_text');
    const ctx = (permissions, answer) => ({ ...ctxOf(permissions, answer), browser });
    const text = async (tool, args, c) => tool.run(args, c).then((r) => r.content, (e) => `threw ${e.message}`);
    out = await text(nav, { url: `file://${cwd}/customers/list.csv` }, ctx({ deny, ask: [], allow: [] }));
    check('browser_navigate does not open a file a rule closes', out.includes('Read(customers/**)') && !opened.length, [out, opened]);
    at = `file://${cwd}/src/link.csv`;
    out = await text(page, {}, ctx({ deny, ask: [], allow: [] }));
    check('… and a page that is one is not read, however it was opened', out.includes('Read(customers/**)'), out);
    calls.length = 0;
    out = await text(nav, { url: `file://${cwd}/drafts/plan.md` }, ctx({ deny: [], ask: ['Read(drafts/**)'], allow: [] }, { ok: false, message: 'The user said no.' }));
    check('… where a rule asks, it asks', calls.length === 1 && out === 'The user said no.' && !opened.length, [calls, out]);
  }

  // ---------- 6. The message of a commit ----------
  {
    await git(['init', '-q'], cwd);
    const closed = readRules(cfg({ deny, ask: [], allow: [] }), cwd);
    out = await diffText(cwd, ['customers/list.csv', 'src/a.js'], 10_000, (file) => !!closed.of(file));
    check('the model that words a commit gets the name of a closed file you ticked and none of its text', out.includes('customers/list.csv') && !out.includes('CLOSED') && out.includes('WORD fine'), out);
  }

  fs.rmSync(top, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
