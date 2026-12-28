// Project instructions: loading order, truncation and the "#" shortcut's append. Run: node test/instructions.js
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { loadInstructions, instructionsPrompt, appendInstruction } = require(path.join(projectDir, 'dist/main/workspace/instructions.js'));
const { check, done } = require('./support/check.js');
// Never the real config folder
process.env.SILO_HARNESS_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr-noconf-'));

(async () => {
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr-'));
const read = (name) => fs.readFileSync(path.join(cwd, name), 'utf8');

let r = await appendInstruction(cwd, '  always run   npm test  ');
check('append creates SILOHARNESS.md with a header and the bullet', r.label === 'SILOHARNESS.md' && read('SILOHARNESS.md') === '# Project instructions\n\nNotes for the agent working in this project.\n- always run npm test\n', read('SILOHARNESS.md'));
r = await appendInstruction(cwd, 'prefer small commits');
check('append adds to the existing file', read('SILOHARNESS.md').endsWith('- always run npm test\n- prefer small commits\n') && r.path === path.join(cwd, 'SILOHARNESS.md'));
let threw = false;
try { await appendInstruction(cwd, '   '); } catch (e) { threw = /Nothing to add/.test(e.message); }
check('empty text rejected', threw);

const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr2-'));
fs.writeFileSync(path.join(cwd2, 'AGENTS.md'), '# Rules\nBe brief');
r = await appendInstruction(cwd2, 'use tabs');
check('append goes to the existing project file and adds the missing newline', r.label === 'AGENTS.md' && fs.readFileSync(path.join(cwd2, 'AGENTS.md'), 'utf8') === '# Rules\nBe brief\n- use tabs\n');
const files = loadInstructions(cwd2);
check('loader picks AGENTS.md and the prompt names it', files.some((f) => f.label === 'AGENTS.md' && /use tabs/.test(f.text)) && /Instructions from AGENTS\.md/.test(instructionsPrompt(files)));
fs.writeFileSync(path.join(cwd2, 'SILOHARNESS.md'), 'x'.repeat(40000));
const all2 = loadInstructions(cwd2);
const big = all2.find((f) => f.label === 'SILOHARNESS.md');
check('AGENTS.md and SILOHARNESS.md are both read; over the 32 KiB budget the earlier file goes first', big && big.truncated && big.text.length < 32 * 1024 + 200 && !all2.some((f) => f.label === 'AGENTS.md' && f.text) && /Left out to fit the 32 KiB instructions budget: AGENTS\.md/.test(big.text), all2.map((f) => [f.label, f.text.length]));

// Names from before the renames are still read: the app was Open Harness, OpenAgent, and OpenCoder before that.
const { loadSkills } = require(path.join(projectDir, 'dist/main/workspace/skills.js'));
const cwd3 = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr3-'));
fs.writeFileSync(path.join(cwd3, 'OPENAGENT.md'), 'Old name, still mine');
check('a project OPENAGENT.md is still read', loadInstructions(cwd3).some((f) => f.label === 'OPENAGENT.md' && /still mine/.test(f.text)));
r = await appendInstruction(cwd3, 'keep going');
check('…and "#" appends to it instead of starting a new file', r.label === 'OPENAGENT.md' && !fs.existsSync(path.join(cwd3, 'SILOHARNESS.md')));
fs.writeFileSync(path.join(cwd3, 'OPENHARNESS.md'), 'Open Harness name');
check('a project OPENHARNESS.md wins over OPENAGENT.md', loadInstructions(cwd3).some((f) => f.label === 'OPENHARNESS.md') && !loadInstructions(cwd3).some((f) => f.label === 'OPENAGENT.md'));
r = await appendInstruction(cwd3, 'still going');
check('…and "#" appends to OPENHARNESS.md', r.label === 'OPENHARNESS.md' && !fs.existsSync(path.join(cwd3, 'SILOHARNESS.md')));
fs.writeFileSync(path.join(cwd3, 'SILOHARNESS.md'), 'New name wins');
check('the new name wins when both exist', loadInstructions(cwd3).some((f) => f.label === 'SILOHARNESS.md') && !loadInstructions(cwd3).some((f) => f.label === 'OPENHARNESS.md'));
const skillFile = (dir, name) => {
  fs.mkdirSync(path.join(cwd3, dir, 'skills', name), { recursive: true });
  fs.writeFileSync(path.join(cwd3, dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: from ${dir}\n---\nDo it.`);
};
skillFile('.openagent', 'old-skill');
skillFile('.open-harness', 'new-skill');
skillFile('.openagent', 'both');
skillFile('.open-harness', 'both');
skillFile('.open-harness', 'three');
const skills = loadSkills(cwd3, path.join(cwd3, 'no-app-root'), { home: path.join(cwd3, 'home') });
const by = (n) => skills.find((k) => k.name === n);
check('skills in .openagent/skills are still found', by('old-skill') && by('old-skill').source === 'project' && by('new-skill'));
check('…and .open-harness/skills wins a name clash', by('both') && by('both').description === 'from .open-harness', by('both'));
skillFile('.silo-harness', 'three');
skillFile('.silo-harness', 'newest');
const skills2 = loadSkills(cwd3, path.join(cwd3, 'no-app-root'), { home: path.join(cwd3, 'home') });
const by2 = (n) => skills2.find((k) => k.name === n);
check('.silo-harness/skills is read, and wins a name clash with .open-harness', by2('newest') && by2('three').description === 'from .silo-harness', by2('three'));
check('…while .open-harness/skills is still read beside it', by2('new-skill') && by2('new-skill').source === 'project' && by2('old-skill'));

// The user-level file: SILOHARNESS.md in the config folder, OPENHARNESS.md (its name before the rename) when only that is there
const { userInstructionsFile } = require(path.join(projectDir, 'dist/main/workspace/instructions.js'));
const conf = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr-conf-'));
check('no user file: SILOHARNESS.md is the one to write', userInstructionsFile(conf).path === path.join(conf, 'SILOHARNESS.md'));
fs.writeFileSync(path.join(conf, 'OPENHARNESS.md'), 'old user file');
check('only OPENHARNESS.md: it is the one read', userInstructionsFile(conf).path === path.join(conf, 'OPENHARNESS.md'));
fs.writeFileSync(path.join(conf, 'SILOHARNESS.md'), 'new user file');
check('both: SILOHARNESS.md wins', userInstructionsFile(conf).path === path.join(conf, 'SILOHARNESS.md'));
process.env.SILO_HARNESS_CONFIG_DIR = conf;
const cwd4 = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr4-'));
check('loadInstructions reads the user file from the config folder', loadInstructions(cwd4).some((f) => f.text === 'new user file'));
fs.rmSync(path.join(conf, 'SILOHARNESS.md'));
check('…and OPENHARNESS.md there when it is the only one', loadInstructions(cwd4).some((f) => f.text === 'old user file' && /OPENHARNESS\.md$/.test(f.label)));
// Claude Code's file for every project of yours: read where ~/.claude/skills are, before your own (which has the last word)
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr-home-'));
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'Short answers. @more.md');
  fs.writeFileSync(path.join(home, '.claude', 'more.md'), 'And no jokes.');
  const labels = (o) => loadInstructions(cwd4, o).filter((f) => f.label.startsWith('~/')).map((f) => f.label).join();
  check('~/.claude/CLAUDE.md is read, with what it imports', labels({ home }) === '~/.claude/CLAUDE.md' && /And no jokes/.test(loadInstructions(cwd4, { home }).find((f) => f.label === '~/.claude/CLAUDE.md').text), loadInstructions(cwd4, { home }));
  fs.mkdirSync(path.join(home, '.silo-harness'));
  fs.writeFileSync(path.join(home, '.silo-harness', 'SILOHARNESS.md'), 'Long answers.');
  const was = process.env.HOME;
  process.env.HOME = home;
  check('… and not where a config folder set by hand stands in for all of yours', labels() === '', labels());
  delete process.env.SILO_HARNESS_CONFIG_DIR;
  check('… which it is without one, before your own, which has the last word', labels() === '~/.claude/CLAUDE.md,~/.silo-harness/SILOHARNESS.md', labels());
  // A space: only when it says it uses your instructions
  const { spacesDir } = require(path.join(projectDir, 'dist/main/platform/paths.js'));
  const space = (useMine) => (fs.mkdirSync(path.join(spacesDir(), 'acme'), { recursive: true }), fs.writeFileSync(path.join(spacesDir(), 'acme', 'space.json'), JSON.stringify({ name: 'acme', useMine })), (process.env.SILO_SPACE = 'acme'));
  space([]);
  check('… nor in a space', !loadInstructions(cwd4).some((f) => f.label === '~/.claude/CLAUDE.md'), loadInstructions(cwd4).map((f) => f.label));
  space(['instructions']);
  check('… unless it uses your instructions', loadInstructions(cwd4).some((f) => f.label === '~/.claude/CLAUDE.md'), loadInstructions(cwd4).map((f) => f.label));
  delete process.env.SILO_SPACE;
  process.env.HOME = was;
  process.env.SILO_HARNESS_CONFIG_DIR = conf;
  fs.rmSync(home, { recursive: true, force: true });
}
// What a form or "#" writes back is written as the file is: its encoding, its mark, each line's own line end
const { textLike, textOf } = require(path.join(projectDir, 'dist/main/platform/text-file.js'));
const like = (was, next) => textLike(Buffer.from(was), next, 'x.md').toString();
check('mixed line ends: only the changed lines are new, and they end as most do', like('a\r\nb\nc\r\nd\r\n', 'a\nb\nX\nc\nd\n') === 'a\r\nb\nX\r\nc\r\nd\r\n' && like('a\r\nb\nc\n', 'b\nc\n') === 'b\nc\n' && like('a\nb\r\nc', 'a\nb\nc') === 'a\nb\r\nc');
check('… and a byte order mark stays, whether the field gives it back or not', like('\uFEFFa\n', 'b\n') === '\uFEFFb\n' && like('\uFEFFa\n', '\uFEFFb\n') === '\uFEFFb\n');
const old = Buffer.from('# Regeln\nGr\u00fc\u00dfe an M\u00fcller\n', 'latin1');
check('a file that is not UTF-8 keeps every other byte', textLike(old, `${textOf(old, 'x.md')}Kurz.\n`, 'x.md').equals(Buffer.concat([old, Buffer.from('Kurz.\n')])) && /Gr\u00fc\u00dfe/.test(textOf(old, 'x.md')));
const said = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
check('… a character it cannot hold is refused by name, and UTF-16 as a whole', /cannot be written in it/.test(said(() => textLike(old, 'Kurz \u2192 gut\n', 'x.md'))) && said(() => textLike(old, 'Kurz \u2192 gut\n', 'x.md')).includes('"\u2192"') && /^x\.md is not saved as UTF-8/.test(said(() => textOf(Buffer.from('a\nb', 'utf16le'), 'x.md'))));
const cwd5 = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr5-'));
fs.writeFileSync(path.join(cwd5, 'AGENTS.md'), old);
await appendInstruction(cwd5, 'fasse dich kurz');
check('… "#" adds its line to one, and what the agent is told of it is readable', fs.readFileSync(path.join(cwd5, 'AGENTS.md')).equals(Buffer.concat([old, Buffer.from('- fasse dich kurz\n')])) && loadInstructions(cwd5).some((f) => /Gr\u00fc\u00dfe an M\u00fcller/.test(f.text)));
fs.writeFileSync(path.join(cwd5, 'AGENTS.md'), Buffer.from('\uFEFF# Rules\r\n', 'utf16le'));
check('… and leaves one in UTF-16 alone', /not saved as UTF-8/.test(await appendInstruction(cwd5, 'x').then(() => '', (e) => e.message)) && fs.readFileSync(path.join(cwd5, 'AGENTS.md')).equals(Buffer.from('\uFEFF# Rules\r\n', 'utf16le')));

// Settings → Instructions: the files in effect in order, the ones that can be made, and reading and saving one
const { instructionFiles, readInstructionFile, writeInstructionFile } = require(path.join(projectDir, 'dist/main/workspace/instruction-files.js'));
const refused = (p, re) => p.then(() => false, (e) => re.test(e.message) || e.message);
fs.rmSync(path.join(conf, 'OPENHARNESS.md'), { force: true });
const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr5-')));
fs.mkdirSync(path.join(repo, '.git'));
fs.mkdirSync(path.join(repo, 'app'));
const sub = path.join(repo, 'app');
let info = await instructionFiles(sub);
check('nothing there: yours and the project\'s can be made, and nothing is until it is saved', info.files.length === 0 && info.open.map((f) => `${f.scope} ${f.path}`).join() === `user ${path.join(conf, 'SILOHARNESS.md')},project ${path.join(sub, 'SILOHARNESS.md')}` && !fs.existsSync(info.open[1].path) && (await readInstructionFile(sub, undefined, info.open[1].path)) === '', info);
await writeInstructionFile(sub, undefined, info.open[0].path, 'Mine.', '');
fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Rules\r\nTabs.\r\n');
fs.writeFileSync(path.join(sub, 'CLAUDE.md'), 'Nearest.\n');
info = await instructionFiles(sub);
check('the files in the order they are read, whose, and how long', info.files.map((f) => `${f.scope} ${f.label} ${f.size}`).join() === `user ${info.files[0].label} 5,project AGENTS.md 13,project app/CLAUDE.md 8` && !info.open.length && fs.readFileSync(path.join(conf, 'SILOHARNESS.md'), 'utf8') === 'Mine.\n', info.files);
const agents = path.join(repo, 'AGENTS.md');
const opened = await readInstructionFile(sub, undefined, agents);
await writeInstructionFile(sub, undefined, agents, '# Rules\nSpaces.\n', opened);
check('saved with the line ends the file had', fs.readFileSync(agents, 'utf8') === '# Rules\r\nSpaces.\r\n');
check('one that somebody changed meanwhile is not written over', (await refused(writeInstructionFile(sub, undefined, agents, 'x', opened), /changed while you were writing/)) === true && fs.readFileSync(agents, 'utf8').includes('Spaces'));
check('no other file can be read or written by it', (await refused(readInstructionFile(sub, undefined, path.join(repo, '.git/config')), /not one of the instructions/)) === true && (await refused(writeInstructionFile(sub, undefined, path.join(repo, 'README.md'), 'x', ''), /not one of the instructions/)) === true);
const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-instr6-')), 'profile');
fs.writeFileSync(outside, 'export PATH\n');
fs.rmSync(path.join(sub, 'CLAUDE.md'));
fs.symlinkSync(outside, path.join(sub, 'AGENTS.md'));
check('a file of the project that is a link out of it is not written through', (await refused(writeInstructionFile(sub, undefined, path.join(sub, 'AGENTS.md'), 'x', 'export PATH\n'), /outside this project/)) === true && fs.readFileSync(outside, 'utf8') === 'export PATH\n');
fs.rmSync(path.join(sub, 'AGENTS.md'));
fs.symlinkSync(agents, path.join(sub, 'AGENTS.md'));
fs.writeFileSync(agents, 'A'.repeat(20_000));
fs.writeFileSync(path.join(sub, 'CLAUDE.md'), 'B'.repeat(32_700));
info = await instructionFiles(sub);
check('over the budget: which is left out, with the length it has', info.files.find((f) => f.label === 'AGENTS.md').cut === 'left out' && info.files.find((f) => f.label === 'AGENTS.md').size === 20_000 && !info.files.find((f) => f.label === 'app/CLAUDE.md').cut, info.files);
fs.writeFileSync(path.join(sub, 'CLAUDE.md'), 'B'.repeat(20_000));
info = await instructionFiles(sub);
check('… or shortened', info.files.find((f) => f.label === 'AGENTS.md').cut === 'shortened', info.files);
done();
})();
