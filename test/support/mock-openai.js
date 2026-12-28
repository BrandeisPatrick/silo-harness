// A stand-in for OpenAI's sign-in service and Responses API: it answers the fetches that go to auth.openai.com and
// api.openai.com inside this process (no other address), and `browse` plays the user in the browser. `replies` holds
// what the model answers, in order: {when?, text?, calls?: [{id, name, args}], reasoning?, summary?, status, error,
// events, drop, delayMs}. Used by test/chatgpt.js, test/chatgpt-turns.js and test/live/chatgpt.js.
const crypto = require('node:crypto');

const AUTH = 'https://auth.openai.com';
const API = 'https://api.openai.com/v1';
const PLAN = 'chatgpt.tokens.use.direct';
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function mockOpenAI() {
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const real = globalThis.fetch;
  const m = {
    pair,
    /** The account the browser is signed in to */
    who: { sub: 'user-1', email: 'sam@example.com' },
    /** What the user does on the consent page: allow, 'deny' (access_denied) or 'no-plan' (signs in without the plan) */
    consent: 'allow',
    /** Changes made to the callback's query and to the ID token's header, claims and signature */
    callback: null,
    idToken: null,
    clients: new Map(),
    authorizations: [],
    codes: new Map(),
    refresh: new Map(),
    access: new Map(),
    /** Every form sent to the token address, and every revocation */
    tokenCalls: [],
    revoked: [],
    /** Failures of the next token or revoke calls: {status, error} */
    failToken: [],
    failRevoke: [],
    expiresIn: 3600,
    tokenDelayMs: 0,
    models: [
      { slug: 'gpt-6-sol', display_name: 'GPT-6 Sol', visibility: 'list', context_window: 400000 },
      { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list', context_window: 200000 },
      { slug: 'gpt-6-secret', display_name: 'Hidden', visibility: 'hide' },
    ],
    replies: [],
    requests: [],
    /** Every address asked, with whether it carried a token: nothing else may get one */
    seen: [],
    /** Shuts the tokens given out so far: the API answers 401 to them */
    expireAccess: () => m.access.clear(),
    endSession: () => m.refresh.clear(),
    restore: () => (globalThis.fetch = real),
  };
  const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const token = (kind) => `${kind}-${crypto.randomBytes(12).toString('hex')}`;

  function sign(claims, change = {}) {
    const head = { alg: 'RS256', kid: 'k1', typ: 'JWT', ...change.head };
    const body = { iss: AUTH, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600, ...claims, ...change.claims };
    const signed = `${b64(head)}.${b64(body)}`;
    return `${signed}.${change.signature ?? crypto.sign('RSA-SHA256', Buffer.from(signed), change.key ?? pair.privateKey).toString('base64url')}`;
  }
  m.sign = sign;

  function grant(client, session) {
    const access = token('at');
    const refresh = token('rt');
    m.access.set(access, { client, ...session });
    m.refresh.set(refresh, { client, ...session });
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: m.expiresIn, scope: session.scopes.join(' ') };
  }

  async function tokenAnswer(form) {
    m.tokenCalls.push(form);
    if (m.tokenDelayMs) await new Promise((r) => setTimeout(r, m.tokenDelayMs));
    const fail = m.failToken.shift();
    if (fail === 'network') throw new TypeError('fetch failed');
    if (fail) return json({ error: fail.error }, fail.status);
    if (form.grant_type === 'authorization_code') {
      const c = m.codes.get(form.code);
      m.codes.delete(form.code);
      const challenge = crypto.createHash('sha256').update(form.code_verifier ?? '').digest('base64url');
      if (!c || c.client !== form.client_id || c.redirect !== form.redirect_uri || c.challenge !== challenge || form.resource !== API) return json({ error: 'invalid_grant' }, 400);
      return json({ ...grant(c.client, c.session), id_token: sign({ aud: c.client, sub: c.session.sub, email: c.session.email, nonce: c.nonce }, m.idToken ?? {}) });
    }
    const s = m.refresh.get(form.refresh_token);
    // One use each, as OpenAI's: the second use of a renewal token ends the session
    if (!s || s.used || s.client !== form.client_id) return json({ error: s?.used ? 'refresh_token_reused' : 'invalid_grant' }, 400);
    s.used = true;
    return json(grant(s.client, { sub: s.sub, email: s.email, scopes: s.scopes }));
  }

  // ---------- The model ----------

  const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  function eventsOf(r, model) {
    const out = [{ type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } }];
    const output = [];
    const item = (it) => (output.push(it), output.length - 1);
    if (r.reasoning || r.summary) {
      const it = { type: 'reasoning', id: `rs_${r.reasoning ?? 'x'}`, summary: [], encrypted_content: r.reasoning ?? 'x' };
      const at = item(it);
      out.push({ type: 'response.output_item.added', output_index: at, item: { ...it, encrypted_content: '' } });
      for (const [i, s] of [r.summary ?? []].flat().entries()) {
        out.push({ type: 'response.reasoning_summary_part.added', output_index: at, summary_index: i, part: { type: 'summary_text', text: '' } });
        out.push({ type: 'response.reasoning_summary_text.delta', output_index: at, summary_index: i, delta: s });
      }
      out.push({ type: 'response.output_item.done', output_index: at, item: it });
    }
    for (const text of [r.text ?? []].flat()) {
      const it = { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text }] };
      const at = item(it);
      out.push({ type: 'response.output_item.added', output_index: at, item: { ...it, content: [] } });
      for (const piece of text.match(/[\s\S]{1,12}/g) ?? []) out.push({ type: 'response.output_text.delta', output_index: at, delta: piece });
      out.push({ type: 'response.output_item.done', output_index: at, item: it });
    }
    for (const c of r.calls ?? []) {
      const it = { type: 'function_call', id: `fc_${c.id}`, call_id: c.id, name: c.name, namespace: 'silo', arguments: JSON.stringify(c.args ?? {}) };
      const at = item(it);
      out.push({ type: 'response.output_item.added', output_index: at, item: { ...it, arguments: '' } });
      if (!c.wholeArgs) for (const piece of it.arguments.match(/[\s\S]{1,10}/g)) out.push({ type: 'response.function_call_arguments.delta', output_index: at, delta: piece });
      out.push({ type: 'response.output_item.done', output_index: at, item: it });
    }
    const usage = { input_tokens: 1200, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 40, total_tokens: 1240 };
    if (r.failed) out.push({ type: 'response.failed', response: { status: 'failed', error: r.failed } });
    else if (r.incomplete) out.push({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: r.incomplete }, usage } });
    else if (!r.drop) out.push({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', model, output, usage } });
    return out;
  }

  async function respond(init) {
    const body = JSON.parse(init.body);
    m.requests.push(body);
    const i = m.replies.findIndex((r) => !r.when || r.when(body));
    const r = i < 0 ? { text: 'ok' } : m.replies.splice(i, 1)[0];
    if (r.status) return json(r.body ?? { error: r.error }, r.status, r.headers);
    const bytes = Buffer.from(sse(r.events ?? eventsOf(r, body.model)));
    // In pieces that end in the middle of an event, as a network gives them
    const pieces = [];
    for (let at = 0; at < bytes.length; at += 97) pieces.push(bytes.subarray(at, at + 97));
    let stopped;
    init.signal?.addEventListener('abort', () => stopped?.(new DOMException('This operation was aborted', 'AbortError')));
    const stream = new ReadableStream({
      start(c) {
        stopped = (e) => c.error(e);
      },
      async pull(c) {
        if (r.delayMs) await new Promise((res) => setTimeout(res, r.delayMs));
        if (init.signal?.aborted) return;
        if (pieces.length) c.enqueue(new Uint8Array(pieces.shift()));
        else c.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const auth = new Headers(init.headers).get('authorization') ?? '';
    m.seen.push({ url: url.href, token: /at-|rt-/.test(auth + String(init.body ?? '')) });
    if (init.signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
    if (url.origin === AUTH) {
      const form = Object.fromEntries(new URLSearchParams(String(init.body ?? '')));
      if (url.pathname === '/.well-known/openid-configuration') return json({ issuer: AUTH, jwks_uri: `${AUTH}/keys`, revocation_endpoint: `${AUTH}/revoke`, ...m.discovery });
      if (url.pathname === '/keys') return json({ keys: [jwk] });
      if (url.pathname === '/api/accounts/oauth/token') return tokenAnswer(form);
      if (url.pathname === '/revoke') {
        const fail = m.failRevoke.shift();
        if (fail === 'network') throw new TypeError('fetch failed');
        if (fail) return json({}, fail.status);
        m.revoked.push(form);
        m.refresh.delete(form.token);
        return new Response('', { status: 200 });
      }
      return json({ error: 'not_found' }, 404);
    }
    if (url.origin === 'https://api.openai.com') {
      const s = m.access.get(auth.replace('Bearer ', ''));
      if (!s) return json({ error: { message: 'Your token has ended.', code: 'token_expired', type: 'invalid_request_error' } }, 401);
      if (!s.scopes.includes(PLAN)) return json({ detail: 'Not allowed' }, 403);
      if (url.pathname === '/v1/models') return json({ models: m.models });
      if (url.pathname === '/v1/responses') return respond(init);
      return json({ error: { message: 'route', code: 'subscription_sharing_route_not_supported' } }, 403);
    }
    return real(input, init);
  };

  /** The user in the browser: signs in, answers the consent page, and is sent back to the app. */
  m.browse = async (address) => {
    const url = new URL(address);
    const q = Object.fromEntries(url.searchParams);
    m.authorizations.push({ at: url.origin + url.pathname, ...q });
    const back = new URL(q.redirect_uri);
    back.searchParams.set('state', q.state);
    if (m.consent === 'deny') back.searchParams.set('error', 'access_denied');
    else {
      const fresh = q.client_id === 'dynamic_agent_client';
      const client = fresh ? `client-${m.clients.size + 1}` : q.client_id;
      if (fresh) m.clients.set(client, { ...m.who, name: q.agent_name_hint });
      const scopes = q.scope.split(' ').filter((s) => m.consent !== 'no-plan' || s !== PLAN);
      const code = token('code');
      m.codes.set(code, { client, redirect: q.redirect_uri, challenge: q.code_challenge, nonce: q.nonce, session: { ...m.who, scopes } });
      back.searchParams.set('code', code);
      back.searchParams.set('scope', scopes.join(' '));
      if (fresh) back.searchParams.set('client_id', client);
    }
    m.callback?.(back.searchParams);
    // (the app's own listener: past the stand-in)
    const res = await real(back.href);
    m.lastPage = await res.text();
  };
  return m;
}

module.exports = { mockOpenAI };
