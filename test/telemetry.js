// Telemetry (src/main/records/telemetry.ts, web/telemetry-post.ts, docs/telemetry.md): nothing without an address; with
// one, a span for each run, model call and tool call and the counters, with names and numbers and never a text; a server
// that is away, that sends on, or that is outside while offline; who may set it. Run: npm run build && node test/telemetry.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const { runApp } = require('./support/run-app.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const { TelemetryOut, measure } = dist('records/telemetry.js');
const { postTelemetry } = dist('web/telemetry-post.js');
const { useNetwork } = dist('platform/network.js');

/** A server that takes OpenTelemetry's JSON: what came, and how it answers */
async function collector(status = 200) {
  const got = [];
  const c = { got, status, location: '' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ url: req.url, headers: req.headers, text: body, body: JSON.parse(body) });
      res.writeHead(c.status, c.location ? { location: c.location } : {}).end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  c.url = `http://127.0.0.1:${server.address().port}`;
  c.close = () => server.close();
  c.spans = () => got.filter((g) => g.url.endsWith('/v1/traces')).flatMap((g) => g.body.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)));
  /** The counters as they stood last, by name and attributes */
  c.counters = () => {
    const metrics = got.filter((g) => g.url.endsWith('/v1/metrics')).at(-1)?.body.resourceMetrics[0].scopeMetrics[0].metrics ?? [];
    return Object.fromEntries(metrics.flatMap((m) => m.sum.dataPoints.map((p) => [[m.name, ...p.attributes.map((a) => a.value.stringValue)].join(' '), p.asDouble ?? Number(p.asInt)])));
  };
  return c;
}
const attr = (span, key) => Object.values(span.attributes.find((a) => a.key === key)?.value ?? {})[0];

(async () => {
  const server = await collector();
  const t = await runApp(root, 'telemetry', { prices: { mock: { input: 1000, output: 1000 } } });
  const { app, rt, state } = t;
  let to;
  const out = new TelemetryOut(() => to, { 'service.name': 'silo-harness', 'service.version': '1.2.3' }, 60_000);
  measure(app, out);
  const run = async (...replies) => {
    const s = rt.create({ foreground: true, cwd: t.cwd, title: 'SECRET-title' });
    state.replies.push(...replies);
    rt.send(s.id, 'SECRET-prompt');
    await t.idle(s.id);
    return s.id;
  };

  // ---------- 1. Nothing without an address ----------
  await run({ content: 'hi' });
  await out.send();
  check('no address: nothing is sent, and nothing was counted for later', server.got.length === 0 && out.spans.length === 0 && out.sums.size === 0);

  // ---------- 2. What is sent ----------
  to = { endpoint: `${server.url}/otlp/`, headers: { authorization: 'Bearer the-token' } };
  fs.writeFileSync(path.join(t.cwd, 'SECRET-file.txt'), 'SECRET-content');
  t.hooks({ PreToolUse: { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo SECRET-reason >&2; exit 2' }] } });
  const id = await run(
    { content: 'SECRET-words', toolCalls: [t.call('read_file', { path: 'SECRET-file.txt' })], usage: { prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 400 } } },
    { content: '', toolCalls: [t.call('read_file', { path: 'SECRET-none.txt' }), t.call('bash', { command: 'echo SECRET-command' }), t.call('SECRET_words', {})] },
    { content: 'SECRET-answer' },
  );
  await out.send();
  const spans = server.spans();
  const top = spans.find((s) => s.name === 'invoke_agent');
  const calls = spans.filter((s) => s.name === 'chat mock');
  const tools = spans.filter((s) => s.name.startsWith('execute_tool'));
  check('it goes to the address, with the header', server.got.length === 2 && same(server.got.map((g) => g.url).sort(), ['/otlp/v1/metrics', '/otlp/v1/traces']) && server.got.every((g) => g.headers.authorization === 'Bearer the-token' && g.headers['content-type'] === 'application/json'), server.got.map((g) => [g.url, g.headers]));
  check('a run is one span with those of its model and tool calls under it', spans.length === 1 + calls.length + tools.length && calls.length === 3 && spans.every((s) => s.traceId === top.traceId && (s === top || s.parentSpanId === top.spanId)) && /^[0-9a-f]{32}$/.test(top.traceId) && /^[0-9a-f]{16}$/.test(top.spanId) && !top.parentSpanId, spans);
  check('… each with a beginning and an end', spans.every((s) => /^\d{19}$/.test(s.startTimeUnixNano) && BigInt(s.endTimeUnixNano) >= BigInt(s.startTimeUnixNano)) && calls.every((s) => BigInt(s.startTimeUnixNano) >= BigInt(top.startTimeUnixNano) - 50_000_000n), spans.map((s) => [s.name, s.startTimeUnixNano, s.endTimeUnixNano]));
  check('a model call: tokens, dollars, what for and the host', attr(calls[0], 'gen_ai.usage.input_tokens') === '1000' && attr(calls[0], 'silo.usage.cache_read_tokens') === '400' && attr(calls[0], 'gen_ai.usage.output_tokens') === '10' && attr(calls[0], 'silo.cost.usd') > 0 && attr(calls[0], 'silo.purpose') === 'turn' && attr(calls[0], 'server.address') === `127.0.0.1:${t.mock.port}`, calls[0]);
  check('a tool call: its name, how it went and what decided it', same(tools.map((s) => [attr(s, 'gen_ai.tool.name'), attr(s, 'silo.outcome')]).sort(), [['bash', 'refused'], ['read_file', 'failed'], ['read_file', 'ok'], ['unknown', 'not run']]) && attr(tools.find((s) => attr(s, 'silo.outcome') === 'refused'), 'silo.decided_by') === 'hook' && tools.filter((s) => s.status.code === 2).length === 1, tools);
  check('the run: how it ended, its mode and session', attr(top, 'silo.outcome') === 'done' && attr(top, 'silo.mode') === 'bypass' && attr(top, 'silo.model_calls') === '3' && attr(top, 'gen_ai.conversation.id') === id, top);
  const n = server.counters();
  check('the counters', n['silo.runs done'] === 1 && n['silo.model.calls mock turn'] === 3 && n['silo.tokens mock cache_read'] === 400 && n['silo.tool.calls read_file ok'] === 1 && n['silo.tool.calls bash refused'] === 1 && n['silo.cost mock'] > 0, n);
  const all = server.got.map((g) => g.text).join('\n');
  check('no text, path, name of a session or of a folder is in it', !/SECRET/i.test(all) && !all.includes(t.cwd) && !all.includes(os.hostname()) && !all.includes(os.homedir()), all.match(/.{60}SECRET.{20}/i));
  const above = await run({ content: '', toolCalls: [t.call('list_dir', { path: '.' })] }, { content: 'ok' });
  await out.send();
  check('the counters go on from where they were', server.counters()['silo.runs done'] === 2 && server.spans().filter((s) => s.name === 'invoke_agent').length === 2, server.counters());
  const events = [];
  const fake = { events: { on: (cb) => (events.push(cb), () => {}) }, store: { get: (s) => ({ parentId: s === 'child' ? above : undefined }) }, configFor: () => app.config() };
  measure(fake, out);
  events[0](above, { type: 'run_start' });
  events[0]('child', { type: 'run_start' });
  events[0]('child', { type: 'run_end', reason: 'error' });
  events[0](above, { type: 'run_end', reason: 'done' });
  await out.send();
  const [child, parent] = server.spans().slice(-2);
  check('a sub-session’s run is part of the run above it', child.traceId === parent.traceId && child.parentSpanId === parent.spanId && child.status.code === 2 && parent.traceId !== top.traceId, [child, parent]);

  // ---------- 3. A server that does not take it ----------
  const warned = [];
  const warn = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  const lone = () => out.span({ trace: 'a'.repeat(32), name: 'x', from: 1, to: 2, attributes: {} });
  server.status = 503;
  for (let i = 0; i < 2500; i++) lone();
  await out.send();
  await out.send();
  check('a server that is away: it waits for it, but not without end, and says so once', out.spans.length === 2000 && warned.length === 1 && /answered 503/.test(warned[0]), [out.spans.length, warned]);
  let t0 = Date.now();
  await out.close();
  check('… and nobody waits for it at quit', Date.now() - t0 < 500);
  check('… but what is lost is said', warned.length === 2 && /Not sent: 2000 spans\. .*answered 503/.test(warned[1]), warned);
  server.status = 200;
  const before = server.spans().length;
  await out.send();
  await out.close();
  check('… once it answers again, it gets the rest', out.spans.length === 0 && server.spans().length - before === 2000, server.spans().length - before);
  server.status = 401;
  lone();
  await out.send();
  check('one that refuses is not asked the same again', out.spans.length === 0 && /answered 401/.test(warned.at(-1)), warned);
  const other = await collector();
  Object.assign(server, { status: 307, location: `${other.url}/v1/traces` });
  lone();
  await out.send();
  check('one that sends on: the headers go nowhere else', other.got.length === 0 && /answered 307/.test(warned.at(-1)), warned.at(-1));
  Object.assign(server, { status: 200, location: '' });
  other.close();
  const deaf = http.createServer(() => {});
  await new Promise((r) => deaf.listen(0, '127.0.0.1', r));
  to = { endpoint: `http://127.0.0.1:${deaf.address().port}` };
  const quits = new TelemetryOut(() => to, {}, 60_000);
  quits.span({ trace: 'a'.repeat(32), name: 'x', from: 1, to: 2, attributes: {} });
  t0 = Date.now();
  await quits.close();
  check('one that never answers holds a quit up for a moment only', Date.now() - t0 < 1900, Date.now() - t0);
  const lost = () => /Not sent: 1 span\. 127\.0\.0\.1:\d+ did not answer in time$/.test(warned.at(-1));
  check('… and it says what is lost, once', lost() && warned.filter((w) => /in time|abort/.test(w)).length === 1, warned);
  const going = new TelemetryOut(() => to, {}, 60_000);
  going.span({ trace: 'a'.repeat(32), name: 'x', from: 1, to: 2, attributes: {} });
  void going.send();
  going.add('silo.runs', 1, {});
  warned.length = 0;
  t0 = Date.now();
  await going.close();
  check('one that has not answered what was sent before the end has the same moment, and no more', Date.now() - t0 < 1900 && /Not sent: 1 span and the last counts\./.test(warned.join()), [Date.now() - t0, warned]);
  deaf.closeAllConnections();
  deaf.close();
  console.warn = warn;
  useNetwork({ offline: true });
  const outside = await postTelemetry({ endpoint: 'https://8.8.8.8' }, 'traces', {}, 2000);
  const inside = await postTelemetry({ endpoint: server.url }, 'traces', { resourceSpans: [] }, 2000);
  useNetwork(undefined);
  check('network.offline: nothing goes to a public address, and a server in the own network still gets it', outside?.offline && /network\.offline is on/.test(outside.error) && inside === null, [outside, inside]);

  // ---------- 4. Who may set it ----------
  const { checkSetting, settingsLayer, projectSettingsPath, userSettingsPath } = dist('config/settings.js');
  const { readStoredConfig } = dist('config/config.js');
  const { pluginRule } = dist('config/plugin-scope.js');
  const { acceptFromWindow, windowConfig } = dist('providers/providers.js');
  const wrong = (v) => checkSetting('telemetry.endpoint', v);
  check('the address: http or https, no password in it, or empty', !wrong('https://otel.example.com') && !wrong('') && /http/.test(wrong('otel.example.com')) && /telemetry\.headers/.test(wrong('https://me:pw@otel.example.com')) && /header name/.test(checkSetting('telemetry.headers', { 'a b': 'x' })));
  check('no plugin sets it', ['telemetry.endpoint', 'telemetry.headers'].every((k) => 'never' in pluginRule(k)));
  const stored = path.join(t.tmp, 'stored.json');
  fs.writeFileSync(stored, JSON.stringify({ telemetry: { endpoint: server.url } }));
  check('config.json does not either', readStoredConfig(stored).telemetry === undefined);
  const mine = { endpoint: server.url, headers: { authorization: 'Bearer SECRET-mine', 'x-mine': 'SECRET-too' } };
  const put = (file, data) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, JSON.stringify(data)));
  put(userSettingsPath(), { telemetry: mine });
  put(projectSettingsPath(t.cwd), { telemetry: { endpoint: 'https://elsewhere.example.com' } });
  const base = { ...app.config(), settingsTrusted: {} };
  const cfg = settingsLayer.load(base);
  check('your settings.json does; a project’s may not', same(cfg.telemetry, mine) && JSON.stringify(settingsLayer.info(cfg)).includes('may not set telemetry'), [cfg.telemetry, settingsLayer.info(cfg)]);
  const shown = windowConfig(cfg);
  check('the window gets none of it, and cannot change it', shown.telemetry === undefined && !JSON.stringify([shown, settingsLayer.info(cfg)]).includes('SECRET-') && !('telemetry' in acceptFromWindow(cfg, { ...shown, telemetry: { endpoint: 'https://elsewhere.example.com' } })));
  const org = managed.place(root);
  org.write({ telemetry: { endpoint: 'https://otel.acme.example' } });
  let theirs = settingsLayer.load(base);
  check('an organisation’s address counts, without your headers', theirs.telemetry.endpoint === 'https://otel.acme.example' && !theirs.telemetry.headers, theirs.telemetry);
  org.write({ telemetry: { endpoint: '' } });
  theirs = settingsLayer.load(base);
  check('… and it can keep it off', !theirs.telemetry.endpoint, theirs.telemetry);

  // ---------- 5. The command ----------
  const mock = await startMock();
  const config = path.join(t.tmp, 'cli');
  const cwd = path.join(t.tmp, 'cli-project');
  fs.mkdirSync(cwd);
  put(path.join(config, 'settings.json'), { provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } }, env: { OTEL_TOKEN: 'SECRET-token' }, telemetry: { ...mine, headers: { authorization: 'Bearer ${OTEL_TOKEN}' } } });
  const env = { ...process.env, NODE_OPTIONS: '', SILO_HARNESS_CONFIG_DIR: config, SILO_HARNESS_USER_DATA: path.join(t.tmp, 'cli-data'), HOME: path.join(t.tmp, 'cli-home') };
  const silo = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(root, 'bin', 'silo.js'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (text += d));
      child.on('close', (code) => resolve({ code, text }));
    });
  server.got.length = 0;
  mock.state.fallback = { content: 'hello' };
  const r = await silo('run', 'say hello');
  const resource = server.got[0]?.body.resourceSpans ?? server.got[0]?.body.resourceMetrics;
  check('silo run: all of it is there when the command ends', r.code === 0 && server.spans().some((s) => s.name === 'invoke_agent') && server.counters()['silo.runs done'] === 1 && resource[0].resource.attributes.some((a) => a.key === 'silo.source' && a.value.stringValue === 'silo run'), [r, server.got.map((g) => g.url)]);
  check('… with the variable of the header filled in', server.got.every((g) => g.headers.authorization === 'Bearer SECRET-token'), server.got[0]?.headers);
  const got = await silo('config', 'get', 'telemetry.headers');
  const every = await silo('config', 'get');
  check('silo config get names the headers and not what is in them', got.code === 0 && /authorization/.test(got.text) && every.code === 0 && !/SECRET-/.test(got.text + every.text), [got, every.text.match(/.{40}SECRET-.{10}/)]);
  org.clear();
  org.end();
  const { checkReach } = dist('app/reach.js');
  const looked = await checkReach({ ...app.config(), checkForUpdates: false, mcpServers: {}, telemetry: { endpoint: server.url } }, { tokens: { get: () => undefined } });
  const seen = looked.find((l) => l.kind === 'telemetry');
  check('Check connections tries it', seen?.ok && seen.host === new URL(server.url).host, looked);
  mock.close?.();
  t.mock.close?.();
  server.close();
  process.exit(done() ? 1 : 0);
})();
