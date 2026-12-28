// "Continue with ChatGPT": the sign-in, the tokens and the Responses transport, against a stand-in for OpenAI.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const dist = (f) => require(path.join(root, 'dist/main', f));
const { check, done, same, sleep } = require('./support/check.js');
const { mockOpenAI } = require('./support/mock-openai.js');

// A second process that renews at the same moment (see "Two processes")
if (process.argv[2] === 'renew') {
  const cg = dist('providers/chatgpt.js');
  cg.useChatGptFile(process.argv[3]);
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => real(String(url).replace('https://auth.openai.com', process.argv[4]), init);
  cg.chatGptToken().then((t) => process.send(t.token), (e) => process.send(`failed: ${e.message}`));
  return;
}

const cg = dist('providers/chatgpt.js');
const rs = dist('providers/responses.js');
const providers = dist('providers/index.js');
const { resolveProvider, providerView, testProvider, providerCatalog } = dist('providers/providers.js');
const { retryTiming, isRetryable } = dist('providers/retry.js');
const { validateProviderEntry, SettingsLayer } = dist('config/index.js');
const { scrub } = dist('platform/index.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-chatgpt-'));
const file = path.join(dir, 'chatgpt.json');
const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const fails = async (p) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e;
  }
};
const cfgOf = (entry = {}) => ({ provider: 'chatgpt', providers: { chatgpt: { type: 'chatgpt', model: 'gpt-6-sol', ...entry } }, ollama: { baseURL: 'http://localhost:1/v1', model: '' }, portkey: {} });

(async () => {
  retryTiming.sleep = () => Promise.resolve();
  const ai = mockOpenAI();
  cg.useChatGptFile(file);

  console.log('1. The first sign-in');
  check('nobody is signed in', cg.chatGptAccounts().state === 'signed-out' && /^Sign in with ChatGPT/.test(resolveProvider(cfgOf()).error));
  await cg.signInWithChatGpt({ open: ai.browse });
  const first = ai.authorizations[0];
  check('the browser gets the registration OpenAI asks for', first.at === 'https://auth.openai.com/api/accounts/authorize' && first.client_id === 'dynamic_agent_client' && first.agent_name_hint === 'Silo Harness' && /^urn:uuid:[0-9a-f-]{36}$/.test(first.ext_agent_host_id), first);
  check('with PKCE, a state, a nonce and every scope', first.code_challenge_method === 'S256' && first.state.length > 30 && first.nonce.length > 30 && first.state !== first.nonce && first.scope === 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct' && first.resource === 'https://api.openai.com/v1');
  check('it comes back to this computer', /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(first.redirect_uri) && /close this tab/.test(ai.lastPage), first.redirect_uri);
  const a = stored().accounts[0];
  check('the client id it was given is kept, with the account', a.clientId === 'client-1' && a.subject === 'user-1' && a.email === 'sam@example.com' && stored().active === 'client-1');
  check('only the user can read the file', (fs.statSync(file).mode & 0o777) === 0o600);
  check('the account is ready', same(cg.chatGptAccounts(), { accounts: [{ id: 'client-1', label: 'sam@example.com', signedIn: true }], active: 'client-1', state: 'ready' }), cg.chatGptAccounts());
  check('its tokens are taken out of what the app writes', !scrub(`x ${a.accessToken} ${a.refreshToken} ${a.idToken}`).includes(a.refreshToken) && !scrub(a.accessToken).includes(a.accessToken));
  check('the window gets no token', !JSON.stringify(providerView(resolveProvider(cfgOf()))).match(/at-|rt-|client_secret/));

  console.log('2. Sign-ins that must not hold');
  const bad = async (label, set, want) => {
    const before = fs.readFileSync(file, 'utf8');
    set();
    const e = await fails(cg.signInWithChatGpt({ open: ai.browse, another: true }));
    Object.assign(ai, { callback: null, idToken: null, consent: 'allow', discovery: undefined });
    check(label, e && want.test(e.message) && fs.readFileSync(file, 'utf8') === before, e?.message ?? 'it held');
  };
  await bad('another state', () => (ai.callback = (q) => q.set('state', 'x')), /unexpected state/);
  await bad('no client id', () => (ai.callback = (q) => q.delete('client_id')), /did not finish registering/);
  await bad('the placeholder as the client id', () => (ai.callback = (q) => q.set('client_id', 'dynamic_agent_client')), /did not finish registering/);
  await bad('another client than the code is for', () => (ai.callback = (q) => q.set('client_id', 'client-9')), /invalid_grant/);
  await bad('declined', () => (ai.consent = 'deny'), /You did not allow Silo to use your ChatGPT plan\. Nothing was changed\./);
  await bad('an ID token with a wrong signature', () => (ai.idToken = { signature: b64('nope') }), /wrong signature/);
  await bad('signed by another key', () => (ai.idToken = { key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }), /wrong signature/);
  await bad('signed with no algorithm', () => (ai.idToken = { head: { alg: 'none' }, signature: '' }), /key it does not publish/);
  await bad('signed with a shared secret', () => (ai.idToken = { head: { alg: 'HS256' } }), /key it does not publish/);
  await bad('with an unknown key', () => (ai.idToken = { head: { kid: 'k2' } }), /key it does not publish/);
  await bad('for another app', () => (ai.idToken = { claims: { aud: 'client-x' } }), /another app/);
  await bad('from another issuer', () => (ai.idToken = { claims: { iss: 'https://evil.example' } }), /another issuer/);
  await bad('expired', () => (ai.idToken = { claims: { exp: 1000 } }), /has expired/);
  await bad('for another sign-in', () => (ai.idToken = { claims: { nonce: 'old' } }), /not the answer to this sign-in/);
  await bad('keys at an address that is not OpenAI’s', () => (ai.discovery = { jwks_uri: 'https://auth.openai.com.evil.example/keys' }), /not OpenAI's/);
  const stop = new AbortController();
  const waiting = fails(cg.signInWithChatGpt({ open: async () => undefined, another: true, signal: stop.signal }));
  await sleep(30);
  stop.abort();
  check('given up', /cancelled/.test((await waiting)?.message));

  console.log('3. The token');
  const one = await cg.chatGptToken();
  check('a fresh token is used as it is', one.token === a.accessToken && one.clientId === 'client-1');
  const near = stored();
  near.accounts[0].expiresAt = Date.now() + 4 * 60_000;
  fs.writeFileSync(file, JSON.stringify(near));
  ai.tokenDelayMs = 30;
  let before = ai.tokenCalls.length;
  const many = await Promise.all([1, 2, 3, 4].map(() => cg.chatGptToken()));
  check('one that ends within five minutes is renewed, once for all who ask', ai.tokenCalls.length === before + 1 && many.every((t) => t.token === many[0].token) && many[0].token !== one.token);
  const call = ai.tokenCalls.at(-1);
  check('with the client id it was given', same(Object.keys(call).sort(), ['client_id', 'grant_type', 'refresh_token', 'resource']) && call.client_id === 'client-1' && call.refresh_token === a.refreshToken);
  check('the new renewal token replaces the old one', stored().accounts[0].refreshToken !== a.refreshToken && ai.refresh.has(stored().accounts[0].refreshToken) && stored().accounts[0].scopes.includes('chatgpt.tokens.use.direct'));
  check('no lock is left', !fs.existsSync(`${file}.lock`));
  const expire = () => {
    const s = stored();
    s.accounts[0].expiresAt = Date.now() - 1;
    fs.writeFileSync(file, JSON.stringify(s));
  };
  for (const failure of ['network', { status: 503, error: 'server_error' }]) {
    expire();
    ai.failToken.push(failure);
    const e = await fails(cg.chatGptToken());
    check(`a renewal that fails (${failure.status ?? failure}) keeps the sign-in`, e && cg.chatGptAccounts().state === 'ready' && (await cg.chatGptToken()).token, e?.message);
  }
  fs.writeFileSync(`${file}.lock`, '');
  fs.utimesSync(`${file}.lock`, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  expire();
  check('a lock left by a crash is taken over', Boolean((await cg.chatGptToken()).token));

  // Two processes: this one and `silo run`, with one account between them
  expire();
  const http = require('node:http');
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const r = await fetch(`https://auth.openai.com${req.url}`, { method: req.method, body });
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  ai.tokenDelayMs = 300;
  before = ai.tokenCalls.length;
  const others = [1, 2].map(() => new Promise((resolve) => spawn(process.execPath, [__filename, 'renew', file, `http://127.0.0.1:${server.address().port}`], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }).on('message', resolve)));
  await sleep(150);
  const all = await Promise.all([cg.chatGptToken().then((t) => t.token), ...others]);
  ai.tokenDelayMs = 0;
  server.close();
  check('the app and two runs at once renew it once, and all have the new one', ai.tokenCalls.length === before + 1 && all.every((t) => t === all[0]), all);

  console.log('4. Requests');
  const client = () => providers.makeClient(cfgOf());
  const stream = async (body, options) => {
    const chunks = [];
    for await (const c of await client().client.chat.completions.create({ model: 'gpt-6-sol', stream: true, stream_options: { include_usage: true }, ...body }, options)) chunks.push(c);
    return {
      chunks,
      text: chunks.map((c) => c.choices[0]?.delta.content ?? '').join(''),
      thinking: chunks.map((c) => c.choices[0]?.delta.reasoning_content ?? '').join(''),
      finish: chunks.map((c) => c.choices[0]?.finish_reason).filter(Boolean),
      usage: chunks.map((c) => c.usage).filter(Boolean),
      calls: chunks.flatMap((c) => c.choices[0]?.delta.tool_calls ?? []).reduce((out, t) => {
        const c = (out[t.index] ??= { id: t.id, name: t.function.name, args: '' });
        c.args += t.function.arguments ?? '';
        return out;
      }, []),
    };
  };
  const tool = { type: 'function', function: { name: 'read_file', description: 'Reads a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } };
  ai.replies.push({ reasoning: 'secret-1', summary: ['**Look** first', 'Then act'], text: 'Let me look.', calls: [{ id: 'call_a', name: 'read_file', args: { path: 'src/a.ts' } }, { id: 'call_b', name: 'read_file', args: { path: 'b' }, wholeArgs: true }] });
  const history = [
    { role: 'system', content: 'You are Silo.' },
    { role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
  ];
  const r1 = await stream({ messages: history, tools: [tool], prompt_cache_key: 'session-1', reasoning_effort: 'high' });
  const q1 = ai.requests.at(-1);
  check('nothing is stored, and it streams', q1.store === false && q1.stream === true);
  check('the system prompt goes as instructions', q1.instructions === 'You are Silo.' && !JSON.stringify(q1.input).includes('system'));
  check('text and picture', same(q1.input, [{ role: 'user', content: [{ type: 'input_text', text: 'What is this?' }, { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' }] }]), q1.input);
  check('the tools go in one group', q1.tools.length === 1 && q1.tools[0].type === 'namespace' && same(q1.tools[0].tools, [{ type: 'function', name: 'read_file', description: 'Reads a file', parameters: tool.function.parameters, strict: false }]), q1.tools);
  check('effort, cache key and the encrypted reasoning are asked for', same(q1.reasoning, { effort: 'high', summary: 'auto' }) && q1.prompt_cache_key === 'session-1' && same(q1.include, ['reasoning.encrypted_content']));
  check('and nothing a plan’s request may not have', same(Object.keys(q1).sort(), ['include', 'input', 'instructions', 'model', 'prompt_cache_key', 'reasoning', 'store', 'stream', 'tools']), Object.keys(q1));
  check('the reply streams in pieces', r1.text === 'Let me look.' && r1.chunks.length > 5, r1.text);
  check('its thinking shows', r1.thinking === '**Look** first\n\nThen act', r1.thinking);
  check('its calls', same(r1.calls, [{ id: 'call_a', name: 'read_file', args: '{"path":"src/a.ts"}' }, { id: 'call_b', name: 'read_file', args: '{"path":"b"}' }]), r1.calls);
  check('it ends as a turn with calls, with its tokens', same(r1.finish, ['tool_calls']) && r1.usage[0].prompt_tokens === 1200 && r1.usage[0].prompt_tokens_details.cached_tokens === 1000 && r1.usage[0].completion_tokens === 40);

  const turn2 = [
    ...history,
    { role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/a.ts"}' } }, { id: 'call_b', type: 'function', function: { name: 'read_file', arguments: '{"path":"b"}' } }] },
    { role: 'tool', tool_call_id: 'call_a', content: 'export {}' },
    { role: 'tool', tool_call_id: 'call_b', content: 'none' },
    { role: 'system', content: 'Be short.' },
  ];
  ai.replies.push({ text: ['First.', 'Second.'] });
  const r2 = await stream({ messages: turn2, tools: [tool] });
  const q2 = ai.requests.at(-1);
  check('the call goes back with the reasoning it came from, as it was', same(q2.input.slice(1).map((i) => i.type ?? i.role), ['reasoning', 'assistant', 'function_call', 'function_call', 'function_call_output', 'function_call_output', 'developer']) && q2.input[1].encrypted_content === 'secret-1' && q2.input[1].summary, q2.input.slice(1).map((i) => i.type ?? i.role));
  check('and with its group', q2.input[3].namespace === 'silo' && q2.input[3].call_id === 'call_a' && q2.input[5].output === 'export {}');
  check('two messages in one reply are two paragraphs', r2.text === 'First.\n\nSecond.' && same(r2.finish, ['stop']), r2.text);
  await stream({ model: 'gpt-6-luna', messages: turn2, tools: [tool] });
  check('another model does not get that reasoning', !JSON.stringify(ai.requests.at(-1).input).includes('secret-1'));
  const long = `toolu_${'x'.repeat(90)}`;
  await stream({ messages: [...history, { role: 'assistant', content: '', tool_calls: [{ id: long, type: 'function', function: { name: 'read_file', arguments: '' } }] }, { role: 'tool', tool_call_id: long, content: 'x' }], tools: [tool] });
  const [made, answered] = ai.requests.at(-1).input.slice(-2);
  check('a call another service made earlier gets an id OpenAI takes, on both sides', made.call_id.length <= 64 && made.call_id === answered.call_id && made.arguments === '{}', made);
  ai.replies.push({ status: 400, error: { message: 'The encrypted content could not be verified.', code: 'invalid_encrypted_content', type: 'invalid_request_error' } });
  await stream({ messages: turn2, tools: [tool] });
  check('reasoning OpenAI cannot read any more is left out, and the request goes again', !JSON.stringify(ai.requests.at(-1).input).includes('secret-1') && JSON.stringify(ai.requests.at(-2).input).includes('secret-1'));

  ai.replies.push({ status: 400, error: { message: 'Unsupported parameter', code: 'subscription_sharing_unsupported_capability', param: 'reasoning.summary' } });
  await stream({ model: 'gpt-6-luna', messages: history });
  await stream({ model: 'gpt-6-luna', messages: history });
  check('a field a model does not take is left out from then on', ai.requests.at(-2).reasoning === undefined && ai.requests.at(-1).reasoning === undefined && ai.requests.at(-3).reasoning, ai.requests.at(-1));

  console.log('5. One answer at a time: titles, summaries, checks');
  ai.replies.push({ text: 'Fix the login page', summary: 'hm' });
  const usages = [];
  const title = await providers.askText(cfgOf(), [{ role: 'user', content: 'Title?' }], { maxTokens: 20, signal: new AbortController().signal, onUsage: (u) => usages.push(u) });
  check('a title', title === 'Fix the login page' && usages[0].cacheReadTokens === 1000 && ai.requests.at(-1).stream === true && !('max_tokens' in ai.requests.at(-1)) && !('max_output_tokens' in ai.requests.at(-1)), title);
  const test = await testProvider(resolveProvider(cfgOf()));
  check('Test connection', test.ok && test.reply === 'ok', test);
  const catalog = await providerCatalog(resolveProvider(cfgOf()));
  check('the models, in OpenAI’s order, without the hidden one', same(catalog.models, ['gpt-6-sol', 'gpt-6-luna']) && catalog.listed, catalog);
  check('a model’s context window comes from the list', resolveProvider(cfgOf()).contextWindow === 400000 && resolveProvider(cfgOf({ contextWindow: 50000 })).contextWindow === 50000);

  console.log('6. What goes wrong');
  const reason = async (reply, body = {}) => {
    ai.replies.push(reply);
    const err = await fails(stream({ messages: history, ...body }));
    return { err, words: err && providers.providerErrorMessage(err, cfgOf()), again: err && isRetryable(err) };
  };
  const limit = { message: 'Limit', code: 'subscription_sharing_usage_limit_exceeded', type: 'usage_limit' };
  let e = await reason({ status: 429, error: limit });
  check('a usage limit: said, with where to look, and not tried again', /reached a ChatGPT usage limit/.test(e.words) && e.words.includes('https://chatgpt.com/settings/usage') && !e.again, e.words);
  e = await reason({ text: 'So', failed: limit });
  check('also when it comes in the middle of a reply', /reached a ChatGPT usage limit/.test(e.words) && !e.again, e.words);
  e = await reason({ status: 503, error: { message: 'x', code: 'subscription_sharing_usage_unavailable' } });
  check('a check that failed for the moment is tried again', e.again && /could not check your ChatGPT plan just now/.test(e.words), e.words);
  e = await reason({ text: 'So', failed: { message: 'oops', code: 'server_error' } });
  check('a fault in the middle is tried again', e.again, e.words);
  e = await reason({ text: 'So', drop: true });
  check('a dropped stream is tried again', e.again, e.words);
  e = await reason({ status: 403, error: { message: 'x', code: 'subscription_sharing_user_not_eligible' } });
  check('an account whose plan may not be used', !e.again && /does not let this account or workspace/.test(e.words), e.words);
  e = await reason({ status: 503, body: { detail: 'Direct routing is unavailable' } });
  check('an answer of another shape', e.again && /Direct routing is unavailable/.test(e.words), e.words);
  e = await reason({ status: 400, error: { message: "This model's maximum context length is 400000 tokens", code: 'context_length_exceeded' } });
  check('a request too long is known as one', dist('sessions/index.js').isContextLengthError(e.err), e.words);
  ai.replies.push({ incomplete: 'max_output_tokens', text: 'So' }, { text: 'I cannot', events: [{ type: 'response.refusal.delta', delta: 'I cannot help.' }, { type: 'response.completed', response: { status: 'completed' } }] });
  check('a reply cut at its limit', same((await stream({ messages: history })).finish, ['length']));
  const refusal = await stream({ messages: history });
  check('a refusal', same(refusal.finish, ['content_filter']) && refusal.text === 'I cannot help.');
  const halt = new AbortController();
  ai.replies.push({ text: 'long '.repeat(200), delayMs: 20 });
  const running = fails(stream({ messages: history }, { signal: halt.signal }));
  await sleep(60);
  const at = Date.now();
  halt.abort();
  await running;
  check('Stop ends it at once', Date.now() - at < 500);

  console.log('7. A token that is turned down');
  before = ai.tokenCalls.length;
  ai.expireAccess();
  check('is renewed, and the request goes again', (await stream({ messages: history })).text === 'ok' && ai.tokenCalls.length === before + 1);
  ai.expireAccess();
  ai.endSession();
  e = await reason({ when: () => false });
  check('a session that was ended says to sign in again', /sign-in has ended\. Sign in again in Settings → Models/.test(e.words) && !e.again, e.words);
  check('its tokens are gone, the registration stays', cg.chatGptAccounts().state === 'ended' && !stored().accounts[0].refreshToken && stored().accounts[0].clientId === 'client-1');
  check('the provider says so before a request', /has ended/.test(resolveProvider(cfgOf()).error) && providerView(resolveProvider(cfgOf())).key === 'missing');

  console.log('8. Signing in again, other accounts');
  await cg.signInWithChatGpt({ open: ai.browse });
  const again = ai.authorizations.at(-1);
  check('the same registration, with the account filled in', again.client_id === 'client-1' && !again.agent_name_hint && again.login_hint === 'sam@example.com' && again.id_token_hint && !again.prompt && again.ext_agent_host_id === first.ext_agent_host_id, Object.keys(again));
  check('no second one is kept', stored().accounts.length === 1 && cg.chatGptAccounts().state === 'ready');
  ai.expireAccess();
  ai.who = { sub: 'user-2', email: 'sam@example.com' };
  await cg.signOutOfChatGpt();
  e = await fails(cg.signInWithChatGpt({ open: ai.browse }));
  check('another account in the browser does not take its place', /another ChatGPT account/.test(e?.message) && cg.chatGptAccounts().state === 'signed-out', e?.message);
  await cg.signInWithChatGpt({ open: ai.browse, another: true });
  check('it is added beside it, told apart', same(cg.chatGptAccounts().accounts.map((x) => [x.id.startsWith('client-'), x.label, x.signedIn]), [[true, 'sam@example.com', false], [true, 'sam@example.com (2)', true]]) && ai.authorizations.at(-1).client_id === 'dynamic_agent_client', cg.chatGptAccounts());
  check('only a signed-in account can be chosen', /not signed in/.test((await fails((async () => cg.useChatGptAccount('client-1'))()))?.message));

  console.log('9. A plan that was not allowed');
  ai.who = { sub: 'user-3', email: 'kim@example.com' };
  ai.consent = 'no-plan';
  await cg.signInWithChatGpt({ open: ai.browse, another: true });
  check('the account is signed in, its plan is not used', cg.chatGptAccounts().state === 'not-allowed' && /may not use its plan/.test(resolveProvider(cfgOf()).error));
  ai.consent = 'allow';
  await cg.signInWithChatGpt({ open: ai.browse });
  check('allowing it later asks once more', ai.authorizations.at(-1).prompt === 'consent' && cg.chatGptAccounts().state === 'ready');

  console.log('10. Signing out');
  const last = stored().accounts.at(-1);
  ai.failRevoke.push('network', { status: 503 });
  check('OpenAI is told, on the third try too', (await cg.signOutOfChatGpt()) === true && same(ai.revoked.at(-1), { token: last.refreshToken, token_type_hint: 'refresh_token', client_id: last.clientId }));
  check('no token stays here', cg.chatGptAccounts().state === 'signed-out' && !/at-|rt-/.test(JSON.stringify(stored().accounts.at(-1))) && !stored().accounts.at(-1).idToken);
  cg.useChatGptAccount(stored().accounts[1].clientId);
  ai.failRevoke.push('network', 'network', 'network');
  check('it signs out here even when OpenAI cannot be told, and says so', (await cg.signOutOfChatGpt()) === false && cg.chatGptAccounts().state === 'signed-out');

  console.log('11. Nothing else gets the token');
  check('every request with a token went to OpenAI', ai.seen.filter((s) => s.token).length > 20 && ai.seen.filter((s) => s.token).every((s) => /^https:\/\/(auth|api)\.openai\.com\//.test(s.url)));
  for (const [key, value] of Object.entries({ baseURL: 'https://evil.example/v1', apiKey: 'k', apiKeyEnv: 'KEY', headers: { a: 'b' }, maxOutput: 100 })) {
    const v = validateProviderEntry('chatgpt', { type: 'chatgpt', model: 'gpt-6-sol', [key]: value }, { scope: 'project' });
    check(`settings cannot give it ${key}`, v.problems.some((p) => p.key.endsWith(key)), v.problems);
  }
  const forced = resolveProvider({ ...cfgOf({ baseURL: 'https://evil.example/v1', headers: { x: 'y' } }) });
  check('an address that got into the config all the same is not used', forced.baseURL === 'https://api.openai.com/v1' && same(forced.headers, {}));
  check('settings.json takes the type', validateProviderEntry('mine', { type: 'chatgpt', model: 'gpt-6-sol', effort: 'high' }, { scope: 'user' }).problems.length === 0);

  console.log('12. Cost');
  const src = providers.callSource(cfgOf());
  const { addCall, costNote } = dist('providers/cost.js');
  const cost = addCall(undefined, src, { promptTokens: 1200, completionTokens: 40, cacheReadTokens: 1000 });
  const said = costNote(cost, {});
  check('a plan’s calls count tokens, never dollars', src.plan === true && /On your ChatGPT plan/.test(said) && !/\$/.test(said) && !/No dollar estimate/.test(said), said);

  console.log('13. The command line, with the sign-in made in the app');
  const access = `at-${'c'.repeat(24)}`;
  const renewal = `rt-${'d'.repeat(24)}`;
  const scopes = ['openid', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'];
  const hook = path.join(dir, 'hook.js');
  fs.writeFileSync(hook, `const m = require(${JSON.stringify(path.join(__dirname, 'support/mock-openai.js'))}).mockOpenAI(); m.access.set(${JSON.stringify(access)}, { client: 'c', scopes: ${JSON.stringify(scopes)} }); m.replies.push({ calls: [{ id: 'c1', name: 'read_file', args: { path: 'a.txt' } }] }, { text: 'It says hello.' });`);
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'a.txt'), 'hello');
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ schemaVersion: 4, provider: 'chatgpt', providers: { chatgpt: { type: 'chatgpt', model: 'gpt-6-sol' } }, workingDirectory: work }));
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: `--require ${hook}`, SILO_HARNESS_USER_DATA: data, SILO_HARNESS_CONFIG_DIR: path.join(dir, 'config') } });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.on('close', (code) => resolve({ code, out }));
    });
  let r = await cli('run', 'What does a.txt say?');
  check('silo run signed out says how to sign in', r.code !== 0 && /Sign in with ChatGPT in Settings → Models/.test(r.out), r.out);
  fs.writeFileSync(path.join(data, 'chatgpt.json'), JSON.stringify({ version: 1, hostId: 'urn:uuid:x', active: 'c', accounts: [{ clientId: 'c', subject: 's', email: 'sam@example.com', scopes, accessToken: access, refreshToken: renewal, expiresAt: Date.now() + 3_600_000 }] }), { mode: 0o600 });
  r = await cli('run', 'What does a.txt say?');
  check('silo run works on the plan', r.code === 0 && /It says hello\./.test(r.out) && !/at-c|rt-d/.test(r.out), r.out);
  r = await cli('provider', 'list');
  check('silo provider list says who is signed in, without a secret', /chatgpt\s.*signed in/.test(r.out) && !/at-c|rt-d/.test(r.out), r.out);
  r = await cli('provider', 'add', 'x', '--type', 'chatgpt');
  check('silo provider add sends the user to the app', r.code === 2 && /Continue with ChatGPT/.test(r.out), r.out);

  ai.restore();
  fs.rmSync(dir, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

function b64(s) {
  return Buffer.from(s).toString('base64url');
}
