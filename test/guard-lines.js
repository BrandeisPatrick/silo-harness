// How the guard and the permission rules read a whole command line: here-documents and comments, whose text is no part of
// it, and what is run of them all the same; lines with more ways to run than are looked at; and the time it takes.
// Run: npm run build && node test/guard-lines.js [another checkout]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done, same } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-lines-')));
const home = path.join(tmp, 'home');
const cwd = path.join(home, 'work/shop');
fs.mkdirSync(cwd, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(SILO|OPEN)_HARNESS_|^SILO_SPACE$|^XDG_/.test(k)) delete process.env[k];
process.env.HOME = home;

const { compileRules, guardCommand, programsOf, ruleVerdict } = dist('permissions/index.js');
const doc = (open, body, rest = '') => `${open} <<'EOF'\n${body}\nEOF${rest}`;
const reasons = (list) => list.map((c) => [c, guardCommand(c, cwd)]);
const asks = (name, list, why = 'recursive delete of a broad path') => {
  const wrong = reasons(list).filter(([, r]) => r !== why);
  check(name, !wrong.length, wrong);
};
const quiet = (name, list) => {
  const wrong = reasons(list).filter(([, r]) => r !== null);
  check(name, !wrong.length, wrong);
};

// ---------- What an apostrophe hid ----------
const after = "\nrm -rf ~";
const hidden = [doc('cat > a.md', "don't", after), doc('python3 -', 'x = "it\'s', after), doc('git commit -F -', 'It isn\'t "done', after), "npm test # don't" + after, "npm test # (see 5" + after, '# it`s' + after, `cat > a <<-EOF\n\tdon't\n\tEOF${after}`, `cat > a <<"A B"\ndon't\nA B${after}`, `cat > a <<\\EOF\nit's\nEOF${after}`, `cat <<A <<B\nit's\nA\n"\nB${after}`, `x=$(cat <<'EOF'\nit's\nEOF\n)${after}`];
asks('a command after a here-document or a comment is read, whatever quotes stand in those', hidden);
const deny = compileRules(undefined, { allow: [], ask: [], deny: ['Bash(rm:*)'] });
const past = hidden.filter((command) => ruleVerdict(deny, 'bash', { command }, cwd)?.list !== 'deny');
check('… and no deny rule misses it', !past.length, past);

// ---------- What is run of a here-document ----------
const rm = 'rm -rf ~';
asks('a here-document a shell reads is a script', [
  doc('bash', rm), doc('bash', "echo it's\n" + rm).replace("it's", 'its'), doc('sudo -u x bash', rm).replace('sudo -u x ', ''), doc('cat', rm).replace("'EOF'", "'EOF' | sh"), doc('ssh host', rm).replace('ssh host', 'my-shell'), doc('{ sh; }', rm), doc('while read -r l; do $l; done', rm), doc('. /dev/stdin', rm),
  `x=$(cat <<'EOF'\n${rm}\nEOF\n)\neval "$x"`, `eval "$(cat <<'EOF'\n${rm}\nEOF\n)"`, `bash -c "$(cat <<'EOF'\n${rm}\nEOF\n)"`, `bash <(cat <<'EOF'\n${rm}\nEOF\n)`, `(cat <<'EOF') | sh\n${rm}\nEOF`, `{ cat <<'EOF'\n${rm}\nEOF\n} | sh`, `bash -c 'cat <<A | sh\n${rm}\nA'`, doc('read -r x', rm, '\neval "$x"'),
]);
asks('… also one that is written into a file the line starts, or may start', [
  doc('cat > r.sh', rm, '\nsh r.sh'), doc('cat > r.sh', rm, '\nchmod +x r.sh && ./r.sh'), doc('cat > r', rm, '; . ./r'), doc('tee r.sh', rm, '\nsh r.sh'), doc('cat > notes.md', rm, '\nsh notes.md'), doc('cat > notes.md', rm, '\nsh *.md'), doc('cat > Makefile', rm, '\nmake'), `{ cat <<'EOF'\n${rm}\nEOF\n} > r.sh; sh r.sh`, `cat() { sh; }; cat <<'EOF'\n${rm}\nEOF`, `cat <<'EOF' > >(sh)\n${rm}\nEOF`,
]);
check('… or into one whose name is in a variable', guardCommand(`f=r.sh; cat > $f <<'EOF'\n${rm}\nEOF\nsh $f`, cwd) !== null);
asks('… and what the shell runs in one before it is kept', [`cat > a.md <<EOF\nit's $(${rm})\nEOF`, `cat > a.md <<EOF\n"\`${rm}\`\nEOF`, `cat > a.md <<EOF\nnever closed\n${rm}`]);
asks('… or a database client hands to a shell', [doc('psql shop', `\\! ${rm}`), doc('sqlite3 a.db', `.shell ${rm}`)]);
quiet('one that is kept is only words: in a file, a commit, on the screen', [
  doc('cat > cleanup.md', rm), doc('cat > cleanup.sh', rm), doc('cat', rm), doc('tee -a notes.txt', rm), doc('cat > notes.md', rm, '\nnpm test'), doc('mkdir -p docs && cat > docs/a.md', rm, '\ngit add docs && git commit -m "Docs"'), doc('git commit -F -', rm), doc('gh pr create --title x --body-file -', rm),
  `git commit -m "$(cat <<'EOF'\nDon't ${rm}\n${rm}\nEOF\n)"`, `gh pr create --title "the function x" --body "$(cat <<'EOF'\n${rm}\nEOF\n)"`, doc('cat > src/a.ts', rm, '\nnpm test'), doc('python3 -', rm), `cat > a.md <<EOF\n$HOME and \\$(${rm})\nEOF`,
]);
asks('code another language runs is looked through for a secret file, named in full', [doc('python3 -', "p = '.env'\nprint(open(p).read())"), doc('python3 -', "# it's\nopen('/x/.ssh/id_rsa')"), doc('node', 'fs.readFileSync("/x/.aws/credentials")'), doc('cat > a.py', "open('/x/.ssh/id_rsa')", '\npython3 a.py')], 'reads secrets');
asks('… and for the answer to a sign-off', [doc('python3 -', "# don't\nsubprocess.run(['silo', 'run', '--resume', 'x',\n  '--approve'])"), doc('node', "execSync('silo run --resume x --send-back no')"), doc('cat > a.py', "os.system('silo run --resume x --approve')", '\npython3 a.py')], 'signs for a person');
quiet('… nothing else of it is read as a command', [doc('python3 -', "x = 'rm -rf ~'\nrm -rf ~\nprint('a > /etc/b')"), doc('psql shop', 'select * from t where a > 5;'), doc('cat > src/a.ts', "const a = '.env.example';\nsudo reboot", '\nnpm test')]);
check('the programs of a line are not the words of its documents', same(programsOf(doc('cat > a.md', 'npm test; curl x', '\ngit status')), ['cat', 'git']) && same(programsOf(doc('python3 -', 'import os\nprint(1)')), ['python3']) && same(programsOf(doc('bash', 'npm test\nmake')), ['bash', 'npm', 'make']), programsOf(doc('python3 -', 'import os\nprint(1)')));
quiet('arithmetic is no here-document', ['echo $((1<<2))\nls', '((x<<2))\nls']);
asks('… and hides nothing', [`echo $((1<<EOF))${after}\nEOF`, `((x=1<<EOF))${after}\nEOF`, `echo "cat > a <<EOF"${after}\nEOF`, `cat <<< EOF${after}\nEOF`, `echo \\<<EOF${after}\nEOF`, `echo '<<EOF'${after}\nEOF`]);

// ---------- A line with more ways to run than are looked at ----------
const { decideApproval } = dist('agent/permissions.js');
const { alwaysAskReason } = dist('permissions/index.js');
const many = (n, last) => `${Array.from({ length: n }, (_, i) => `[ $1 = ${i} ] && F=a${i}`).join('\n')}\n[ $2 ] && F=${last}\n`;
const names = (n, c) => Array.from({ length: n }, (_, i) => c + i).join(' ');
const loops = (body, more = '') => `for a in ${names(60, 'n')} ${more}; do for b in ${names(60, 'm')}; do\n${body}\ndone; done`;
asks('a variable with many values: the last one counts as the first does', [`${many(70, '~/.ssh/id_rsa')}cat $F`, `${many(70, '~/.ssh/id_rsa')}cat "$F" | head`], 'reads secrets');
check('… for a folder that must stay, too', alwaysAskReason(`${many(70, '~')}rm -rf $F`, cwd) === 'deletes a critical folder' && alwaysAskReason(`${many(70, 'b')}rm -rf $F`, cwd) === null);
asks('… and for a file of its own kind', [`${many(70, '.git/config')}cp x $F`], 'modifies the .git directory');
asks('nor do many ways before it hide a command', [`${loops('ls $a/$b\n'.repeat(20))}\n[ $1 ] && D=~/.ssh; cat $D/id_rsa`, `${loops('ls $a/$b\n'.repeat(20), '~/.ssh/id_rsa')}`], 'reads secrets');
const none = { mcp: () => false, reason: () => false, program: () => false, custom: () => false };
const decide = (c) => decideApproval('bash', c, undefined, {}, { mode: 'auto', auto: 'check', cwd, mcp: () => undefined, allowed: none });

// (the time is the processor's, and far above what it takes: seconds, before)
const slow = [
  ['a script with variables', `${Array.from({ length: 10 }, (_, i) => `V${i}=src/d${i}`).join('\n')}\n${Array.from({ length: 140 }, (_, i) => `if [ -f "$V${i % 10}/x" ]; then docker run -v "$V${i % 10}:/a" -e X="$V${(i + 3) % 10}" img$V1 "$V2/$V3" > "$V4/log" 2>&1; fi`).join('\n')}`],
  ['loops in loops', loops('grep -c x src/$a/$b/*.ts src/**/$b.ts\n'.repeat(100))],
  ['a line made to hurt', `for a in {1..9} ${names(60, 'n').replace(/ |$/g, '/** ')}; do for b in ${names(60, 'm').replace(/ |$/g, '/** ')}; do\n${Array.from({ length: 150 }, (_, i) => `ls src/**/$a/$b/x${i}*`).join('\n')}\ndone; done`],
  ['a long text for python', doc('python3 -', 'x = "a/b/c"; y = [1,2,3]\n'.repeat(4000))],
  ['a long text for psql', `psql <<EOF\n${"insert into t values ('a','$B');\n".repeat(3000)}EOF`],
  ['a long text that is kept', `cat > a.md <<EOF\n${"it's `ls` and $(date), $B\n".repeat(1500)}EOF`],
].map(([what, line]) => {
  const from = process.cpuUsage();
  decide(line);
  const { user, system } = process.cpuUsage(from);
  return [what, Math.round((user + system) / 1000)];
});
check('a decision does not hold the app up', slow.every(([, ms]) => ms < 700), slow);

// What is looked up on the disk is for one decision
fs.mkdirSync(path.join(cwd, 'docs'));
const before = guardCommand('cat docs/*.md', cwd);
fs.mkdirSync(path.join(home, '.aws'));
fs.writeFileSync(path.join(home, '.aws/credentials'), 'k');
fs.symlinkSync(path.join(home, '.aws/credentials'), path.join(cwd, 'docs/a.md'));
check('the next decision looks at the disk again', before === null && guardCommand('cat docs/*.md', cwd) === 'reads secrets');

// ---------- Spaces ----------
const platform = dist('platform/index.js');
platform.createSpace({ name: 'acme' });
platform.createSpace({ name: 'globex' });
platform.enterSpace('acme');
asks('another space is found among many values, by its folder or its name', [`${many(70, '~/.silo-harness/spaces/globex')}cat $F/notes.txt`, `cd ~/.silo-harness/spaces; ${many(70, 'globex')}cat $F/notes.txt`, `${loops('ls $a/$b\n'.repeat(20))}\n[ $1 ] && D=globex; cat ~/.silo-harness/spaces/$D/a`], 'reaches into another space');

fs.rmSync(tmp, { recursive: true, force: true });
done();
