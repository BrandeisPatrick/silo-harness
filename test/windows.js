// The point at which a session is shortened on its own: before the model's price step, or before the window a local
// server says the model really has; and the one line about a window too small to work in. Pure functions, small stand-in
// servers, and a real app on a mock model. Run: npm run build && node test/windows.js
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, waitFor } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const { testConfig } = require('./support/config.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-windows-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home');
const dist = (f) => require(path.join(projectDir, 'dist', 'main', f));
const { createApp } = dist('app/app.js');
const { compactPoint, contextLimit, learnWindow } = dist('providers/index.js');
const { callCost, costEvent, chargeSession, priceStep } = dist('providers/cost.js');
const { isNearby } = dist('providers/local-window.js');
const { validatePrices } = dist('config/settings.js');

// The waits of the retry loop return at once
dist('providers/retry.js').retryTiming.sleep = async () => {};
const gateway = (model, more = {}) => testConfig({ provider: 'gw', providers: { gw: { type: 'openrouter', apiKey: 'k', model, contextWindow: 1_000_000 } }, ...more });
const near = (a, b) => Math.abs(a - b) < 1e-9;

/** A server that answers GET and POST paths with JSON, and counts what it was asked */
async function serve(routes) {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const r = routes[`${req.method} ${req.url}`];
    res.writeHead(r === undefined ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify((typeof r === 'function' ? r() : r) ?? { error: 'no such path' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => server.close() };
}

(async () => {
  // ---------- The price step ----------
  const step = (model, more) => priceStep(gateway(model, more));
  check('steps: the models that cost more past a length, by any provider\'s name for them', same(['claude-haiku-5-5', '@anthropic/claude-haiku-5-5', 'anthropic/claude-haiku-5.5', 'openai/gpt-6.2-sol', 'gpt-5.5', 'gpt-5.4-2026-03-05', 'google/gemini-3.1-pro-preview:nitro'].map((m) => step(m)), [100_000, 100_000, 100_000, 272_000, 272_000, 272_000, 200_000]));
  check('… and none for the others', ['claude-haiku-4-5', 'claude-sonnet-5', 'gpt-5.4-mini', 'gpt-5.2', 'gemini-3-flash', 'qwen3:8b', ''].every((m) => step(m) === undefined));
  const own = { 'my-model': { input: 1, output: 5, long: { over: 50_000, input: 2, output: 8 } }, 'claude-haiku-5-5': { input: 0, output: 0 } };
  check('your prices say it for any model, and a flat one means there is no step', step('my-model', { prices: own }) === 50_000 && step('claude-haiku-5-5', { prices: own }) === undefined);
  check('a ChatGPT plan has none: its calls are not billed by the token', priceStep(testConfig({ provider: 'chatgpt', providers: { chatgpt: { type: 'chatgpt', model: 'gpt-6.2-sol' } } })) === undefined);

  const point = (model, more) => compactPoint(gateway(model, more));
  check('shortened at 90% of the step when the window is larger', same(point('claude-haiku-5-5'), { limit: 1_000_000, at: 90_000, room: 100_000, step: 100_000 }), point('claude-haiku-5-5'));
  check('… at the window\'s own point when that comes first', same(compactPoint(testConfig({ provider: 'gw', providers: { gw: { type: 'openrouter', apiKey: 'k', model: 'gpt-5.5', contextWindow: 200_000 } } })), { limit: 200_000, at: 160_000, room: 200_000 }));
  check('… and with the setting off', same(point('claude-haiku-5-5', { compactBeforePriceStep: false }), { limit: 1_000_000, at: 800_000, room: 1_000_000 }));

  // ---------- Prices with a step ----------
  const src = { model: 'my-model', anthropic: false };
  check('cost: a request over the length is priced at the higher rates, all of it', near(callCost(src, { promptTokens: 50_000, completionTokens: 1000 }, own), 0.055) && near(callCost(src, { promptTokens: 60_000, completionTokens: 1000 }, own), 0.128), callCost(src, { promptTokens: 60_000, completionTokens: 1000 }, own));
  const s = { messages: [] };
  for (const promptTokens of [40_000, 60_000]) chargeSession(s, src, { promptTokens, completionTokens: 0 }, { prices: own });
  check('… and a session adds each at its own', near(costEvent(s.cost, own).usd, 0.16), costEvent(s.cost, own));
  const wrong = (long) => validatePrices({ m: { input: 1, output: 2, long } }).problems[0];
  check('prices: the higher ones are checked', validatePrices(own).problems.length === 0 && same(validatePrices(own).prices, own) && wrong({ input: 1, output: 2 })?.key === 'prices.m.long.over' && wrong({ over: 5, input: 1 })?.key === 'prices.m.long' && wrong({ over: 5, input: 1, output: 2, extra: 1 })?.key === 'prices.m.long.extra' && wrong(3)?.key === 'prices.m.long', [wrong({ input: 1, output: 2 }), wrong(3)]);

  // ---------- What a local server says ----------
  check('only this machine and private networks are asked', ['http://localhost:1234/v1', 'http://127.0.0.1:8080', 'http://192.168.1.20:8000/v1', 'http://10.0.0.4', 'http://172.20.0.2', 'http://studio.local:1234', 'http://[::1]:80'].every(isNearby) && !['https://openrouter.ai/api/v1', 'http://172.32.0.1', 'https://10.example.com', 'nonsense'].some(isNearby));
  const local = (type, url, model, more = {}) => testConfig({ provider: 'here', providers: { here: { type, baseURL: url, model, ...more } } });
  {
    let loaded = [];
    const lms = await serve({ 'GET /api/v1/models': () => ({ models: [{ key: 'other', loaded_instances: [{ id: 'other', config: { context_length: 9 } }] }, { key: 'google/gemma', max_context_length: 262_144, loaded_instances: loaded }] }) });
    const cfg = local('lmstudio', `${lms.url}/v1`, 'google/gemma');
    check('LM Studio: before the model is loaded, the window is as set', same(await learnWindow(cfg), { tokens: undefined, max: 262_144 }) && contextLimit(cfg) === 128_000);
    loaded = [{ id: 'google/gemma', config: { context_length: 8192 } }];
    check('… once it is, what it was loaded with', same(await learnWindow(cfg), { tokens: 8192, max: 262_144 }) && contextLimit(cfg) === 8192);
    const n = lms.asked.length;
    await learnWindow(cfg);
    check('… kept for a minute', lms.asked.length === n);
    lms.close();
    const old = await serve({ 'GET /api/v0/models': { data: [{ id: 'm', state: 'loaded', max_context_length: 32_768, loaded_context_length: 4096 }] } });
    const before = local('lmstudio', `${old.url}/v1`, 'm');
    await learnWindow(before);
    check('… from an older LM Studio too', contextLimit(before) === 4096);
    old.close();
  }
  {
    const vllm = await serve({ 'GET /v1/models': { data: [{ id: 'qwen', max_model_len: 40_960 }] } });
    const llama = await serve({ 'GET /v1/models': { data: [{ id: 'local', meta: { n_ctx_train: 131_072 } }] }, 'GET /props': { default_generation_settings: { n_ctx: 16_384 }, total_slots: 2 } });
    const quiet = await serve({});
    const [a, b, c] = [local('openai-compatible', `${vllm.url}/v1`, 'qwen'), local('openai-compatible', `${llama.url}/v1/`, 'local'), local('openai-compatible', `${quiet.url}/v1`, 'x', { contextWindow: 20_000 })];
    await Promise.all([a, b, c].map((x) => learnWindow(x)));
    check('vLLM and llama.cpp: their own numbers; a server that says nothing, what you set', same([a, b, c].map(contextLimit), [40_960, 16_384, 20_000]), [a, b, c].map(contextLimit));
    check('a smaller window you set stands', contextLimit(local('openai-compatible', `${vllm.url}/v1`, 'qwen', { contextWindow: 10_000 })) === 10_000);
    for (const x of [vllm, llama, quiet]) x.close();
  }
  {
    const ol = await serve({ 'POST /api/show': { capabilities: ['tools'], model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192, 'other.context_length': 5 } } });
    const cfg = testConfig({ provider: 'ollama', ollama: { baseURL: `${ol.url}/v1`, model: 'llama3:8b', numCtx: 32_768 } });
    await learnWindow(cfg);
    check('Ollama: never more than the model was trained for', contextLimit(cfg) === 8192, contextLimit(cfg));
    ol.close();
  }

  // ---------- In a session ----------
  const { state, port, close } = await startMock();
  state.summary = '## 1. Request and intent\nRead the files f1 to f9 and say what is in them.\n\n## 8. Next step\n(none)';
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  for (let i = 1; i <= 9; i++) fs.writeFileSync(path.join(project, `f${i}.txt`), `file ${i}\n${'word '.repeat(3600)}\n`);
  const prices = { 'mock-model': { input: 1, output: 2, long: { over: 60_000, input: 2, output: 3 } } };
  let cfg = testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'mock-model', contextWindow: 1_000_000 }, workingDirectory: project, permissionMode: 'bypass', autoTitles: false, prices });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  const events = [];
  app.events.on((sid, ev) => events.push({ sid, ...ev }));
  const rt = app.runtime;
  const usage = (n) => ({ prompt_tokens: n, completion_tokens: 20 });
  /** A run whose requests are reported to take these many tokens, reading a file in each step but the last */
  const run = async (id, sizes) => {
    sizes.forEach((n, i) => state.replies.push({ delayMs: 0, usage: usage(n), ...(i < sizes.length - 1 ? { toolCalls: [{ id: `c${Math.random()}`, name: 'read_file', args: { path: `f${(i % 9) + 1}.txt` } }] } : { content: `Read. ${'text '.repeat(200)}` }) }));
    rt.send(id, `Read the files ${'please '.repeat(100)}`);
    await waitFor(() => !rt.isRunning(id), 10_000, 'the run');
  };
  const of = (id, type) => events.filter((e) => e.sid === id && e.type === type);
  {
    const id = rt.create({ cwd: project }).id;
    await run(id, [8000, 13_000, 18_000]);
    await run(id, [23_000, 28_000, 33_000, 40_000]);
    check('under the point nothing happens', of(id, 'compact_end').length === 0);
    const ctx = of(id, 'context').at(-1).context;
    check('the meter knows the step and the point', ctx.priceStep === 60_000 && near(ctx.threshold, 0.054) && ctx.limit === 1_000_000, ctx);
    await run(id, [50_000, 56_000, 20_000]);
    const ends = of(id, 'compact_end');
    const c = ends[0]?.compaction;
    check('past 90% of the step the session is shortened, in a window of a million', ends.length === 1 && c?.reason === 'auto' && c.tokensBefore >= 54_000 && c.tokensAfter < 40_000, ends);
    const b = app.runtime.agentFor(id).contextBreakdown();
    check('the breakdown names what lies past it', b.priceStep === 60_000 && b.slices.some((x) => x.key === 'reserve' && x.label === 'Costs more (over 60k)' && x.tokens === 946_000), b.slices);
  }
  {
    const id = rt.create({ cwd: project }).id;
    await run(id, [10_000, 20_000]);
    const count = rt.get(id).messages.length;
    state.summaryFails = true;
    await run(id, [54_000, 70_000, 80_000]);
    state.summaryFails = false;
    check('no summary: nothing is dropped to stay under a price, and the run goes on', rt.get(id).messages.length > count && !rt.get(id).messages.some((m) => typeof m.content === 'string' && m.content.startsWith('[Context compacted]')) && !of(id, 'error').some((e) => /Dropped/.test(e.message)), of(id, 'error').map((e) => e.message));
  }
  {
    app.updateConfig({ compactBeforePriceStep: false });
    const id = rt.create({ cwd: project }).id;
    await run(id, [10_000, 20_000]);
    await run(id, [70_000, 90_000, 91_000]);
    check('off: only the window counts', of(id, 'compact_end').length === 0 && of(id, 'context').at(-1).context.priceStep === undefined);
    app.updateConfig({ compactBeforePriceStep: true });
  }

  // ---------- A window too small to work in ----------
  {
    const lms = await serve({ 'GET /api/v1/models': { models: [{ key: 'tiny', max_context_length: 131_072, loaded_instances: [{ id: 'tiny', config: { context_length: 4096 } }] }] } });
    app.updateConfig({ providers: { here: { type: 'lmstudio', baseURL: `${lms.url}/v1`, model: 'tiny' } }, provider: 'here' });
    const said = [];
    for (let i = 0; i < 2; i++) {
      const id = rt.create({ cwd: project }).id;
      rt.send(id, 'Hi');
      await waitFor(() => !rt.isRunning(id), 20_000, 'the run');
      said.push(of(id, 'error').map((e) => e.message).filter((m) => /window is/.test(m)));
    }
    check('it is said once, with what to do', said[0].length === 1 && /^This model's window is 4\.1k tokens, and the prompt and tools take .* Load the model with a longer context in LM Studio\. It can take up to 131k\.$/.test(said[0][0]) && said[1].length === 0, said);
    lms.close();
  }
  close();
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
