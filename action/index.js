// The GitHub Action (action.yml, docs/github-action.md): silo run in a workflow. It fetches the silo command released
// with this version, hands it the pull request as data, and writes the answer as a comment, the job's summary and
// outputs. Plain Node and no packages: the runner starts this file from the repository as it is.
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const env = process.env;
const input = (name) => (env[`INPUT_${name.toUpperCase()}`] ?? '').trim();
const lines = (name) => input(name).split('\n').map((l) => l.trim()).filter(Boolean);
const escape = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const tell = (kind, text) => console.log(`::${kind}::${escape(text)}`);
const KEY = 'SILO_ACTION_API_KEY';
const MAX_COMMENT = 60_000;

const REVIEW = `Review this pull request. Its title, description and diff are in what was piped in; the repository is checked out in the working directory, so read the files around a change before you judge it.

Report what would go wrong: bugs, security problems, data loss, broken callers, missing error handling, and tests that do not test what they say. The most severe first, each with its file and line, what happens and when, and the fix in a sentence. Leave out style, praise and a summary of the change. When there is nothing to fix, say so in one line. Write Markdown.`;

function output(name, value) {
  if (!env.GITHUB_OUTPUT) return;
  const end = `end-${crypto.randomUUID()}`;
  fs.appendFileSync(env.GITHUB_OUTPUT, `${name}<<${end}\n${value}\n${end}\n`);
}

// ---------- GitHub ----------

const api = async (method, route, { body, accept = 'application/vnd.github+json' } = {}) => {
  const res = await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}${route === '/user' ? '' : `/repos/${env.GITHUB_REPOSITORY}`}${route}`, {
    method,
    headers: { accept, authorization: `Bearer ${input('github-token')}`, 'user-agent': 'silo-harness-action', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${route}: ${res.status} ${text.slice(0, 200)}`), { status: res.status });
  return accept.endsWith('.diff') ? text : JSON.parse(text || 'null');
};

/** The pull request this workflow is about, with its diff; null for another event */
async function pullRequest() {
  let event = {};
  try {
    event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  } catch {
    /* started by hand */
  }
  const number = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : null);
  if (!number) return null;
  const pr = event.pull_request ?? (await api('GET', `/pulls/${number}`));
  let diff;
  try {
    diff = await api('GET', `/pulls/${number}`, { accept: 'application/vnd.github.diff' });
  } catch (err) {
    // (past 300 files or 20,000 lines GitHub has no diff, but the files, each with its part)
    if (err.status !== 406) throw err;
    const files = [];
    for (let page = 1; page <= 30; page++) {
      const some = await api('GET', `/pulls/${number}/files?per_page=100&page=${page}`);
      files.push(...some);
      if (some.length < 100) break;
    }
    diff = files.map((f) => `diff --git a/${f.previous_filename ?? f.filename} b/${f.filename} (${f.status}, +${f.additions} -${f.deletions})\n${f.patch ?? '(too large to show)'}`).join('\n');
  }
  return { number, fork: Boolean(pr.head?.repo) && pr.head.repo.full_name !== env.GITHUB_REPOSITORY, text: `Pull request #${number}: ${pr.title}\n${pr.body?.trim() ? `\n${pr.body.trim()}\n` : ''}\n${diff}` };
}

/** Nobody is notified by what a model writes: an @name outside code gets an invisible character after the @ */
const quiet = (md) => md.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => (i % 2 ? part : part.replace(/(^|[^\w/])@(?=[A-Za-z0-9])/g, '$1@\u200b'))).join('');

/**
 * One comment for each workflow and job, written anew by each run. Anyone can begin a comment with the same mark: ours is by a
 * bot, as the job's token is, or by the user of a personal token.
 */
async function comment(number, text) {
  const mark = `<!-- silo-harness ${`${env.GITHUB_WORKFLOW} / ${env.GITHUB_JOB}`.replace(/--+|[<>]/g, '-')} -->`;
  const body = `${mark}\n${text.length > MAX_COMMENT ? `${text.slice(0, MAX_COMMENT)}\n\n… (cut; the whole answer is in the job's summary)` : text}`;
  let me;
  for (let page = 1; page <= 20; page++) {
    const some = await api('GET', `/issues/${number}/comments?per_page=100&page=${page}`);
    for (const c of some.filter((x) => x.body?.startsWith(mark))) {
      if (c.user?.type !== 'Bot') {
        me ??= await api('GET', '/user').then((u) => u.login, () => '');
        if (!me || c.user?.login !== me) continue;
      }
      try {
        return await api('PATCH', `/issues/comments/${c.id}`, { body: { body } });
      } catch {
        /* another bot's: ours may come after it */
      }
    }
    if (some.length < 100) break;
  }
  return api('POST', `/issues/${number}/comments`, { body: { body } });
}

// ---------- The command ----------

/** Where bin/silo.js is, after fetching and unpacking it */
async function command(tmp) {
  const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  let from = input('package') || `https://github.com/${env.GITHUB_ACTION_REPOSITORY || 'BrandeisPatrick/silo-harness'}/releases/download/v${version}/silo-cli-${version}.tgz`;
  if (/^https:\/\//.test(from)) {
    const res = await fetch(from);
    if (!res.ok) throw new Error(`${from}: ${res.status}. Use a released version of this action (@v${version}), or name a copy of the command in "package".`);
    from = path.join(tmp, 'silo-cli.tgz');
    fs.writeFileSync(from, Buffer.from(await res.arrayBuffer()));
  }
  from = path.resolve(env.GITHUB_WORKSPACE || '.', from);
  if (fs.statSync(from).isDirectory()) return path.join(from, 'bin', 'silo.js');
  const r = spawnSync('tar', ['-xzf', from, '-C', tmp], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`could not unpack ${from}: ${r.stderr || r.error?.message}`);
  return path.join(tmp, 'package', 'bin', 'silo.js');
}

function settings(tmp) {
  if (input('config')) return path.resolve(env.GITHUB_WORKSPACE || '.', input('config'));
  const type = input('provider');
  if (!type || !input('model')) throw new Error('Say which model to use: provider and model (and api-key), or config.');
  const dir = path.join(tmp, 'config');
  fs.mkdirSync(dir);
  // (ollama and portkey are blocks of their own in settings.json)
  const at = { model: input('model'), ...(input('base-url') ? { baseURL: input('base-url') } : {}) };
  const entry = { type, ...at, ...(input('api-key') ? { apiKeyEnv: KEY } : {}) };
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(type === 'ollama' ? { provider: type, ollama: at } : { provider: 'ci', providers: { ci: entry } }));
  return dir;
}

/** Runs it and follows along in the log; resolves with the last event (shared/run.ts SiloRunResult) */
function run(bin, args, piped, childEnv, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, 'run', '--stream', ...args], { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'inherit'] });
    let rest = '';
    let end = null;
    // Its sub-sessions, by id
    const names = new Map();
    const show = (ev) => {
      if (ev.type === 'end') end = ev;
      else if (ev.type === 'start') console.log(`${ev.model} (${ev.provider}), mode ${ev.mode}`);
      else if (ev.type === 'session') names.set(ev.session, ev.title) && ev.state === 'running' && console.log(`· begins ${ev.title}`);
      else if (ev.type === 'tool') console.log(`· ${ev.session ? `${names.get(ev.session)}: ` : ''}${ev.action}`);
      else if (ev.type === 'refused') console.log(`✗ refused: ${ev.action}${ev.allow?.length ? ` (allow: ${ev.allow.join(' and ')})` : ev.reason ? ` (${ev.reason})` : ''}`);
      else if (ev.type === 'notice') console.log(`! ${ev.text}`);
      else if (ev.type === 'text' && !ev.last) console.log(ev.text);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      const all = (rest + d).split('\n');
      rest = all.pop();
      for (const l of all) {
        try {
          show(JSON.parse(l));
        } catch {
          console.log(l);
        }
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(piped);
    child.on('error', reject);
    child.on('close', (code) => (end ? resolve(end) : reject(new Error(`silo ended with exit code ${code} and no result`))));
    // A cancelled job gets its last seconds to end what the agent started
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
  });
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(env.RUNNER_TEMP || os.tmpdir(), 'silo-'));
  const cwd = path.resolve(env.GITHUB_WORKSPACE || '.', input('working-directory') || '.');
  const pr = await pullRequest();
  const prompt = input('prompt') || (pr && !input('goal') ? REVIEW : '');
  if (!prompt && !input('goal')) throw new Error('Say what to do in "prompt". Only a pull request has a default, a review.');
  const configDir = settings(tmp);
  const bin = await command(tmp);

  // The agent's process gets the job's environment, with none of what is this action's own: its inputs (the key and
  // GitHub's token among them), and the runner's files and tokens. --no-secrets keeps the rest from its commands
  const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(INPUT_|ACTIONS_|GITHUB_(TOKEN|OUTPUT|ENV|PATH|STATE|STEP_SUMMARY)$)/.test(k)));
  Object.assign(childEnv, { SILO_HARNESS_CONFIG_DIR: configDir, SILO_HARNESS_USER_DATA: path.join(tmp, 'data') });
  if (input('api-key')) childEnv[KEY] = input('api-key');

  const one = (flag, name = flag) => (input(name) ? [`--${flag}`, input(name)] : []);
  const audit = path.join(tmp, 'silo-audit.jsonl');
  const args = ['--audit', audit, ...one('mode'), ...one('goal'), ...one('check'), ...one('max-turns'), ...one('timeout'), ...(input('schema') ? ['--schema', path.resolve(cwd, input('schema'))] : []), ...lines('allow').flatMap((r) => ['--allow', r]), ...lines('deny').flatMap((r) => ['--deny', r]), '--no-secrets', '--', ...(prompt ? [prompt] : [])];
  // Nothing the agent prints is taken for a command to the runner
  const stop = crypto.randomUUID();
  console.log(`::stop-commands::${stop}`);
  let end;
  output('audit', audit);
  try {
    end = await run(bin, args, pr?.text ?? '', childEnv, cwd);
  } finally {
    console.log(`::${stop}::`);
  }

  if (pr?.fork && !end.ok && /needs a key/.test(end.error ?? '')) {
    tell('notice', 'Skipped: this pull request comes from a fork, and GitHub gives those no secrets.');
    return;
  }
  output('ok', end.ok);
  output('result', end.result ?? '');
  output('answer', end.answer === undefined ? '' : JSON.stringify(end.answer));
  output('changed', JSON.stringify(end.changed ?? []));
  output('refused', JSON.stringify(end.refused ?? []));
  output('usd', end.usd ?? '');

  const link = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : '';
  const time = end.seconds >= 60 ? `${Math.floor(end.seconds / 60)}m ${Math.round(end.seconds % 60)}s` : `${Math.round(end.seconds ?? 0)}s`;
  const facts = ['Silo', end.model, time, end.usd === undefined ? '' : `$${end.usd < 0.01 ? end.usd.toFixed(4) : end.usd.toFixed(2)}`].filter(Boolean).join(' · ');
  const answer = input('schema') ? `\`\`\`json\n${end.result}\n\`\`\`` : quiet(end.result ?? '');
  const failed = end.ok ? '' : `**The run did not finish:** ${quiet(end.error || end.reason || 'no reason given')}\n\n`;
  const refused = end.refused?.length ? `\n\n<details><summary>Not allowed: ${end.refused.length}</summary>\n\n${end.refused.map((r) => `- \`${r.action.replace(/`/g, "'").split('\n')[0]}\`${r.allow?.length ? `, allowed by ${r.allow.map((a) => `\`${a}\``).join(' and ')}` : r.reason ? `: ${r.reason}` : ''}`).join('\n')}\n\n</details>` : '';
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${failed}${answer}${refused}\n\n<sub>${facts}</sub>\n`);
  if (pr && input('comment') !== 'false' && !input('schema') && (end.ok ? end.result?.trim() : true)) {
    try {
      const c = await comment(pr.number, `${failed}${answer}\n\n<sub>${facts}${link ? ` · [log](${link})` : ''}</sub>`);
      console.log(`Comment: ${c.html_url}`);
    } catch (err) {
      tell('warning', `The answer is in the job's summary, but not on the pull request: ${err.message}${err.status === 403 ? ' The job needs "permissions: pull-requests: write".' : ''}`);
    }
  }
  if (!end.ok) throw new Error(/needs a key/.test(end.error ?? '') ? `${input('provider') || 'The provider'} needs a key: add it to the repository's secrets and give it as api-key.` : end.error || end.reason || 'The run failed.');
}

main().catch((err) => {
  tell('error', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
