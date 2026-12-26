// How the guard and the permission rules read a whole command line: here-documents and comments, whose text is no part of
// it, and what is run of them all the same.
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

fs.rmSync(tmp, { recursive: true, force: true });
done();
