// Skills: the frontmatter reader, the checks, where skills are read from, /name arguments, the skill tool and the
// model's list. Temp folders only: user folders come from an injected home. Run: node test/skills.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { parseFrontmatter } = require(path.join(projectDir, 'dist/main/platform/frontmatter.js'));
const S = require(path.join(projectDir, 'dist/main/workspace/skills.js'));
const { skillTool, skillToolResult } = require(path.join(projectDir, 'dist/main/workspace/skill-tool.js'));
const { foldedSkillsText } = require(path.join(projectDir, 'dist/main/sessions/skill-text.js'));
const { pruneMessages, PRUNE_NORMAL, PRUNE_HARD } = require(path.join(projectDir, 'dist/main/sessions/compact.js'));
const { modelMessages, resultsToPrune } = require(path.join(projectDir, 'dist/main/sessions/model-view.js'));
const { check, done } = require('./support/check.js');

// Never the real config folder
delete process.env.SILO_HARNESS_CONFIG_DIR;
delete process.env.OPEN_HARNESS_CONFIG_DIR;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oh-skills-')));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- Frontmatter ----------
const fmCases = [
  ['plain key/values', '---\nname: a\ndescription: Does x. Use when y.\n---\nbody', { name: 'a', description: 'Does x. Use when y.' }, 'body'],
  ['double quotes with a colon and escapes', '---\ndescription: "Say: \\"hi\\"\\n"\n---\n', { description: 'Say: "hi"\n' }],
  ["single quotes with ''", "---\ndescription: 'it''s: fine'\n---\n", { description: "it's: fine" }],
  ['folded > block', '---\ndescription: >\n  one\n  two\n\n  three\nname: x\n---\n', { description: 'one two\nthree\n', name: 'x' }],
  ['literal | block, strip', '---\ndescription: |-\n  one\n    two\n  three\n---\n', { description: 'one\n  two\nthree' }],
  ['plain value over indented lines', '---\ndescription: starts here\n  and goes on\n---\n', { description: 'starts here and goes on' }],
  ['booleans, numbers, null', '---\na: true\nb: False\nc: 12\nd: ~\ne: yes\n---\n', { a: true, b: false, c: 12, d: null, e: 'yes' }],
  ['inline list and - list', '---\nt: [a, "b, c"]\nu:\n  - x\n  - y\n---\n', { t: ['a', 'b, c'], u: ['x', 'y'] }],
  ['a # in quotes is text, in a list too', '---\na: ["item #4", b] # a note\nb:\n  - "x # y" # a note\n---\n', { a: ['item #4', 'b'], b: ['x # y'] }],
  ["an apostrophe in a word of a list opens no quotes", "---\na: [the customer's own, refund] # it's a note\n---\n", { a: ["the customer's own", 'refund'] }],
  ['nested map', '---\nmetadata:\n  version: 1.0\n  author: me\n---\n', { metadata: { version: 1, author: 'me' } }],
  ['comments', '---\n# top\nname: a # trailing\nurl: http://x#y\n---\n', { name: 'a', url: 'http://x#y' }],
  ['CRLF and BOM', '\uFEFF---\r\nname: a\r\ndescription: b\r\n---\r\nbody\r\n', { name: 'a', description: 'b' }, 'body\n'],
  ['quoted value over two lines', '---\ndescription: "one\n  two"\n---\n', { description: 'one two' }],
];
for (const [label, src, data, body] of fmCases) {
  const r = parseFrontmatter(src);
  check(`frontmatter: ${label}`, r.present && !r.error && eq(r.data, data) && (body === undefined || r.body === body), JSON.stringify(r));
}
const junk = parseFrontmatter('---\nname: a\nthis is not yaml\ndescription: b\n---\nx');
check('frontmatter: junk line reported with its file line, the rest still read', junk.error && junk.error.line === 3 && junk.data.description === 'b', JSON.stringify(junk));
const unclosed = parseFrontmatter('---\nname: a\ndescription: "b\n---\nx');
check('frontmatter: a quote that is not closed is reported in its own line', unclosed.error && unclosed.error.line === 3, JSON.stringify(unclosed));
const open = parseFrontmatter('---\nname: a\nno end');
check('frontmatter: no closing --- is an error', open.error && open.present);
check('frontmatter: none', !parseFrontmatter('# Title\ntext').present);
let threw = false;
try {
  for (const s of ['---\n:\n---', '---\n"\n---', '---\na: "x\n---', '---\na: [x\n---', '---\n\ta: 1\n---', null, '---\n---']) parseFrontmatter(s);
} catch {
  threw = true;
}
check('frontmatter: bad input never throws', !threw);

// ---------- Checks ----------
const P = (raw, dir = 'my-skill') => S.parseSkill(raw, dir, `/x/${dir}/SKILL.md`, 'project');
const ok = P('---\nname: my-skill\ndescription: Does it. Use when asked.\n---\nStep 1.');
check('a valid skill has no problems', ok.problems.length === 0 && ok.userInvocable && ok.modelInvocable && ok.name === 'my-skill', ok.problems);
const bad = P('---\nname: My Skill\n---\nx');
check('bad name reported, folder name used', bad.problems.includes('name "My Skill" must be lower-case letters, digits and hyphens') && bad.name === 'my-skill', bad.problems);
check('missing description reported', bad.problems.includes('no description'));
const mism = P('---\nname: other\ndescription: d\n---\nx');
check('name does not match folder', mism.problems.includes('name does not match folder "my-skill"') && mism.name === 'other', mism.problems);
const long = P(`---\ndescription: ${'x'.repeat(1100)}\n---\nx`);
check('long description reported', long.problems.includes('description is longer than 1,024 characters'));
check('long name reported', P(`---\nname: ${'a'.repeat(70)}\ndescription: d\n---\nx`).problems.includes('name is longer than 64 characters'));
check('unreadable frontmatter reported by line', P('---\ndescription: d\n???\n---\nx').problems.includes('frontmatter could not be read (line 3)'));
check('no frontmatter reported', P('Just text').problems[0] === 'no frontmatter (a --- block at the top)');
check('empty body reported', P('---\ndescription: d\n---\n').problems.includes('no instructions after the frontmatter'));
check('folder name breaking the rule reported', S.parseSkill('---\ndescription: d\n---\nx', 'My_Skill', '/x/My_Skill/SKILL.md', 'user').problems.includes('folder name "My_Skill" must be lower-case letters, digits and hyphens'));
const flags = P('---\ndescription: d\nargument-hint: [file]\ndisable-model-invocation: true\nuser-invocable: false\nallowed-tools: Read, Grep\nlicense: MIT\n---\nx');
check('flags and argument-hint read; unknown keys ignored', flags.problems.length === 0 && !flags.modelInvocable && !flags.userInvocable && flags.argumentHint === '[file]', flags);
check('a non-boolean flag reported', P('---\ndescription: d\nuser-invocable: "no"\n---\nx').problems.includes('user-invocable must be true or false'));
const folded = P('---\nname: my-skill\ndescription: >\n  Reviews code.\n  Use when asked.\n---\nx');
check('folded description read whole', folded.description === 'Reviews code. Use when asked.' && !folded.problems.length, folded);

// ---------- Discovery ----------
const home = path.join(tmp, 'home');
const repo = path.join(tmp, 'repo');
const cwd = path.join(repo, 'packages', 'web');
fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
fs.mkdirSync(cwd, { recursive: true });
const skill = (base, name, desc, extra = '') => write(path.join(base, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n${extra}---\nBody of ${name} from ${desc}.`);
skill(path.join(repo, '.claude/skills'), 'shared', 'root claude');
skill(path.join(repo, '.agents/skills'), 'shared', 'root agents');
skill(path.join(repo, '.claude/skills'), 'root-only', 'root claude');
skill(path.join(cwd, '.claude/skills'), 'shared', 'nearest claude');
skill(path.join(cwd, '.silo-harness/skills'), 'mine', 'nearest silo');
skill(path.join(cwd, '.claude/skills'), 'mine', 'nearest claude');
skill(path.join(home, '.claude/skills'), 'root-only', 'user claude');
skill(path.join(home, '.claude/skills'), 'user-claude', 'user claude');
skill(path.join(home, '.agents/skills'), 'user-agents', 'user agents');
skill(path.join(home, '.silo-harness/skills'), 'user-agents', 'user silo');
skill(path.join(tmp, '.claude/skills'), 'above-root', 'above the git root');
skill(path.join(repo, 'packages', 'api', '.claude/skills'), 'sibling', 'sibling folder');
write(path.join(repo, '.claude/commands/deploy.md'), '---\ndescription: Deploy it\nargument-hint: <env>\n---\nDeploy to $1.');
write(path.join(repo, '.claude/commands/git/sync.md'), '# Sync the branch\nRun git pull.');
write(path.join(home, '.claude/commands/mine.md'), 'Do mine: $ARGUMENTS');
const appRoot = path.join(tmp, 'app');
skill(path.join(appRoot, 'skills'), 'review', 'bundled');
skill(path.join(appRoot, 'skills'), 'user-claude', 'bundled');

const list = S.loadSkills(cwd, appRoot, { home });
const by = (n) => list.find((s) => s.name === n);
check('nearest folder wins over the git root', by('shared').description === 'nearest claude', by('shared'));
check('.silo-harness wins over .claude in the same folder', by('mine').description === 'nearest silo');
check('the git root is read', by('root-only') && by('root-only').source === 'project' && by('root-only').description === 'root claude');
check('nothing above the git root or in sibling folders', !by('above-root') && !by('sibling'));
check('user ~/.claude/skills and ~/.agents/skills read', by('user-claude').source === 'user' && by('user-claude').description === 'user claude');
check('~/.silo-harness wins over ~/.agents', by('user-agents').description === 'user silo');
check('bundled read last', by('review').source === 'bundled');
check('dir is the absolute skill folder', by('mine').dir === path.join(cwd, '.silo-harness/skills/mine'));
const deploy = by('deploy');
check('.claude/commands file read as a user-only command', deploy && deploy.kind === 'command' && !deploy.modelInvocable && deploy.argumentHint === '<env>' && deploy.description === 'Deploy it', deploy);
check('nested command named ns:name, first line as description', by('git:sync') && by('git:sync').description === 'Sync the branch');
check('user command read', by('mine') && list.some((s) => s.name === 'mine') && by('mine').kind === 'skill' && S.loadSkills(cwd, appRoot, { home }).some((s) => s.name === 'mine'));
check('~/.claude/commands read', list.some((s) => s.name === 'mine') && S.loadSkills(path.join(tmp, 'elsewhere'), '', { home }).some((s) => s.name === 'mine' && s.kind === 'command'));

const loose = path.join(tmp, 'loose', 'sub');
fs.mkdirSync(loose, { recursive: true });
skill(path.join(tmp, 'loose', '.claude/skills'), 'parent', 'parent of a folder with no git');
skill(path.join(loose, '.claude/skills'), 'here', 'here');
const looseList = S.loadSkills(loose, '', { home });
check('no git root: the session folder only', looseList.some((s) => s.name === 'here') && !looseList.some((s) => s.name === 'parent'));

// ---------- /name arguments ----------
const mk = (body, extra = {}) => ({ name: 'fix', description: 'd', body, dir: '/sk/fix', path: '/sk/fix/SKILL.md', source: 'project', argumentHint: '', userInvocable: true, modelInvocable: true, problems: [], kind: 'skill', ...extra });
const ex = (text, body, extra) => S.expandSlashCommand(text, [mk(body, extra)]).content;
check('$ARGUMENTS', ex('/fix a b', 'Fix $ARGUMENTS now.').endsWith('<skill name="fix">\nFix a b now.\n</skill>'));
check('$ARGUMENTS[n] from 0', ex('/fix "two words" b', 'First [$ARGUMENTS[0]] second [$ARGUMENTS[1]] none [$ARGUMENTS[5]]').includes('First [two words] second [b] none []'));
check('$1 $2 from 1', ex('/fix x y', 'A=$1 B=$2 C=$3.').includes('A=x B=y C=.'));
check('$0 $1 from 0 when the body uses $0 (Claude Code)', ex('/fix x "y z"', 'A=$0 B=$1 C=$2.').includes('A=x B=y z C=$2.'));
check('a backslash keeps a placeholder as text', ex('/fix x', 'Write \\$1 and \\$ARGUMENTS for $1.').includes('Write $1 and $ARGUMENTS for x.'));
check('only escaped placeholders: the arguments are added at the end', ex('/fix x', 'Write \\$1.').includes('Write $1.\n\nARGUMENTS: x'));
check('an argument that looks like a placeholder is not filled in again', ex('/fix $2 b', 'A=$1.').includes('A=$2.'));
check('no placeholder: ARGUMENTS appended', ex('/fix x y', 'Do it.').includes('Do it.\n\nARGUMENTS: x y\n</skill>'));
check('no placeholder, no arguments: nothing appended', !ex('/fix', 'Do it.').includes('ARGUMENTS'));
check('${SKILL_DIR} and ${CLAUDE_SKILL_DIR}', ex('/fix', 'Run ${SKILL_DIR}/a.sh and ${CLAUDE_SKILL_DIR}/b.sh').includes('Run /sk/fix/a.sh and /sk/fix/b.sh'));
check('case-insensitive lookup, user line kept', ex('/FIX now', 'x').startsWith('/FIX now\n\n<skill name="fix">'));
check('user-invocable: false is not expanded', ex('/fix', 'x', { userInvocable: false }) === '/fix');
check('ns:name commands expand', S.expandSlashCommand('/git:sync', list).content.includes('Run git pull.'));
check('unknown name left as typed', S.expandSlashCommand('/nope x', list).content === '/nope x');

// ---------- The skill tool ----------
(async () => {
  write(path.join(cwd, '.silo-harness/skills/mine/reference.md'), 'ref');
  write(path.join(cwd, '.silo-harness/skills/mine/scripts/run.sh'), 'echo');
  const ctx = { cwd, skills: S.loadSkills(cwd, appRoot, { home }) };
  const res = await skillTool.run({ name: 'mine' }, ctx);
  check('tool result: body, base directory, relative-path note, files', res.content.includes('Body of mine') && res.content.includes(`Base directory: ${path.join(cwd, '.silo-harness/skills/mine')}`) && /relative to that folder/.test(res.content) && res.content.includes('Files: reference.md, scripts/run.sh'), res.content);
  check('tool result: no problems section for a clean skill', !/Problems with this skill/.test(res.content));
  for (let i = 0; i < 25; i++) write(path.join(cwd, `.silo-harness/skills/mine/f${String(i).padStart(2, '0')}.md`), 'x');
  const many = skillToolResult(S.loadSkills(cwd, appRoot, { home }).find((s) => s.name === 'mine'));
  check('tool result: at most 20 files, with a count of the rest', /\(and 7 more\)/.test(many) && (many.match(/Files: (.*)/)[1].split(', ').length === 20), many);
  // Written during the session: found by the re-scan, problems listed
  write(path.join(cwd, '.silo-harness/skills/fresh/SKILL.md'), '---\nname: Fresh\n---\nNew steps.');
  const fresh = await skillTool.run({ name: 'fresh' }, ctx);
  check('re-scan on a miss finds a skill written mid-session; the run\'s own list stays as it was', fresh.content.includes('New steps.') && !ctx.skills.some((s) => s.name === 'fresh'));
  check('…and lists its problems', fresh.content.includes('- name "Fresh" must be lower-case letters, digits and hyphens') && fresh.content.includes('- no description'), fresh.content);
  let err = '';
  try {
    await skillTool.run({ name: 'missing-one' }, ctx);
  } catch (e) {
    err = e.message;
  }
  check('unknown after a re-scan still fails', /Unknown skill "missing-one"/.test(err));
  err = '';
  try {
    await skillTool.run({ name: 'deploy' }, ctx);
  } catch (e) {
    err = e.message;
  }
  check('a user-only skill is refused, with its problems state', /run by the user only, with \/deploy\. It has no problems\./.test(err), err);

  const given = await skillTool.run({ name: 'argful', arguments: 'src/a.ts' }, { cwd, skills: [mk('Look at $1.', { name: 'argful' }), mk('x')] });
  check('the skill tool fills the placeholders from its arguments', given.content.includes('Look at src/a.ts.'), given.content);
  const bare = skillToolResult(mk('Look at $1, write \\$2.'));
  check('… and without arguments leaves them for the model', bare.includes('Look at $1, write $2.'), bare);
  const own = S.expandSlashCommand('/mine', S.loadSkills(cwd, appRoot, { home })).content;
  check('/name of a skill with files says where they are', own.includes(`Base directory: ${path.join(cwd, '.silo-harness/skills/mine')}`) && /Files: f00\.md/.test(own) && own.trimEnd().endsWith('</skill>'), own);

  // ---------- A loaded skill in a long conversation ----------
  const load = (id, text) => [{ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'skill', arguments: '{}' } }] }, { role: 'tool', tool_call_id: id, content: text }];
  const long = skillToolResult(mk(Array.from({ length: 200 }, (_, i) => `${i + 1}. Do step ${i + 1} of the procedure.`).join('\n'), { name: 'long' }));
  const noise = Array.from({ length: 8 }, (_, i) => load(`n${i}`, `output ${i} `.repeat(600))).flat();
  const talk = [{ role: 'user', content: 'go' }, ...load('s1', long), ...noise, { role: 'user', content: 'next' }];
  const after = (o) => pruneMessages(talk, o).messages[2].content;
  check('pruning shortens old output but leaves a loaded skill whole', after(PRUNE_NORMAL) === long && pruneMessages(talk, PRUNE_NORMAL).results === 2, pruneMessages(talk, PRUNE_NORMAL).results);
  check('… the hard limits shorten it too', after(PRUNE_HARD) !== long);
  check("the model's view never sets it aside", !resultsToPrune(talk, new Set(), (m) => m.role === 'user').includes('s1') && resultsToPrune(talk, new Set(), (m) => m.role === 'user').length === 2);
  const huge = skillToolResult(mk('Step.\n'.repeat(6000), { name: 'huge' }));
  check('… nor cuts the middle out of a long one', modelMessages([{ role: 'user', content: 'go' }, ...load('h', huge)])[2].content === huge);

  const typed = { role: 'user', content: S.expandSlashCommand('/fix it', [mk('Fix $ARGUMENTS well.')]).content };
  const folded = foldedSkillsText([typed, ...load('s1', long)], [], 200000);
  check('a brief carries the skills of the part it replaces, the newest first', folded.indexOf('<skill name="long">') > 0 && folded.indexOf('<skill name="fix">\nFix it well.\n</skill>') > folded.indexOf('<skill name="long">') && folded.includes('200. Do step 200'), folded.slice(0, 300));
  check('… read again from that brief, the same', foldedSkillsText([{ role: 'user', content: `brief\n\n${folded}` }], [], 200000) === folded);
  check('… but not one the kept part still holds', !foldedSkillsText([...load('s1', long)], load('s2', long), 200000));
  check('… and none for a conversation without skills', foldedSkillsText([{ role: 'user', content: 'hello' }, ...noise], [], 200000) === '');
  const tight = foldedSkillsText([...load('a', skillToolResult(mk('Old.\n'.repeat(900), { name: 'old' }))), ...load('b', long)], [], 16000);
  check('a small window: the newest is cut at a line, an older one named', /\[… cut here to save context; load the skill again for the rest\]\n<\/skill>/.test(tight) && /load one again if its work goes on\): old\./.test(tight) && tight.length < 4200, tight.slice(-500));

  // ---------- The model's list ----------
  const L = [mk('b', { name: 'aaa', description: 'short' }), mk('b', { name: 'bbb', description: 'y'.repeat(2000) }), mk('b', { name: 'hidden', description: 'h', modelInvocable: false }), mk('b', { name: 'nodesc', description: '' })];
  const full = S.skillsPrompt(L, 100000);
  check('list wrapped in <available_skills>, one line per skill', /<available_skills>\naaa: short\nbbb: y+…\n<\/available_skills>$/.test(full), full);
  check('description cut at 1,024', full.split('\n').find((l) => l.startsWith('bbb')).length <= 'bbb: '.length + 1024 + 1);
  check('disable-model-invocation and no-description skills left out', !full.includes('hidden') && !full.includes('nodesc'));
  const small = S.skillsPrompt(L, 300);
  check('budget: longest cut first, short one kept, total within budget', small.length <= 300 && small.includes('aaa: short') && /bbb: y+…/.test(small), small);
  const tiny = S.skillsPrompt(L, 10);
  check('budget too small: names kept', tiny.includes('\naaa\nbbb\n'), tiny);
  check('empty list: empty string', S.skillsPrompt([], 1000) === '');
  check('budget helper ~2% of the window', S.skillListBudget(200000) === 16000);

  // ---------- Turned off by the user ----------
  const three = [mk('A.', { name: 'one', description: 'first' }), mk('B.', { name: 'Two', description: 'second' }), mk('C.', { name: 'three', description: 'third' })];
  const left = S.skillsOn(three, ['two', 'THREE', 7]);
  check('off: left out by name, whatever its case; the rest stay', left.map((s) => s.name).join() === 'one' && S.skillsOn(three, undefined).length === 3 && S.skillsOn(three, 'one').length === 3, left.map((s) => s.name));
  check('off: marked for Settings, absent otherwise', S.toInfo(three[1], ['two']).off === true && !('off' in S.toInfo(three[0], ['two'])) && !('off' in S.toInfo(three[0])));
  check('off: /name stays as typed', S.expandSlashCommand('/two go', left).content === '/two go');
  S.loadSkills(cwd, appRoot, { home }); // what the tool scans again on a miss
  const offMsg = await require(path.join(projectDir, 'dist/main/workspace/skill-tool.js')).skillTool.run({ name: 'mine' }, { cwd, skills: left, config: { skillsOff: ['mine'] } }).then((r) => r.content, (e) => e.message);
  check('off: the skill tool does not load it from disk either, and says why', /^The user turned the skill "mine" off/.test(offMsg), offMsg);

  // ---------- Bundled skills ----------
  const bundled = S.loadSkills(path.join(tmp, 'empty-cwd'), projectDir, { home: path.join(tmp, 'empty-home') }).filter((s) => s.source === 'bundled');
  check('bundled skills found', bundled.length >= 5 && bundled.some((s) => s.name === 'create-skill') && bundled.some((s) => s.name === 'create-mod'), bundled.map((s) => s.name));
  for (const s of bundled) check(`bundled skill ${s.name} has no problems`, s.problems.length === 0 && s.description.length > 40 && /\buse when\b/i.test(s.description), s.problems);
  const cs = bundled.find((s) => s.name === 'create-skill');
  check('create-skill is under ~120 lines and names its supporting file', cs && cs.body.split('\n').length < 120 && fs.existsSync(path.join(cs.dir, 'format.md')));
  done();
})();
