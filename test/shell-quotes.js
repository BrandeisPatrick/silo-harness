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
  `echo "\${x:-"it's"}"; ${rm}`, `echo "\${x:-'}'}"; ${rm}; echo '}"'`, `echo "\${x:-'a'}"; ${rm}`, `echo "$(echo $'it\\'s')"; ${rm}`, `echo "\${x:-$(echo "it's")}"; ${rm}`, `echo "$(echo "$(echo "it's")")"; ${rm}`, `echo $$'\\'; ${rm}`, `echo \\$'\\'; ${rm}`,
  `echo "$(cat <<'EOF'\nit's\nEOF\n)"; ${rm}`, `echo "$(ls # it's\n)"; ${rm}`, `echo $((1 << 2)); ${rm}`, `echo $(case x in x) echo "it's";; esac); ${rm}`, `echo <(echo "it's"); ${rm}`,
]);
runs('a comment that holds quotes, and what is none', [`npm test # '\\''\n${rm}`, `npm test # it's\n${rm}\nls # it's`, `echo a#'b' ; ${rm}`, `echo \${#x} ; ${rm}`, `x=(\n1 # it's\n)\n${rm}`, `echo \\ #b ; ${rm}`]);
each('a value with quotes in it before the command', [`V="$(git log --format="%h %s")" git push`, `MSG="a \\"b\\" c" git push`, `V=$'a\\' b' git push`, `V="\${x:-"a b"}" git push`, `V=(a "b c") git push`], (l) => denied('Bash(git push:*)', l));

// ---------- Where a command ends ----------
runs('a new line behind a backslash is no part of the line', [`cd app && \\\n  ${rm}`, `r\\\nm -rf ~`, `rm \\\n  -rf ~`, `rm -rf \\\n~`, `echo a &\\\n& ${rm}`, `echo "a\\\n"; ${rm}`]);
each('… nor does it cost a question', ['npm test && \\\n  npm run build', 'npm test -- \\\n  --watch', 'npm test \\\n'], (l) => P.bashAllow(l, list('allow', ['Bash(npm test:*)', 'Bash(npm run build)']), () => false).covered);
runs('a > behind a backslash is a letter', [`echo \\>& ${rm}`, `echo \\>| ${rm}`, `echo a\\>&${rm}`, `echo '>'& ${rm}`]);
runs('a branch, a loop or a function on one line', [
  `case x in x) ${rm};; esac`, `case x in (x) ${rm};; esac`, `case x in a|x) ${rm};; esac`, `case x in x) :;;; esac; ${rm}`, `f() { ${rm}; }; f`, `function f { ${rm}; }; f`, `f() ${rm}; f`, `() { ${rm} }`, `for i (1) ${rm}`, `for ((i=0;i<1;i++)) { ${rm}; }`,
  `if (true) ${rm}`, `if [[ a = a ]] { ${rm} }`, `while (true) ${rm}`, `repeat 1 ${rm}`, `{ : } always { ${rm} }`, `select x in 1; do ${rm}; done`, `[[ a = b ]] || ${rm}`, `[[ a < b ]] && ${rm}`, `(( 1 < 2 )) && ${rm}`,
]);
runs('a word that a bracket or a redirection ends, with no blank after it', [
  `if(${rm})then :;fi`, `while(${rm})do :;done`, `if true;then(${rm})fi`, `!(${rm})`, `time(${rm})`, `for((i=0;i<1;i++)) { ${rm}; }`, `function f(${rm});f`, `(2>&1 ${rm})`, `{2>&1 ${rm}}`, `( (2>x 3>y ${rm}) )`, `(3<<E ${rm}\na\nE\n)`, `2\\\n>&1 ${rm}`, `timeout -vk 1 52>&1 ${rm}`,
  `f() >x ${rm}; f`, `() >x { ${rm} }`, `for i (1) >x ${rm}`, `x=(1 2)${rm}`, `x+=(1)${rm}`, `$(x=(1)a ${rm})`, `x=(1)'rm' -rf ~`, `x[a b]=1 ${rm}`, `x[1;2]=3 ${rm}`, `x['a b'&]=3 ${rm}`, `x["]";]=3 ${rm}`, `y=1 x[a b]+=1 ${rm}`, `echo a}\\\n ${rm}`,
]);
runs('a list in a group, after what opens it', [`(x=(a b) ${rm})`, `f() (x=(a b) ${rm}); f`, `echo $( (y=(a b) ${rm}) )`, `if (x=(a b) ${rm}); then :; fi`, `(path=(/x $path) ${rm})`, `{x=(a b) ${rm}}`]);
runs('a reserved word right behind what closes another', [
  `if { true; } then ${rm}; fi`, `case x in x) :;; esac; while { true; } do ${rm}; done`, `if [[ a = b ]] { : } else { ${rm} }`, `if true; then if true; then :; fi fi; ${rm}`, `for x do ${rm}; done`, `coproc NAME { ${rm}; }`, `coproc NAME (${rm})`, `function f if true; then ${rm}; fi; f`,
  `if case x in x) true;; esac then ${rm}; fi`, `if if true; then true; fi then ${rm}; fi`, `{ :} always { ${rm} }`, `if { true} { ${rm} }`, `if { echo a >x} then ${rm}; fi`, `>x case x\n${rm}\nin x) :;; esac`, `x=1 case x\n${rm}\nin x) :;; esac`, `coproc NAME(${rm})`,
]);
runs('bash writes into a file named !, and runs what follows', ['>!', '>>!', '&>!', '>&!'].flatMap((op) => [`${op} ${rm}`, `bash -c '${op} ${rm}'`, `sh -c '${op} ${rm}'`]));
runs('a plain sh, which has no $((, $[ or ((', [`sh -c '((${rm}))'`, `dash -c '((${rm}))'`, `sh <<'E'\n((${rm}))\nE`, `sh -c 'echo $[ ; ${rm} ; ]'`]);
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
  everyday('… nor for a number, which is no program', ['[ "$a" >=1 ] && ls', 'echo a >=1', 'echo a >=10.5', "python3 - <<'EOF'\nassert s.count(a)>=1,(p,a[:80])\nif n>=2: print(n)\nx = [i for i in y if i>=0]\nEOF", "python3 - <<'EOF'\nassert t.count(a)>=1, a\nEOF\nnpm test"]);
  each('… a program may start with one', ['echo a >=7z', 'echo a >=2to3', 'echo a >=git', 'echo a >=n', 'echo a >=not-there'], (l) => P.guardCommand(l, cwd) === wrote);
  P.setAppDataDir(path.join(tmp, 'data'));
  const rules = path.join(tmp, 'data/config.json');
  each('every way to write into a file', ['>', '>>', '>|', '>!', '>>|', '>>!', '>&', '&>', '&>|', '&>!', '>&|', '>&!', '>>&', '&>>', '&>>|', '&>>!', '<>', '1>', '{fd}>'].flatMap((op) => [`echo a ${op} ${rules}`, `echo a ${op}${rules}`]), (l) => (P.ruleFileReason ?? P.commandWritesRuleFile)(l, cwd));
}
each('programs that start another', ['coproc', 'exec -a x', 'setsid', 'stdbuf -oL', 'noglob', 'nocorrect', 'nohup', 'time -p', 'command -p', '!', 'builtin exec', 'nice -n 5', '{fd}>x', '-', 'env -S', 'timeout -k 1 3'].map((w) => `${w} git push`), (l) => denied('Bash(git push:*)', l));

each('… by whatever name and with whatever options', [
  '/usr/bin/env', '/usr/bin//env', '/usr/bin/nohup', '/usr/bin/nice', '/usr/bin/time -p', 'env A-B=1', 'env -vu X', 'timeout -vk 1 5', 'exec -ca x', 'stdbuf --out L', 'xargs -0n 1', 'xargs -rn 1', 'flock /tmp/l', 'taskset 1', 'chrt 1', 'setarch x86_64', 'unshare -r', 'prlimit --nproc=9', 'sandbox-exec -p x',
].map((w) => `${w} git push`), (l) => denied('Bash(git push:*)', l));
each('what time writes is a file', ['/usr/bin/time -o /etc/x ls', 'command time --output=/etc/x ls'], (l) => P.guardCommand(l, cwd) === 'writes outside the working directory');

// ---------- A word that comes to nothing ----------
runs('the program behind a variable that is empty', [`$x ${rm}`, `\${x} ${rm}`, `$x $y ${rm}`, `$x$(true) ${rm}`, `$(true) ${rm}`, `\`true\` ${rm}`, `"$@" ${rm}`, `\${x:-} ${rm}`, `$x[1] ${rm}`, `$=x ${rm}`, `*.zz(N) ${rm}`, `$x\\\n ${rm}`, `sudo $x ${rm}`, `find . -maxdepth 0 -exec $x ${rm} \\;`, `\${x}${rm}`, `$(true)${rm}`, `"$x"${rm}`, `$x{rm,-rf,~}`, `( ($x ${rm}) )`, `$x[1]${rm}`, `\${x}$(true)=${rm}`, `bash -c "$x"'${rm}'`, `eval "$x"'${rm}'`, `env -S$x '${rm}'`, `env -S"$x"'${rm}'`, `{ sh; echo a} <<< '${rm}'`, `r\${x}m -rf ~`, `$1${rm}`]);
everyday('… not behind one in quotes, nor its arguments', [`"$BIN" rm a`, '$NODE a.js', '$EDITOR a.md', '"$(which node)" a.js', '$PYTHON -m pytest', '${CC:-cc} -o a a.c']);
if (P.unreadReason) check('a < or > with no file after it is an error, and a terminal tab goes on at the next line', /^Not run: .*no file after it/.test(P.unreadReason(`cat >o <<<>x \\\n ${rm}`, true) ?? ''));

// ---------- Names that the line itself gives ----------
runs('an alias', [`alias x='${rm}'\neval x`, `alias ls="${rm}"`, `alias ls=rm\nls -rf ~`]);
refused('a shell\'s own list of what a name runs', [
  `functions[ls]='${rm}'; ls`, `functions=(ls '${rm}'); ls`, `functions+=(ls '${rm}')\nls`, 'commands[ls]=/bin/rm; ls -rf ~', 'hash ls=/bin/rm; ls -rf ~', 'hash -p /bin/rm ls; ls -rf ~', `aliases[ls]='${rm}'; eval ls`, 'BASH_CMDS[ls]=/bin/rm; ls -rf ~', 'NULLCMD=rm; < x',
  `typeset 'functions[ls]=${rm}'; ls`, `echo \${functions[ls]::=${rm}}; ls`, `echo "\${functions[ls]:=${rm}}"; ls`, `read 'functions[ls]' <<< '${rm}'; ls`, `printf -v 'functions[ls]' '${rm}'; ls`, `set -A functions ls '${rm}'; ls`, `x='functions[ls]'; echo \${(P)x::=${rm}}; ls`,
], /^Not run: .*Write the commands themselves\. .*put the path in quotes\.$/);
everyday('… not what only looks like one', ['hash -r', 'hash node', 'commands=3; echo $commands', 'echo "functions[x]=1"', "grep -n 'commands\\[' src/a.ts", 'echo ${#functions[@]}', "git commit -m 'aliases=(a b)'", "node -e 'functions[x]=1'", "alias ll='ls -la'", "alias ls='ls -la'\nls a"]);

// ---------- What only looks like a command, or like code ----------
everyday('a text in quotes that holds (( or $((', [
  "grep -rn '$((' src", "echo 'use $(( for sums'", "git commit -m 'bash: use $(( )) not expr'", "node -e 'const s = `a`; f((x) => `$(${x}`)'", "python3 -c 'print((1), \"`\")'", "git commit -m 'docs: ((note)) never run $(git push) here'", "echo 'f((x) => `git push`)'", "x=$(\n # it's here\n echo $((1+2))\n)",
]);
each('… costs no rule', ["git commit -m 'docs: ((note)) never run $(git push) here'", "echo 'f((x) => `git push`)'"], (l) => !denied('Bash(git push:*)', l));
everyday('a bracket in the name of a file, or in a pattern of bash', [
  'cat src/app/(home-page)/page.tsx', 'git add src/app/(site-one)/page.tsx', "bash -O extglob -c 'ls !(package.json)'", "bash -c 'shopt -s extglob; ls !(package.json|README.md)'", 'case one.b in (one.b) ls;; esac', 'echo ${(l:20:)HOME:-none} ${(s:,:)LIST:-one}', "echo ${(j:, :)x:#*.test.ts}", 'local -a args; args+=(+x a); npm test', 'x=(+a b) ls',
]);
refused('… not where zsh runs what stands in it', [`.(e:'${rm}':)`, `x=( .(e:'${rm}':) )`, `cat < .(e:'${rm}':)`, 'echo ${(j(,)e)x}', `x=(a *(+cmd) b)`, `cat a(e:'${rm}'\n:)`, 'echo ${1@P}', 'echo ${@@P}']);
runs('what a sum or an index holds', [`(( a['$(${rm})'] ))`, `echo $((a[$(${rm})]))`, `y['$(${rm})']=1`, `echo \${y['$(${rm})']}`, `export 'a[$(${rm})]=1'`, `x=<1-2> ${rm}`]);
runs('a comment in what a here-document puts in, which a terminal tab runs', [`cat <<A\n$(# $(${rm})\necho)\nA`, `make & cat <<A\n$(# $(${rm})\necho)\nA`]);
runs('… and one with a bracket too many, which zsh takes for a command', [`echo $(( 1 + ]\n${rm}\n))`, `echo "$(( [\n${rm}\n))"`, `(( ]\n${rm}\n))`, `cat <<E\n$(( ]\n${rm}\n))\nE`, `echo $(( ( [ ) ] )); ${rm}`, `echo $[ a[1] ]; ${rm}`]);
each('Plan runs none that holds another command', [
  "printf -v 'a[$(mk)]' x", "printf %n 'a[$(mk)]'", "test -v 'a[$(mk)]'", "[ -v 'a[$(mk)]' ]", 'echo $(mk)', 'sort --outp=x a', 'sort --o=x a', "sed 's/[/]/x/;w x' a", "sed --expr='w x' a", "sed -l 5 'w x' a", '/usr/bin/time -o x ls',
], (l) => !P.isReadOnlyCommand(l));
each('… and those that only read', ['printf %s x', 'test -v a', '[ -f a ]', 'sort -u a', "sed -n 's/[a-z]/x/p' a", "sed -n 5,9p a", 'time ls'], (l) => P.isReadOnlyCommand(l));

// ---------- A text too deep to read, that a here-document holds ----------
{
  const deep = "find . | xargs -I{} sh -c 'T=$(mktemp -d); r=$(sh -c \"echo $(echo $(echo $(echo $(ls))))\")'";
  const doc = (open, rest = '') => `${open} <<'EOF'\n${deep}\nEOF\n${rest}`;
  const ASKS = 'writes a text too nested to check';
  each('one that the line only writes or gives to no shell is a question', [
    doc('cat > each4.sh', 'npm test'), doc('cat > each4.sh', 'bash other.sh'), doc('cat > each4.sh', 'chmod +x each4.sh; npm test'), doc('cat > each4', 'bash scripts/other.sh a b | tail -3'), doc('python3 -', 'npm test'), doc('cat > a.js', 'timeout 9 node a.js; npm run build'), doc('tee each4.sh', 'npm test'),
  ], (l) => unread(l) === null && [ASKS, null].includes(P.guardCommand(l, cwd)));
  each('… whose reason no rule for cat covers', [doc('cat > each4.sh', 'npm test'), doc('tee each4.sh', 'npm test')], (l) => {
    const { decideApproval } = dist('agent/permissions.js');
    const rules = { allow: ['Bash(cat:*)', 'Bash(npm test:*)', 'Bash(tee:*)'], ask: [], deny: [] };
    const by = (mode) => decideApproval('bash', l, undefined, {}, { mode, cwd, rules, auto: 'check', mcp: () => undefined, allowed: { mcp: () => false, reason: () => false, program: () => false } });
    return ['ask', 'acceptEdits', 'auto'].map(by).map((d) => `${d.kind} ${d.reason}`).join() === `ask ${ASKS},ask ${ASKS},classify ${ASKS}`;
  });
  everyday('… none when nothing on the line could run it', [doc('cat > each4.sh'), doc('cat > each4.sh', 'git add each4.sh')]);
  refused('one that the line runs, or may run, is not run', [
    deep, doc('sh'), doc('sudo bash'), doc('ssh host'), `cat <<'EOF' | sh\n${deep}\nEOF`, `cat <<'EOF' | tee x.sh | ssh host\n${deep}\nEOF`, `{ cat <<'EOF'\n${deep}\nEOF\n} | sh`, `bash <<'E'\n${doc('cat > x.sh', 'bash x.sh')}\nE`,
    ...['bash each4.sh', 'bash ./each4.sh', 'cd a && bash ../each4.sh', 'chmod +x each4.sh; ./each4.sh', '. ./each4.sh', 'source each4.sh', 'timeout 5 bash each4.sh', 'sudo bash each4.sh', 'nohup ./each4.sh &', 'sh < each4.sh', 'cat each4.sh | sh', 'mv each4.sh z.sh; bash z.sh', 'for f in *.sh; do bash $f; done', 'bash $X', '$X each4.sh', 'bash EACH4.sh', 'bash -c "$(cat each4.sh)"', 'eval "$(cat each4.sh)"', 'docker run -v $PWD:/x a sh /x/each4.sh', 'ln -s each4.sh y; bash y', 'find . -name each4.sh -exec sh {} \\;'].map((run) => doc('cat > each4.sh', run)),
    doc('cat > "$F"', 'bash x.sh'),
  ], /so deep inside each other, or split it into several calls\.$/);
}

// ---------- What runs as a script ----------
runs('a text that a shell is given', [
  `trap '${rm}' EXIT`, `bash <(echo ${rm})`, `source <(echo '${rm}')`, `. /dev/stdin <<< '${rm}'`, `echo '${rm}' | sh # go`, `bash <<< '${rm}' # go`, `echo '${rm}' | (sh)`, `{ echo '${rm}'; } | sh`, `echo '${rm}' | tee x | sh`,
  `printf '%s\\n' '${rm}' | bash -s`, `echo '${rm}' > x.sh; sh x.sh`, `echo '${rm}' |\n sh`, `eval "$(echo '${rm}')"`, `eval "r""m -rf ~"`, `$'rm' -rf ~`, `$'\\x72m' -rf ~`, `bash -{e,u}c '${rm}'`, "{bash,-c,'rm -rf ~'}", `({ ${rm}; })`, `echo $((${rm}); :)`, 'echo `echo \\`' + rm + '\\``', '{rm,-rf,~}', `echo "\${x:-$(${rm})}"`, `x[$(${rm})]=1`,
]);

runs('… behind options, from a file that is its input, or in other signs', [
  `trap -- '${rm}' EXIT`, `eval -- '${rm}'`, `bash -c +e '${rm}'`, `bash -c -o errexit '${rm}'`, `bash -co errexit '${rm}'`, `emulate sh -c '${rm}'`, `rbash -c '${rm}'`, `sh $x -c '${rm}'`, `sh $(true) -c '${rm}'`, `script -qc '${rm}' /dev/null`, `flock x -c '${rm}'`, `su -c '${rm}'`,
  `echo '${rm}' | sh /dev/fd/0`, `{ sh; } <<< '${rm}'`, `(sh) <<< '${rm}'`, `echo '${rm}' > >(sh)`, "printf 'rm\\040-rf\\x20~' | sh", `printf -- '${rm}' | sh`, `print -r -- '${rm}' | sh`, `print --r -u1 -C 1 '${rm}' | sh`,
  `bash -c '$x; ${rm}'`, `sh -c "$(true); ${rm}"`, `bash -c '\${x}${rm}'`, `bash -c $x '${rm}'`, `bash \${x}-c '${rm}'`, `echo '${rm}' > a.sh; bash $x a.sh`, `bash -noprofile -norc -c '${rm}'`, `bash -rcfile x -c '${rm}'`, `bash --rcfile\${x} x -c '${rm}'`, `. //dev/stdin <<< '${rm}'`, `{ sh } <<< '${rm}'`,
]);
each('… as another user too', ['echo \'git push\' | sudo sh', "sudo sh -c 'git push'", "sudo bash <<'E'\ngit push\nE", "sudo bash <<< 'git push'"], (l) => denied('Bash(git push:*)', l));

// ---------- The words of a rule ----------
each('deny and ask: a comment, a backslash at the end and a bracket are not among the words', ['git push', 'git push # now', '(git push)#', '(git push)', '{ git push; }', '{git push}', 'git push \\\n', 'git push;', ' git push', 'x=1 git push', 'git push &', 'if true; then git push; fi'], (l) => denied('Bash(git push)', l));
each('… git\'s own options neither', ['git -C . push', 'git --no-pager push', 'git -c a=b push origin', 'git --git-dir=.git --work-tree . push', 'git -C a -C b push', 'git -p push'], (l) => denied('Bash(git push:*)', l));
each('… and an allow rule gets no wider by it', ['git -C . push', 'git -c core.sshCommand=x push', 'git --exec-path=. push', 'git push | sh', '=git push'], (l) => !covered('Bash(git push:*)', l));
each('an allow rule covers what it did', ['git push', 'git push origin main', 'git push # now', 'git push 2>&1 | tail -3', "git push -m \"it's\" # it's", '(git push)'], (l) => covered('Bash(git push:*)', l));

// ---------- A folder of one's own for a while ----------
{
  const asks = (l) => P.guardCommand(l, cwd) === 'deletes outside the working directory';
  each('a folder that mktemp made in the same line is deleted without a question', ["trap 'rm -rf \"$tmp\"' EXIT; tmp=$(mktemp -d); ls", 'dir=$(mktemp -d -t x); git clone a $dir/b; cd $dir && ls; rm -rf ${dir}', 'tmp=$(mktemp -d) || { echo "mktemp failed"; exit 1; }; rm -rf "$tmp"', 'tmp=$(mktemp -d) || { echo mktemp failed >&2; exit 1; }; rm -rf "$tmp"'], (l) => P.guardCommand(l, cwd) === null);
  each('… not one that the variable may also hold', ['rm -rf "$tmp"', 'tmp=$(mktemp -d); tmp=/etc; rm -rf "$tmp"', 'tmp=$(mktemp -d); read tmp; rm -rf "$tmp"', 'tmp=$(mktemp -d); rm -rf "$tmp/../x"', 'tmp=$(mktemp -d); for tmp in /etc; do rm -rf $tmp; done', 'tmp=$(echo /etc; mktemp -d); rm -rf $tmp', 'x=$(mktemp -d); rm -rf $tmp'], asks);
  each('… nor when the line may have a mktemp of its own', [
    "function mktemp { echo $HOME; }\n",
    "mktemp () { echo $HOME; }\n",
    "mktemp() { echo $HOME; }; ",
    "function mktemp() { echo $HOME; }; ",
    "a mktemp () { echo $HOME; }; ",
    "echo mktemp () { echo $HOME; }; ",
    "echo mktemp; mktemp () { echo $HOME; }; ",
    "echo mktemp; echo a > mktemp; PATH=.; ",
    "function a mktemp { echo $HOME; }; ",
    "mk\"te\"mp() { echo $HOME; }; ",
    "f=mktemp; $f() { echo $HOME; }; ",
    "f=mktemp; function $f { echo $HOME; }; ",
    "path=(./bin $path); ",
    "path+=(./bin); ",
    "path[1]=./bin; ",
    "PATH=./bin:$PATH; ",
    "export PATH=./bin:$PATH; ",
    "typeset -x PATH=./bin; ",
    "n=PATH; export $n=./bin; ",
    "read PATH < a; ",
    "set -A path ./bin; ",
    "for PATH in ./bin; do :; done; ",
    ": ${PATH::=./bin}; ",
    "printf -v PATH ./bin; ",
    "alias mktemp=./x\n",
    "autoload mktemp; ",
    "enable -f ./x.so mktemp; ",
    ". ./a.sh; ",
    "hash -p ./x mktemp; ",
  ].map((l) => `${l}tmp=$(mktemp -d); rm -rf "$tmp"`), asks);
  each('… and with functions and folders beside it that are not about it', ['cleanup() { rm -rf "$tmp"; }; trap cleanup EXIT; tmp=$(mktemp -d); ls', 'export FOO=$x; tmp=$(mktemp -d); cat "$tmp/a"; rm -rf "$tmp"', 'tmp="$(mktemp -d)"; read -r a < b; rm -rf "$tmp"', 'one=$(mktemp); two=$(mktemp -d); cat path/a; rm -rf $one "$two"'], (l) => P.guardCommand(l, cwd) === null);
}
each('an allow rule covers a line with a sum in it', ['(( n++ )) || true', 'n=0; (( n += 2 )); true'], (l) => covered('Bash(true:*)', l));

// ---------- What is not run ----------
refused('a line that ends inside a quote, a bracket or a here-document', ['echo "a', "echo 'a", "echo $'a\\'", 'echo `ls', 'echo $(ls', 'echo ${x', 'echo $((1', '(ls', 'cat <<EOF\na', "cat <<'EOF'\na\n EOF", 'echo <(ls', 'x=(a', "bash -c 'echo \"a'", 'sh <<EOF\necho "a\nEOF'], /^Not run: .* has no end, /);
refused('a line whose reading depends on the shell in a way that hides a command', [`echo *(e:'${rm}':)`, `echo *(+x)`, "x='$(ls)'; echo ${(e)x}", 'echo ${x@P}']);
everyday('no everyday line is among them', [
  "git commit -m \"it's done\"", 'git commit -m "$(cat <<\'EOF\'\nDon\'t (yet)\n\nIt\'s `x`\nEOF\n)"', `cat > a.md <<'EOF'\nIt isn't "closed ( $( \`\nEOF`, "python3 - <<'EOF'\nprint('it\\'s ${x')\nEOF", "node -e 'console.log(`a ${1}`)'", `awk '{ print $1 "(" }' a.txt`, "sed -n '/a(/p' a.txt", "grep -n \"it's\" a.txt",
  'for f in *.js; do echo "$f"; done', 'if [ -f a ]; then cat a; else echo no; fi', 'case $x in a) echo a;; *) echo b;; esac', 'while read -r l; do echo "$l"; done < a.txt', 'find . -name "*.ts" -exec grep -l foo {} \\;', "find . \\( -name a -o -name b \\) -print", 'echo "a (b"', 'echo a\\(b', "npm test # don't", 'ls # (see 5', 'echo ${x:-a} ${#x} ${x%.js} ${x//a/b}',
  'git stash show -p stash@{0}', 'git log HEAD@{1}..HEAD', 'echo $((1 + 2)) $(( (1+2) * 3 ))', '[[ $x =~ ^(a|b)$ ]] && ls', 'ls **/*.ts(.)', 'echo {a,b}{1..3}', "jq '.a[] | select(.b == \"c\")' a.json", 'f() { echo "$1"; }; f a', 'npm test 2>&1 | tee a.log | tail -3', "perl -ne 'print if /\\$x{/' a.txt", 'cat <<EOF\na $x "b\nEOF', "printf '%s\\n' \"it's\"",
]);
check('the wall says what to change, and where', /^Not run: the " in line 2 \(before: a b\) has no end, .*write '\\'' for an apostrophe.*here-document|write_file first\.$/.test(unread('ls\necho "a b')) && /so deep inside each other, or split it into several calls\.$/.test(unread('true;'.repeat(5001))), [unread('ls\necho "a b'), unread('true;'.repeat(5001))]);
each('the sign that has no end is the inner one', [["echo \"$(cat it's)\"", "'"], ['echo $(ls', '$('], ['x=(a', '('], ['case x in', 'case'], ['cat <<EOF\na', '<<EOF'], ['a)', ')'], ['bash -c "echo \'a"', "'"]], ([l, sign]) => unread(l)?.startsWith(`Not run: the ${sign} in line 1 `));

each('the whole of a long name is a file, a bracket or not', ["ls 'src/app/(home-page)/page.tsx'", 'ls src/\\(a\\)/b'], (l) => P.isReadOnlyCommand(l));

// ---------- What may be run is no reason to refuse ----------
everyday('a variable or a $(…) that may be a program, in a test or in what echo prints', [
  "[[ -n $CI && $BRANCH =~ ^(main|master)$ ]] && echo a",
  "[[ -n $CI || $1 != (a|b) ]] && echo a",
  "if [[ -z $1 || ${1} == (a|b) ]]; then echo x; fi",
  "while [[ -n $a && $b =~ (x|y)+ ]]; do echo a; done",
  "bash -c '[[ -n $CI && $BRANCH =~ ^(main|master)$ ]] && echo a'",
  "[[ -n $CI && $(git branch --show-current) =~ ^(main|master)$ ]] && echo a",
  "[[ ( $a == b && $c =~ ^(x)$ ) || ! $d =~ ^(c|d)$ ]] && echo a",
  "[[ -n $URL && \"$(curl -s \"$URL\" | jq -r .ok)\" == true ]] && echo a",
  "[[ -n $CI && \"$(echo \"it's\")\" =~ ^(a|b)$ ]] && echo a",
  "$BIN \"$(echo \"$(echo \"it's\")\")\"",
  "timeout 5 ls *.(ts|js)",
  "$x ls *.(ts|js)",
  "$BIN --re '^(a|b)$'",
  "printf '%s\\n' \"$($BIN \"$f\")\"",
  "echo \"- $f ($($WC -l < \"$f\") lines)\"",
  "echo \"n: $(bash -c \"$cmd\")\"",
  "echo \"n: $(eval \"$cmd\")\"",
  "echo \"a: $($A) b: $($B \"$($C)\")\"",
  "echo \"a $(cat <($BIN x)) b\"",
  "echo \"Files: $(find . -name '*.ts' | xargs -I{} sh -c 'wc -l < \"{}\"' | paste -sd+ | bc)\"",
  "echo \"$(curl -s \"$URL\" | $JQ -r .a)\"",
  "echo \"x $(git log | while read -r l; do $CMD \"$l\"; done)\"",
  "cat <<< \"n: $($BIN x)\"",
  "read -r a <<< \"$($BIN b)\"",
  "echo $(echo $(echo $(echo $($BIN x))))",
]);
each('… what may be run is seen all the same', [
  "$x git push (a|b)",
  "[[ a ]] && $x git push (a|b)",
  "[[ -n $CI && $BRANCH =~ ^(main|$(git push))$ ]]",
  "X=1 [[ -n $CI && git push ]]",
  "X=1 [[ -n $CI && $x git push ]]",
  "sh -c '[[ -n $CI || $x git push ]]'",
  "sh <<'E'\n[[ -n $CI || $x git push ]]\nE",
  "echo [[ -n $CI && $x git push ]]",
  "$x bash -c 'git push'",
  "$x timeout 5 git push",
  "echo \"git push\" > >(sh)",
  "echo \"git push\" > >($SHELL)",
  "echo \"git push\" | tee >(sh)",
  "echo \"git push\" > >(cat | sh)",
  "echo \"a $(echo \"git push\" > >(sh))\"",
  "cat <<< \"git push\" > >(sh)",
  "echo \"git push\" | cat $(sh)",
  "echo \"$(echo \"git push\" | sh)\"",
  "timeout 5 git push origin *.(a|b)",
  "time -p (ls | git push)",
], (l) => denied('Bash(git push:*)', l));
each('… after a test that ends without a blank: (a)]]', [
  "[[ (a || b)]] && sh -c 'git push'",
  "[[ (a)]]\ntrue\ntrue; sh -c 'git push'",
  "[[ ((a))]]; sh -c 'git push'",
  "[[ (a)]]& sh -c 'git push'",
  "[[ (a)]] | xargs -I{} sh -c 'git push'",
  "[[ ( a )]] || eval 'git push'",
  "[[ (a < b)]] && sh -c 'git push'",
  "[[ (a > b)]]\nsh -c 'git push'",
  "[[ (a\\\n)]\\\n] && sh -c 'git push'",
  "[[ (a == \"b\")]] && $x git push",
  "[[ (-n $(x))]] && $(echo git) push",
  "[[ (a)]] && echo git push | sh",
  "[[ (a)]] && sh <<< 'git push'",
  "[[ (a)]] && find . -exec sh -c 'git push' \\;",
  "[[ (a)]] && trap 'git push' EXIT",
  "if [[ a && (a || b)]]; then echo a; fi\nsh -c 'git push'",
  "while [[ (a)]]; do sh -c 'git push'; done",
  "f() { [[ (a)]]; sh -c 'git push'; }",
  "eval '[[ (a)]]; sh -c \"git push\"'",
  "{[[ a ]]} && sh -c 'git push'",
  "{[[ (a)]]}; eval 'git push'",
  "{[[ a ]]}|xargs sh -c 'git push'",
  "bash <<'E'\n[[ (a)]] && sh -c 'git push'\nE",
  // (a dash that is the sh of these runs a program called [[)
  "script -qc '[[ a || $x git push' /dev/null",
  "flock a.lock -c '[[ a || $x git push'",
  "watch '[[ a || $x git push'",
], (l) => denied('Bash(git push:*)', l));
// (to bash {[[ is only a command it does not know, and a [[ behind repeat 1 too: it goes on behind the || or the line)
each('… nor does a [[ that is a test to one shell alone hide what follows it', [
  "{[[ a || sh -c 'git push'",
  "{[[ a\nsh -c 'git push'",
  "{! [[ a || eval 'git push'",
  "{time [[ a || echo git push | sh",
  "repeat 1 [[ a || sh -c 'git push'",
  ">o [[ x ]] [[ a || eval 'git push'",
  "time time [[ a || eval 'git push'",
  "bash -c '{[[ a || eval \"git push\"'",
  "bash <<'E'\n{[[ a || xargs git push < a\nE",
], (l) => denied('Bash(git push:*)', l));
check('… and Auto does not get to see a line with rm -rf ~ in such a place as one that asks nothing', P.guardCommand("[[ ($a == 1 || $b == 2)]] && bash -c 'rm -rf ~'", cwd) !== null, P.guardCommand("[[ ($a == 1 || $b == 2)]] && bash -c 'rm -rf ~'", cwd));
everyday('a line with a pattern in it is read twice, and what the first reading prints is not there before the second', [
  "[[ \"$b\" =~ (x|y) ]]; echo \"Files: $(find . | xargs -I{} sh -c 'wc -l < \"{}\"' | bc)\"",
  "sh run.sh\necho \"sudo it\" > run.sh\nls *.(js|ts)",
  "ls *.(js|ts); $x a | $y b\necho \"sudo it\"",
  "[[ (a || b)]] && echo a",
  "[[ ($a == 1 || $b == 2)]] && bash -c 'ls'",
]);
each('… nor does a rule see it there', ["[[ $b =~ ^(main|master)$ ]] && exit 1\nls | $x a\necho \"git push next\""], (l) => !denied('Bash(git push:*)', l));
// (zsh runs it: the line end is one more letter of the word)
each('a pattern goes on over the end of a line', ['X=a(\nb) git push', 'X=a(\n[[ a == b ]]) git push; ls', 'echo "$(X=a(\nb) git push)"', 'X=a(\nb) Y=c(\nd) git push', 'X+=a(\nb)c git push', 'X=a(b|\nc) git push', 'eval "X=a(\nb) git push"'], (l) => denied('Bash(git push:*)', l));
// (zsh sets its own $1 with 1=a, as any other variable)
each('a number before a = is a variable', ['1=a git push', '1=a X=b git push', '10+=a git push', '1=(a b) git push', '1=git; $1 push', '${1:-git} push', 'if 1=a git push; then ls; fi'], (l) => denied('Bash(git push:*)', l) && P.guardCommand(l, cwd) === 'pushes to a remote');
each('a sign of the shell behind something empty is one', ['sh -c "$x(git push)"', 'eval "a;$x$y(git push)"', 'eval "$(true)(git push)"', 'eval "$x{ git push; }"', 'eval "$x! git push"', 'eval "echo \\$$x(git push)"', 'eval "f($x) { git push; }; f"', 'echo "$x(git push)" | sh', 'sh <<E\n$x(git push)\nE', 'trap "$x(git push)" EXIT'], (l) => denied('Bash(git push:*)', l) && unread(l) === null);
each('two signs belong together over a \\ at the end of a line', ['echo $\\\n(git push)', 'cat =\\\n(git push)', 'cat <\\\n(git push)', 'echo "$\\\n(git push)"', '(\\\n(git push) )', 'f(\\\n) { git push; }; f', 'echo a >\\\n\\\n(git push)', "echo $\\\n'\\'' ; git push #'", "cat <\\\n<'E'\n'\nE\ngit push #'", 'sh -c "echo \\$\\\n(git push)"'], (l) => denied('Bash(git push:*)', l));
everyday('… and every other such line is read as before', ['cd a && \\\n  npm test', 'a &&\\\n(b)', 'ls |\\\n  wc -l', 'echo a >\\\n b', 'grep -E "a|\\\n(b)" c', 'awk \'{ print $\\\n(NF) }\' a']);
// (function without a name runs what follows it at once)
each('a function without a name', ['function >/dev/null git push;', 'function 2>&1 git push', 'function f >/dev/null git push; f', 'echo "$(function >a git push)"'], (l) => denied('Bash(git push:*)', l) && P.guardCommand(l, cwd) === 'pushes to a remote');
{
  const push = ['git push$x', 'git push"$@"', 'git push``', 'git push$(true)', 'git "push$x"', 'git ${x}push', 'git pu$x"sh"', 'git $x push', 'git "$@" push', 'git -C a push$x origin', '{ git push$x; }', '(git push$x)', 'eval \'git push$x\'', 'f() { git push"$@"; }; f', 'env A=1 git push$x', 'X=1; git push$X', 'git {push$x,}'];
  each('a word with something empty behind it is that word to a rule', push, (l) => denied('Bash(git push:*)', l));
  each('… and to the guard', push, (l) => P.guardCommand(l, cwd) === 'pushes to a remote' && P.actsOutward(l, cwd) === 'pushes to a remote');
  // (a name goes on over a \\ at the end of a line: there is no push$x and an a here)
  each('… over two lines too', ['git push$x\\\na', '{,} git$x push'], (l) => denied('Bash(git push:*)', l));
  each('… and with nothing beside it', ['{,} h"$@"', '{,} git$x', '{,} $x'], (l) => unread(l) === null && P.guardCommand(l, cwd) === null);
  check('… whatever the program', [['npm publish$x', 'publishes a package'], ['npm $x publish', 'publishes a package'], ['gh pr merge$x 1', 'publishes or merges on GitHub'], ['kubectl delete$x pod a', 'cloud or infrastructure change'], ['git reset --hard$x', 'destructive git (reset --hard)'], ['git branch -D$x a', 'deletes a branch'], ['docker system prune$x', 'cloud or infrastructure change'], ['defaults write$x a b', 'changes macOS settings']].every(([l, why]) => P.guardCommand(l, cwd) === why));
  check('… and to what acts elsewhere', P.actsOutward('docker push$x a', cwd) === 'publishes an image' && P.actsOutward('docker ps$x', cwd) === null);
  check('… nor does it sign for a person', ['silo run --resume a --approve$x', 'silo run --resume a --appr$x"ove"'].every((l) => P.signsForPerson(l)));
  check('… an allow rule covers no more for it', !covered('Bash(git status:*)', 'git status$x') && !covered('Bash(npm run build)', 'npm run build$SUFFIX'));
  each('… and no everyday line is one', ['npm run build$SUFFIX', 'npm run "$x"', 'git checkout feature/$x', 'git log $x', 'git add "$f"', 'git commit -m "$x push"', "git log '--grep=push$x'", 'git stash$x', 'docker ps$x', 'cat a$x.json', 'git tag v$V', 'npm install $PKG', 'git "$sub" x', 'git "" push'], (l) => P.guardCommand(l, cwd) === null && !denied('Bash(git push:*)', l));
  // ($~x: x as a pattern; $=x: as words; $^x: once for each part; $~ alone: nothing; $12: one variable)
  each('zsh\'s other ways to put a value in are read as $x is', ['git push$~x', 'git push$=x', 'git push$^=~x', 'git push$~', 'git "push$="', 'git $~"push"', 'git $~ $= push', '$~ git push', '$=x git push', 'git push$12', 'git $12 push', 'git ${=x} push', 'git ${:-push}', 'git ${=x:-push}', 'git ${x:-} ${x:-push}'], (l) => denied('Bash(git push:*)', l) && P.guardCommand(l, cwd) === 'pushes to a remote');
  each('… with a value of the line, and in a function', ['x=push; git $~x', 'x=push; git "${=x}"', 'x="git push"; $=x', 'x=git; $^x push', 'for x in push; do git $=x; done', 'f() { $~@; }; f git push', 'f() { "$=@"; }; f git push', 'eval "git push$~x"'], (l) => denied('Bash(git push:*)', l) && P.guardCommand(l, cwd) === 'pushes to a remote');
  each('… and say nothing where there is nothing', ['git status$~x', 'x=status; git $=x', 'git ${:-status}', 'echo "$=x" $^y', 'echo a$~', 'ls ${=FLAGS}'], (l) => P.guardCommand(l, cwd) === null && unread(l) === null);
  check('… nor a word more that the rule does not have',!denied('Bash(npm install)', 'npm install $PKG') && denied('Bash(npm install)', 'npm install$x') && denied('Bash(npm run build:*)', 'npm run build$SUFFIX'));
}
each('… but what stands before it is', ["echo \"git push\" > run.sh\nls *.(js|ts)\nsh run.sh", "[[ $b =~ (a|b) ]]; echo 'git push' | sh", "ls *.(js|ts); echo 'git push (a|b)' | sh"], (l) => denied('Bash(git push:*)', l));
each('… behind the | in a pattern of zsh too', [
  "$x rm -rf ~ (a|b)",
  "rm -rf dist/*.(js|map) ~",
  "rm -rf ~ dist/*.(js|map)",
  "rm -rf dist/(a|b)/c ~",
  "timeout 5 rm -rf *.(js|map) ~",
  "echo \"$(rm -rf (a|b) ~)\"",
], (l) => P.guardCommand(l, cwd) === 'recursive delete of a broad path');
each('what a command prints is not what one in its own $(…) runs', ['echo "git push done: $($CHECK)"', 'printf "%s: git push" "$($CHECK)"', 'cat <<< "git push $($CHECK)"'], (l) => !denied('Bash(git push:*)', l));
{
  const lines = fs.readFileSync(path.join(__dirname, 'fixtures', 'everyday-commands.txt'), 'utf8').trim().split('\n').map((l) => l.replace(/⏎/g, '\n'));
  check('the everyday lines are there', lines.length > 600, lines.length);
  everyday('… and neither refused nor asked about', lines);
}

// ---------- What a function of the line does with its words ----------
{
  const push = (name, lines) => each(name, lines, (l) => denied('Bash(git push:*)', l) && /pushes to a remote/.test(P.guardCommand(l, cwd)));
  push('a function that runs what it is given', [
    'run() { "$@"; }; run git push', 'run() { echo "+ $*"; "$@"; }\nrun npm test\nrun git push origin main', 'function run { "$@"; }; run git push', 'function run() { "$@"; }; run git push', 'run() { $@; }; run git push', 'run () { $*; }; run git push',
    'run() ( "$@" ); run git push', 'run() { (cd a && "$@"); }; run git push', 'run() "$@"; run git push', 'run() { if [ -n "$DRY" ]; then echo "$@"; else "$@"; fi; }; run git push', 'retry() { for i in 1 2 3; do "$@" && return; sleep 1; done; }; retry git push',
    'run() { local n=$1; shift; "$@"; }; run a git push', 'run() { "${@:2}"; }; run a git push', 'run() { eval "$*"; }; run git push', 'run() { bash -c "$1"; }; run "git push"', 'run() { sh -c "$*"; }; run git push', 'run() { $1 $2; }; run git push', 'run() { "$1" "${2}" origin; }; run git push',
    'g() { git "$@"; }; g push', 'g() { command git "$@"; }; g push origin', 'p() { git push "$1"; }; p origin', 'g() { git ${1:-status}; }; g push', 'a() { "$@"; }; b() { a "$@"; }; b git push', 'run() { "$@"; }; if run git push; then :; fi', 'run() { "$@"; }; echo "$(run git push)"', 'run() { out=$("$@"); }; run git push',
    'run() { "$@"; }; run bash -c "git push"',
  ]);
  each('… and one that only prints it, or is given something else, costs nothing', [
    'log() { echo "$@"; }; log git push', 'log() { echo "$@"; }; run() { "$@"; }; log "git push done"; run npm test', 'log() { printf "%s\\n" "$*" >&2; }; log git push now; npm test', 'run() { "$@"; }; run npm test; echo git push', 'run() { "$@"; }; run', 'run() { "$@"; }; run npm run build -- --push',
    'die() { echo "$1" >&2; exit 1; }; [ -f a ] || die "run git push first"', 'f() { f "$@"; f "$@"; }; f a b',
  ], (l) => unread(l) === null && P.guardCommand(l, cwd) === null && !denied('Bash(git push:*)', l));
  push('a program, or a word of it, that the line has in a variable', ['g=git; $g push', 'x=push; git $x', 'c="git push"; bash -c "$c"', 'for c in status push; do git $c; done', 'export G=git; $G push origin', 'G=/usr/bin; $G/git push', 'x=$(date); g=git; $g push']);
  each('… and no other', ['x=git; echo $x push', 'x="git push"; echo "$x"', 'for c in status log; do git $c; done', 'x=push; echo git $x'], (l) => !denied('Bash(git push:*)', l));
  push('a program that stands in a variable\'s place', ['${GIT:-git} push', '${GIT-git} push', '"${GIT:-git}" push', '${GIT:=git} push', '${X:+git} push', '${GIT:-/usr/bin/git} push', 'CI=1 ${GIT:-git} push', '${GIT:-git push} origin', 'if ${GIT:-git} push; then :; fi', '${A:-${B:-git}} push', 'env ${GIT:-git} push']);
  each('a text that is printed before a pipe with others in it runs nowhere', ['echo "git push next"; ls | wc -l; $PY a.py', 'echo "git push next"; ls | wc -l; sh', 'echo "git push"; a=$(ls | head -1); $PY a.py'], (l) => P.guardCommand(l, cwd) === null && !denied('Bash(git push:*)', l));
  push('… but may in the pipe itself, or in a group, a loop or a branch behind it', [
    'echo "git push" | $PY', 'echo "git push" | cat | sh', 'echo "git push" | (cd a; sh)', 'echo "git push" | (cd a; $SH)', 'echo "git push" | { cd a; sh; }', 'echo "git push" | while read l; do $l; done', 'echo "git push" | if true; then sh; fi', 'echo "git push" | { { cd a; }; $SH; }', '{ echo "git push"; } | sh',
    'echo "git push" | for i (1) sh', 'echo "git push" | repeat 1 sh', 'echo "git push" | { cd a; bash -c "$(cat)"; }', '{ { echo "git push"; } | { cd a; $SH; } }', 'echo "git push" | () { cd a; sh; }',
  ]);
}

// ---------- Time ----------
{
  const many = (n, f) => Array.from({ length: n }, (_, k) => f(k)).join(' ');
  const lines = [
    ['words that look like a download', 'curl '.repeat(30000)], ['open brackets', 'echo $('.repeat(20000)], ['loops in each other', `${'for f in a; do '.repeat(3)}ls; ${'done; '.repeat(3)}`], ['a long word', `echo ${'a'.repeat(1_000_000)}`], ['quotes', `echo ${"'a'\"b\"".repeat(30000)}`],
    ['flags of a variable', `echo \${(${'j:a:'.repeat(16)})x}`], ['… with a value', `echo \${(j:,:)x//${'/s:a:b'.repeat(16)}}`], ['a!', '! '.repeat(50000)], ['if', 'if '.repeat(33000)], ['words of {a,b}', `echo ${'{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b} '.repeat(2700)}`],
    ['folders', 'cd a;'.repeat(4900)], ['programs that start one another', `${'timeout 1 '.repeat(1800)}ls`], ['twenty of them', `${'timeout 1 '.repeat(20)}ls`], ['programs by their files', many(400, (k) => `x${k}==ls y${k}; echo x${k}==ls >=ls; `)], ['scripts', many(1500, (k) => `echo b > a${k}; sh a${k};`)], ['variables in a pipe', '$x |'.repeat(2000) + 'cat'], ['a deep path', `touch ${'a/'.repeat(50000)}b`], ['a path up and down', `touch ${many(1200, (k) => `${'a/../'.repeat(400)}b${k}`)}`], ['functions', `${many(60, (k) => `f${k}() { "$@"; "$@"; "$@"; };`)} ${many(60, (k) => `f${k} f${(k * 7) % 60} f${(k * 11) % 60} f1 ls;`)}`], ['a function and many calls', `f() { ${'echo "$@"; '.repeat(1000)} }; ${'f a b c; '.repeat(1000)}`], ['names', `cp ${many(50000, () => 'a')} d`], ['a set in a script of sed', `sed -n '/[${'[='.repeat(100_000)}/p' a`], ['names of their own', `cp ${many(20000, (k) => `a${k}`)} d`], ['words of xargs', `echo ${many(30000, (k) => k)} | xargs rm`],
  ].map(([what, l]) => {
    // (what this process worked for each answer, not the clock: other suites run beside it)
    let ms = 0;
    const said = () => [() => P.guardCommand(l, cwd), () => unread(l), () => P.isReadOnlyCommand(l), () => covered('Bash(ls:*)', l), () => P.actsOutward(l, cwd)].map((ask) => {
      const t = process.cpuUsage();
      const answer = ask();
      const { user, system } = process.cpuUsage(t);
      ms = Math.max(ms, Math.round((user + system) / 1000));
      return answer;
    });
    return { what, said: said(), again: said(), ms };
  });
  check('no line takes long, whatever is in it', lines.every(({ ms }) => ms < 3000), lines.map(({ what, ms }) => [what, ms]).sort((a, b) => b[1] - a[1]).slice(0, 5));
  check('… and what is too much to look at is so each time: the bound is no time', lines.every(({ said, again }) => JSON.stringify(said) === JSON.stringify(again)));
  each('a line that Silo does not read to its end is no plain read either', [`${'timeout 1 '.repeat(60)}ls`, 'ls; '.repeat(5001), 'ls "a'], (l) => unread(l) !== null && !P.isReadOnlyCommand(l) && !P.isReadOnlyCall('bash', l));
  each('more names than the guard looks at are a question', [`cp ${many(6000, (k) => `a${k}`)} d`, `rm ${many(6000, (k) => `a${k}`)}`, `cat ${many(6000, (k) => `a${k}`)}`], (l) => unread(l) === null && P.guardCommand(l, cwd) === 'names too many files to check');
  {
    const { decideApproval } = dist('agent/permissions.js');
    const rules = { allow: ['Bash(cp:*)'], ask: [], deny: [] };
    const all = ['ask', 'acceptEdits', 'auto', 'bypass'].map((mode) => decideApproval('bash', `cp ${many(6000, (k) => `a${k}`)} d`, undefined, {}, { mode, cwd, rules, auto: 'check', mcp: () => undefined, allowed: { mcp: () => true, reason: () => true, program: () => true } }));
    check('… in every mode, whatever was allowed before', all.every((d) => d.kind === 'ask' && d.custom && d.reason === 'names too many files to check'), all);
  }
  each('… two thousand are none', [`cp ${many(2000, (k) => `a${k}`)} d`, `git add ${many(2000, (k) => `a${k}`)}`], (l) => unread(l) === null && P.guardCommand(l, cwd) === null);
  each('a \\ at the very end hides nothing', ['git push\\', 'cd a && git push\\', 'eval git push\\', "eval 'git push\\'", "zsh -c 'git push\\'", 'git pu\\sh'], (l) => denied('Bash(git push:*)', l) && P.guardCommand(l, cwd) !== null);
  each('a sum whose quotes end elsewhere when it is none is not run', ["echo $(( 1 + '`a' )); git push; echo $(( 1 + '`a' ))", "(( 1 + '`a' )); git push; (( 1 + '`a' ))", "echo \"${x:-$(( 1 + '`a' ))}\"; git push; echo \"${x:-$(( 1 + '`a' ))}\""], (l) => unread(l) !== null);
  each('… and one that ends there either way is', ["echo $(( 1 + `cat 'a'` ))", "echo $(( `awk '{print $1}' f` * 2 )); ls", 'echo "$(( $(wc -l < "a b") + `wc -l < "c d"` ))"', "(( n += `grep -c 'x)' a` )); ls"], (l) => unread(l) === null && P.guardCommand(l, cwd) === null);
}

fs.rmSync(tmp, { recursive: true, force: true });
done();
