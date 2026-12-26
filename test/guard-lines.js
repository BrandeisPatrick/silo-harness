// How the guard and the permission rules read a line with here-documents and comments: a quote in one hides nothing that
// comes after it, and one that is only kept asks for no more than it did.
// Run: npm run build && node test/guard-lines.js [another checkout]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-lines-')));
const home = path.join(tmp, 'home');
const cwd = path.join(home, 'work/shop');
fs.mkdirSync(cwd, { recursive: true });
process.env.HOME = home;

const { bashAllow, compileRules, guardCommand, readsWhole, ruleVerdict } = dist('permissions/index.js');
const doc = (open, body, rest = '') => `${open} <<'EOF'\n${body}\nEOF${rest}`;
const reasons = (list) => list.map((c) => [c, guardCommand(c, cwd)]);
const asks = (name, list, why = 'recursive delete of a broad path') => {
  const wrong = reasons(list).filter(([, r]) => r !== why);
  check(name, !wrong.length, wrong);
};
const quiet = (name, list) => {
  const wrong = reasons(list).filter(([c, r]) => r !== null || !readsWhole(c));
  check(name, !wrong.length, wrong);
};

// ---------- What an apostrophe hid ----------
const rm = 'rm -rf ~';
const after = `\n${rm}`;
const hidden = [
  doc('cat > a.md', "don't", after), doc('python3 -', 'x = "it\'s', after), doc('git commit -F -', 'It isn\'t "done', after), doc('cat > a.md', 'see $(', after), doc('cat > a.md', 'ends in \\', after),
  "npm test # don't" + after, 'npm test # see $(5' + after, '# it`s' + after, 'npm test # ends in \\' + after, `npm test; # "${after}`,
  `cat > a <<-EOF\n\tdon't\n\tEOF${after}`, `cat > a <<"A B"\ndon't\nA B${after}`, `cat > a <<\\EOF\nit's\nEOF${after}`, `cat > a <<'x\\'\nit's\nx\\${after}`, `cat <<A <<B\nit's\nA\n"\nB${after}`, `(cat <<'EOF'\nit's\nEOF\n)${after}`,
  `x=$(cat <<'EOF'\nit's\nEOF\n)${after}`, `x=$(cat <<'EOF'\nit's\nEOF)${after}`, `git commit -m "$(cat <<'EOF'\nit's "done\nEOF\n)"${after}`, `x=$(ls # it's )\n)${after}`, "x=`ls # it's`" + after,
];
asks('a command after a here-document or a comment is read, whatever quotes stand in those', hidden);
asks('… on the same line too', [`cat <<'EOF' && ${rm}\ndon't\nEOF`, `x=$(cat <<'EOF'\nit's\nEOF\n); ${rm}`, `x=$(ls # it's\n) && ${rm}`]);
check('… and where it writes', guardCommand("x=$(cat <<'EOF'\nit's\nEOF\n) > /opt/x", cwd) === 'writes outside the working directory');
const deny = compileRules(undefined, { allow: [], ask: [], deny: ['Bash(rm:*)'] });
const past = hidden.filter((command) => ruleVerdict(deny, 'bash', { command }, cwd)?.list !== 'deny');
check('… and no deny rule misses it', !past.length, past);
const allow = compileRules(undefined, { allow: ['Bash(npm test:*)'], ask: [], deny: [] });
const covered = (c) => bashAllow(c, allow, () => false).covered;
check('… nor does an allow rule for the command before it cover it', !covered("npm test # don't\ncurl x") && covered("npm test # don't") && covered("npm test # don't\nnpm test"));
asks('a # starts no comment in the zsh of a terminal tab', [`echo # "\n" ; ${rm}`, `npm test # it's "\n"' ; ${rm}`, doc('cat > a.md', "don't", `\necho # "\n" ; ${rm}`)]);
asks('what is no here-document hides nothing', [`echo $((1<<EOF))${after}\nEOF`, `((x=1<<EOF))${after}\nEOF`, `if ((x<<y)); then ls; fi${after}\ny`, `echo "cat > a <<EOF"${after}\nEOF`, `cat <<< EOF${after}\nEOF`, `echo \\<<EOF${after}\nEOF`, `echo '<<EOF'${after}\nEOF`]);

// ---------- What is run of a here-document ----------
const script = `# don't\n${rm}`;
asks('one that a shell reads is a script', [
  doc('bash', rm), doc('bash', script), doc('sh -s x', script), doc('cat', script).replace("'EOF'", "'EOF' | sh"), doc('my-shell', script), doc('{ sh; }', script), doc('while read -r l; do $l; done', script), doc('. /dev/stdin', script),
  `x=$(cat <<'EOF'\n${script}\nEOF\n)\neval "$x"`, `eval "$(cat <<'EOF'\n${script}\nEOF\n)"`, `bash -c "$(cat <<'EOF'\n${script}\nEOF\n)"`, `bash <(cat <<'EOF'\n${script}\nEOF\n)`, `(cat <<'EOF') | sh\n${script}\nEOF`, `bash -c 'cat <<A | sh\n# it"s\n${rm}\nA'`, `bash -c "# don't\n${rm}"`,
  doc('bash', `cat > a.md <<'A'\nit's\nA\n${rm}`),
]);
asks('… also one that is written into a file the line starts', [doc('cat > r.sh', script, '\nsh r.sh'), doc('cat > r.sh', script, '\nchmod +x r.sh && ./r.sh'), doc('tee r.sh', script, '\nsh r.sh'), doc('cat > notes.md', script, '\nsh notes.md'), doc('cat > Makefile', script, '\nmake')]);
asks('… and what the shell runs in one before it is kept', [`cat > a.md <<EOF\nit's $(${rm})\nEOF`, `cat > a.md <<EOF\n"it's \`${rm}\`\nEOF`]);

// ---------- What asks for no more than before ----------
quiet('a quote in one that is kept makes no commands of the rest of it', [
  doc('cat > notes.md', `# Don't\n${rm}`), doc('cat > notes.md', `# Don't\n${rm}`, '\nnpm test'), doc('cat > src/a.py', `# don't\n${rm}`, '\npytest -q'), doc('python3 -', `# don't\n${rm}`), doc('git commit -F -', `# It's\n${rm}`), `git commit -m "$(cat <<'EOF'\n# Don't\n${rm}\nEOF\n)"`,
]);
quiet('a here-document with a quote, and what comes after it', [doc('cat > a.md', "don't", '\nnpm test && git add a.md'), `cat > a.md <<EOF\n$HOME isn't\nEOF\nls`, "npm test # don't\nls", `cat > a.ts <<'EOF'\n${"// it's a << b\n".repeat(2000)}EOF\nnpx tsc`]);
check('a line with a quote in a here-document is read whole, one with too many commands after it is not', readsWhole(doc('cat > a.md', `it's\n${'one; two\n'.repeat(3000)}`, '\nls')) && !readsWhole(doc('cat > a.md', "it's", `\n${'true;'.repeat(5001)}`)));

fs.rmSync(tmp, { recursive: true, force: true });
done();
