// silo doctor: what the app would use right now, and what is wrong; the connections (--reach), an organisation's locks
// (--policy), and what Claude Code's settings files come to here. bin/silo.js loads this file when the command is asked
// for, and hands it what the commands share.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

module.exports = ({ load, fail, emit, json, appVersion, configJsonFile, settingsFile, effective, providerRows, keyText, displayValue, getPath }) => {
  /** The way to the network, when anything decides about it */
  function networkLine(n) {
    const parts = [];
    if (n.proxy) parts.push(`${n.proxy} (${n.from})`);
    else if (n.from === 'network.proxy') parts.push('no proxy (network.proxy)');
    if (n.caFile) parts.push(n.caFile.problem ? `${n.caFile.from}: ${n.caFile.problem}` : `${n.caFile.count} certificate ${n.caFile.count === 1 ? 'authority' : 'authorities'} from ${n.caFile.path}`);
    if (n.clientCert) parts.push(n.clientCert.problem ? `network.clientCert: ${n.clientCert.problem}` : `client certificate ${n.clientCert.path}`);
    if (n.offline) parts.push('offline');
    return parts.join('; ');
  }

  /** The connections as lines: ok, FAILED or - (not tried), what, its host and the time; under a failed one the reason */
  function reachLines(reach, status) {
    const word = (r) => (r.skipped ? '-' : r.ok ? 'ok' : 'FAILED');
    const width = (get) => Math.max(...reach.map((r) => get(r).length));
    const [names, hosts] = [width((r) => r.name), width((r) => r.host)];
    const issuers = [...new Set(reach.map((r) => r.issuer).filter(Boolean))];
    const other = (r) => (r.via && r.via !== status.proxy ? `  through ${r.via}` : '');
    return [
      ...reach.flatMap((r) => [
        `${word(r).padEnd(6)}  ${r.name.padEnd(names)}  ${r.host.padEnd(hosts)}  ${r.skipped ?? `${r.ms} ms${other(r)}`}`.trimEnd(),
        ...(r.error ? [`        ${r.error}`] : []),
      ]),
      ...issuers.map((i) => `\n${reach.filter((r) => r.issuer === i).length} of these show a certificate signed by ${i}, which is not a public authority.`),
    ];
  }

  /** What an organisation set here, for the end of doctor's list; nothing on a copy nobody manages */
  function managedLines(m) {
    if (!m) return [];
    return ['', `managed by      ${m.files.join('\n                ')}`, ...m.locks.map((l) => `                ${l.text}`), `                (${load('platform/index.js').siloCommand('doctor --policy')} tries each lock)`];
  }

  /** doctor --policy: what is in force from an organisation's managed settings, and each lock tried */
  async function doctorPolicy() {
    const { cfg, info, layer } = effective();
    const { policy } = load('config/index.js');
    const r = await load('app/index.js').checkPolicy(cfg);
    if (!r) {
      const at = policy.place();
      return emit(`This copy is not managed: there is no ${at || 'place for managed settings on this system'}.`, { managed: false, path: at });
    }
    const m = info.managed;
    const settings = Object.fromEntries(Object.keys(info.owned).filter((k) => info.owned[k] === 'managed').map((k) => [k, displayValue(k, getPath(cfg, k)) ?? null]));
    const added = m.lists || {};
    const env = Object.entries(layer.envOwners()).filter(([, o]) => o === 'managed').map(([name]) => name);
    const { replace = {}, off = [], append } = (cfg.prompt && cfg.prompt.managed) || {};
    const prompt = { replaced: Object.keys(replace), leftOut: off, added: !!append };
    const promptText = [prompt.replaced.length ? `replaces ${prompt.replaced.join(', ')}` : '', off.length ? `leaves out ${off.join(', ')}` : '', append ? 'adds a text at the end' : ''].filter(Boolean).join('; ');
    const problems = m.problems.map((p) => `${p.file}: ${p.key}: ${p.message}`);
    const failed = r.locks.filter((l) => !l.holds).map((l) => l.key);
    const row = (name, text) => `${name.padEnd(14)}  ${text}`;
    const tries = (t) => {
      const right = t.is === t.should;
      return `    ${right ? 'ok   ' : 'WRONG'}  ${t.is.padEnd(7)}  ${t.what}${right ? '' : ` (should be ${t.should})`}${t.said ? `\n${' '.repeat(20)}${t.said}` : ''}`;
    };
    const lines = [
      row('managed by', m.files.join(`\n${' '.repeat(16)}`)),
      ...(m.hash ? [row('sha256', m.hash)] : []),
      ...(m.stop ? ['', m.stop] : []),
      '',
      'Settings',
      ...Object.entries(settings).map(([k, v]) => (v === null || v === '' ? `  ${k}: not set, and nobody else sets it` : `  ${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`)),
      ...Object.entries(added).map(([k, v]) => `  ${k}: adds ${v.join(', ')}`),
      ...env.map((name) => `  env.${name}`),
      ...(promptText ? [`  prompt: ${promptText}`] : []),
      `  rules: ${r.rules.allow} allow, ${r.rules.ask} ask, ${r.rules.deny} deny; hooks: ${r.hooks}`,
      '',
      r.locks.length ? 'Locks' : 'No locks: the files hold no "policy".',
      ...r.locks.flatMap((l) => [`  ${l.key}: ${l.text}`, ...l.tries.map(tries), ...(l.note ? [`    ${l.note}`] : [])]),
      ...(problems.length ? ['', 'Problems', ...problems.map((p) => `  - ${p}`)] : []),
      ...(r.locks.length ? ['', failed.length ? `These locks do not hold: ${failed.join(', ')}.` : 'Every lock holds.'] : []),
    ];
    const data = { managed: true, path: m.path, files: m.files, sha256: m.hash ?? null, stop: m.stop ?? null, settings, added, env, ...(promptText ? { prompt } : {}), rules: r.rules, hooks: r.hooks, locks: r.locks, problems: m.problems };
    if (json()) process.stdout.write(JSON.stringify({ ok: r.ok, ...data, ...(r.ok ? {} : { error: m.stop ?? `These locks do not hold: ${failed.join(', ')}` }) }, null, 2) + '\n');
    else process.stdout.write(lines.join('\n') + '\n');
    if (!r.ok) process.exitCode = 1;
  }

  /** Claude Code's settings files: whose rules hold, and what they hold that counts here only once it is copied */
  function claudeLines(info, layer, cfg) {
    const { tilde } = load('platform/index.js');
    const files = (info.claude || []).map((f) => `${tilde(f.path)}  (${f.error ? 'not read' : f.rules ? `${f.rules} ask or deny rule${f.rules === 1 ? '' : 's'}, in effect` : 'no rules for here'})`);
    const pages = { permissions: 'Permissions', hooks: 'Hooks', environment: 'Developer' };
    const found = load('config/index.js').claudeCopies(layer, cfg).map((c) => c.found);
    return [
      ...(files.length ? [`Claude Code     ${files.join('\n                ')}`] : []),
...(found.length ? [`                Found in .claude: ${found.map((f) => `${f.text} (Settings → ${pages[f.page]})`).join(', ')}. Not in use here until you copy it there.`] : []),
    ];
  }

  async function doctor(flags) {
    const { cfg, info, stored, layer } = effective();
    const rows = providerRows(cfg, info);
    const active = rows.find((r) => r.active) || { name: cfg.provider, label: cfg.provider, error: `There is no provider named "${cfg.provider}".`, key: 'missing', keySource: '', model: '', baseURL: '', type: '?' };
    const problems = [];
    for (const f of info.files) {
      const label = f.scope === 'user' ? 'settings.json' : "the project's settings.json";
      if (f.error) problems.push(`${label} ${f.error}`);
      if (f.scope === 'project' && f.exists && !f.applied) problems.push(`${label} (${f.path}) is not applied: ${f.changed ? 'it changed since you trusted it' : 'you have not trusted it'} (Settings → Developer → Configuration files).`);
      if (f.applied || f.scope === 'user') for (const i of f.invalid) problems.push(`${i.key.startsWith('prompts/') ? path.join(path.dirname(settingsFile()), i.key) : `${label}: ${i.key}`}: ${i.message}`);
    }
    for (const f of info.claude ?? []) {
      if (f.error) problems.push(`${f.path} ${f.error}. Its rules do not hold here.`);
      for (const i of f.invalid) problems.push(`${f.path}: ${i.key}: ${i.message}. This rule does not hold here.`);
    }
    for (const p of info.managed?.problems ?? []) problems.push(`${p.file}: ${p.key}: ${p.message}`);
    if (info.managed?.stop) problems.unshift(info.managed.stop);
    for (const r of rows) for (const p of r.problems || []) if (r.definedIn === 'config.json') problems.push(`config.json: ${p}`);
    if (active.error) problems.unshift(`The provider in use: ${active.error}`);
    const { changes: promptParts } = load('agent/index.js').resolvePrompt(cfg);
    // The app opened from the Dock or Finder does not see what a shell profile exports.
    const notes = [];
    if (active.key === 'set' && active.keySource && /^[A-Z_][A-Z0-9_]*$/.test(active.keySource)) {
      const fromFile = info.files.some((f) => f.applied && f.keys.includes(`env.${active.keySource}`));
      if (!fromFile) notes.push(`${active.keySource} is set in this shell. The app sees it only when started from this shell (open -a "Silo Harness"); started from the Dock or Finder it does not. To be sure, put it in the "env" block of ${settingsFile()} or store the key with --key-stdin.`);
    }
    const app = load('app/index.js');
    const network = await app.networkStatus(cfg);
    if (network.problem) problems.push(`${network.problem}.`);
    // (the same goes for a proxy and a certificate file)
    const named = [network.proxy && network.from, network.caFile && network.caFile.from].filter((n) => /^[A-Z_]+$/.test(n || '') && !info.files.some((f) => f.applied && f.keys.some((k) => k.toUpperCase() === `ENV.${n}`)));
    if (named.length) notes.push(`${named.join(' and ')} ${named.length > 1 ? 'are' : 'is'} set in this shell. The app started from the Dock or Finder does not see ${named.length > 1 ? 'them' : 'it'}; network.proxy and network.caFile in ${settingsFile()} count for both.`);
    if (flags.reach && process.platform === 'darwin' && !network.from) notes.push('The app also asks macOS for a proxy, which this command cannot. Settings → Developer → Check connections shows what the app reaches.');
    const ownerOfProvider = info.owned.provider === 'user' ? 'settings.json' : info.owned.provider === 'project' ? "the project's settings.json" : info.owned.provider === 'managed' ? "your organisation's settings" : 'config.json (the window)';
    const userFile = info.files.find((f) => f.scope === 'user');
    const projectFile = info.files.find((f) => f.scope === 'project');
    const space = load('platform/index.js').currentSpace();
    const lines = [
      ...(space ? [`space           ${space.name}`] : []),
      `settings.json   ${settingsFile()}${userFile && userFile.exists ? '' : '  (not there yet)'}`,
      `config.json     ${configJsonFile()}${fs.existsSync(configJsonFile()) ? '' : '  (not there yet: the app has not been set up from the window)'}`,
      `project file    ${projectFile ? `${projectFile.path}${projectFile.exists ? (projectFile.applied ? '  (applied)' : '  (not applied)') : '  (none)'}` : '(none)'}`,
      ...claudeLines(info, layer, cfg),
      `folder          ${cfg.workingDirectory}`,
      '',
      `provider        ${active.label} ("${active.name}", ${active.type}), chosen in ${ownerOfProvider}`,
      `base URL        ${active.baseURL || '-'}`,
      `model           ${active.model || '-'}`,
      `key             ${keyText(active)}`,
      ...(networkLine(network) ? [`network         ${networkLine(network)}`] : []),
      ...(promptParts.length ? [`system prompt   ${promptParts.map((p) => `${p.id} ${p.how === 'off' ? 'left out' : 'replaced'} (${p.from})`).join(', ')}; ${load('platform/index.js').siloCommand('run --show-prompt')} prints it`] : []),
      ...managedLines(info.managed),
      '',
      problems.length ? `Problems:\n${problems.map((p) => `  - ${p}`).join('\n')}` : `No problems found in the settings.${flags.reach ? '' : ` Nothing was called yet: ${load('platform/index.js').siloCommand('doctor --reach')} tries the connections.`}`,
      ...(notes.length ? ['', ...notes] : []),
    ];
    let ok = !active.error && !(userFile && userFile.error) && !info.managed?.stop;
    let reach;
    let failed = '';
    if (flags.reach) {
      if (!json()) process.stdout.write(lines.join('\n') + '\n\n');
      if (process.stderr.isTTY) process.stderr.write('Trying the connections…\r');
      const { FileTokenStore } = load('mcp/index.js');
      reach = await app.checkReach(cfg, { tokens: new FileTokenStore(path.join(path.dirname(configJsonFile()), 'mcp-auth.json')), version: appVersion() });
      if (process.stderr.isTTY) process.stderr.write('\x1b[K');
      const [bad, tried] = [reach.filter((r) => !r.ok && !r.skipped).length, reach.filter((r) => !r.skipped).length];
      if (bad) failed = `${bad} of ${tried} connections failed`;
      lines.length = 0;
      lines.push(...reachLines(reach, network), '', failed ? `${failed}.` : `${tried === 1 ? 'The connection' : `All ${tried} connections`} answered.`);
      if (bad) ok = false;
    }
    const data = { usable: ok, ...(space ? { space: space.name } : {}), files: { settings: settingsFile(), config: configJsonFile(), project: projectFile ? projectFile.path : null, claude: info.claude ?? [] }, folder: cfg.workingDirectory, provider: active, chosenIn: ownerOfProvider, promptParts, problems, notes, network, ...(info.managed ? { managed: { files: info.managed.files, sha256: info.managed.hash ?? null, locks: info.managed.locks } } : {}), ...(reach ? { reach } : {}), storedProvider: stored.provider };
    if (json()) {
      process.stdout.write(JSON.stringify({ ok, ...data, ...(ok ? {} : { error: active.error || (userFile && userFile.error) ? problems[0] : failed }) }, null, 2) + '\n');
    } else process.stdout.write(lines.join('\n') + '\n');
    if (!ok) process.exitCode = 1;
  }

  function doctorCmd(sub, flags) {
    if (sub) fail(`doctor takes no arguments`, 2);
    if (flags.policy && flags.reach) fail('--policy and --reach are two checks: give one of them', 2);
    return flags.policy ? doctorPolicy() : doctor(flags);
  }

  return { doctorCmd };
};

module.exports.HELP = `Usage: silo doctor [--reach | --policy]

What the app would use right now (files, provider, model, key set or not, proxy, what your organisation locked) and
what is wrong, if anything. It reads the settings and calls nobody. Exit code 0 when the provider in use can be used.

  --reach   also call each thing in use, the way the app does: the model, its list of models, web search when a service
            is chosen, the MCP servers over HTTP, the update check and the Git hosts of installed plugins. One line each:
            it answered and how fast, or why not and what to do. The model is asked for one word and the search service
            for one result, which costs a little. Exit code 1 when one of them failed.
  --policy  what your organisation's managed settings hold here: the files, their SHA-256, each setting and each lock,
            and for each lock one thing that is allowed and one that is not, tried without a model or a connection.
            Exit code 0 when every lock holds, and when there are no managed settings.`;
