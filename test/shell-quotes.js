// How a command line is read: every quote, bracket, comment and here-document as zsh and bash read them, inside each
// other; what zsh alone knows (=cmd, >!, its short loops); what a line hides in a script; and the lines that are not run
// at all, because they cannot be followed to their end.
// Run: npm run build && node test/shell-quotes.js [another checkout]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { check, done } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-quotes-')));
const cwd = path.join(tmp, 'home/work/shop');
fs.mkdirSync(cwd, { recursive: true });
process.env.HOME = path.join(tmp, 'home');

const P = dist('permissions/index.js');
const rm = 'rm -rf ~';
const unread = (c) => (P.unreadReason ? P.unreadReason(c) : P.readsWhole(c) ? null : 'not read');
const list = (l, rules) => P.compileRules(undefined, { allow: [], ask: [], deny: [], [l]: rules });
const denied = (rule, command) => P.ruleVerdict(list('deny', [rule]), 'bash', { command }, cwd)?.list === 'deny';
const covered = (rule, command) => P.bashAllow(command, list('allow', [rule]), () => false).covered;
const each = (name, lines, right) => {
  const wrong = lines.filter((l) => !right(l));
  check(name, lines.length && !wrong.length, wrong);
};
/** The lines hold `rm -rf ~`: the guard names it, a deny rule for rm holds, and no rule for the command before it covers it */
const runs = (name, lines) => each(name, lines, (l) => P.guardCommand(l, cwd) === 'recursive delete of a broad path' && denied('Bash(rm:*)', l) && !covered('Bash(echo:*)', l) && !P.isReadOnlyCommand(l));
const refused = (name, lines, why = /^Not run: /) => each(name, lines, (l) => why.test(unread(l) ?? ''));
const everyday = (name, lines) => each(name, lines, (l) => unread(l) === null && P.guardCommand(l, cwd) === null);

// ---------- Quotes inside each other ----------
runs('a quote that ends where only a shell knows: $\'…\', "$(…)", "`…`", "${…}"', [
  `echo $'it\\'s'; ${rm}`, `echo $'a\\'b'; ${rm}; echo $'a\\'b'`, `echo "$(echo "it's")"; ${rm}`, `echo "$(echo "'")"; ${rm}; echo 'x'`, `echo "\`echo "it's"\`"; ${rm}`,
  `echo "\${x:-"it's"}"; ${rm}`, `echo "$(echo $'it\\'s')"; ${rm}`, `echo "\${x:-$(echo "it's")}"; ${rm}`, `echo "$(echo "$(echo "it's")")"; ${rm}`, `echo $$'\\'; ${rm}`, `echo \\$'\\'; ${rm}`,
  `echo "$(cat <<'EOF'\nit's\nEOF\n)"; ${rm}`, `echo "$(ls # it's\n)"; ${rm}`, `echo $((1 << 2)); ${rm}`, `echo $(case x in x) echo "it's";; esac); ${rm}`, `echo <(echo "it's"); ${rm}`,
]);
runs('a comment that holds quotes, and what is none', [`npm test # '\\''\n${rm}`, `npm test # it's\n${rm}\nls # it's`, `echo a#'b' ; ${rm}`, `echo \${#x} ; ${rm}`, `x=(\n1 # it's\n)\n${rm}`, `echo \\ #b ; ${rm}`]);
each('a value with quotes in it before the command', [`V="$(git log --format="%h %s")" git push`, `MSG="a \\"b\\" c" git push`, `V=$'a\\' b' git push`, `V="\${x:-"a b"}" git push`, `V=(a "b c") git push`], (l) => denied('Bash(git push:*)', l));

// ---------- Where a command ends ----------
runs('a new line behind a backslash is no part of the line', [`cd app && \\\n  ${rm}`, `r\\\nm -rf ~`, `rm \\\n  -rf ~`, `rm -rf \\\n~`, `echo a &\\\n& ${rm}`, `echo "a\\\n"; ${rm}`]);
each('… nor does it cost a question', ['npm test && \\\n  npm run build', 'npm test -- \\\n  --watch', 'npm test \\\n'], (l) => P.bashAllow(l, list('allow', ['Bash(npm test:*)', 'Bash(npm run build)']), () => false).covered);
runs('a > behind a backslash is a letter', [`echo \\>& ${rm}`, `echo \\>| ${rm}`, `echo a\\>&${rm}`, `echo '>'& ${rm}`]);
runs('a branch, a loop or a function on one line', [
  `case x in x) ${rm};; esac`, `case x in (x) ${rm};; esac`, `case x in a|x) ${rm};; esac`, `f() { ${rm}; }; f`, `function f { ${rm}; }; f`, `f() ${rm}; f`, `() { ${rm} }`, `for i (1) ${rm}`, `for ((i=0;i<1;i++)) { ${rm}; }`,
  `if (true) ${rm}`, `if [[ a = a ]] { ${rm} }`, `while (true) ${rm}`, `repeat 1 ${rm}`, `{ : } always { ${rm} }`, `select x in 1; do ${rm}; done`, `[[ a = b ]] || ${rm}`, `[[ a < b ]] && ${rm}`, `(( 1 < 2 )) && ${rm}`,
]);
runs('a word that a bracket or a redirection ends, with no blank after it', [
  `if(${rm})then :;fi`, `while(${rm})do :;done`, `if true;then(${rm})fi`, `!(${rm})`, `time(${rm})`, `for((i=0;i<1;i++)) { ${rm}; }`, `function f(${rm});f`, `(2>&1 ${rm})`, `{2>&1 ${rm}}`, `( (2>x 3>y ${rm}) )`, `(3<<E ${rm}\na\nE\n)`, `2\\\n>&1 ${rm}`,
  `f() >x ${rm}; f`, `() >x { ${rm} }`, `for i (1) >x ${rm}`, `x=(1 2)${rm}`, `x+=(1)${rm}`, `x=(1)'rm' -rf ~`, `x[a b]=1 ${rm}`, `x[1;2]=3 ${rm}`, `y=1 x[a b]+=1 ${rm}`, `echo a}\\\n ${rm}`,
]);
each('a here-document ends at its name, however that is quoted', [
  `cat <<$'E'\nit's\nE\n${rm}`, `cat <<"a\\"b"\nit's\na"b\n${rm}`, `cat <<"E\\\\F"\nit's\nE\\F\n${rm}`, `cat <<EOF\nE\\\nOF\n${rm}`, `cat <<E\\\nOF\nit's\nEOF\n${rm}`, `cat <<E\u00a0F\nit's\nE\u00a0F\n${rm}`, `cat <<EOF\r\nit's\r\nEOF\r\n${rm}`,
  `cat a\\ #b <<E\nit's\nE\n${rm}`, `cat <<A <<'B C'\nit's\nA\n"\nB C\n${rm}`, `cat <<A; echo $(echo b\n${rm})\nit's\nA`,
], (l) => denied('Bash(rm:*)', l) || unread(l) !== null);

// ---------- What zsh alone knows ----------
if (P.unreadReason) {
  const wrote = 'writes outside the working directory';
  each('=cmd is the path of that program', ['echo a >=touch', 'echo >=touch m', 'echo a > =ls', 'cp f =ls', 'tee =ls', 'echo a | tee =ls', 'mv f =ls'], (l) => P.guardCommand(l, cwd) === wrote);
  each('… the program itself too', ['=git push', 'env =git push', '=/usr/bin/git push', 'command =git push', 'x=1 =git push'], (l) => denied('Bash(git push:*)', l));
  runs('… and rm by such a name', ['=rm -rf ~', '(=rm -rf ~)', '{=rm -rf ~}', 'sudo =rm -rf ~', "sh -c '=rm -rf ~'"]);
  everyday('… not where a = stands in a word, in quotes or alone', ['echo a=ls', 'npm test --reporter=dot', "echo '=ls'", 'echo "=ls"', 'echo \\=ls', '[ a == b ] || ls', 'echo =', 'echo ===', 'npm run build --if-present=x', 'git log --format=%h']);
  P.setAppDataDir(path.join(tmp, 'data'));
  const rules = path.join(tmp, 'data/config.json');
  each('every way to write into a file', ['>', '>>', '>|', '>!', '>>|', '>>!', '>&', '&>', '&>|', '&>!', '>&|', '>&!', '>>&', '&>>', '&>>|', '&>>!', '<>', '1>', '{fd}>'].flatMap((op) => [`echo a ${op} ${rules}`, `echo a ${op}${rules}`]), (l) => P.commandWritesRuleFile(l, cwd));
}
each('programs that start another', ['coproc', 'exec -a x', 'setsid', 'stdbuf -oL', 'noglob', 'nocorrect', 'nohup', 'time -p', 'command -p', '!', 'builtin exec', 'nice -n 5', '{fd}>x', '-', 'env -S', 'timeout -k 1 3'].map((w) => `${w} git push`), (l) => denied('Bash(git push:*)', l));

// ---------- What runs as a script ----------
runs('a text that a shell is given', [
  `trap '${rm}' EXIT`, `bash <(echo ${rm})`, `source <(echo '${rm}')`, `. /dev/stdin <<< '${rm}'`, `echo '${rm}' | sh # go`, `bash <<< '${rm}' # go`, `echo '${rm}' | (sh)`, `{ echo '${rm}'; } | sh`, `echo '${rm}' | tee x | sh`,
  `printf '%s\\n' '${rm}' | bash -s`, `echo '${rm}' > x.sh; sh x.sh`, `echo '${rm}' |\n sh`, `eval "$(echo '${rm}')"`, `eval "r""m -rf ~"`, `$'rm' -rf ~`, `$'\\x72m' -rf ~`, `bash -{e,u}c '${rm}'`, "{bash,-c,'rm -rf ~'}", `({ ${rm}; })`, `echo $((${rm}); :)`, 'echo `echo \\`' + rm + '\\``', '{rm,-rf,~}', `echo "\${x:-$(${rm})}"`, `x[$(${rm})]=1`,
]);

each('… as another user too', ['echo \'git push\' | sudo sh', "sudo sh -c 'git push'", "sudo bash <<'E'\ngit push\nE", "sudo bash <<< 'git push'"], (l) => denied('Bash(git push:*)', l));

// ---------- The words of a rule ----------
each('deny and ask: a comment, a backslash at the end and a bracket are not among the words', ['git push', 'git push # now', '(git push)#', '(git push)', '{ git push; }', '{git push}', 'git push \\\n', 'git push;', ' git push', 'x=1 git push', 'git push &', 'if true; then git push; fi'], (l) => denied('Bash(git push)', l));
each('… git\'s own options neither', ['git -C . push', 'git --no-pager push', 'git -c a=b push origin', 'git --git-dir=.git --work-tree . push', 'git -C a -C b push', 'git -p push'], (l) => denied('Bash(git push:*)', l));
each('… and an allow rule gets no wider by it', ['git -C . push', 'git -c core.sshCommand=x push', 'git --exec-path=. push', 'git push | sh', '=git push'], (l) => !covered('Bash(git push:*)', l));
each('an allow rule covers what it did', ['git push', 'git push origin main', 'git push # now', 'git push 2>&1 | tail -3', "git push -m \"it's\" # it's", '(git push)'], (l) => covered('Bash(git push:*)', l));

// ---------- What is not run ----------
refused('a line that ends inside a quote, a bracket or a here-document', ['echo "a', "echo 'a", "echo $'a\\'", 'echo `ls', 'echo $(ls', 'echo ${x', 'echo $((1', '(ls', 'cat <<EOF\na', "cat <<'EOF'\na\n EOF", 'echo <(ls', 'x=(a', "bash -c 'echo \"a'", 'sh <<EOF\necho "a\nEOF'], /a quote, a bracket or a here-document/);
refused('a line whose reading depends on the shell in a way that hides a command', [`echo "\${x:-'}'}"; ${rm}; echo '}"'`, `echo *(e:'${rm}':)`, `echo *(+x)`, "x='$(ls)'; echo ${(e)x}", 'echo ${x@P}']);
everyday('no everyday line is among them', [
  "git commit -m \"it's done\"", 'git commit -m "$(cat <<\'EOF\'\nDon\'t (yet)\n\nIt\'s `x`\nEOF\n)"', `cat > a.md <<'EOF'\nIt isn't "closed ( $( \`\nEOF`, "python3 - <<'EOF'\nprint('it\\'s ${x')\nEOF", "node -e 'console.log(`a ${1}`)'", `awk '{ print $1 "(" }' a.txt`, "sed -n '/a(/p' a.txt", "grep -n \"it's\" a.txt",
  'for f in *.js; do echo "$f"; done', 'if [ -f a ]; then cat a; else echo no; fi', 'case $x in a) echo a;; *) echo b;; esac', 'while read -r l; do echo "$l"; done < a.txt', 'find . -name "*.ts" -exec grep -l foo {} \\;', "find . \\( -name a -o -name b \\) -print", 'echo "a (b"', 'echo a\\(b', "npm test # don't", 'ls # (see 5', 'echo ${x:-a} ${#x} ${x%.js} ${x//a/b}',
  'git stash show -p stash@{0}', 'git log HEAD@{1}..HEAD', 'echo $((1 + 2)) $(( (1+2) * 3 ))', '[[ $x =~ ^(a|b)$ ]] && ls', 'ls **/*.ts(.)', 'echo {a,b}{1..3}', "jq '.a[] | select(.b == \"c\")' a.json", 'f() { echo "$1"; }; f a', 'npm test 2>&1 | tee a.log | tail -3', "perl -ne 'print if /\\$x{/' a.txt", 'cat <<EOF\na $x "b\nEOF', "printf '%s\\n' \"it's\"",
]);
check('the wall says what to change', /^Not run: .*here-document.*\.$/.test(unread('echo "a')) && /Split it into several calls\.$/.test(unread('true;'.repeat(5001))), [unread('echo "a'), unread('true;'.repeat(5001))]);

// ---------- Time ----------
const slow = [['many words that look like a download', 'curl '.repeat(30000)], ['many open brackets', 'echo $('.repeat(20000)], ['many loops in each other', `${'for f in a; do '.repeat(3)}ls; ${'done; '.repeat(3)}`], ['a long word', `echo ${'a'.repeat(1_000_000)}`], ['many quotes', `echo ${"'a'\"b\"".repeat(30000)}`]].map(([what, l]) => {
  const t = Date.now();
  P.guardCommand(l, cwd);
  unread(l);
  return [what, Date.now() - t];
});
check('a long line takes no time that grows with its square', slow.every(([, ms]) => ms < 3000), slow);

fs.rmSync(tmp, { recursive: true, force: true });
done();
