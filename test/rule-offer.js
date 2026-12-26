// What a card offers to allow for good, and what that answer then covers (permissions/rule-offer.ts, docs/reference.md
// "What a card offers"): `npm test`, not all of npm. Each program of the list by the words that name what it does; for
// what runs whatever it is given the script; nothing for a program's text; that an answer covers the command it was
// given for, and none of the ways around it; that it says no more than the card did (a force push asks still), and that
// rules saved before hold as they did. Run: npm run build && node test/rule-offer.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');

const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const O = dist('permissions/rule-offer.js');
const { cardRules } = dist('permissions/rules.js');
const { approvalLabels, decideApproval } = dist('agent/permissions.js');
const { rulesThatAllow } = dist('agent/unattended.js');
const { withRule } = dist('agent/saved-answer.js');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-offer-')));
const cwd = path.join(root, 'project');
fs.mkdirSync(path.join(cwd, 'sub'), { recursive: true });
fs.mkdirSync(path.join(root, 'other'));
fs.symlinkSync(path.join(root, 'other'), path.join(cwd, 'link'));

const offers = (line) => O.offersFor(line, O.cdStays(line, cwd));
/** The rules a card would name: null for none */
const says = (line) => offers(line)?.map(O.offerRule).join(' ') ?? null;
const ctx = (o = {}) => ({ mode: 'ask', cwd, rules: undefined, mcp: () => undefined, allowed: { mcp: () => false, reason: () => false, program: () => false }, ...o });
const kind = (line, o) => decideApproval('bash', line, undefined, {}, ctx(o));
const runs = (line, o) => kind(line, o).kind === 'allow';
/** After "for this session" on the card of `yes`, and after "Always allow" there */
const session = (yes) => ({ allowed: { mcp: () => false, reason: () => false, program: (p) => (offers(yes) ?? []).map(O.offerKey).includes(p) } });
const saved = (yes) => ({ rules: withRule({}, { kind: 'program', values: (offers(yes) ?? []).map(O.offerKey) }, cwd).allowRules[cwd] });

// ---------- 1. Each program, by what names its work ----------
// [command, the rule the card names, a command it covers too, commands it does not]
const LIST = [
  // Package managers: the command, with the script or the package it runs
  ['npm test', 'Bash(npm test:*)', 'npm test -- --watch', ['npm run deploy', 'npm testing', 'npm install', 'npm test --prefix ../other', 'npm test --prefix=../other', 'npm --prefix ../other test', 'npm test --script-shell=./x']],
  ['npm run build', 'Bash(npm run build:*)', 'npm run build --if-present', ['npm run deploy', 'npm run', 'npm run build:prod', 'npm run --silent deploy', 'npm run build --node-options=--require=./x.js']],
  ['npm --silent run build', 'Bash(npm --silent run build:*)', 'npm --silent run build -- a', ['npm run deploy']],
  ['npm install left-pad', 'Bash(npm install:*)', 'npm install', ['npm publish', 'npm uninstall x']],
  ['npm exec eslint .', 'Bash(npm exec eslint:*)', 'npm exec eslint src', ['npm exec rimraf x']],
  ['pnpm --filter web build', 'Bash(pnpm --filter web build:*)', 'pnpm --filter web build --x', ['pnpm --filter api build', 'pnpm build', 'pnpm -C ../other build']],
  ['pnpm dlx create-vite', 'Bash(pnpm dlx create-vite:*)', 'pnpm dlx create-vite app', ['pnpm dlx other']],
  ['yarn build', 'Bash(yarn build:*)', 'yarn build --x', ['yarn deploy', 'yarn build --cwd ../other']],
  ['yarn workspace web run build', 'Bash(yarn workspace web run build:*)', 'yarn workspace web run build x', ['yarn workspace api run build', 'yarn workspace web run deploy']],
  ['bun test', 'Bash(bun test:*)', 'bun test a.test.ts', ['bun run x', 'bun install']],
  ['bun src/index.ts', 'Bash(bun src/index.ts:*)', 'bun src/index.ts --x', ['bun other.ts']],
  ['npx eslint .', 'Bash(npx eslint:*)', 'npx eslint src', ['npx rimraf x', 'npx -c "rm x"']],
  ['npx tsx scripts/a.ts', 'Bash(npx tsx scripts/a.ts:*)', 'npx tsx scripts/a.ts x', ['npx tsx scripts/b.ts', 'npx tsx -e "x"']],
  ['bunx prettier -w .', 'Bash(bunx prettier:*)', 'bunx prettier .', ['bunx other']],
  ['uv run pytest', 'Bash(uv run pytest:*)', 'uv run pytest -x', ['uv run ruff', 'uv add x']],
  ['uv run python scripts/a.py', 'Bash(uv run python scripts/a.py:*)', 'uv run python scripts/a.py 1', ['uv run python scripts/b.py', 'uv run python -c x']],
  ['uv pip install x', 'Bash(uv pip install:*)', 'uv pip install y', ['uv pip uninstall x']],
  ['pip install -r requirements.txt', 'Bash(pip install:*)', 'pip install x', ['pip uninstall x', 'pip install x --target ../other']],
  ['poetry run pytest', 'Bash(poetry run pytest:*)', 'poetry run pytest a', ['poetry run rm x', 'poetry publish']],
  ['bundle exec rspec', 'Bash(bundle exec rspec:*)', 'bundle exec rspec a', ['bundle exec rake x']],
  ['brew install jq', 'Bash(brew install:*)', 'brew install x', ['brew uninstall jq', 'brew services start x']],
  ['cargo test', 'Bash(cargo test:*)', 'cargo test foo', ['cargo run', 'cargo test --manifest-path ../other/Cargo.toml', 'cargo test --config x=y']],
  ['cargo +nightly build', 'Bash(cargo +nightly build:*)', 'cargo +nightly build --release', ['cargo build']],
  ['go test ./...', 'Bash(go test:*)', 'go test ./a', ['go run ./a', 'go test -exec ./x ./...', 'go test -C ../other ./...']],
  ['go run ./cmd/api', 'Bash(go run ./cmd/api:*)', 'go run ./cmd/api -v', ['go run ./cmd/other']],
  ['dotnet test', 'Bash(dotnet test:*)', 'dotnet test A', ['dotnet run']],
  // git, GitHub
  ['git commit -m "a b"', 'Bash(git commit:*)', 'git commit --amend', ['git add .', 'git -C ../other commit -m x', 'git -c core.hooksPath=x commit -m x']],
  ['git -C sub commit -m x', 'Bash(git -C sub commit:*)', 'git -C sub commit', ['git commit -m x', 'git -C ../other commit -m x']],
  ['git stash pop', 'Bash(git stash pop:*)', 'git stash pop 1', ['git stash clear']],
  ['git remote add x y', 'Bash(git remote add:*)', 'git remote add z a', ['git remote remove x']],
  ['git rebase main', 'Bash(git rebase:*)', 'git rebase --continue', ['git rebase main --exec "rm x"', 'git rebase -x "rm x" main', 'git merge main']],
  ['gh pr view 12', 'Bash(gh pr view:*)', 'gh pr view', ['gh pr create', 'gh issue view 1', 'gh pr view 1 --repo a/b']],
  // Containers, infrastructure, the cloud
  ['docker build -t a .', 'Bash(docker build:*)', 'docker build .', ['docker run a', 'docker push a']],
  ['docker compose up -d', 'Bash(docker compose up:*)', 'docker compose up', ['docker compose down', 'docker compose exec web sh', 'docker up']],
  ['docker compose -f a.yml up', 'Bash(docker compose -f a.yml up:*)', 'docker compose -f a.yml up -d', ['docker compose up', 'docker compose -f b.yml up']],
  ['docker rm a', 'Bash(docker rm:*)', 'docker rm b', ['docker rm -f a', 'docker rmi a']],
  ['kubectl apply -f a.yml', 'Bash(kubectl apply:*)', 'kubectl apply -f b.yml', ['kubectl delete pod a', 'kubectl apply -f a.yml --context prod', 'kubectl exec a -- sh']],
  ['kubectl delete pod a', 'Bash(kubectl delete pod:*)', 'kubectl delete pod b', ['kubectl delete namespace a', 'kubectl delete pod a -n prod']],
  ['terraform plan', 'Bash(terraform plan:*)', 'terraform plan -out x', ['terraform apply', 'terraform -chdir=../other plan']],
  ['terraform apply', 'Bash(terraform apply:*)', 'terraform apply -auto-approve', ['terraform destroy', 'kubectl apply -f x']],
  ['aws s3 cp a s3://b/a', 'Bash(aws s3 cp:*)', 'aws s3 cp c s3://b/c', ['aws s3 rm s3://b/a', 'aws ec2 terminate-instances', 'aws s3 cp a s3://b/a --profile prod']],
  ['gcloud compute instances list', 'Bash(gcloud compute instances list:*)', 'gcloud compute instances list --limit 5', ['gcloud compute instances delete a', 'gcloud compute instances list --project other']],
  // Targets: another one is another thing to do
  ['make lint', 'Bash(make lint:*)', 'make lint -j4', ['make deploy', 'make lint deploy', 'make', 'make lint -C ../other', 'make lint SHELL=./x', 'make lint -f ../x.mk']],
  ['./gradlew test', 'Bash(./gradlew test:*)', './gradlew test --info', ['./gradlew publish', './gradlew test publish', '../other/gradlew test']],
  // What runs whatever it is given: the script by name
  ['node scripts/build.js', 'Bash(node scripts/build.js:*)', 'node scripts/build.js --x', ['node other.js', 'node', 'node -e "x"', 'node -r ./x.js scripts/build.js', 'node --import ./x.js scripts/build.js']],
  ['node --test test/a.js', 'Bash(node --test test/a.js:*)', 'node --test test/a.js x', ['node --test test/b.js', 'node test/a.js']],
  ['python3 manage.py migrate', 'Bash(python3 manage.py:*)', 'python3 manage.py test', ['python3 other.py', 'python3 -c "x"', 'python3 -']],
  ['python -m pytest -x', 'Bash(python -m pytest:*)', 'python -m pytest a', ['python -m http.server', 'python a.py']],
  ['python3 -m pip install x', 'Bash(python3 -m pip install:*)', 'python3 -m pip install y', ['python3 -m pip uninstall x']],
  ['bash scripts/a.sh', 'Bash(bash scripts/a.sh:*)', 'bash scripts/a.sh x', ['bash scripts/b.sh', 'bash -c "x"', 'sh scripts/a.sh']],
  ['./scripts/a.sh x', 'Bash(./scripts/a.sh:*)', './scripts/a.sh', ['./other/a.sh', 'a.sh', '../other/scripts/a.sh']],
  ['source .venv/bin/activate', 'Bash(source .venv/bin/activate:*)', 'source .venv/bin/activate', ['source x']],
  // Any other: the program, as before
  ['mkdir a', 'Bash(mkdir:*)', 'mkdir -p b/c', ['rmdir a']],
  ['/usr/bin/touch a', 'Bash(touch:*)', 'touch b', ['rm a']],
];
for (const [line, rule, more, not] of LIST) {
  check(`${line}: ${rule}`, says(line) === rule, says(line));
  for (const [how, o] of [['session', session(line)], ['project', saved(line)]]) {
    check(`… ${how}: covers it, and ${more}`, runs(line, o) && runs(more, o), [kind(line, o), kind(more, o)]);
    const opened = not.filter((x) => runs(x, o));
    check(`… ${how}: not ${not.join(', ')}`, !opened.length, opened);
  }
}

// ---------- 2. Exactly this command, and nothing at all ----------
for (const [line, not] of [['docker run --rm node:20 ls', 'docker run --rm node:20 rm'], ['make', 'make deploy'], ['git stash', 'git stash drop'], ['npm test --prefix ../other', 'npm test --prefix ../third'], ['node --test', 'node --test a.js'], ['dotenv npm test', 'dotenv rm x'], ['API=x npm test', 'API=y npm test'], ['env -C ../other npm test', 'env -C ../third npm test'], ['gh api repos/a/b', 'gh api -X DELETE repos/a/b'], ['yarn', 'yarn deploy'], ['export A=1', 'export PATH=x']]) {
  check(`${line}: exactly that`, says(line) === `Bash(${line})`, says(line));
  for (const o of [session(line), saved(line)]) check(`… covers it, and not ${not}`, runs(line, o) && !runs(not, o), [kind(line, o), kind(not, o)]);
}
for (const line of ['node -e "console.log(1)"', 'python3 -c "print(1)"', 'bash -c "npm test"', 'bash -lc "npm test"', 'perl -ne "x" a', 'ruby -e x', 'npx -c "a b"', 'deno eval x', 'python3', "python3 - <<'E'\nx\nE", 'eval "$X"', 'node $FILE', '$CMD x', 'awk "BEGIN{system(1)}"', 'npm $(echo x)', 'npm run "a b"', 'npm test && node -e 1', 'docker run "a b"', 'PATH=./x:$PATH; npm test', 'cd $X && npm test', 'docker run -i alpine sh < a.sh', 'docker run -i alpine sh <<< "rm x"'])
  check(`${JSON.stringify(line)}: this time alone`, offers(line) === null, says(line));

// ---------- 3. A line of several commands ----------
const o = session('npm test');
check('a second command asks', ['npm test; rm -rf x', 'npm test && rm x', 'npm test | tee log', 'rm x; npm test', 'npm test &\nrm x', '(npm test; rm x)', 'npm test $(rm x)'].every((l) => !runs(l, o)));
check('… one that only reads does not', ['npm test | tail -5', 'npm test 2>&1 | grep -c fail', 'ls && npm test'].every((l) => runs(l, o)));
check('a file outside asks for its own reason', kind('npm test > ~/out.txt', o).reason === 'writes outside the working directory');
check('a folder of the project: the same test', runs('cd sub && npm test', o) && runs(`cd '${cwd}/sub' && npm test`, o) && says(`cd '${cwd}' && npm test`) === 'Bash(npm test:*)');
check('… another folder is not, nor a link that leads there', !runs('cd ../other && npm test', o) && !runs('cd link && npm test', o) && !runs('cd && npm test', o) && !runs('cd $X && npm test', o));
check('… unless the session works there too', runs('cd ../other && npm test', { ...o, folders: [path.join(root, 'other')] }));
check('… and the card for one names it', says('cd ../other && npm test') === 'Bash(cd ../other:*) Bash(npm test:*)' && runs('cd ../other && npm test', saved('cd ../other && npm test')) && !runs('cd ../third && npm test', saved('cd ../other && npm test')));
check('the wrapped command counts, not the wrapper', says('timeout 60 npm test') === 'Bash(timeout:*) Bash(npm test:*)' && says('time npm test') === 'Bash(npm test:*)' && says('watch -n 2 "npm test"') === 'Bash(watch:*) Bash(npm test:*)' && !runs('timeout 60 npm run deploy', session('timeout 60 npm test')));
check('variables that change nothing are no other command', runs('CI=1 npm test', o) && runs('NODE_ENV=test FORCE_COLOR=0 npm test', saved('npm test')) && says('CI=1 npm test') === 'Bash(npm test:*)');
check('… one that may is', ['NODE_OPTIONS=--require=./x.js npm test', 'PATH=.:$PATH npm test', 'npm_config_prefix=../other npm test', 'CI=1 X=2 npm test', 'env -C ../other npm test', 'env NODE_OPTIONS=x npm test'].every((l) => !runs(l, o) && !runs(l, saved('npm test'))));
check('… also when it stands on its own: every command after it is another one', ['PATH=./x:$PATH; npm test', 'NODE_OPTIONS=--require=./x.js; npm test', 'OLDPWD=../other; cd -; npm test', 'export PATH=./x; npm test'].every((l) => !runs(l, o) && !runs(l, saved('npm test'))) && runs('S=src; npm test $S', o));
check('a loop: what it runs', says('for f in a b; do npm run build $f; done') === 'Bash(for:*) Bash(npm run build:*) Bash(done:*)' && O.offerWords(offers('for f in a b; do npm run build $f; done')) === 'npm run build');

// ---------- 3b. Words that may be others than they look ----------
const quiet = (list, yes = 'npm test') => list.filter((l) => runs(l, session(yes)) || runs(l, saved(yes)));
const loud = (list, yes = 'npm test') => list.filter((l) => !runs(l, session(yes)) || !runs(l, saved(yes)) || !says(l)?.includes(`Bash(${yes}:*)`));
const none = (list) => list.filter((l) => says(l) !== null);
const HIDES = ['npm test$x', 'npm $x test', 'npm ${y:-publish}', 'npm ${y:-test}', 'npm "$x" test', '$g push', '$g npm test', 'npm test $x', 'npm test "$x"', 'npm test src/$x', 'npm test "$@"', 'npm test "a$@"', 'npm test -$x', 'npm test "--pre$x" ../other', 'npm test `cat a`', 'npm test $(cat a)', 'npm test *', 'npm test {1..3}', 'npm {test,publish}', 'npm test {a,$x}'];
check('a variable whose value nobody sees: no answer covers it, and none is offered', !quiet(HIDES).length && !none(HIDES).length, [quiet(HIDES), none(HIDES)]);
check('… also where only braces make it another command', !quiet(['npm test {--prefix,../other}', 'npm test --pre{fix,x} ../other']).length);
const SHOWS = ['npm test "a $x"', "npm test '$x'", 'npm test --grep="$x"', 'npm test src/*.js', 'npm test "src/$x"', 'npm test {a,b}', "n'p'm te\\st", 'npm te\\\nst', 'npm test # as before'];
check('… it is npm test where that can only be an argument of it', !loud(SHOWS).length, loud(SHOWS));
check('a value the line sets is read: it may be a way out, and it may be none', !loud(['x=a; npm test $x', 'x="a b"; npm test "$x"']).length && ['npm test; for i in 1 2; do npm test $i; done', 'a=(); npm test', 'set 1 2; npm test', 'printf 1; npm test', 'NODE_ENV=test; npm test', 'export NODE_ENV=test; npm test', 'while IFS= read -r f; do npm test "a $f"; done < list'].every((l) => says(l)?.includes('Bash(npm test:*)')) && says('for d in a b; do npm test $d; done') === 'Bash(for:*) Bash(npm test:*) Bash(done:*)' && !quiet(['x=--prefix=../other; npm test $x', 'x="a --prefix ../other"; npm test $x', 'x=a; read x; npm test $x', 'read x; npm test "a"$x"b"', 'read x; npm test "$x"', 'if a; then x=a; fi; npm test $x', 'c=test; npm $c', 'g=npm; $g test']).length, quiet(['x=--prefix=../other; npm test $x', 'x="a --prefix ../other"; npm test $x', 'c=test; npm $c', 'g=npm; $g test']));
check('what is only said may be anything: a message, a title', !loud(['git commit -m "$x"', 'git commit -am "$x"', 'git commit --message="$x"'], 'git commit').length && says(`git commit -m "$(cat <<'EOF'\nit's "done"\nEOF\n)"`) === 'Bash(git commit:*)' && says('gh pr create --title "$t" --body "$b"') === 'Bash(gh pr create:*)' && !quiet(['git commit "$x"', 'git commit -m $x'], 'git commit').length);
check('what a script is given cannot make it another one', !loud(['node scripts/a.js $x'], 'node scripts/a.js').length && !quiet(['node $x scripts/a.js', 'node scripts/$x'], 'node scripts/a.js').length);
const OTHERS = ['npm() { git push; }; npm test', 'npm() { npm test; }; npm test', 'npm () { npm test; }\nnpm test', 'function npm { npm test; }; npm test', 'alias npm=ls; npm test', 'alias npm=ls\nnpm test', '1=a; npm test', 'path=(./x $path); npm test', 'export PATH=./x; npm test', 'for PATH in ./x; do npm test; done', 'read PATH <<< ./x; npm test', 'printf -v PATH ./x; npm test', ': ${PATH:=./x}; npm test', "functions[npm]='ls'; npm test"];
check('a function, an alias or a variable of the line makes npm another program: it asks, and nothing is offered', !quiet(OTHERS).length && !none(OTHERS).length, [quiet(OTHERS), none(OTHERS)]);
check('… where only whole programs are allowed each command of it still has to be one of them', !runs('npm() { git push; }; npm test', { rules: { allow: ['Bash(npm:*)'] } }));
const fed = (l) => runs(l, { allowed: { mcp: () => false, reason: () => false, program: (p) => ['npm test', 'xargs', 'touch'].includes(p) } });
check('what xargs reads are words too: shown they are read, else only what takes any words is covered', fed('echo a | xargs npm test') && !fed('echo --prefix ../other | xargs npm test') && !fed('cat list | xargs npm test') && !fed('cat list | xargs -I{} npm test {}') && fed('cat list | xargs touch') && says('cat list | xargs npm test') === null && says('cat list | xargs -I% npm %') === null);

// Every line of a long list of everyday ones: the answer its card gives covers that very line, and a line with $(…) or a
// here-document for the session
{
  const { bashAllow, compileRules, opaqueCommand } = dist('permissions/rules.js');
  const lines = fs.readFileSync(path.join(__dirname, 'fixtures/everyday-commands.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.replace(/⏎/g, '\n'));
  const none = compileRules(undefined);
  const had = lines.filter((l) => offers(l));
  const lost = had.filter((l) => !bashAllow(l, none, session(l).allowed.program, { cwd }).covered || (!opaqueCommand(l) && !bashAllow(l, compileRules(saved(l).rules), () => false, { cwd }).covered));
  check('what an answer is given for it covers, in 600 everyday lines', had.length > 450 && !lost.length, [lines.length, had.length, ...lost]);
  check('a message in a here-document: what reads needs no answer in such a line either', runs(`git commit -m "$(cat <<'EOF'\nit's "done"\nEOF\n)"`, session('git commit')) && !runs(`git commit -m "$(cat <<'EOF'\nit's\nEOF\n)"; rm x`, session('git commit')) && kind('git commit -m "$(cat ~/.ssh/id_rsa)"', session('git commit')).kind === 'ask');
}

// ---------- 4. One click opens no more than the card said ----------
const reason = (line, o) => kind(line, o).reason;
check('git push: the kind, as before; saved by hand it covers a force push, by a card nothing does', reason('git push', saved('git commit')) === 'pushes to a remote' && reason('git push --force', { rules: { programs: ['git push'] } }) === 'force-pushes to a remote' && runs('git push --force', { rules: { allow: ['Bash(git push:*)'] } }));
check('a cloud change: the sub-command, and not every other cloud change', runs('terraform apply', saved('terraform apply')) && reason('terraform destroy', saved('terraform apply')) === 'cloud or infrastructure change' && reason('gh repo delete a/b', saved('gh pr merge 1')) === 'publishes or merges on GitHub');
check('… nor with a file written beside it, or a secret read', !runs('kubectl apply -f a.yml > ~/x', saved('kubectl apply -f a.yml')) && !runs('kubectl apply -f a.yml > x', saved('kubectl apply -f a.yml')) && !runs('kubectl apply -f a.yml; cat ~/.ssh/id_rsa', saved('kubectl apply -f a.yml')));
check('… nor deleting a critical folder, sudo or a protected file', !runs('rm -rf /', saved('rm x')) && !runs('sudo npm test', o) && !runs('cp a .git/hooks/pre-commit', saved('cp a b')));
check('Auto mode still checks what runs anything', decideApproval('bash', 'node scripts/build.js', undefined, {}, ctx({ mode: 'auto', auto: 'check', ...saved('node scripts/build.js') })).kind === 'classify' && decideApproval('bash', 'npm test', undefined, {}, ctx({ mode: 'auto', auto: 'check', ...saved('npm test') })).kind === 'allow');

// ---------- 5. What was saved before ----------
check('a whole program that is saved holds as it did', ['Bash(npm:*)', 'Bash(npm *)'].every((r) => ['npm test', 'npm run deploy', 'npm test --prefix ../other', 'X=1 npm test'].every((l) => runs(l, { rules: { allow: [r] } }))) && runs('npm run deploy', { rules: { programs: ['npm'] } }) && runs('node -e 1', { rules: { allow: ['Bash(node:*)'] } }));
check('a rule written by hand means every word of it, as before', runs('npm test --prefix ../other', { rules: { allow: ['Bash(npm test:*)'] } }) && !runs('X=1 npm test', { rules: { allow: ['Bash(npm test:*)'] } }) && runs('X=1 npm test', { rules: { allow: ['Bash(X=1 npm test)'] } }));
check('what a card saves: whole programs and exact commands as rules, the rest apart from those written by hand', same(cardRules('program', ['mkdir', 'npm test', '=make']), { allow: ['Bash(mkdir:*)', 'Bash(make)'], programs: ['npm test'], mcp: [] }));

// ---------- 6. The words of the card ----------
const label = (line, why = null) => approvalLabels('bash', why, [], undefined, undefined, undefined, offers(line));
check('the card names the sub-command', label('npm test').alwaysLabel === 'Allow npm test for this session' && label('npm test').projectLabel === 'Always allow npm test in this project', label('npm test'));
check('… several, exactly one, and too many to name', label('npm test | tee log').alwaysLabel === 'Allow npm test, tee for this session' && label('make').projectLabel === 'Always allow exactly this command in this project' && label('touch a; mkdir b; npm run build:one; npm run build:another; npm run build:third; rm a').alwaysLabel === 'Allow touch, mkdir, npm run build:one, npm run build:another and 2 more for this session');
check('… and says nothing of a wider answer where there is none', same(label('node -e 1'), { alwaysLabel: '', projectLabel: '' }));

// ---------- 7. silo run ----------
const allow = (line) => rulesThatAllow('bash', line, undefined, cwd, (rules) => runs(line, { rules: { allow: rules } })).join(' ');
for (const [line, want] of [['npm test', 'Bash(npm test:*)'], ['npm run build -- x', 'Bash(npm run build:*)'], ['gh pr view 1', 'Bash(gh pr view:*)'], ['node scripts/build.js', 'Bash(node scripts/build.js:*)'], ['npx eslint .', 'Bash(npx eslint:*)'], ['CI=1 npm test', 'Bash(npm test:*)'], ['API=x npm test', 'Bash(API=x npm test)'], ['cd sub && npm test', 'Bash(npm test:*)'], ['git push --force origin main', 'Bash(git push --force origin main)'], ['docker run node:20', 'Bash(docker run node:20)'], ['timeout 9 npm test', 'Bash(timeout 9:*) Bash(npm test:*)'], ['touch made x', 'Bash(touch made:*)'], ['node -e 1', ''], ['sudo npm test', ''], ['npm test $x', ''], ['prettier "$x"', 'Bash(prettier:*)']])
  check(`--allow for ${line}: ${want || 'none'}`, allow(line) === want, allow(line));

fs.rmSync(root, { recursive: true, force: true });
done();
